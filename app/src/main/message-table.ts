import { getLocale, t } from "./i18n";
import { chartLegendHTML, chartSVG } from "./message-forms";

import type { AnswerForm } from "../shared/answer-forms";

type Chart = Extract<AnswerForm, { kind: "chart" }>;
export type TableSort = { col: number; dir: "ascending" | "descending" };

const KEPT = 200;
export const tableSorts = new Map<string, TableSort>();
export const tableCharts = new Set<string>();

let version = 0;
export const tableStamp = (): number => version;
function keep<K>(store: Map<K, unknown> | Set<K>, key: K): void {
  version++;
  store.delete(key);
  if (store.size >= KEPT) store.delete(store.keys().next().value as K);
}
export function rememberSort(source: string, sort: TableSort | undefined): void {
  keep(tableSorts, source);
  if (sort) tableSorts.set(source, sort);
}
export function rememberChart(source: string, shown: boolean): void {
  keep(tableCharts, source);
  if (shown) tableCharts.add(source);
}

export function cellNumber(text: string): number | undefined {
  const s = text.replace(/[\s  ]/g, "").replace(/^−/, "-");
  const grouped = /^[-+]?\d{1,3}(?:,\d{3})+(?:\.\d+)?%?$/.test(s);
  if (!grouped && !/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?%?$/i.test(s)) return undefined;
  const value = Number(s.replace(/,/g, "").replace(/%$/, ""));
  return Number.isFinite(value) ? value : undefined;
}

export const numericColumn = (rows: readonly string[][], col: number): boolean =>
  rows.length > 0 && rows.every(row => cellNumber(row[col] ?? "") !== undefined);

export function sortedOrder(rows: readonly string[][], sort: TableSort): number[] {
  const numeric = numericColumn(rows, sort.col), words = new Intl.Collator(getLocale(), { numeric: true, sensitivity: "base" });
  const sign = sort.dir === "ascending" ? 1 : -1;
  return rows.map((_, i) => i).sort((a, b) => {
    const x = rows[a]![sort.col] ?? "", y = rows[b]![sort.col] ?? "";
    return sign * (numeric ? cellNumber(x)! - cellNumber(y)! : words.compare(x, y)) || a - b;
  });
}

export function nextSort(current: TableSort | undefined, col: number): TableSort | undefined {
  if (current?.col !== col) return { col, dir: "ascending" };
  return current.dir === "ascending" ? { col, dir: "descending" } : undefined;
}

export const TABLE_CHART_ROWS = 24;
export function tableChart(headers: readonly string[], rows: readonly string[][], prefer?: number): Chart | null {
  if (rows.length < 2 || rows.length > TABLE_CHART_ROWS) return null;
  const cols = headers.map((_, i) => i), numeric = cols.filter(i => numericColumn(rows, i));
  const label = cols.find(i => !numeric.includes(i));
  const values = numeric.filter(i => i !== label);
  const col = prefer !== undefined && values.includes(prefer) ? prefer : values[0];
  if (col === undefined) return null;
  const word = (text: string, fallback: string): string => (text.trim() || fallback).slice(0, 160);
  return {
    kind: "chart", type: "bar", title: t("chat.table"), units: "",
    labels: rows.map((row, i) => word(label === undefined ? "" : row[label] ?? "", String(i + 1))),
    series: [{ name: word(headers[col] ?? "", String(col + 1)), values: rows.map(row => cellNumber(row[col] ?? "")!) }],
  };
}

export const tableChartHTML = (chart: Chart): string => chartLegendHTML(chart) + chartSVG(chart);
