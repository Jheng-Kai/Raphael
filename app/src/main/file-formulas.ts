import type { Cell, CellValue, XlsxWorkbook } from "@silurus/ooxml/xlsx";

const CELL_LIMIT = 200_000;
const TIME_LIMIT = 4_000;

export interface WorkbookInput {
  sheets: { name: string; cells: [row: number, col: number, input: string][] }[];
  names: { name: string; scope?: number; formula: string }[];
}

export type WorkbookResults = CellValue[][];

function missing(cell: Cell): boolean {
  return !!cell.formula && cell.value.type === "empty";
}

function input(cell: Cell): string | undefined {
  if (missing(cell)) return `=${cell.formula}`;
  const { value } = cell;
  switch (value.type) {
    case "number": return String(value.number);
    case "text": return "'" + value.text;
    case "bool": return value.bool ? "TRUE" : "FALSE";
    case "error": return value.error;
    case "shared": throw new Error("Unresolved cell text");
  }
}

async function definedNames(data: ArrayBuffer): Promise<WorkbookInput["names"]> {
  const { unzipSync, strFromU8 } = await import("fflate");
  const workbook = "xl/workbook.xml";
  const bytes = unzipSync(new Uint8Array(data), {
    filter: part => part.name === workbook && part.originalSize <= 4 * 1024 * 1024,
  })[workbook];
  if (!bytes) return [];
  const xml = strFromU8(bytes);
  if (!xml.includes("definedName") || xml.includes("<!DOCTYPE")) return [];
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  return Array.from(doc.getElementsByTagNameNS(doc.documentElement.namespaceURI, "definedName"), tag => ({
    name: tag.getAttribute("name") ?? "",
    scope: tag.hasAttribute("localSheetId") ? Number(tag.getAttribute("localSheetId")) : undefined,
    formula: (tag.textContent ?? "").trim().replace(/^=/, ""),
  }));
}

type Book = Pick<XlsxWorkbook, "getWorksheet" | "sheetNames">;

async function collect(book: Book, data: ArrayBuffer, signal: AbortSignal): Promise<WorkbookInput | null> {
  const sheets: WorkbookInput["sheets"] = [];
  let count = 0;
  for (const name of book.sheetNames) {
    const sheet = await book.getWorksheet(sheets.length);
    if (signal.aborted) return null;
    const cells: WorkbookInput["sheets"][number]["cells"] = [];
    for (const row of sheet.rows) {
      count += row.cells.length;
      if (count > CELL_LIMIT) return null;
      for (const cell of row.cells) {
        const text = input(cell);
        if (text !== undefined) cells.push([cell.row, cell.col, text]);
      }
    }
    sheets.push({ name, cells });
  }
  return { sheets, names: await definedNames(data) };
}

function results(book: Book, data: ArrayBuffer, signal: AbortSignal): Promise<WorkbookResults | null> {
  const lifetime = new AbortController();
  let worker: Worker | undefined;
  return new Promise<WorkbookResults | null>(resolve => {
    const cancel = () => resolve(null);
    const timer = setTimeout(cancel, TIME_LIMIT);
    signal.addEventListener("abort", cancel, { once: true });
    lifetime.signal.addEventListener("abort", () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      worker?.terminate();
    }, { once: true });
    collect(book, data, lifetime.signal).then(request => {
      if (!request || lifetime.signal.aborted) return cancel();
      worker = new Worker(new URL("./workbook-worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (event: MessageEvent<WorkbookResults>) => resolve(event.data);
      worker.onerror = event => { event.preventDefault(); resolve([]); };
      worker.postMessage(request);
    }).catch(() => resolve([]));
  }).finally(() => lifetime.abort());
}

export function workbookValues(book: Book, data: ArrayBuffer, signal: AbortSignal): (index: number) => Promise<void> {
  let job: Promise<WorkbookResults | null> | undefined;
  return async index => {
    const sheet = await book.getWorksheet(index);
    if (signal.aborted || !sheet.rows.some(row => row.cells.some(missing))) return;
    const values = await (job ??= results(book, data, signal));
    if (signal.aborted || !values) return;
    const current = await book.getWorksheet(index);
    if (signal.aborted) return;
    let next = 0;
    for (const row of current.rows) {
      for (const cell of row.cells) {
        if (missing(cell)) cell.value = values[index]?.[next++] ?? { type: "text", text: `=${cell.formula}` };
      }
    }
  };
}
