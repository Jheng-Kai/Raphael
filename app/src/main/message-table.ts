import { t } from "./i18n";
import { chartLegendHTML, chartSVG } from "./message-forms";

import type { AnswerForm } from "../shared/answer-forms";

type Chart = Extract<AnswerForm, { kind: "chart" }>;

const KEPT = 200;
export const tableCharts = new Set<string>();

export function rememberChart(table: string, shown: boolean): void {
  tableCharts.delete(table);
  if (!shown) return;
  if (tableCharts.size >= KEPT) tableCharts.delete(tableCharts.keys().next().value!);
  tableCharts.add(table);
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

export const TABLE_CHART_ROWS = 24;
export function tableChart(headers: readonly string[], rows: readonly string[][]): Chart | null {
  if (rows.length < 2 || rows.length > TABLE_CHART_ROWS) return null;
  const cols = headers.map((_, i) => i), numeric = cols.filter(i => numericColumn(rows, i));
  const label = cols.find(i => !numeric.includes(i));
  const col = numeric.find(i => i !== label);
  if (col === undefined) return null;
  const word = (text: string, fallback: string): string => (text.trim() || fallback).slice(0, 160);
  return {
    kind: "chart", type: "bar", title: t("chat.table"), units: "",
    labels: rows.map((row, i) => word(label === undefined ? "" : row[label] ?? "", String(i + 1))),
    series: [{ name: word(headers[col] ?? "", String(col + 1)), values: rows.map(row => cellNumber(row[col] ?? "")!) }],
  };
}

export const tableChartHTML = (chart: Chart, rows: readonly string[]): string => chartLegendHTML(chart) + chartSVG(chart, rows);
