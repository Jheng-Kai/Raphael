import { t } from "./i18n";
import type { ReportChart, ReportSeries, ReportStats, ReportStatus, ReportTile } from "./types";
import { claimTip, esc, releaseTip } from "./ui";

export interface ChartPeople { colorOf(id: number): string }
type StatusWord = (status: ReportStatus, label?: string) => string;

export const SLOTS = 8;
const VIEW_W = 1000, VIEW_H = 300;
const INSET = 0.02;
const X_LABELS = { half: 5, full: 9 } as const;
const PIE_PARTS = 7;

const lang = (): string | undefined => document.documentElement.lang || undefined;

export function figure(value: number, compact = false): string {
  const options: Intl.NumberFormatOptions = compact && Math.abs(value) >= 10_000
    ? { notation: "compact", maximumFractionDigits: 1 } : { maximumFractionDigits: Math.abs(value) < 10 ? 2 : 1 };
  return new Intl.NumberFormat(lang(), options).format(value);
}

export function ticks(low: number, high: number, most = 5): number[] {
  if (!(high > low)) high = low + (Math.abs(low) || 1);
  const power = 10 ** Math.floor(Math.log10((high - low) / most));
  const steps = [1, 2, 2.5, 5, 10, 20].map(factor => factor * power);
  const count = (size: number): number => Math.ceil(high / size - 1e-9) - Math.floor(low / size + 1e-9);
  const step = steps.find(size => count(size) <= most) ?? steps[steps.length - 1]!;
  const first = Math.floor(low / step + 1e-9), last = Math.ceil(high / step - 1e-9);
  return Array.from({ length: last - first + 1 }, (_, index) => Number(((first + index) * step).toPrecision(12)));
}

const slotOf = (index: number): number => (index % SLOTS) + 1;
type Painter = (series: ReportSeries, index: number, style?: string) => string;
function painter(chart: ReportChart, people: ChartPeople): Painter {
  const members = chart.series.every(series => series.member_id !== undefined);
  return (series, index, style = "") => {
    const own = members && series.member_id !== undefined ? `--c:${esc(people.colorOf(series.member_id))};` : "";
    return ` data-s="${slotOf(index)}"` + (own || style ? ` style="${own}${style}"` : "");
  };
}
const nameOf = (chart: ReportChart, series: ReportSeries): string => series.name ?? chart.title ?? "";
const withUnit = (value: number, unit?: string): string => `${figure(value)}${unit ? ` ${unit}` : ""}`;

export function chartLabel(chart: ReportChart): string {
  const several = chart.series.length > 1;
  const said = chart.labels.map((label, index) => `${label} ${chart.series.flatMap(series => {
    const value = series.values[index];
    return value === null || value === undefined ? [] : [`${several ? `${nameOf(chart, series)} ` : ""}${withUnit(value, chart.unit)}`];
  }).join(", ")}`).join("; ");
  const text = chart.title ? `${chart.title}: ${said}` : said;
  return text.length > 600 ? `${text.slice(0, 599)}…` : text;
}

export function shownLabels(count: number, room: number): Set<number> {
  if (count <= room) return new Set(Array.from({ length: count }, (_, index) => index));
  const every = Math.ceil((count - 1) / (room - 1));
  const shown = new Set<number>();
  for (let index = 0; index < count; index += every) shown.add(index);
  const before = Math.max(...shown);
  if (before !== count - 1) { if (count - 1 - before < every / 2) shown.delete(before); shown.add(count - 1); }
  return shown;
}

export function direction(delta: string): "up" | "down" | "flat" {
  const first = delta.trim()[0] ?? "";
  return "+▲↑".includes(first) ? "up" : "-−▼↓".includes(first) ? "down" : "flat";
}


function sparkHTML(trend: number[]): string {
  const low = Math.min(...trend), high = Math.max(...trend), span = high - low || 1;
  const y = (value: number): number => 2 + (1 - (value - low) / span) * 20;
  const x = (index: number): number => (index / (trend.length - 1)) * 100;
  const d = trend.map((value, index) => `${index ? "L" : "M"}${round(x(index))} ${round(y(value))}`).join(" ");
  const last = trend[trend.length - 1]!;
  return `<span class="rs-spark" aria-hidden="true"><svg viewBox="0 0 100 24" preserveAspectRatio="none"><path class="rs-spark-a" d="${d} L100 24 L0 24 Z"/>` +
    `<path class="rs-spark-l" d="${d}"/></svg><span class="rs-spark-dot" style="top:${round((y(last) / 24) * 100)}%"></span></span>`;
}

function tileHTML(tile: ReportTile, status: StatusWord): string {
  const way = tile.delta ? direction(tile.delta) : "flat";
  const delta = tile.delta ? `<span class="rs-delta" data-dir="${way}">${esc(tile.delta)}</span>` : "";
  return `<div class="rs-tile"><span class="rs-name"><span>${esc(tile.name)}</span>${tile.status ? status(tile.status, tile.label) : ""}</span>` +
    `<span class="rs-value"><b>${esc(tile.value)}</b>${tile.unit ? `<small>${esc(tile.unit)}</small>` : ""}</span>` +
    (delta || tile.note ? `<span class="rs-sub">${delta}${tile.note ? `<span class="rs-note">${esc(tile.note)}</span>` : ""}</span>` : "") +
    (tile.trend && tile.trend.length > 1 ? sparkHTML(tile.trend) : "") + `</div>`;
}

export function statsHTML(section: ReportStats, status: StatusWord, half = false): string {
  const count = section.tiles.length, columns = Math.min(half ? 2 : 4, count <= 4 ? count : Math.ceil(count / 2));
  return `<div class="rs-tiles" data-cols="${columns}" style="--rs-cols:${columns}">${section.tiles.map(tile => tileHTML(tile, status)).join("")}</div>`;
}

const round = (value: number): number => Math.round(value * 10) / 10;
const pct = (value: number): string => `${round(value * 100)}%`;

interface Scale { low: number; high: number; steps: number[]; at(value: number): number }
function scale(values: number[], fromZero: boolean, headroom = false): Scale {
  let low = Math.min(...values), high = Math.max(...values);
  if (fromZero) { low = Math.min(0, low); high = Math.max(0, high); }
  if (headroom && high > low) high += (high - low) * 0.12;
  const steps = ticks(low, high);
  const first = steps[0]!, last = steps[steps.length - 1]!;
  return { low: first, high: last, steps, at: value => (value - first) / (last - first || 1) };
}

const lineX = (index: number, count: number): number => (count === 1 ? 0.5 : INSET + (index / (count - 1)) * (1 - 2 * INSET));

function axisHTML(axis: Scale): { y: string; grid: string; width: string } {
  const short = axis.steps.map(step => figure(step, true));
  const labels = new Set(short).size === short.length ? short : axis.steps.map(step => figure(step));
  const grid = axis.steps.map(step => `<span class="rc-grid${step === 0 ? " is-zero" : ""}" style="bottom:${pct(axis.at(step))}"></span>`).join("");
  const y = axis.steps.map((step, index) => `<span class="rc-tick" style="bottom:${pct(axis.at(step))}">${esc(labels[index]!)}</span>`).join("");
  const width = Math.max(...labels.map(label => [...label].reduce((sum, char) => sum + (/[⺀-￿]/.test(char) ? 2 : 1), 0)));
  return { y, grid, width: `${width + 0.5}ch` };
}

function xLabelsHTML(chart: ReportChart, at: (index: number) => number, room: number, edges: boolean): string {
  const shown = shownLabels(chart.labels.length, room);
  return chart.labels.map((label, index) => {
    if (!shown.has(index)) return "";
    const edge = !edges ? "" : chart.labels.length > 1 && index === 0 ? " is-first" : chart.labels.length > 1 && index === chart.labels.length - 1 ? " is-last" : "";
    return `<span class="rc-xl${edge}" style="left:${pct(at(index))}">${esc(label)}</span>`;
  }).join("");
}

function legendHTML(chart: ReportChart, people: ChartPeople): string {
  if (chart.series.length < 2) return "";
  const paint = painter(chart, people);
  return `<span class="rc-legend">${chart.series.map((series, index) =>
    `<span class="rc-li"><span class="rc-key"${paint(series, index)}></span>${esc(nameOf(chart, series))}</span>`).join("")}</span>`;
}

function linesHTML(chart: ReportChart, people: ChartPeople): { plot: string; axis: Scale } {
  const count = chart.labels.length;
  const values = chart.series.flatMap(series => series.values.filter((value): value is number => value !== null));
  const axis = scale(values, chart.type === "area", chart.series.length === 1);
  const y = (value: number): number => (1 - axis.at(value)) * VIEW_H;
  const base = y(Math.max(axis.low, Math.min(0, axis.high)));
  const paths: string[] = [], marks: string[] = [], paint = painter(chart, people);
  chart.series.forEach((series, index) => {
    const runs: [number, number][][] = [[]];
    series.values.forEach((value, at) => {
      if (value === null) { if (runs[runs.length - 1]!.length) runs.push([]); return; }
      runs[runs.length - 1]!.push([round(lineX(at, count) * VIEW_W), round(y(value))]);
    });
    const kept = runs.filter(run => run.length);
    const colour = paint(series, index);
    if (chart.type === "area") {
      paths.push(...kept.filter(run => run.length > 1).map(run =>
        `<path class="rc-area"${colour} d="M${run[0]![0]} ${round(base)} ${run.map(([x, value]) => `L${x} ${value}`).join(" ")} L${run[run.length - 1]![0]} ${round(base)} Z"/>`));
    }
    paths.push(...kept.map(run => `<path class="rc-line"${colour} d="${run.map(([x, value], at) => `${at ? "L" : "M"}${x} ${value}`).join(" ")}"/>`));
    const last = series.values.reduce<number | null>((found, value, at) => (value === null ? found : at), null);
    if (last === null) return;
    const left = pct(lineX(last, count)), top = pct(y(series.values[last]!) / VIEW_H);
    marks.push(`<span class="rc-dot"${colour}><span style="left:${left};top:${top}"></span></span>`);
    if (chart.series.length === 1) marks.push(`<span class="rc-end" style="left:${left};top:${top}">${esc(figure(series.values[last]!))}</span>`);
  });
  return { axis, plot: `<svg class="rc-svg" viewBox="0 0 ${VIEW_W} ${VIEW_H}" preserveAspectRatio="none" aria-hidden="true">${paths.join("")}</svg>${marks.join("")}` };
}

function columnsHTML(chart: ReportChart, people: ChartPeople): { plot: string; axis: Scale; labelled: boolean } {
  const stacked = chart.type === "stacked", count = chart.labels.length;
  const numbers = (series: ReportSeries): number[] => series.values.map(value => value ?? 0);
  const totals = chart.labels.map((_, index) => chart.series.reduce((sum, series) => sum + (series.values[index] ?? 0), 0));
  const labelled = chart.series.length === 1 && totals.every(total => total >= 0);
  const axis = scale(stacked ? totals : chart.series.flatMap(numbers), true, stacked || labelled);
  const zero = axis.at(0), size = (value: number): number => Math.abs(value) / (axis.high - axis.low || 1), paint = painter(chart, people);
  const bands = chart.labels.map((_, index) => {
    let slots: string;
    if (stacked) {
      let below = 0;
      const parts = chart.series.map((series, at) => ({ series, at, value: series.values[index] ?? 0 })).filter(part => part.value > 0);
      slots = `<span class="rc-slot">${parts.map((part, step) => {
        const bottom = zero + size(below);
        below += part.value;
        return `<span class="rc-bar${step === parts.length - 1 ? " is-top" : ""}"${paint(part.series, part.at, `bottom:${pct(bottom)};height:${pct(size(part.value))}`)}></span>`;
      }).join("")}</span>`;
    } else {
      slots = chart.series.map((series, at) => {
        const value = series.values[index] ?? 0;
        const bottom = value >= 0 ? zero : zero - size(value);
        return `<span class="rc-slot">${value ? `<span class="rc-bar ${value >= 0 ? "is-top" : "is-low"}"${paint(series, at, `bottom:${pct(bottom)};height:${pct(size(value))}`)}></span>` : ""}</span>`;
      }).join("");
    }
    const cap = (stacked || labelled) && totals[index]! >= 0
      ? `<span class="rc-cap" style="bottom:${pct(zero + size(totals[index]!))}">${esc(figure(totals[index]!))}</span>` : "";
    return `<span class="rc-band" data-i="${index}" style="left:${pct(index / count)};width:${pct(1 / count)}"><span class="rc-grp">${slots}</span>${cap}</span>`;
  }).join("");
  return { axis, labelled, plot: `<span class="rc-base" style="bottom:${pct(zero)}"></span>${bands}` };
}

function rowsHTML(chart: ReportChart, people: ChartPeople): string {
  const totals = chart.labels.map((_, index) => chart.series.reduce((sum, series) => sum + (series.values[index] ?? 0), 0));
  const most = Math.max(...totals) || 1, paint = painter(chart, people);
  return `<div class="rc-rows">${chart.labels.map((label, index) => {
    const parts = chart.series.map((series, at) => ({ series, at, value: series.values[index] ?? 0 })).filter(part => part.value > 0);
    return `<div class="rc-row" data-i="${index}"><span class="rc-name">${esc(label)}</span><span class="rc-track">` +
      parts.map((part, step) => `<span class="rc-hb${step === parts.length - 1 ? " is-top" : ""}"${paint(part.series, part.at, `width:${pct(part.value / most)}`)}></span>`).join("") +
      `</span><span class="rc-val">${esc(figure(totals[index]!))}</span></div>`;
  }).join("")}</div>`;
}

export function pieParts(chart: ReportChart): { label: string; value: number; slot: number; at: number[] }[] {
  const values = chart.series[0]!.values.map(value => value ?? 0);
  const parts = chart.labels.map((label, index) => ({ label, value: values[index]!, slot: slotOf(index), at: [index] }));
  if (parts.length <= PIE_PARTS + 1) return parts;
  const rest = parts.slice(PIE_PARTS);
  return [...parts.slice(0, PIE_PARTS), { label: t("page.chart.other"), value: rest.reduce((sum, part) => sum + part.value, 0), slot: SLOTS, at: rest.flatMap(part => part.at) }];
}

function pieHTML(chart: ReportChart): string {
  const parts = pieParts(chart), whole = parts.reduce((sum, part) => sum + part.value, 0);
  const inner = chart.type === "donut" ? 31 : 0, outer = 48;
  const point = (radius: number, turn: number): string => `${round(50 + radius * Math.sin(turn * 2 * Math.PI))} ${round(50 - radius * Math.cos(turn * 2 * Math.PI))}`;
  let from = 0;
  const slices = parts.map((part, index) => {
    if (!part.value) return "";
    const share = part.value / whole, to = from + share;
    const arc = (radius: number, a: number, b: number, sweep: 0 | 1): string => {
      const end = point(radius, sweep ? b : a);
      if (b - a > 0.9999) return `A${radius} ${radius} 0 0 ${sweep} ${point(radius, (a + b) / 2)} A${radius} ${radius} 0 0 ${sweep} ${end}`;
      return `A${radius} ${radius} 0 ${b - a > 0.5 ? 1 : 0} ${sweep} ${end}`;
    };
    const d = inner
      ? `M${point(outer, from)} ${arc(outer, from, to, 1)} L${point(inner, to)} ${arc(inner, from, to, 0)} Z`
      : share > 0.9999 ? `M${point(outer, 0)} ${arc(outer, 0, 1, 1)} Z` : `M50 50 L${point(outer, from)} ${arc(outer, from, to, 1)} Z`;
    from = to;
    return `<path class="rc-part" data-i="${index}" data-s="${part.slot}" d="${d}"/>`;
  }).join("");
  const middle = inner ? `<span class="rc-mid"><b>${esc(figure(whole))}</b><small>${esc(chart.unit || t("page.chart.total"))}</small></span>` : "";
  const legend = parts.map((part, index) => `<li data-i="${index}"><span class="rc-key" data-s="${part.slot}"></span><span class="rc-pn">${esc(part.label)}</span>` +
    `<span class="rc-pv">${esc(figure(part.value))}</span><span class="rc-ps">${esc(new Intl.NumberFormat(lang(), { style: "percent", maximumFractionDigits: 0 }).format(part.value / whole))}</span></li>`).join("");
  return `<div class="rc-pie"><span class="rc-disc"><svg viewBox="0 0 100 100" aria-hidden="true">${slices}</svg>${middle}</span><ul class="rc-parts">${legend}</ul></div>`;
}

export function chartHTML(chart: ReportChart, index: number, people: ChartPeople, file = false, half = chart.span === "half"): string {
  const room = half ? X_LABELS.half : X_LABELS.full;
  const focus = ` role="img" aria-label="${esc(chartLabel(chart))}"` + (file ? "" : ' tabindex="0"');
  const unit = chart.unit && chart.type !== "pie" && chart.type !== "donut" ? `<span class="rc-unit">${esc(chart.unit)}</span>` : "";
  const legend = chart.type === "pie" || chart.type === "donut" ? "" : legendHTML(chart, people);
  const head = unit || legend ? `<div class="rc-head">${unit}${legend}</div>` : "";
  const note = chart.note ? `<p class="rc-note">${esc(chart.note)}</p>` : "";
  let body: string;
  if (chart.type === "pie" || chart.type === "donut") body = `<div class="rc-plot rc-whole"${focus}>${pieHTML(chart)}</div>`;
  else if (chart.type === "hbar") body = `<div class="rc-plot rc-across"${focus}>${rowsHTML(chart, people)}</div>`;
  else {
    const lines = chart.type === "line" || chart.type === "area";
    const drawn = lines ? { ...linesHTML(chart, people), labelled: false } : columnsHTML(chart, people);
    const axis = drawn.labelled ? null : axisHTML(drawn.axis);
    const at = lines ? (spot: number) => lineX(spot, chart.labels.length) : (spot: number) => (spot + 0.5) / chart.labels.length;
    body = `<div class="rc-frame${axis ? "" : " is-bare"}" style="--rc-y:${axis?.width ?? "0px"}">` +
      (axis ? `<span class="rc-y" aria-hidden="true">${axis.y}</span>` : "") +
      `<div class="rc-plot rc-${lines ? "lines" : "columns"}"${focus}>${axis?.grid ?? ""}${drawn.plot}</div>` +
      `<span class="rc-x" aria-hidden="true">${xLabelsHTML(chart, at, room, lines)}</span></div>`;
  }
  return `<div class="rc" data-type="${chart.type}" data-report-chart="${index}">${head}${body}${note}</div>`;
}

function tipHTML(chart: ReportChart, index: number, people: ChartPeople): string {
  if (chart.type === "pie" || chart.type === "donut") {
    const part = pieParts(chart)[index];
    if (!part) return "";
    const whole = pieParts(chart).reduce((sum, item) => sum + item.value, 0);
    return `<b class="rc-tt">${esc(part.label)}</b><span class="rc-tr"><span class="rc-key" data-s="${part.slot}"></span><span>${esc(withUnit(part.value, chart.unit))}</span>` +
      `<span class="rc-tv">${esc(new Intl.NumberFormat(lang(), { style: "percent", maximumFractionDigits: 1 }).format(part.value / (whole || 1)))}</span></span>`;
  }
  const rows = chart.series.map((series, at) => {
    const value = series.values[index];
    return `<span class="rc-tr"><span class="rc-key"${painter(chart, people)(series, at)}></span><span>${esc(nameOf(chart, series))}</span>` +
      `<span class="rc-tv">${value === null || value === undefined ? "–" : esc(withUnit(value, chart.unit))}</span></span>`;
  }).join("");
  const adds = chart.type === "stacked" || (chart.type === "hbar" && chart.series.length > 1);
  const total = adds ? `<span class="rc-tr is-total"><span></span><span>${esc(t("page.chart.total"))}</span><span class="rc-tv">${esc(withUnit(chart.series.reduce((sum, series) => sum + (series.values[index] ?? 0), 0), chart.unit))}</span></span>` : "";
  return `<b class="rc-tt">${esc(chart.labels[index] ?? "")}</b>${rows}${total}`;
}

export function mountChartHover(root: HTMLElement, chartOf: (index: number) => ReportChart | null, people: () => ChartPeople): void {
  let tip: HTMLElement | null = null;
  const hide = (figureEl?: Element | null): void => {
    releaseTip(hide);
    moved = null;
    tip?.remove();
    tip = null;
    (figureEl ?? root).querySelectorAll(".is-on").forEach(item => item.classList.remove("is-on"));
    (figureEl ?? root).querySelectorAll(".rc-cross, .rc-hover").forEach(item => item.remove());
  };

  function show(box: HTMLElement, chart: ReportChart, index: number, near: { x: number; y: number } | null): void {
    const plot = box.querySelector<HTMLElement>(".rc-plot")!;
    shownAt = null;
    hide(box);
    if (!claimTip(hide)) return;
    if (chart.type === "line" || chart.type === "area") {
      const left = pct(lineX(index, chart.labels.length));
      plot.insertAdjacentHTML("beforeend", `<span class="rc-cross" style="left:${left}"></span>`);
      const values = chart.series.flatMap(series => series.values.filter((value): value is number => value !== null));
      const axis = scale(values, chart.type === "area", chart.series.length === 1);
      chart.series.forEach((series, at) => {
        const value = series.values[index];
        if (value === null || value === undefined) return;
        plot.insertAdjacentHTML("beforeend", `<span class="rc-dot rc-hover"${painter(chart, people())(series, at)}><span style="left:${left};top:${pct(1 - axis.at(value))}"></span></span>`);
      });
    } else {
      plot.querySelector(`[data-i="${index}"]`)?.classList.add("is-on");
      if (chart.type === "pie" || chart.type === "donut") plot.querySelector(`.rc-parts [data-i="${index}"]`)?.classList.add("is-on");
    }
    tip = document.createElement("div");
    tip.className = "rc-tip";
    tip.setAttribute("aria-hidden", "true");
    tip.innerHTML = tipHTML(chart, index, people());
    box.append(tip);
    const frame = box.getBoundingClientRect(), area = plot.getBoundingClientRect();
    const anchorX = near ? near.x - frame.left : area.left - frame.left + (chart.type === "line" || chart.type === "area" ? lineX(index, chart.labels.length) : (index + 0.5) / chart.labels.length) * area.width;
    const anchorY = near ? near.y - frame.top : area.top - frame.top;
    const width = tip.offsetWidth, height = tip.offsetHeight;
    const left = Math.max(0, Math.min(frame.width - width, anchorX + 14));
    const top = anchorY - height - 10 >= 0 ? anchorY - height - 10 : anchorY + 16;
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }

  function indexAt(box: HTMLElement, chart: ReportChart, target: Element, clientX: number): number | null {
    if (chart.type === "pie" || chart.type === "donut" || chart.type === "hbar") {
      const hit = target.closest<HTMLElement>("[data-i]");
      return hit ? Number(hit.dataset.i) : null;
    }
    const area = box.querySelector<HTMLElement>(".rc-plot")!.getBoundingClientRect();
    const share = (clientX - area.left) / (area.width || 1), count = chart.labels.length;
    if (chart.type === "line" || chart.type === "area") {
      return count === 1 ? 0 : Math.max(0, Math.min(count - 1, Math.round(((share - INSET) / (1 - 2 * INSET)) * (count - 1))));
    }
    return Math.max(0, Math.min(count - 1, Math.floor(share * count)));
  }

  const chartIn = (target: EventTarget | null): { box: HTMLElement; chart: ReportChart } | null => {
    const box = (target as Element | null)?.closest?.<HTMLElement>("[data-report-chart]");
    const chart = box ? chartOf(Number(box.dataset.reportChart)) : null;
    return box && chart ? { box, chart } : null;
  };
  const current = new WeakMap<HTMLElement, number>();

  let moved: { target: Element; x: number; y: number } | null = null, frame = 0, shownAt: { box: HTMLElement; index: number } | null = null, tipSize = { w: 0, h: 0, box: { left: 0, top: 0, width: 0 } };
  const follow = (): void => {
    frame = 0;
    const move = moved;
    moved = null;
    if (!move) return;
    const found = chartIn(move.target);
    if (!found || !move.target.closest(".rc-plot")) { shownAt = null; if (tip) hide(); return; }
    const index = indexAt(found.box, found.chart, move.target, move.x);
    if (index === null) { shownAt = null; hide(found.box); return; }
    current.set(found.box, index);
    if (tip && shownAt?.box === found.box && shownAt.index === index) {
      const left = Math.max(0, Math.min(tipSize.box.width - tipSize.w, move.x - tipSize.box.left + 14)), anchorY = move.y - tipSize.box.top;
      tip.style.left = `${left}px`;
      tip.style.top = `${anchorY - tipSize.h - 10 >= 0 ? anchorY - tipSize.h - 10 : anchorY + 16}px`;
      return;
    }
    show(found.box, found.chart, index, { x: move.x, y: move.y });
    shownAt = { box: found.box, index };
    tipSize = { w: tip?.offsetWidth ?? 0, h: tip?.offsetHeight ?? 0, box: found.box.getBoundingClientRect() };
  };
  root.addEventListener("pointermove", event => {
    moved = { target: event.target as Element, x: event.clientX, y: event.clientY };
    if (!frame) frame = requestAnimationFrame(follow);
    if (moved.target.closest(".rc-plot") && !claimTip(hide)) moved = null;
  });
  root.addEventListener("pointerleave", () => { moved = null; shownAt = null; hide(); });
  root.addEventListener("focusin", event => {
    const found = chartIn(event.target);
    if (found && (event.target as Element).matches(".rc-plot")) show(found.box, found.chart, current.get(found.box) ?? 0, null);
  });
  root.addEventListener("focusout", event => { if (chartIn(event.target)) hide(); });
  root.addEventListener("keydown", event => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const found = chartIn(event.target);
    if (!found || !(event.target as Element).matches(".rc-plot")) return;
    event.preventDefault();
    const count = found.chart.type === "pie" || found.chart.type === "donut" ? pieParts(found.chart).length : found.chart.labels.length;
    const step = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
    const index = Math.max(0, Math.min(count - 1, (current.get(found.box) ?? 0) + step));
    current.set(found.box, index);
    show(found.box, found.chart, index, null);
  });
}
