import { chartIndex } from "./chart-reading";
import { getLocale, t } from "./i18n";

import { formatCount, longDate } from "./stats";
import type { StatsSummary } from "./types";
import { esc } from "./ui";

export type CellState = "future" | "nodata" | 0 | 1 | 2 | 3 | 4;

export interface Cell {
  date: string;
  words: number;
  dictations: number;
  state: CellState;
}

const parse = (date: string): Date => new Date(`${date}T12:00:00Z`);
const iso = (d: Date): string => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number): Date => new Date(d.getTime() + n * 86_400_000);

export function level(words: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (words <= 0 || max <= 0) return 0;
  const share = words / max;
  if (share > 0.75) return 4;
  if (share > 0.5) return 3;
  if (share > 0.25) return 2;
  return 1;
}

export interface Grid {
  weeks: Cell[][];
  older: boolean;
}

export function buildGrid(byDay: StatsSummary["by_day"], count: number, back = 0): Grid {
  if (byDay.length === 0 || count <= 0) return { weeks: [], older: false };
  const known = new Map(byDay.map((d) => [d.date, d]));
  const today = parse(byDay[byDay.length - 1].date);
  const firstKnown = parse(byDay[0].date);
  const firstUsed = byDay.find((d) => d.dictations > 0)?.date;
  const thisSunday = addDays(today, -today.getUTCDay());
  const lastSunday = addDays(thisSunday, -7 * back);
  const firstSunday = addDays(lastSunday, -7 * (count - 1));

  const weeks: Cell[][] = [];
  for (let w = 0; w < count; w++) {
    const column: Cell[] = [];
    for (let d = 0; d < 7; d++) {
      const day = addDays(firstSunday, 7 * w + d);
      const date = iso(day);
      const entry = known.get(date);
      let state: CellState;
      if (day > today) state = "future";
      else if (!entry || !firstUsed || date < firstUsed) state = "nodata";
      else state = 0;
      column.push({ date, words: entry?.words ?? 0, dictations: entry?.dictations ?? 0, state });
    }
    weeks.push(column);
  }
  const max = Math.max(0, ...weeks.flat().filter((c) => c.state === 0).map((c) => c.words));
  for (const cell of weeks.flat()) if (cell.state === 0) cell.state = level(cell.words, max);
  return { weeks, older: firstSunday > firstKnown };
}

export function monthLabels(weeks: Cell[][]): { column: number; text: string }[] {
  const labels: { column: number; text: string }[] = [];
  let last = -1;
  weeks.forEach((column, k) => {
    const month = Number(column[0].date.slice(5, 7));
    if (month !== last) {
      if (k > 0 || Number(column[0].date.slice(8, 10)) <= 7) labels.push({ column: k, text: new Intl.DateTimeFormat(getLocale(), { month: "short", timeZone: "UTC" }).format(parse(column[0].date)) });
      last = month;
    }
  });
  return labels;
}

const DAY_NAMES = () => [t("heatmap.002"), t("heatmap.003"), t("heatmap.004"), t("heatmap.005"), t("heatmap.006"), t("heatmap.007"), t("heatmap.008")];
export const CELL = 18;
export const GAP = 4;
const PITCH = CELL + GAP;
const LEFT = 20;
const BOTTOM = 18;

export const weeksThatFit = (width: number): number => Math.max(6, Math.min(53, Math.floor((width - LEFT + GAP) / PITCH)));

export function heatmapSVG(grid: Grid): string {
  const weeks = grid.weeks;
  const width = LEFT + weeks.length * PITCH - GAP;
  const height = 7 * PITCH - GAP + BOTTOM;
  const days = weeks.flat().filter((c) => c.state !== "future" && c.state !== "nodata");
  const words = days.reduce((sum, c) => sum + c.words, 0);
  const active = days.filter((c) => c.dictations > 0).length;
  const label =
    weeks.length > 0
      ? t("heatmap.009", { p0: longDate(weeks[0][0].date), p1: longDate(weeks[weeks.length - 1][6].date), p2: active, p3: formatCount(words) })
      : t("heatmap.010");
  const cells = weeks
    .map((column, w) =>
      column
        .map((c, d) => {
          const x = LEFT + w * PITCH;
          const y = d * PITCH;
          const cls = typeof c.state === "number" ? `h${c.state}` : c.state;
          const tip =
            c.state === "future" ? "" : c.state === "nodata" ? t("heatmap.011", { p0: longDate(c.date) }) : t(c.words === 1 ? "heatmap.012One" : "heatmap.012", { p0: longDate(c.date), p1: formatCount(c.words) });
          return `<rect class="${cls}" x="${x}" y="${y}" width="${CELL}" height="${CELL}" rx="3" data-date="${c.date}"${tip ? ` data-tip="${esc(tip)}"` : ""}></rect>`;
        })
        .join(""),
    )
    .join("");
  const rows = DAY_NAMES().map((name, d) =>
    d % 2 === 1 ? `<text class="ax" x="0" y="${d * PITCH + CELL - 2}">${name}</text>` : "",
  ).join("");
  const months = monthLabels(weeks)
    .map((m) => m.column >= weeks.length - 2
      ? `<text class="ax" x="${width}" y="${7 * PITCH - GAP + 14}" text-anchor="end">${esc(m.text)}</text>`
      : `<text class="ax" x="${LEFT + m.column * PITCH}" y="${7 * PITCH - GAP + 14}">${esc(m.text)}</text>`)
    .join("");
  return (
    `<svg class="heat" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"${days.length ? ' tabindex="0"' : ""} role="group" aria-label="${esc(label)}">` +
    `<defs><pattern id="hatch" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">` +
    `<rect width="4" height="4" class="hatch-bg"/><line x1="0" y1="0" x2="0" y2="4" class="hatch-line"/></pattern></defs>` +
    rows +
    cells +
    months +
    `</svg>`
  );
}

export function heatReading(chart: Element, date: string | undefined, key: string): SVGRectElement | null {
  const days = [...chart.querySelectorAll<SVGRectElement>("rect[data-tip]")];
  const first = days.findIndex(day => !day.classList.contains("nodata"));
  if (first < 0) return null;
  let last = days.length - 1;
  while (days[last].classList.contains("nodata")) last--;
  const at = days.findIndex(day => day.dataset.date === date);
  const index = chartIndex(key, (at < first || at > last ? last : at) - first, last - first + 1, 7);
  return index === null ? null : days[first + index];
}
