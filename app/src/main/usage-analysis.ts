import "./usage-analysis.css";
import { formatUsd } from "./format";
import { getLocale, t } from "./i18n";
import { loadingHTML } from "./loading";
import type { MessageKey } from "./i18n/zh-TW";
import { faceHTML, RAPHAEL_ID } from "./members";
import type { MembersList } from "./types";
import { type Choice, btn, claimTip, esc, releaseTip, sel, tabs } from "./ui";
import type { SpendByPart, UsageAnalytics, UsageBreakdown, UsageRange, UsageSeries } from "./usage-analytics-types";
import { raphaelName } from "./raphael";
import { partLabel, tokenCount, tokenShort } from "./spend-parts";

export type CostGroup = "purpose" | "model" | "provider";
export type MessageGroup = "model" | "source";
export type Face = { id: number; name: string; avatar?: string | null; avatar_url?: string | null };

export interface UsageAnalysisView {
  range: UsageRange;
  group: CostGroup;
  messages: MessageGroup;
  allPeople: boolean;
  data: UsageAnalytics | null | "failed";
  people: ReadonlyMap<number, Face>;
  parts?: SpendByPart | null | "failed";
}

export interface UsageAnalysisNames { model(id: string): string }

const tr = t as unknown as (key: MessageKey) => string;
const PURPOSES: Record<string, MessageKey> = {
  agent: "usage.agent", cleanup: "usage.cleanup", stt: "usage.stt", memory: "usage.memory",
  image: "media.image", video: "media.video", vision: "services.vision",
};
const TOOLS: Record<string, MessageKey> = {
  computer: "usage.computer", web_search: "services.search", web_read: "services.read", routines: "usage.routines",
  ask_member: "usage.askOthers", memory: "usage.memory", files: "usage.files", other: "usage.other",
};
const SOURCES: Record<string, MessageKey> = {
  app: "usage.typed", voice: "usage.voice", overlay: "usage.overlay", connector: "usage.connector", greeting: "usage.greeting",
  reaction: "usage.reaction", member: "usage.between", room: "usage.group", routine: "usage.routines", worker: "usage.background",
};
const BRANDS: Record<string, string> = { telegram: "Telegram", slack: "Slack", discord: "Discord" };
const MOST_PEOPLE = 5;
const BARS_HIGH = 160;

export function seriesLabel(kind: CostGroup | MessageGroup | "tool", series: Pick<UsageSeries, "key" | "label">, names: UsageAnalysisNames): string {
  const { key } = series;
  if (key === "__other__") return t("usage.other");
  if (key === "unknown" || !key) return t("usage.unknown");
  if (kind === "purpose") return PURPOSES[key] ? tr(PURPOSES[key]) : t("usage.other");
  if (kind === "model") return names.model(key) || t("usage.unknown");
  if (kind === "provider") return series.label || key;
  if (kind === "tool") return key.startsWith("connection:") ? series.label || key.slice("connection:".length) : TOOLS[key] ? tr(TOOLS[key]) : t("usage.other");
  return BRANDS[key] ?? (SOURCES[key] ? tr(SOURCES[key]) : t("usage.other"));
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

const labelled = (n: number, i: number): boolean => i === n - 1 || (n <= 7 ? i === 0 || i === Math.floor((n - 1) / 2) : i % 7 === 0 && n - 1 - i >= 3);

const slot = (series: UsageSeries, i: number): string => (series.key === "__other__" ? "other" : String(i + 1));

const heading = (title: string, controls = ""): string =>
  `<h2>${esc(title)}</h2>` + (controls ? `<div class="ua-controls">${controls}</div>` : "");
const emptyLine = (text: string): string => `<p class="ua-line empty-card">${esc(text)}</p>`;

const json = (values: string[]): string => esc(JSON.stringify(values));

const legendHTML = (series: UsageSeries[], label: (s: UsageSeries) => string, value: (s: UsageSeries) => string): string =>
  `<ul class="ua-legend">${series.map((s, i) => `<li data-s="${slot(s, i)}"><i aria-hidden="true"></i><span class="ua-lname">${esc(label(s))}</span><strong class="num">${esc(value(s))}</strong></li>`).join("")}</ul>`;

function costHTML(v: UsageAnalysisView, data: UsageAnalytics, names: UsageAnalysisNames): string {
  const breakdown: UsageBreakdown = data.cost_by[v.group];
  const days = data.days;
  const totals = days.map((_, i) => breakdown.series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0));
  const top = scaleTop(Math.max(...totals));
  const label = (s: UsageSeries): string => seriesLabel(v.group, s, names);
  const bars = days.map((day, i) => {
    const height = totals[i] > 0 ? Math.max(1, (totals[i] / top) * 100) : 0;
    const parts = totals[i] > 0 ? breakdown.series.map((s, k) => (s.values[i] ?? 0) > 0 ? `<i data-s="${slot(s, k)}" style="flex-grow:${((s.values[i] / totals[i]) * 100).toFixed(2)}"></i>` : "") : [];
    const drawn = parts.filter(Boolean).length;
    const tight = (height / 100) * BARS_HIGH < 2 * drawn - 1;
    return `<span class="ua-day${tight ? " is-tight" : ""}" style="height:${height.toFixed(2)}%" data-day="${esc(shortDay(day))}" data-total="${esc(formatUsd(totals[i]))}"` +
      ` data-v="${json(breakdown.series.map((s) => formatUsd(s.values[i] ?? 0)))}">${parts.join("")}</span>`;
  }).join("");
  const ticks = days.map((day, i) => `<span>${labelled(days.length, i) ? esc(shortDay(day)) : ""}</span>`).join("");
  const { api_usd, plan_usd, unpriced } = data.spend;
  const notes = (plan_usd > 0 ? `<p class="ua-note" data-ua-split>${esc(t("usage.splitNote", { p0: formatUsd(api_usd), p1: formatUsd(plan_usd) }))}</p>` : "") +
    (unpriced > 0 ? `<p class="ua-note" data-ua-unpriced>${esc(t("usage.unpriced", { p0: count(unpriced) }))}</p>` : "");
  return `<div class="ua-card" data-ua-card="cost">` +
    `<div class="ua-sum"><span>${esc(t("usage.periodSpent", { p0: shortDay(days[0]), p1: shortDay(days[days.length - 1]) }))}</span><strong class="num">${esc(formatUsd(breakdown.total))}</strong></div>` + notes +
    `<div class="ua-plot" role="img" aria-label="${esc(t("usage.costChart"))}" tabindex="0" data-ua-read="cost" data-k="ua-read-cost">` +
    `<div class="ua-y" aria-hidden="true"><span>${esc(formatUsd(top))}</span><span>${esc(formatUsd(top / 2))}</span><span>${esc(formatUsd(0))}</span></div>` +
    `<div class="ua-area"><div class="ua-bars" data-n="${days.length}" style="--n:${days.length}">${bars}</div>` +
    `<div class="ua-x" aria-hidden="true" style="--n:${days.length}">${ticks}</div></div></div>` +
    legendHTML(breakdown.series, label, (s) => `${Math.round(s.share * 100)}%`) + `</div>`;
}

function peopleHTML(v: UsageAnalysisView, data: UsageAnalytics, names: UsageAnalysisNames): string {
  const people = [...data.members].sort((a, b) => b.cost_usd + b.plan_usd - a.cost_usd - a.plan_usd || b.turns - a.turns || a.id - b.id);
  if (!people.length) return emptyLine(t("usage.noReplies"));
  const shown = v.allPeople ? people : people.slice(0, MOST_PEOPLE);
  const rows = shown.map((person) => {
    const known = v.people.get(person.id);
    const name = known?.name || (person.id === RAPHAEL_ID ? raphaelName() : person.name);
    const model = person.models[0]?.model;
    return `<tr data-ua-person="${person.id}"><th scope="row"><span class="ua-who">${faceHTML(known ?? { id: person.id, name }, 22)}<span>${esc(name)}</span></span></th>` +
      `<td class="num">${esc(formatUsd(person.cost_usd))}</td><td class="num">${esc(formatUsd(person.plan_usd))}</td>` +
      `<td class="ua-model">${model ? esc(seriesLabel("model", { key: model, label: model }, names)) : ""}</td></tr>`;
  }).join("");
  const toggle = people.length > MOST_PEOPLE
    ? btn(esc(t(v.allPeople ? "usage.less" : "usage.more")), "sm ua-more", ` data-ua-more data-k="ua-more" aria-expanded="${v.allPeople}" aria-controls="ua-people"`) : "";
  return `<div class="ua-card ua-table-card"><table class="ua-table" id="ua-people"><thead><tr>` +
    `<th scope="col">${esc(t("usage.colName"))}</th>` +
    `<th scope="col" class="num">${esc(t("usage.colApi"))}</th><th scope="col" class="num">${esc(t("usage.colPlan"))}</th><th scope="col">${esc(t("usage.colModel"))}</th>` +
    `</tr></thead><tbody>${rows}</tbody></table></div>` + toggle;
}

function linesHTML(breakdown: UsageBreakdown, days: string[], label: string, key: string, value: (n: number) => string): string {
  const top = scaleTop(Math.max(...breakdown.series.flatMap((s) => s.values)));
  const x = (i: number): string => (days.length > 1 ? (i / (days.length - 1)) * 600 : 300).toFixed(1);
  const y = (n: number): string => (156 - (n / top) * 148).toFixed(1);
  const lines = breakdown.series.map((s, k) => `<polyline data-s="${slot(s, k)}" data-v="${json(s.values.map(value))}" points="${s.values.map((n, i) => `${x(i)},${y(n)}`).join(" ")}"></polyline>`).join("");
  const lone = days.length === 1;
  const points = lone ? breakdown.series.map((s, k) => `<i class="ua-point" data-s="${slot(s, k)}" aria-hidden="true" style="left:50%;top:${((Number(y(s.values[0] ?? 0)) / 160) * 100).toFixed(2)}%"></i>`).join("") : "";
  return `<div class="ua-linebox" role="img" aria-label="${esc(label)}" tabindex="0" data-ua-read="lines" data-k="ua-read-${key}" data-days="${json(days.map(shortDay))}">` +
    `<svg class="ua-lines" viewBox="0 0 600 160" preserveAspectRatio="none" aria-hidden="true">` +
    `<line class="ua-grid" x1="0" y1="8" x2="600" y2="8"></line><line class="ua-grid" x1="0" y1="82" x2="600" y2="82"></line>` +
    `<line class="ua-base" x1="0" y1="156" x2="600" y2="156"></line>${lines}</svg>${points}</div>` +
    `<div class="ua-ends${lone ? " is-lone" : ""}" aria-hidden="true"><span>${esc(shortDay(days[0]))}</span>${lone ? "" : `<span>${esc(shortDay(days[days.length - 1]))}</span>`}</div>`;
}

function toolsHTML(data: UsageAnalytics, names: UsageAnalysisNames): string {
  if (!data.tools.total) return emptyLine(t("usage.noTools"));
  const calls = (n: number): string => t("usage.calls", { p0: count(n) });
  return `<div class="ua-card" data-ua-card="tools"><div class="ua-sum"><span>${esc(t("usage.toolCalls"))}</span><strong class="num">${esc(count(data.tools.total))}</strong></div>` +
    linesHTML(data.tools, data.days, t("usage.toolsChart"), "tools", calls) +
    legendHTML(data.tools.series, (s) => seriesLabel("tool", s, names), (s) => calls(s.total)) + `</div>`;
}

function messagesHTML(v: UsageAnalysisView, data: UsageAnalytics, names: UsageAnalysisNames): string {
  const breakdown = data.messages_by[v.messages];
  if (!breakdown.total) return emptyLine(t("usage.noMessages"));
  const messages = (n: number): string => t("usage.messages", { p0: count(n) });
  return `<div class="ua-card" data-ua-card="messages"><div class="ua-sum"><span>${esc(t("usage.messagesTitle"))}</span><strong class="num">${esc(count(breakdown.total))}</strong></div>` +
    linesHTML(breakdown, data.days, t("usage.messagesChart"), "messages", messages) +
    legendHTML(breakdown.series, (s) => seriesLabel(v.messages, s, names), (s) => messages(s.total)) + `</div>`;
}

const MOST_PARTS = 7;
const RING = 52;
const AROUND = 2 * Math.PI * RING;

function partsHTML(reading: SpendByPart | null | "failed"): string {
  if (reading === null) return loadingHTML(t("usage.loading"));
  if (reading === "failed") return emptyLine(t("usage.failed"));
  const parts = reading.parts.filter((p) => p.tokens > 0).sort((a, b) => b.tokens - a.tokens);
  if (!parts.length) return emptyLine(t("usage.noSpend"));
  const rest = parts.slice(MOST_PARTS);
  const rows = [...parts.slice(0, MOST_PARTS).map((p, i) => ({ slot: String(i + 1), name: partLabel(p.part, p.name), tokens: p.tokens, cost: p.cost_usd })),
    ...(rest.length ? [{ slot: "other", name: t("usage.other"), tokens: rest.reduce((n, p) => n + p.tokens, 0), cost: rest.reduce((n, p) => n + p.cost_usd, 0) }] : [])];
  const total = rows.reduce((n, row) => n + row.tokens, 0);
  const share = (n: number): string => new Intl.NumberFormat(getLocale(), { style: "percent", maximumFractionDigits: 1 }).format(n / total);
  let at = 0;
  const slices = rows.map((row) => {
    const length = (row.tokens / total) * AROUND, gap = rows.length > 1 ? Math.min(1.5, length / 2) : 0;
    const slice = `<circle class="ua-slice" data-s="${row.slot}" cx="70" cy="70" r="${RING}" stroke-dasharray="${(length - gap).toFixed(2)} ${(AROUND - length + gap).toFixed(2)}"` +
      ` stroke-dashoffset="${(-at).toFixed(2)}" data-from="${(at / AROUND).toFixed(5)}" data-to="${((at + length) / AROUND).toFixed(5)}"` +
      ` data-name="${esc(row.name)}" data-share="${esc(share(row.tokens))}" data-v="${json([tokenCount(row.tokens), formatUsd(row.cost)])}"></circle>`;
    at += length;
    return slice;
  }).join("");
  const since = reading.since_ms
    ? `<p class="ua-note">${esc(t("analysis.since", { p0: new Intl.DateTimeFormat(getLocale(), { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(reading.since_ms) }))}</p>`
    : "";
  return since + `<div class="ua-card" data-ua-card="parts"><div class="ua-donut-box" role="img" aria-label="${esc(t("analysis.partsChart"))}" tabindex="0" data-ua-read="parts" data-k="ua-read-parts">` +
    `<div class="ua-donut"><svg class="ua-ring" viewBox="0 0 140 140" aria-hidden="true"><g transform="rotate(-90 70 70)">${slices}</g></svg>` +
    `<div class="ua-donut-mid" aria-hidden="true"><strong class="num">${esc(tokenShort(total))}</strong><span>${esc(t("analysis.colTokens"))}</span></div></div>` +
    `<ul class="ua-legend ua-donut-legend">${rows.map((row, i) => `<li data-s="${row.slot}" data-i="${i}"><i aria-hidden="true"></i><span class="ua-lname">${esc(row.name)}</span></li>`).join("")}</ul>` +
    `</div></div>`;
}

export const COST_GROUPS = (): Choice[] => [
  { value: "purpose", label: t("usage.byPurpose") },
  { value: "model", label: t("usage.byModel") },
  { value: "provider", label: t("usage.byProvider") },
];

export function usageAnalysisHTML(v: UsageAnalysisView, names: UsageAnalysisNames): string {
  const data = typeof v.data === "object" ? v.data : null;
  const range = tabs([
    { id: "7d", label: t("usage.days7"), attrs: ' data-ua-range="7d"' },
    { id: "30d", label: t("usage.days30"), attrs: ' data-ua-range="30d"' },
  ], v.range, { label: t("usage.range"), kind: "filter" });
  const spent = data !== null && data.cost_by[v.group].total > 0;
  const cost = `<section class="sgroup ua" data-ua-section="cost">` +
    heading(t("usage.costTitle"), range + (spent ? sel(COST_GROUPS(), v.group, t("usage.groupBy"), ' data-k="ua-group"') : "")) +
    (v.data === null ? loadingHTML(t("usage.loading")) : v.data === "failed" ? emptyLine(t("usage.failed")) : spent ? costHTML(v, v.data, names) : emptyLine(t("usage.noSpend"))) +
    `</section>`;
  if (data === null) return cost;
  const sources = tabs([
    { id: "model", label: t("usage.byModel"), attrs: ' data-ua-messages="model"' },
    { id: "source", label: t("usage.bySource"), attrs: ' data-ua-messages="source"' },
  ], v.messages, { label: t("usage.messagesGroup"), kind: "filter" });
  return cost +
    `<section class="sgroup ua" data-ua-section="people">${heading(t("usage.whoTitle"))}${peopleHTML(v, data, names)}</section>` +
    `<section class="sgroup ua" data-ua-section="tools">${heading(t("usage.toolsTitle"))}${toolsHTML(data, names)}</section>` +
    `<section class="sgroup ua" data-ua-section="messages">${heading(t("usage.messagesTitle"), data.messages_by.model.total || data.messages_by.source.total ? sources : "")}${messagesHTML(v, data, names)}</section>` +
    (v.parts === undefined ? "" : `<section class="sgroup ua" data-ua-section="parts">${heading(t("analysis.partsTitle"))}${partsHTML(v.parts)}</section>`);
}

export interface UsageAnalysisApi {
  usageAnalytics(range: UsageRange): Promise<UsageAnalytics>;
  usageByTool?(range: UsageRange): Promise<SpendByPart>;
  membersList?(): Promise<MembersList>;
}

export interface UsageAnalysis {
  view(): UsageAnalysisView;
  load(): Promise<void>;
  click(target: Element): boolean;
  menuFor(k: string): { choices: Choice[]; current: string; pick(value: string): void } | null;
}

export function createUsageAnalysis(o: { api: UsageAnalysisApi; redraw(): void }): UsageAnalysis {
  let range: UsageRange = "7d", group: CostGroup = "purpose", messages: MessageGroup = "model", allPeople = false;
  const readings = new Map<UsageRange, UsageAnalytics | "failed">();
  const partReadings = new Map<UsageRange, SpendByPart | "failed">();
  let people: ReadonlyMap<number, Face> = new Map();
  let asked = 0;
  async function load(): Promise<void> {
    const mine = ++asked, period = range;
    const [reading, team, parts] = await Promise.allSettled([Promise.resolve().then(() => o.api.usageAnalytics(period)),
      Promise.resolve().then(() => o.api.membersList ? o.api.membersList() : Promise.reject(new Error("no list"))),
      Promise.resolve().then(() => o.api.usageByTool ? o.api.usageByTool(period) : Promise.reject(new Error("no parts")))]);
    const before = JSON.stringify([readings.get(period) ?? null, partReadings.get(period) ?? null, [...people.entries()]]);
    if (team.status === "fulfilled") people = new Map(team.value.members.map((m) => [m.id, { id: m.id, name: m.name, avatar: m.avatar, avatar_url: m.avatar_url }]));
    if (reading.status === "fulfilled") readings.set(period, reading.value);
    else if (!readings.has(period)) readings.set(period, "failed");
    if (parts.status === "fulfilled") partReadings.set(period, parts.value);
    else if (!partReadings.has(period)) partReadings.set(period, "failed");
    if (mine === asked && JSON.stringify([readings.get(period) ?? null, partReadings.get(period) ?? null, [...people.entries()]]) !== before) o.redraw();
  }
  return {
    view: () => ({ range, group, messages, allPeople, data: readings.get(range) ?? null, people,
      ...(o.api.usageByTool ? { parts: partReadings.get(range) ?? null } : {}) }),
    load,
    click(target) {
      const period = target.closest<HTMLElement>("[data-ua-range]")?.dataset.uaRange;
      if (period === "7d" || period === "30d") {
        if (period !== range) { range = period; allPeople = false; o.redraw(); void load(); }
        return true;
      }
      const by = target.closest<HTMLElement>("[data-ua-messages]")?.dataset.uaMessages;
      if (by === "model" || by === "source") {
        if (by !== messages) { messages = by; o.redraw(); }
        return true;
      }
      if (target.closest("[data-ua-more]")) { allPeople = !allPeople; o.redraw(); return true; }
      return false;
    },
    menuFor(k) {
      if (k !== "ua-group") return null;
      return { choices: COST_GROUPS(), current: group, pick: (value) => {
        if ((value === "purpose" || value === "model" || value === "provider") && value !== group) { group = value; o.redraw(); }
      } };
    },
  };
}

export interface DayReading { day: string; total: string; slot?: string; rows: { slot: string; name: string; value: string }[] }

const parsed = (text: string | null | undefined): string[] => { try { return JSON.parse(text ?? "[]") as string[]; } catch { return []; } };
const daysOf = (chart: HTMLElement): number =>
  chart.dataset.uaRead === "cost" ? chart.querySelectorAll(".ua-day").length
    : chart.dataset.uaRead === "parts" ? chart.querySelectorAll(".ua-slice").length : parsed(chart.dataset.days).length;
const firstOf = (chart: HTMLElement): number => (chart.dataset.uaRead === "parts" ? 0 : daysOf(chart) - 1);

export function readingAt(chart: HTMLElement, i: number): DayReading | null {
  if (chart.dataset.uaRead === "parts") {
    const slice = chart.querySelectorAll(".ua-slice")[i];
    if (!slice) return null;
    const [tokens = "", cost = ""] = parsed(slice.getAttribute("data-v"));
    return { day: slice.getAttribute("data-name") ?? "", total: slice.getAttribute("data-share") ?? "", slot: slice.getAttribute("data-s") ?? "",
      rows: [{ slot: "", name: t("analysis.colTokens"), value: tokens }, { slot: "", name: t("usage.colCost"), value: cost }] };
  }
  const legend = [...(chart.closest(".ua-card, .cx-card")?.querySelectorAll<HTMLElement>(".ua-legend > li") ?? [])]
    .map((item) => ({ slot: item.dataset.s ?? "", name: item.querySelector(".ua-lname")?.textContent ?? "" }));
  if (chart.dataset.uaRead === "cost") {
    const bar = chart.querySelectorAll<HTMLElement>(".ua-day")[i];
    if (!bar) return null;
    const values = parsed(bar.dataset.v);
    return { day: bar.dataset.day ?? "", total: bar.dataset.total ?? "", rows: legend.map((line, k) => ({ ...line, value: values[k] ?? "" })) };
  }
  const day = parsed(chart.dataset.days)[i];
  if (day === undefined) return null;
  const lines = new Map([...chart.querySelectorAll("polyline")].map((line) => [line.getAttribute("data-s") ?? "", parsed(line.getAttribute("data-v"))]));
  return { day, total: "", rows: legend.map((line) => ({ ...line, value: lines.get(line.slot)?.[i] ?? "" })) };
}

export function dayAt(kind: "cost" | "lines", x: number, left: number, width: number, days: number): number {
  if (days <= 1 || width <= 0) return 0;
  const at = kind === "cost" ? Math.floor(((x - left) / width) * days) : Math.round(((x - left) / width) * (days - 1));
  return Math.max(0, Math.min(days - 1, at));
}

export function sliceAt(dx: number, dy: number, size: number, ends: number[]): number {
  if (!(size > 0)) return -1;
  const reach = (Math.hypot(dx, dy) / size) * 140;
  if (reach < RING - 16 || reach > RING + 16) return -1;
  const turn = (Math.atan2(dy, dx) / (2 * Math.PI) + 1.25) % 1;
  const i = ends.findIndex((end) => turn < end);
  return i < 0 ? ends.length - 1 : i;
}

export const readingHTML = (r: DayReading): string =>
  `<div class="ua-tip-day">${r.slot ? `<i data-s="${esc(r.slot)}" aria-hidden="true"></i>` : ""}<span>${esc(r.day)}</span>${r.total ? `<strong class="num">${esc(r.total)}</strong>` : ""}</div>` +
  `<ul>${r.rows.map((row) => `<li${row.slot ? ` data-s="${esc(row.slot)}"` : ""}>${row.slot ? `<i aria-hidden="true"></i>` : ""}<span>${esc(row.name)}</span><strong class="num">${esc(row.value)}</strong></li>`).join("")}</ul>`;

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
  function mark(target: HTMLElement, i: number): void {
    target.classList.add("is-reading");
    if (target.dataset.uaRead === "cost") { target.querySelectorAll(".ua-day")[i]?.classList.add("is-on"); return; }
    if (target.dataset.uaRead === "parts") {
      target.querySelectorAll(".ua-slice")[i]?.classList.add("is-on");
      target.querySelector(`li[data-i="${i}"]`)?.classList.add("is-on");
      return;
    }
    const days = daysOf(target), guide = document.createElement("i");
    guide.className = "ua-guide";
    guide.setAttribute("aria-hidden", "true");
    guide.style.left = `${days > 1 ? (i / (days - 1)) * 100 : 50}%`;
    target.append(guide);
    for (const line of target.querySelectorAll("polyline")) {
      const [x, y] = (line.getAttribute("points") ?? "").split(" ")[i]?.split(",").map(Number) ?? [];
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const dot = document.createElement("i");
      dot.className = "ua-dot";
      dot.dataset.s = line.getAttribute("data-s") ?? "";
      dot.setAttribute("aria-hidden", "true");
      dot.style.left = `${((x / 600) * 100).toFixed(2)}%`;
      dot.style.top = `${((y / 160) * 100).toFixed(2)}%`;
      target.append(dot);
    }
  }
  function placeBeside(from: number, to: number, top: number): void {
    const size = tip.getBoundingClientRect();
    const right = to + 10, left = from - 10 - size.width;
    tip.style.left = `${Math.max(8, right + size.width <= window.innerWidth - 8 ? right : left)}px`;
    tip.style.top = `${Math.max(8, floor, Math.min(window.innerHeight - size.height - 8, top))}px`;
  }
  function placeOnSlice(target: HTMLElement, i: number, item: Element | null): void {
    if (item) { const box = item.getBoundingClientRect(); placeBeside(box.left, box.right, box.top); return; }
    const ring = target.querySelector(".ua-ring")?.getBoundingClientRect(), slice = target.querySelectorAll(".ua-slice")[i];
    if (!ring || !slice) return;
    const turn = ((Number(slice.getAttribute("data-from")) + Number(slice.getAttribute("data-to"))) / 2) * 2 * Math.PI - Math.PI / 2;
    const reach = (ring.width / 140) * RING;
    const x = ring.left + ring.width / 2 + Math.cos(turn) * reach, y = ring.top + ring.height / 2 + Math.sin(turn) * reach;
    placeBeside(x, x, y - tip.getBoundingClientRect().height / 2);
  }
  function place(target: HTMLElement, i: number): void {
    const cost = target.dataset.uaRead === "cost";
    const area = (cost ? target.querySelector<HTMLElement>(".ua-bars") ?? target : target).getBoundingClientRect();
    const days = daysOf(target), bar = cost ? target.querySelectorAll<HTMLElement>(".ua-day")[i]?.getBoundingClientRect() : null;
    const at = area.left + (days > 1 ? i / (days - 1) : 0.5) * area.width;
    const [from, to] = bar ? [bar.left, bar.right] : [at, at];
    placeBeside(from, to, area.top);
  }
  function show(target: HTMLElement, i: number, keys: boolean, item: Element | null = null): void {
    if (target === chart && i === at && !tip.hidden) return;
    const reading = readingAt(target, i);
    if (!reading) { hide(); return; }
    if (target !== chart) hide();
    if (!claimTip(hide)) return;
    unmark();
    chart = target;
    at = i;
    mark(target, i);
    tip.innerHTML = readingHTML(reading);
    tip.setAttribute("aria-live", keys ? "polite" : "off");
    target.setAttribute("aria-describedby", tip.id);
    tip.hidden = false;
    floor = underBar(target);
    if (target.dataset.uaRead === "parts") placeOnSlice(target, i, item);
    else place(target, i);
  }
  const chartOf = (node: EventTarget | null): HTMLElement | null => (node instanceof Element ? node.closest<HTMLElement>("[data-ua-read]") : null);
  root.addEventListener("pointermove", (event) => {
    const target = chartOf(event.target);
    if (!target) return;
    if (target.dataset.uaRead === "parts") {
      const item = event.target instanceof Element ? event.target.closest<HTMLElement>("li[data-i]") : null;
      const ring = target.querySelector(".ua-ring")?.getBoundingClientRect();
      const ends = [...target.querySelectorAll(".ua-slice")].map((slice) => Number(slice.getAttribute("data-to")));
      const i = item ? Number(item.dataset.i)
        : ring ? sliceAt(event.clientX - ring.left - ring.width / 2, event.clientY - ring.top - ring.height / 2, ring.width, ends) : -1;
      if (i < 0) hide();
      else show(target, i, false, item);
      return;
    }
    const kind = target.dataset.uaRead === "cost" ? "cost" : "lines";
    const area = (kind === "cost" ? target.querySelector<HTMLElement>(".ua-bars") ?? target : target).getBoundingClientRect();
    show(target, dayAt(kind, event.clientX, area.left, area.width, daysOf(target)), false);
  });
  root.addEventListener("pointerout", (event) => {
    if (!chart || chart.contains(event.relatedTarget as Node | null)) return;
    if (document.activeElement === chart && chart.matches(":focus-visible")) return;
    hide();
  });
  root.addEventListener("focusin", (event) => {
    const target = chartOf(event.target);
    if (target && target === event.target && target.matches(":focus-visible")) show(target, firstOf(target), true);
  });
  root.addEventListener("focusout", (event) => { if (chart && event.target === chart) hide(); });
  root.addEventListener("keydown", (event) => {
    const target = chartOf(event.target);
    if (!target || target !== event.target) return;
    const days = daysOf(target), from = target === chart ? at : firstOf(target);
    const next = event.key === "ArrowLeft" ? from - 1 : event.key === "ArrowRight" ? from + 1 : event.key === "Home" ? 0 : event.key === "End" ? days - 1 : null;
    if (next === null) return;
    event.preventDefault();
    show(target, Math.max(0, Math.min(days - 1, next)), true);
  });
  root.addEventListener("scroll", hide, true);
  new MutationObserver(() => { if (chart && !chart.isConnected) hide(); }).observe(root, { childList: true, subtree: true });
}
