import { getTokens, Model, quoteName } from "@ironcalc/wasm";
import type { CellValue } from "@silurus/ooxml/xlsx";
import type { WorkbookInput, WorkbookResults } from "./file-formulas";

function sheetSums(formula: string, sheets: string[]): string {
  if (!formula.includes("!") || !formula.includes(":")) return formula;
  return formula.replace(/"(?:[^"]|"")*"|\bSUM\(([^()"]+)\)/gi, (sum, args?: string) => {
    if (!args?.includes(":")) return sum;
    const expanded = args.replace(/(^|,)\s*((?:'(?:[^']|'')+'|[^'!\s,:]+)(?::(?:'(?:[^']|'')+'|[^'!\s,:]+))?)!(\$?[a-z]+\$?\d+(?::\$?[a-z]+\$?\d+)?)\s*(?=,|$)/gi,
      (original, separator: string, names: string, range: string) => {
        const pair = names.replace(/^'|'(?=:)|(?<=:)'|'$/g, "").replace(/''/g, "'").split(":");
        if (pair.length !== 2) return original;
        const [first, last] = pair.map(name => sheets.findIndex(s => s.toUpperCase() === name.toUpperCase()));
        if (first < 0 || last < 0) return original;
        const span = sheets.slice(Math.min(first, last), Math.max(first, last) + 1);
        return separator + span.map(sheet => `${quoteName(sheet)}!${range}`).join(",");
      });
    return `SUM(${expanded})`;
  });
}

function unknownFunction(probe: Model, memo: Map<string, boolean>, formula: string): boolean {
  if (!formula.includes("(")) return false;
  const tokens = getTokens(formula.slice(1));
  return tokens.some(({ token }, index) => {
    if (typeof token !== "object" || !("Ident" in token) || tokens[index + 1]?.token !== "LeftParenthesis") return false;
    const name = token.Ident;
    if (!memo.has(name)) {
      probe.setUserInput(0, 1, 1, `=${name}()`);
      const answer = probe.getFormattedCellValue(0, 1, 1);
      memo.set(name, answer === "#NAME?" || answer === "#N/IMPL!");
    }
    return memo.get(name);
  });
}

function setup(model: Model, sheets: string[], names: WorkbookInput["names"]): void {
  const taken = new Set(sheets.map(name => name.toUpperCase()));
  let fresh = "_";
  while (sheets.some((_, index) => taken.has(fresh + index))) fresh += "_";
  sheets.forEach((_, index) => {
    if (index) model.newSheet();
    model.renameSheet(index, fresh + index);
  });
  sheets.forEach((name, index) => model.renameSheet(index, name));
  let row = 0;
  for (const { name, scope, formula } of names) {
    if (!formula || !name || name.startsWith("_xlnm.")) continue;
    try {
      model.newDefinedName(name, scope, formula);
    } catch {
      if (!row) {
        model.newSheet();
        model.renameSheet(sheets.length, fresh + "0");
      }
      row++;
      try {
        model.setUserInput(sheets.length, row, 1, `=${formula}`);
        model.newDefinedName(name, scope, `${fresh}0!$A$${row}`);
      } catch {
        continue;
      }
    }
  }
}

function result(model: Model, sheet: number, row: number, col: number): CellValue | undefined {
  const type = model.getCellType(sheet, row, col);
  if (type === 1) {
    model.updateRangeStyle({ sheet, row, column: col, height: 1, width: 1 }, "num_fmt", "0.00000000000000E+00");
    const value = model.getFormattedCellValue(sheet, row, col);
    const number = Number(value);
    return value && Number.isFinite(number) ? { type: "number", number } : undefined;
  }
  const text = model.getFormattedCellValue(sheet, row, col);
  if (type === 2) return { type: "text", text };
  if (type === 4) return { type: "bool", bool: text === "TRUE" };
  if (type === 16 && /^#(?:DIV\/0!|REF!|NUM!|N\/A|NULL!|VALUE!)$/.test(text)) return { type: "error", error: text };
}

export function calculate({ sheets, names }: WorkbookInput): WorkbookResults {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const model = new Model("Workbook", "en", timezone, "en");
  const probe = new Model("Functions", "en", timezone, "en");
  const functions = new Map<string, boolean>();
  const titles = sheets.map(sheet => sheet.name);
  try {
    model.pauseEvaluation();
    setup(model, titles, names);
    sheets.forEach(({ cells }, sheet) => {
      for (const [row, col, input] of cells) {
        let value = input;
        if (input.startsWith("=")) {
          value = sheetSums(input, titles);
          if (unknownFunction(probe, functions, value)) value = "=#NAME?";
        }
        model.setUserInput(sheet, row, col, value);
      }
    });
    model.evaluate();
    return sheets.map(({ cells }, sheet) => {
      const values: CellValue[] = [];
      for (const [row, col, input] of cells) {
        if (input.startsWith("=")) values.push(result(model, sheet, row, col) ?? { type: "text", text: input });
      }
      return values;
    });
  } finally {
    probe.free();
    model.free();
  }
}
