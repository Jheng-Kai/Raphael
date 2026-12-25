import { t } from "./i18n";
import { chartLegendHTML, chartSVG } from "./message-forms";

import type { AnswerForm } from "../shared/answer-forms";

type Chart = Extract<AnswerForm, { kind: "chart" }>;

const KEPT = 200;
export const tableCharts = new Set<string>();

function rememberChart(table: string, shown: boolean): void {
  tableCharts.delete(table);
  if (!shown) return;
  if (tableCharts.size >= KEPT) tableCharts.delete(tableCharts.keys().next().value!);
  tableCharts.add(table);
}

const TABLE_LINES = ["id", "roomMessage", "sideMessage", "peerKey"];

export function tableKey(block: HTMLElement): string | undefined {
  const line = block.closest<HTMLElement>(".tn");
  if (!line) return;
  const id = TABLE_LINES.find(name => line.dataset[name]);
  if (!id && !line.dataset.key) return;
  const message = block.closest<HTMLElement>("[data-seq], [data-room-part]") ?? line;
  return JSON.stringify([id, id && line.dataset[id], line.dataset.key, line.dataset.peerFrom, line.dataset.version ?? "1",
    message.dataset.seq ?? message.dataset.roomPart, [...message.querySelectorAll(".message-table")].indexOf(block)]);
}

export function showChart(block: HTMLElement, shown: boolean): void {
  block.querySelector('[data-rich-act="table-chart"]')!.setAttribute("aria-pressed", String(shown));
  block.querySelector<HTMLElement>(".rich-scroll")!.hidden = shown;
  block.querySelector<HTMLElement>(".table-chart")!.hidden = !shown;
}

export function setTableChart(block: HTMLElement, shown: boolean): void {
  const key = tableKey(block);
  if (key) rememberChart(key, shown);
  showChart(block, shown);
}

export function revealTableCell(mark: HTMLElement, restore: Map<HTMLElement, () => void>): void {
  for (let node = mark.parentElement; node; node = node.parentElement) {
    const part = node;
    if (part.matches("tr[hidden], tbody[hidden], thead[hidden]")) {
      restore.set(part, () => { part.hidden = true; });
      part.hidden = false;
    }
    if (!part.matches(".message-table")) continue;
    const chart = part.querySelector<HTMLElement>(":scope > .table-chart");
    if (!chart) continue;
    const key = tableKey(part);
    if (!chart.hidden || key && tableCharts.has(key)) restore.set(part, () => showChart(part, true));
    if (!chart.hidden) showChart(part, false);
  }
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
