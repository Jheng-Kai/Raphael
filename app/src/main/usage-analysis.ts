import "./usage-analysis.css";
import { formatUsd } from "./format";
import { getLocale, t } from "./i18n";
import { loadingHTML } from "./loading";
import type { MessageKey } from "./i18n/zh-TW";
import { RAPHAEL_ID } from "./members";
import type { MembersList } from "./types";
import { claimTip, esc, releaseTip, tabs } from "./ui";
import type { UsageAnalytics, UsageRange, UsageSeries } from "./usage-analytics-types";
import { raphaelName } from "./raphael";
import { luminance, nearestGroup, slimeColorOf } from "./slime";

export type CostGroup = "purpose" | "member" | "model";
export type Person = { id: number; name: string; avatar?: string | null };

export interface UsageAnalysisView {
  range: UsageRange;
  group: CostGroup;
  data: UsageAnalytics | null | "failed";
  people: ReadonlyMap<number, Person>;
}

export interface UsageAnalysisNames { model(id: string): string }

const tr = t as unknown as (key: MessageKey) => string;
const PURPOSES: Record<string, MessageKey> = {
  agent: "usage.agent", cleanup: "usage.cleanup", stt: "usage.stt", memory: "usage.memory",
  image: "media.image", video: "media.video", vision: "services.vision",
};
export function seriesLabel(kind: CostGroup, series: Pick<UsageSeries, "key" | "label">, names: UsageAnalysisNames, people: ReadonlyMap<number, Person> = new Map()): string {
  const { key } = series;
  if (key === "__other__") return t("usage.other");
  if (key === "unknown" || !key) return t("usage.unknown");
  if (kind === "purpose") return PURPOSES[key] ? tr(PURPOSES[key]) : t("usage.other");
  if (kind === "model") return names.model(key) || t("usage.unknown");
  return people.get(Number(key))?.name || (Number(key) === RAPHAEL_ID ? raphaelName() : series.label);
}

export function shortDay(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Intl.DateTimeFormat(getLocale(), { month: "numeric", day: "numeric" }).format(new Date(year, month - 1, date));
}

const count = (n: number): string => new Intl.NumberFormat(getLocale()).format(n);

export function scaleTop(max: number): number {
  if (!(max > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(max));
  const step = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((m) => m * power >= max * (1 - 1e-9)) ?? 10;
  return step * power;
}

export function moneyScale(max: number): { step: number; steps: number } {
  if (!(max > 0)) return { step: 1, steps: 4 };
  const power = 10 ** (Math.floor(Math.log10(max)) - 1);
  const step = [1, 2, 2.5, 5, 10, 20, 25, 50].map((m) => m * power).find((s) => Math.ceil(max / s - 1e-9) <= 5) ?? 100 * power;
  return { step, steps: Math.ceil(max / step - 1e-9) };
}

function placesOf(step: number): number {
  let places = 0;
  while (places < 10 && Math.abs(step * 10 ** places - Math.round(step * 10 ** places)) > 1e-6 * step * 10 ** places) places++;
  return places && Math.max(2, places);
}

export function inCents(values: number[], total: number): number[] {
  const raw = values.map((n) => n * 100), whole = raw.map((n) => Math.floor(n + 1e-9));
  const left = Math.round(total * 100) - whole.reduce((sum, n) => sum + n, 0);
  [...raw.keys()].sort((a, b) => raw[b] - whole[b] - (raw[a] - whole[a])).slice(0, Math.max(0, left)).forEach((i) => { whole[i] += 1; });
  return values.map((n, i) => (n > 0 && n < 0.01 ? n : whole[i] / 100));
}

export interface Paint { dark: string; light: string }

const CHARTS = ["blue", "orange", "teal", "yellow", "pink"].map((group, i) => ({ group, value: `var(--chart-${i + 1})` }));
const MUTED = "var(--text-3)";
const CARD = { dark: 0.0137, light: 1 } as const;

const readable = (colour: string, theme: keyof Paint): boolean => {
  const [low, high] = [luminance(colour), CARD[theme]].sort((a, b) => a - b);
  return (high + 0.05) / (low + 0.05) >= 3;
};

export function memberPaints(series: Pick<UsageSeries, "key">[], people: ReadonlyMap<number, Person>): Map<string, Paint> {
  const members = series.filter((s) => s.key !== "__other__").map((s) => {
    const id = Number(s.key);
    return { key: s.key, id, own: id === RAPHAEL_ID ? null : slimeColorOf({ id, avatar: people.get(id)?.avatar }) };
  });
  const painted = (theme: keyof Paint): Map<string, string> => {
    const out = new Map<string, string>(), groups = new Set<string>(), values = new Set<string>();
    const take = (key: string, value: string, group: string): void => { out.set(key, value); values.add(value); groups.add(group); };
    for (const m of members) if (m.own === null) take(m.key, "var(--raphael-color)", "blue");
    for (const m of members) if (m.own !== null && readable(m.own, theme) && !groups.has(nearestGroup(m.own))) take(m.key, m.own, nearestGroup(m.own));
    for (const m of members) {
      if (out.has(m.key)) continue;
      const free = CHARTS.find((c) => !groups.has(c.group) && !values.has(c.value)) ?? CHARTS.find((c) => !values.has(c.value));
      take(m.key, free?.value ?? MUTED, free?.group ?? "");
    }
    return out;
  };
  const dark = painted("dark"), light = painted("light");
  return new Map(series.map((s) => [s.key, { dark: dark.get(s.key) ?? MUTED, light: light.get(s.key) ?? MUTED }]));
}

interface Drawn { name: string; paint: Paint; values: number[]; total: number; shown: number }

const painted = (paint: Paint, extra = ""): string => ` style="--cd:${paint.dark};--cl:${paint.light}${extra}"`;
const json = (values: (string | number)[]): string => esc(JSON.stringify(values));
const emptyLine = (text: string): string => `<p class="ua-line empty-card">${esc(text)}</p>`;

function drawnSeries(v: UsageAnalysisView, data: UsageAnalytics, names: UsageAnalysisNames): Drawn[] {
  const breakdown = data.cost_by[v.group];
  const series = breakdown.series.filter((s) => s.total > 0);
  const own = v.group === "member" ? memberPaints(series, v.people) : null;
  const shown = inCents(series.map((s) => s.total), breakdown.total);
  return series.map((s, i) => {
    const chart = s.key === "__other__" ? MUTED : CHARTS[i % CHARTS.length].value;
    return { name: seriesLabel(v.group, s, names, v.people), paint: own?.get(s.key) ?? { dark: chart, light: chart },
      values: s.values, total: s.total, shown: shown[i] };
  });
}

function runs(values: number[]): [number, number][] {
  const found: [number, number][] = [];
  for (let i = 0; i + 1 < values.length; i++) {
    if (!(values[i] > 0 || values[i + 1] > 0)) continue;
    const last = found[found.length - 1];
    if (last && last[1] === i) last[1] = i + 1;
    else found.push([i, i + 1]);
  }
  return found;
}

const HIGH = 120;

function loneHTML(series: Drawn[], stack: number[][], day: number, top: number, n: number): string {
  const at = (day + 0.5) / n;
  const left = `left:${(at * 100).toFixed(2)}%`;
  const high = (value: number): string => `top:${(100 - (value / top) * 100).toFixed(2)}%`;
  const dots = series.map((s, k) => (s.values[day] > 0 ? `<i class="ua-point ua-c" aria-hidden="true"${painted(s.paint, `;${left};${high(stack[k][day])}`)}></i>` : "")).join("");
  const total = stack[stack.length - 1][day];
  const side = at < 0.1 ? " is-start" : at > 0.9 ? " is-end" : "";
  return `${dots}<span class="ua-lone num${side}" aria-hidden="true" style="${left};${high(total)}">${esc(formatUsd(total))}</span>`;
}

function chartHTML(data: UsageAnalytics, series: Drawn[]): string {
  const days = data.days, n = days.length;
  const stack = series.reduce<number[][]>((below, s) => [...below, days.map((_, i) => (below[below.length - 1]?.[i] ?? 0) + (s.values[i] ?? 0))], []);
  const totals = stack[stack.length - 1] ?? days.map(() => 0);
  const { step, steps } = moneyScale(Math.max(...totals));
  const top = step * steps;
  const places = placesOf(step);
  const x = (i: number): string => ((i + 0.5) * 100).toFixed(1);
  const y = (value: number): string => (HIGH - (value / top) * HIGH).toFixed(2);
  const fills: string[] = [];
  const groups = series.map((s, k) => {
    const under = stack[k - 1] ?? days.map(() => 0), over = stack[k];
    const edges = runs(s.values).map(([from, to]) => {
      const span = days.slice(from, to + 1).map((_, i) => i + from);
      const upper = span.map((i) => `${x(i)},${y(over[i])}`).join(" L");
      fills.push(`<path class="ua-c ua-fill"${painted(s.paint)} d="M${upper} L${[...span].reverse().map((i) => `${x(i)},${y(under[i])}`).join(" L")} Z"></path>`);
      return `<path class="ua-edge" d="M${upper}"></path>`;
    }).join("");
    return `<g class="ua-c"${painted(s.paint)} data-name="${esc(s.name)}" data-v="${json(s.values.map((value) => formatUsd(value)))}" data-n="${json(s.values)}"` +
      ` data-at="${json(over.map((value) => (100 - (value / top) * 100).toFixed(2)))}">${edges}</g>`;
  }).join("");
  const labels = Array.from({ length: steps + 1 }, (_, i) => `<span>${esc(formatUsd(step * (steps - i), places))}</span>`).join("");
  const rules = Array.from({ length: steps + 1 }, (_, i) => `<i class="ua-rule${i === steps ? " is-base" : ""}" style="top:${((i / steps) * 100).toFixed(2)}%"></i>`).join("");
  const spent = totals.flatMap((total, i) => (total > 0 ? [i] : []));
  const points = spent.length === 1 ? loneHTML(series, stack, spent[0], top, n) : "";
  const month = n > 7;
  const ticks = days.map((day, i) => `<span>${month && (n - 1 - i) % 5 ? "" : esc(shortDay(day))}</span>`).join("");
  return `<div class="ua-plot" role="img" aria-label="${esc(t("usage.costChart"))}" tabindex="0" data-ua-read="area" data-k="ua-read-cost"` +
    ` data-days="${json(days.map(shortDay))}" data-totals="${json(totals.map((value) => formatUsd(value)))}">` +
    `<div class="ua-y" aria-hidden="true">${labels}</div>` +
    `<div class="ua-field">${rules}<svg class="ua-areas" viewBox="0 0 ${n * 100} ${HIGH}" preserveAspectRatio="none" aria-hidden="true">${fills.join("")}${groups}</svg>${points}</div>` +
    `<div class="ua-x${month ? " is-month" : ""}" aria-hidden="true" style="--n:${n}">${ticks}</div></div>`;
}

export const COST_GROUPS = (): { id: CostGroup; label: string }[] => [
  { id: "purpose", label: t("usage.byPurpose") },
  { id: "member", label: t("usage.byMember") },
  { id: "model", label: t("usage.byModel") },
];

function costHTML(v: UsageAnalysisView, data: UsageAnalytics, names: UsageAnalysisNames): string {
  const series = drawnSeries(v, data, names);
  const days = data.days;
  const by = tabs(COST_GROUPS().map(({ id, label }) => ({ id, label, attrs: ` data-ua-group="${id}" data-k="ua-group:${id}"` })),
    v.group, { label: t("usage.groupBy"), kind: "filter", className: "ua-by" });
  const whole = Math.min(1, series.reduce((sum, s) => sum + s.total, 0));
  const { api_usd, plan_usd, unpriced } = data.spend;
  const notes = (plan_usd > 0 ? `<p class="ua-note" data-ua-split>${esc(t("usage.splitNote", { p0: formatUsd(api_usd), p1: formatUsd(plan_usd) }))}</p>` : "") +
    (unpriced > 0 ? `<p class="ua-note" data-ua-unpriced>${esc(t(unpriced === 1 ? "usage.unpricedOne" : "usage.unpriced", { p0: count(unpriced) }))}</p>` : "");
  return `<div class="ua-card ua-cost" data-ua-card="cost">` +
    `<div class="ua-head"><div class="ua-sum"><strong class="num">${esc(formatUsd(data.cost_by[v.group].total))}</strong>` +
    `<span class="num">${esc(`${shortDay(days[0])} – ${shortDay(days[days.length - 1])}`)}</span></div>${by}</div>` +
    chartHTML(data, series) +
    `<div class="ua-share" aria-hidden="true">${series.map((s) => `<i class="ua-c"${painted(s.paint, `;flex-grow:${s.total / whole}`)}></i>`).join("")}</div>` +
    `<ul class="ua-keys">${series.map((s) => `<li class="ua-c"${painted(s.paint)}><i aria-hidden="true"></i><span class="ua-lname">${esc(s.name)}</span><strong class="num">${esc(formatUsd(s.shown))}</strong></li>`).join("")}</ul>` +
    notes + `</div>`;
}

export function usageAnalysisHTML(v: UsageAnalysisView, names: UsageAnalysisNames): string {
  const range = tabs([
    { id: "7d", label: t("usage.days7"), attrs: ' data-ua-range="7d" data-k="ua-range:7d"' },
    { id: "30d", label: t("usage.days30"), attrs: ' data-ua-range="30d" data-k="ua-range:30d"' },
  ], v.range, { label: t("usage.range"), kind: "filter" });
  const body = v.data === null ? loadingHTML(t("usage.loading")) : v.data === "failed" ? emptyLine(t("usage.failed"))
    : v.data.cost_by[v.group].total > 0 ? costHTML(v, v.data, names) : emptyLine(t("usage.noSpend"));
  return `<section class="sgroup ua" data-ua-section="cost">` +
    `<div class="data-heading ua-top"><h2>${esc(t("usage.costTitle"))}</h2>${range}</div>${body}</section>`;
}

export interface UsageAnalysisApi {
  usageAnalytics(range: UsageRange): Promise<UsageAnalytics>;
  membersList?(): Promise<MembersList>;
}

export interface UsageAnalysis {
  view(): UsageAnalysisView;
  load(): Promise<void>;
  click(target: Element): boolean;
}

export function createUsageAnalysis(o: { api: UsageAnalysisApi; redraw(): void }): UsageAnalysis {
  let range: UsageRange = "7d", group: CostGroup = "purpose";
  const readings = new Map<UsageRange, UsageAnalytics | "failed">();
  let people: ReadonlyMap<number, Person> = new Map();
  let asked = 0;
  async function load(): Promise<void> {
    const mine = ++asked, period = range;
    const [reading, team] = await Promise.allSettled([Promise.resolve().then(() => o.api.usageAnalytics(period)),
      Promise.resolve().then(() => o.api.membersList ? o.api.membersList() : Promise.reject(new Error("no list")))]);
    const before = JSON.stringify([readings.get(period) ?? null, [...people.entries()]]);
    if (team.status === "fulfilled") people = new Map(team.value.members.map((m) => [m.id, { id: m.id, name: m.name, avatar: m.avatar }]));
    if (reading.status === "fulfilled") readings.set(period, reading.value);
    else if (!readings.has(period)) readings.set(period, "failed");
    if (mine === asked && JSON.stringify([readings.get(period) ?? null, [...people.entries()]]) !== before) o.redraw();
  }
  return {
    view: () => ({ range, group, data: readings.get(range) ?? null, people }),
    load,
    click(target) {
      const period = target.closest<HTMLElement>("[data-ua-range]")?.dataset.uaRange;
      if (period === "7d" || period === "30d") {
        if (period !== range) { range = period; o.redraw(); void load(); }
        return true;
      }
      const by = target.closest<HTMLElement>("[data-ua-group]")?.dataset.uaGroup;
      if (by === "purpose" || by === "member" || by === "model") {
        if (by !== group) { group = by; o.redraw(); }
        return true;
      }
      return false;
    },
  };
}

export interface DayReading { day: string; total: string; rows: { slot?: string; paint?: Paint; name: string; value: string }[] }

const parsed = <T = string>(text: string | null | undefined): T[] => { try { return JSON.parse(text ?? "[]") as T[]; } catch { return []; } };
const daysOf = (chart: HTMLElement): number => parsed(chart.dataset.days).length;

export function readingAt(chart: HTMLElement, i: number): DayReading | null {
  const day = parsed(chart.dataset.days)[i];
  if (day === undefined) return null;
  if (chart.dataset.uaRead === "area") {
    const rows = [...chart.querySelectorAll<SVGGElement>("g[data-name]")]
      .map((line) => ({ amount: parsed<number>(line.getAttribute("data-n"))[i] ?? 0, name: line.getAttribute("data-name") ?? "",
        value: parsed(line.getAttribute("data-v"))[i] ?? "",
        paint: { dark: line.style.getPropertyValue("--cd"), light: line.style.getPropertyValue("--cl") } }))
      .filter((row) => row.amount > 0).sort((a, b) => b.amount - a.amount);
    return { day, total: parsed(chart.dataset.totals)[i] ?? "", rows: rows.map(({ name, value, paint }) => ({ name, value, paint })) };
  }
  const legend = [...(chart.closest(".cx-card")?.querySelectorAll<HTMLElement>(".ua-legend > li") ?? [])]
    .map((item) => ({ slot: item.dataset.s ?? "", name: item.querySelector(".ua-lname")?.textContent ?? "" }));
  const lines = new Map([...chart.querySelectorAll("polyline")].map((line) => [line.getAttribute("data-s") ?? "", parsed(line.getAttribute("data-v"))]));
  return { day, total: "", rows: legend.map((line) => ({ ...line, value: lines.get(line.slot)?.[i] ?? "" })) };
}

export function dayAt(kind: "area" | "lines", x: number, left: number, width: number, days: number): number {
  if (days <= 1 || width <= 0) return 0;
  const at = kind === "area" ? Math.floor(((x - left) / width) * days) : Math.round(((x - left) / width) * (days - 1));
  return Math.max(0, Math.min(days - 1, at));
}

export const readingHTML = (r: DayReading): string =>
  `<div class="ua-tip-day"><span>${esc(r.day)}</span>${r.total ? `<strong class="num">${esc(r.total)}</strong>` : ""}</div>` +
  `<ul>${r.rows.map((row) => `<li${row.slot ? ` data-s="${esc(row.slot)}"` : ""}${row.paint ? ` class="ua-c"${painted({ dark: esc(row.paint.dark), light: esc(row.paint.light) })}` : ""}>` +
    `<i aria-hidden="true"></i><span>${esc(row.name)}</span><strong class="num">${esc(row.value)}</strong></li>`).join("")}</ul>`;

export function bindLegendRow(root: HTMLElement): void {
  let head: HTMLElement | null = null;
  function fit(resized: boolean): void {
    const keys = root.querySelector<HTMLElement>(".ua-keys");
    if (!keys?.clientWidth) return;
    const said = (): string => `${keys.textContent}|${keys.classList.contains("is-row")}`;
    if (!resized && keys.dataset.fit === said()) return;
    keys.classList.add("is-row");
    if (keys.scrollWidth > keys.clientWidth) keys.classList.remove("is-row");
    keys.dataset.fit = said();
  }
  const sized = new ResizeObserver(() => fit(true));
  new MutationObserver(() => {
    const now = root.querySelector<HTMLElement>(".ua-head");
    if (now !== head) {
      if (head) sized.unobserve(head);
      head = now;
      if (head) sized.observe(head);
    }
    fit(false);
  }).observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class", "hidden", "data-fit"] });
}

let tips = 0;

export function bindUsageReadings(root: HTMLElement): void {
  const tip = document.createElement("div");
  tip.className = "message-tooltip ua-tip";
  tip.id = `ua-reading-${++tips}`;
  tip.setAttribute("role", "tooltip");
  tip.hidden = true;
  root.append(tip);
  let chart: HTMLElement | null = null;
  let at = -1;
  let floor = 0;
  function underBar(target: HTMLElement): number {
    const bar = target.closest(".modal")?.querySelector(":scope > .modal-bar");
    return bar ? bar.getBoundingClientRect().bottom + 8 : 0;
  }
  function unmark(): void {
    if (!chart) return;
    chart.classList.remove("is-reading");
    chart.querySelectorAll(".is-on").forEach((on) => on.classList.remove("is-on"));
    chart.querySelectorAll(".ua-guide, .ua-dot").forEach((mark) => mark.remove());
  }
  function hide(): void {
    releaseTip(hide);
    unmark();
    chart?.removeAttribute("aria-describedby");
    chart = null;
    at = -1;
    tip.hidden = true;
  }
  const fieldOf = (target: HTMLElement): HTMLElement => target.querySelector<HTMLElement>(".ua-field") ?? target;
  function mark(target: HTMLElement, i: number): void {
    target.classList.add("is-reading");
    const area = target.dataset.uaRead === "area", field = fieldOf(target), days = daysOf(target);
    const guide = document.createElement("i");
    guide.className = "ua-guide";
    guide.setAttribute("aria-hidden", "true");
    guide.style.left = `${area ? ((i + 0.5) / days) * 100 : days > 1 ? (i / (days - 1)) * 100 : 50}%`;
    field.append(guide);
    const dot = (left: string, top: string): HTMLElement => {
      const mark = document.createElement("i");
      mark.className = "ua-dot";
      mark.setAttribute("aria-hidden", "true");
      mark.style.left = left;
      mark.style.top = top;
      field.append(mark);
      return mark;
    };
    if (area) {
      for (const line of target.querySelectorAll<SVGGElement>("g[data-name]")) {
        if (!(parsed<number>(line.getAttribute("data-n"))[i] > 0)) continue;
        const point = dot(guide.style.left, `${parsed(line.getAttribute("data-at"))[i]}%`);
        point.classList.add("ua-c");
        for (const side of ["--cd", "--cl"]) point.style.setProperty(side, line.style.getPropertyValue(side));
      }
      return;
    }
    for (const line of target.querySelectorAll("polyline")) {
      const [x, y] = (line.getAttribute("points") ?? "").split(" ")[i]?.split(",").map(Number) ?? [];
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      dot(`${((x / 600) * 100).toFixed(2)}%`, `${((y / 160) * 100).toFixed(2)}%`).dataset.s = line.getAttribute("data-s") ?? "";
    }
  }
  function placeBeside(from: number, to: number, top: number): void {
    const size = tip.getBoundingClientRect();
    const right = to + 10, left = from - 10 - size.width;
    tip.style.left = `${Math.max(8, right + size.width <= window.innerWidth - 8 ? right : left)}px`;
    tip.style.top = `${Math.max(8, floor, Math.min(window.innerHeight - size.height - 8, top))}px`;
  }
  function place(target: HTMLElement, i: number): void {
    const box = fieldOf(target).getBoundingClientRect(), days = daysOf(target);
    const part = target.dataset.uaRead === "area" ? (i + 0.5) / days : days > 1 ? i / (days - 1) : 0.5;
    const at = box.left + part * box.width;
    placeBeside(at, at, box.top);
  }
  function show(target: HTMLElement, i: number, keys: boolean): void {
    if (target === chart && i === at && !tip.hidden) return;
    const reading = readingAt(target, i);
    if (!reading) { hide(); return; }
    if (target !== chart) hide();
    if (!claimTip(hide)) return;
    unmark();
    chart = target;
    at = i;
    mark(target, i);
    tip.classList.toggle("is-dots", target.dataset.uaRead === "area");
    tip.innerHTML = readingHTML(reading);
    tip.setAttribute("aria-live", keys ? "polite" : "off");
    target.setAttribute("aria-describedby", tip.id);
    tip.hidden = false;
    floor = underBar(target);
    place(target, i);
  }
  const chartOf = (node: EventTarget | null): HTMLElement | null => (node instanceof Element ? node.closest<HTMLElement>("[data-ua-read]") : null);
  root.addEventListener("pointermove", (event) => {
    const target = chartOf(event.target);
    if (!target) return;
    const area = fieldOf(target).getBoundingClientRect();
    show(target, dayAt(target.dataset.uaRead === "area" ? "area" : "lines", event.clientX, area.left, area.width, daysOf(target)), false);
  });
  root.addEventListener("pointerout", (event) => {
    if (!chart || chart.contains(event.relatedTarget as Node | null)) return;
    if (document.activeElement === chart && chart.matches(":focus-visible")) return;
    hide();
  });
  root.addEventListener("focusin", (event) => {
    const target = chartOf(event.target);
    if (target && target === event.target && target.matches(":focus-visible")) show(target, daysOf(target) - 1, true);
  });
  root.addEventListener("focusout", (event) => { if (chart && event.target === chart) hide(); });
  root.addEventListener("keydown", (event) => {
    const target = chartOf(event.target);
    if (!target || target !== event.target) return;
    const days = daysOf(target), from = target === chart ? at : days - 1;
    if (event.key === "Escape") {
      if (target !== chart) return;
      event.preventDefault();
      event.stopPropagation();
      hide();
      return;
    }
    const next = event.key === "ArrowLeft" ? from - 1 : event.key === "ArrowRight" ? from + 1 : event.key === "Home" ? 0 : event.key === "End" ? days - 1 : null;
    if (next === null) return;
    event.preventDefault();
    show(target, Math.max(0, Math.min(days - 1, next)), true);
  });
  root.addEventListener("scroll", hide, true);
  new MutationObserver(() => { if (chart && !chart.isConnected) hide(); }).observe(root, { childList: true, subtree: true });
}
