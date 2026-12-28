// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { initSync } from "@ironcalc/wasm";
import { materializeXlsxWorkbook } from "@silurus/ooxml/node";
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { workbookValues } from "./file-formulas";
import { calculate } from "./workbook-calculate";

const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const relationships = "http://schemas.openxmlformats.org/package/2006/relationships";
const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const spreadsheet = "application/vnd.openxmlformats-officedocument.spreadsheetml";
const started = vi.fn(), terminated = vi.fn();

beforeAll(() => {
  initSync({ module: readFileSync(join(import.meta.dirname, "../../node_modules/@ironcalc/wasm/wasm_bg.wasm")) });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function worker(mode: "run" | "busy" | "failed" = "run") {
  vi.stubGlobal("Worker", class {
    onmessage!: (event: { data: unknown }) => void;
    onerror!: (error: ErrorEvent) => void;
    terminate = terminated;
    postMessage(input: Parameters<typeof calculate>[0]) {
      const finish = () => this.onmessage({ data: calculate(structuredClone(input)) });
      started(finish);
      if (mode === "run") finish();
      if (mode === "failed") this.onerror(new ErrorEvent("error"));
    }
  });
}

async function workbook(sheets: Record<string, string>, names = "") {
  const files: Record<string, Uint8Array> = {};
  const add = (file: string, xml: string) => { files[file] = strToU8(xml); };
  const titles = Object.keys(sheets);
  const each = (render: (name: string, i: number) => string) => titles.map((s, i) => render(s, i + 1)).join("");
  add("[Content_Types].xml", `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
    <Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Override PartName="/xl/workbook.xml" ContentType="${spreadsheet}.sheet.main+xml"/>
    <Override PartName="/xl/styles.xml" ContentType="${spreadsheet}.styles+xml"/>
    ${each((_, i) => `<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="${spreadsheet}.worksheet+xml"/>`)}
  </Types>`);
  add("_rels/.rels", `<Relationships xmlns="${relationships}"><Relationship Id="r" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  add("xl/workbook.xml", `<workbook xmlns="${main}" xmlns:r="${office}">
    <sheets>${each((name, i) => `<sheet name="${name}" sheetId="${i}" r:id="r${i}"/>`)}</sheets>
    <definedNames>${names}</definedNames></workbook>`);
  add("xl/_rels/workbook.xml.rels", `<Relationships xmlns="${relationships}">
    ${each((_, i) => `<Relationship Id="r${i}" Type="${office}/worksheet" Target="worksheets/sheet${i}.xml"/>`)}
    <Relationship Id="s" Type="${office}/styles" Target="styles.xml"/></Relationships>`);
  add("xl/styles.xml", `<styleSheet xmlns="${main}"><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="10"/><xf numFmtId="14"/></cellXfs></styleSheet>`);
  titles.forEach((name, i) => {
    add(`xl/worksheets/sheet${i + 1}.xml`, `<worksheet xmlns="${main}"><sheetData>${sheets[name]}</sheetData></worksheet>`);
  });
  const data = zipSync(files).buffer as ArrayBuffer;
  const before = data.slice(0);
  const { worksheets, workbookIndex } = await materializeXlsxWorkbook(data.slice(0));
  const book = { sheetNames: titles, getWorksheet: vi.fn(async (index: number) => worksheets[index]!) };
  const controller = new AbortController();
  const read = workbookValues(book, data, controller.signal);
  const cells = (sheet: number) => worksheets[sheet].rows.flatMap(row => row.cells);
  const values = (sheet: number) => cells(sheet).map(cell => cell.value);
  return { data, before, cells, values, read, book, controller, styles: workbookIndex.styles };
}

test("three sheets calculate missing totals, names and shared formulas and keep saved values and formats", async () => {
  const file = await workbook({
    "Unit rates": '<row r="1"><c r="A1"><v>5</v></c><c r="B1"><v>2</v></c></row>',
    Cost: '<row r="1"><c r="A1"><v>3</v></c><c r="B1"><v>1</v></c></row>',
    Totals: `<row r="1">
      <c r="A1"><f>SUM('Unit rates'!A1,Cost!A1)</f><v></v></c>
      <c r="B1" s="1"><f>Cost!B1/UnitPrice</f><v/></c>
      <c r="C1" s="2"><f>DATE(2025,1,1)</f></c>
      <c r="D1"><f t="shared" ref="D1:E1" si="0">Cost!A1*2</f></c>
      <c r="E1"><f t="shared" si="0"/></c>
      <c r="F1"><f>3+4</f><v>45</v></c>
      <c r="G1"><f>F1+1</f></c>
      <c r="H1"><f>SUM('Unit rates:Cost'!B1)</f></c>
      <c r="I1"><f>Fee*A1</f></c>
    </row>`,
  }, `<definedName name="UnitPrice">'Unit rates'!$A$1</definedName><definedName name="Fee" localSheetId="2">0.25</definedName>`);
  worker();
  await file.read(0);
  expect(started).not.toHaveBeenCalled();
  await file.read(2);
  expect(file.values(2)).toEqual([8, .2, 45658, 6, 2, 45, 46, 3, 2].map(number => ({ type: "number", number })));
  expect(file.cells(2).slice(1, 3).map(cell => file.styles.cellXfs[cell.styleIndex!].numFmtId)).toEqual([10, 14]);
  expect(file.cells(2)[0].formula).toBe("SUM('Unit rates'!A1,Cost!A1)");
  await file.read(2);
  expect(started).toHaveBeenCalledTimes(1);
  expect(terminated).toHaveBeenCalledTimes(1);
  expect(file.data).toEqual(file.before);
});

test("a sum across a sheet range accepts quoted and unquoted names with accented letters", async () => {
  const file = await workbook({
    Café: '<row r="1"><c r="A1"><v>20</v></c></row>',
    Shop: '<row r="1"><c r="A1"><v>8</v></c></row>',
    Store: `<row r="1">
      <c r="A1"><v>7</v></c>
      <c r="B1"><f>SUM(Café:Store!A1)</f></c>
      <c r="C1"><f>SUM('Café:Store'!A1)</f></c>
      <c r="D1"><f>SUM('Café':'Store'!A1)</f></c>
      <c r="E1"><f>SUM(Café:Store!A1,5)</f></c>
      <c r="F1"><f>SUM(5,Café:Store!A1,Café:Shop!A1)</f></c>
    </row>`,
  });
  worker();
  await file.read(2);
  expect(file.values(2)).toEqual([7, 35, 35, 35, 40, 68].map(number => ({ type: "number", number })));
});

test("text and logical results keep their types, unknown functions show their formulas and real errors remain errors", async () => {
  const file = await workbook({
    Items: `<row r="1">
      <c r="A1" t="inlineStr"><is><t>004</t></is></c>
      <c r="B1"><f>A1&amp;" units"</f></c><c r="C1"><f>1&lt;2</f></c>
      <c r="D1"><f>NOTAREALFUNCTION(42)</f></c><c r="E1"><f>1/0</f></c>
      <c r="F1"><f>#REF!</f></c><c r="G1"><f>NOW()</f></c>
      <c r="H1"><f>IFERROR(NOTAREALFUNCTION(1),0)</f></c>
    </row>`,
  });
  worker();
  await file.read(0);
  const now = new Date();
  expect(file.values(0)).toEqual([
    { type: "text", text: "004" }, { type: "text", text: "004 units" }, { type: "bool", bool: true },
    { type: "text", text: "=NOTAREALFUNCTION(42)" }, { type: "error", error: "#DIV/0!" },
    { type: "error", error: "#REF!" }, { type: "number", number: expect.closeTo(25569 + now.getTime() / 86400000 - now.getTimezoneOffset() / 1440, 4) },
    { type: "text", text: "=IFERROR(NOTAREALFUNCTION(1),0)" },
  ]);
});

test("an already calculated workbook does not start the engine, read another sheet or change the source", async () => {
  const file = await workbook({
    One: '<row r="1"><c r="A1"><f>2+2</f><v>0</v></c><c r="B1" t="b"><f>1=1</f><v>0</v></c></row>',
    Two: '<row r="1"><c r="A1"><f>1+1</f><v>44</v></c></row>',
  });
  const before = structuredClone(file.cells(0));
  worker();
  await file.read(0);
  expect(file.book.getWorksheet).toHaveBeenCalledExactlyOnceWith(0);
  expect(started).not.toHaveBeenCalled();
  expect(file.cells(0)).toEqual(before);
  expect(file.data).toEqual(file.before);
});

const missing = '<row r="1"><c r="A1"><f>3+4</f><v/></c></row>';

test("a calculation over the cell bound leaves the file as it opened", async () => {
  const file = await workbook({ One: missing, Two: '<row r="1"><c r="A1"><v>2</v></c></row>' });
  const rows = (await file.book.getWorksheet(1)).rows;
  rows[0].cells = Array(200_000).fill(rows[0].cells[0]);
  worker();
  await file.read(0);
  expect(started).not.toHaveBeenCalled();
  expect(file.values(0)).toEqual([{ type: "empty" }]);
});

test.each(["leave", "timeout", "failed"])("a calculation stops on %s and never overwrites a cached result", async cause => {
  const file = await workbook({ One: missing });
  worker(cause === "failed" ? "failed" : "busy");
  vi.useFakeTimers();
  const reading = file.read(0);
  await vi.waitFor(() => expect(started).toHaveBeenCalledTimes(1));
  if (cause === "leave") file.controller.abort();
  if (cause === "timeout") await vi.advanceTimersByTimeAsync(5000);
  await reading;
  expect(terminated).toHaveBeenCalledExactlyOnceWith();
  expect(file.values(0)).toEqual([cause === "failed" ? { type: "text", text: "=3+4" } : { type: "empty" }]);
});

test("a quick return to a sheet still waits for its results and reuses them after a sheet reload", async () => {
  const file = await workbook({ One: missing, Two: '<row r="1"><c r="A1"><f>One!A1*2</f></c></row>' });
  const copy = structuredClone(await file.book.getWorksheet(0));
  worker("busy");
  const first = file.read(0);
  await vi.waitFor(() => expect(started).toHaveBeenCalledTimes(1));
  const second = file.read(1);
  const again = file.read(0).then(() => file.values(0)[0]);
  await new Promise(resolve => setTimeout(resolve, 0));
  started.mock.calls[0][0]();
  expect(await again).toEqual({ type: "number", number: 7 });
  await Promise.all([first, second]);
  expect(file.values(1)).toEqual([{ type: "number", number: 14 }]);
  file.book.getWorksheet.mockResolvedValue(copy);
  await file.read(0);
  expect(copy.rows[0].cells[0].value).toEqual({ type: "number", number: 7 });
  expect(started).toHaveBeenCalledTimes(1);
});
