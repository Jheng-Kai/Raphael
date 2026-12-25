import "./context-analysis.css";
import { getLocale, t } from "./i18n";
import { partLabel, tokenCount, tokenShort } from "./spend-parts";
import { esc } from "./ui";
import { scaleTop } from "./usage-analysis";
import type { ContextRequest } from "./usage-analytics-types";

export const percent = (part: number, whole: number, digits = 0): string =>
  new Intl.NumberFormat(getLocale(), { style: "percent", maximumFractionDigits: digits }).format(whole > 0 ? part / whole : 0);

export type RequestPart = "read" | "write" | "write_long" | "input" | "output" | "reasoning";

export function requestRows(r: ContextRequest): { key: RequestPart; name: string; tokens: number }[] {
  return ([["read", "analysis.cacheRead", r.cache_read], ["write", "analysis.cacheWrite", r.cache_write],
    ["write_long", "analysis.cacheWriteLong", r.cache_write_long], ["input", "analysis.input", r.input],
    ["output", "analysis.output", r.output], ["reasoning", "analysis.reasoning", r.reasoning]] as const)
    .filter(([, , tokens]) => tokens > 0).map(([key, word, tokens]) => ({ key, name: t(word), tokens }));
}

export type ContextPart = "messages" | "tool_results" | "system" | "builtin" | "connected" | "skills" | "memory" | "harness" | "unknown";
export interface ContextShare { key: ContextPart; name: string; tokens: number }

const count = (n: unknown): number => (typeof n === "number" && n > 0 ? n : 0);

export function contextShares(r: ContextRequest): ContextShare[] {
  const m = r.makeup ?? {};
  const part = (key: ContextPart, name: string, tokens: number): ContextShare => ({ key, name, tokens });
  const prompt = [
    part("messages", partLabel("messages", null), count(m.messages)),
    part("tool_results", t("analysis.toolResults"), Object.values(m.tool_results ?? {}).reduce((n, tokens) => n + count(tokens), 0)),
    part("system", partLabel("system", null), count(m.system)),
    part("builtin", partLabel("tools", "builtin"), count(m.tools?.builtin)),
    part("connected", partLabel("tools", "connected"), count(m.tools?.connected)),
    part("skills", partLabel("skills", null), count(m.skills)),
    part("memory", partLabel("memory", null), count(m.memory)),
    part("harness", partLabel("harness", null), count(m.harness)),
  ];
  const counted = prompt.reduce((n, share) => n + share.tokens, 0);
  prompt[0].tokens += count(r.output);
  return [...prompt, part("unknown", partLabel("unknown", null), Math.max(0, r.prompt - counted))].filter((share) => share.tokens > 0);
}

const width = (n: number, whole: number): string => (whole > 0 ? Math.min(100, (n / whole) * 100) : 0).toFixed(2);
const when = (ms: number): string =>
  new Intl.DateTimeFormat(getLocale(), { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(ms);
const head = (key: string, title: string): string => `<section data-k="${key}"><div class="mb-dh"><span>${esc(title)}</span></div>`;

export interface ContextAnalysisOptions { model(ref: string): string }

function contextHTML(r: ContextRequest, o: ContextAnalysisOptions): string {
  const shares = contextShares(r);
  const whole = Math.max(r.limit, r.used);
  const cell = (tokens: number): string => `<span class="num">${esc(tokenCount(tokens))}</span><span class="num cx-pct">${esc(percent(tokens, r.limit, 1))}</span>`;
  const row = (key: string, name: string, tokens: number): string =>
    `<li data-c="${key}"><i aria-hidden="true"></i><span class="cx-name">${esc(name)}</span>${cell(tokens)}</li>`;
  const free = r.limit - r.used;
  const over = r.used > r.limit;
  const bar = `<div class="cx-track" aria-hidden="true"><div class="cx-bar">` +
    shares.map((share) => `<i data-c="${share.key}" style="width:${width(share.tokens, whole)}%"></i>`).join("") +
    `</div>${over ? `<span class="cx-mark" style="left:${width(r.limit, whole)}%"></span>` : ""}</div>`;
  const [kind, brain] = (r.model ?? "").split(":");
  const why = [
    t(r.window_default ? "analysis.windowDefault" : "analysis.window", { p0: tokenShort(r.window) }),
    t("analysis.limitRule", { p0: percent(r.limit_share, 1) }),
    t(kind !== "cli" ? "analysis.limitApi" : brain === "claude" || brain === "codex" ? "analysis.limitCliSelf" : "analysis.limitCli"),
    ...(r.conversation_limit ? [t("analysis.summarizeAt", { p0: tokenShort(r.conversation_limit) })] : []),
  ];
  const whyHTML = `<ul class="cx-why">${why.map((line) => `<li>${esc(line)}</li>`).join("")}</ul>`;
  const model = r.model ? o.model(r.model) : "";
  if (r.after) {
    return head("cx-context", t("analysis.contextTitle")) +
      `<div class="mb-card cx-card"><p class="cx-meta">${esc([model, t("analysis.compactedAt"), when(r.after.at_ms)].filter(Boolean).join(" · "))}</p>` +
      `<p class="cx-note" data-cx-after>${esc(t("analysis.afterNote"))}</p>${whyHTML}</div></section>`;
  }
  return head("cx-context", t("analysis.contextTitle")) +
    `<div class="mb-card cx-card"><div class="cx-sum"><strong class="num">${esc(percent(r.used, r.limit))}</strong>` +
    `<span>${esc(t("analysis.usedOfLimit", { p0: tokenShort(r.used), p1: tokenShort(r.limit) }))}</span></div>` +
    `<p class="cx-meta">${esc([model, when(r.at_ms)].filter(Boolean).join(" · "))}</p>${bar}` +
    (over ? `<p class="cx-note"><i class="cx-mark-key" aria-hidden="true"></i>${esc(t("analysis.limitMark", { p0: tokenShort(r.limit) }))}</p>` : "") +
    `<ul class="cx-rows">${shares.map((share) => row(share.key, share.name, share.tokens)).join("")}` +
    `${free > 0 ? row("free", t("analysis.free"), free) : ""}</ul>` + whyHTML +
    (r.makeup?.estimated ? `<p class="cx-note">${esc(t("analysis.estimated"))}</p>` : "") + `</div></section>`;
}

function trendHTML(r: ContextRequest): string {
  const points = r.history;
  if (points.length < 2) return "";
  const most = Math.max(...points.map((point) => point.used));
  const near = most * 2 >= r.limit;
  const top = scaleTop(Math.max(most, near ? r.limit : 0) * 1.05);
  const x = (i: number): string => ((i / (points.length - 1)) * 600).toFixed(1);
  const y = (n: number): string => (156 - (n / top) * 140).toFixed(1);
  const trace = (values: number[]): string => values.map((n, i) => `${x(i)},${y(n)}`).join(" ");
  const line = (key: string, values: number[], words: string[], drawn = true): string =>
    `<polyline data-s="${key}" data-v="${esc(JSON.stringify(words))}" points="${drawn ? trace(values) : ""}"></polyline>`;
  const used = points.map((point) => point.used);
  const read = points.map((point) => point.cache_read);
  const limit = points.map(() => r.limit);
  const marks = r.compactions.map((at) => points.findIndex((point) => point.at_ms >= at)).filter((i) => i > 0);
  const legend = [["1", t("analysis.contextTitle"), tokenShort(r.used)], ["3", t("analysis.cacheRead"), tokenShort(r.cache_read)],
    ["limit", t("analysis.limit"), tokenShort(r.limit)]];
  const compacted = marks.length
    ? `<p class="cx-note" data-cx-compacted><i class="cx-compacted-key" aria-hidden="true"></i>${esc(t("analysis.compacted", { p0: new Intl.NumberFormat(getLocale()).format(marks.length) }))}</p>` : "";
  return head("cx-trend", t("analysis.trendTitle")) +
    `<div class="mb-card cx-card"><div class="cx-sum"><strong class="num">${esc(tokenShort(most))}</strong>` +
    `<span>${esc(t("analysis.trendSum", { p0: points.length }))}</span></div>` +
    `<div class="ua-linebox" role="img" aria-label="${esc(t("analysis.trendChart"))}" tabindex="0" data-ua-read="lines" data-k="cx-read-trend"` +
    ` data-days="${esc(JSON.stringify(points.map((point) => when(point.at_ms))))}">` +
    [top / 2, top].map((n) => `<span class="cx-tick num" style="top:${((Number(y(n)) / 160) * 100).toFixed(2)}%" aria-hidden="true">${esc(tokenShort(n))}</span>`).join("") +
    `<svg class="ua-lines" viewBox="0 0 600 160" preserveAspectRatio="none" aria-hidden="true">` +
    `<line class="ua-base" x1="0" y1="156" x2="600" y2="156"></line>` +
    [top / 2, top].map((n) => `<line class="ua-base" x1="0" y1="${y(n)}" x2="600" y2="${y(n)}"></line>`).join("") +
    `<polygon class="cx-area" data-s="1" points="${x(0)},156 ${trace(used)} ${x(points.length - 1)},156"></polygon>` +
    marks.map((i) => `<line class="cx-compacted" x1="${x(i - 0.5)}" y1="8" x2="${x(i - 0.5)}" y2="156"></line>`).join("") +
    line("limit", limit, limit.map((n) => tokenCount(n)), near) +
    line("3", read, read.map((n, i) => `${tokenCount(n)} · ${percent(n, points[i].used)}`)) +
    line("1", used, used.map((n) => `${tokenCount(n)} · ${percent(n, r.limit)}`)) + `</svg></div>` +
    `<div class="ua-ends" aria-hidden="true"><span>${esc(when(points[0].at_ms))}</span><span>${esc(when(points[points.length - 1].at_ms))}</span></div>` +
    `<ul class="ua-legend">${legend.map(([key, name, value]) => `<li data-s="${key}"><i aria-hidden="true"></i><span class="ua-lname">${esc(name)}</span><strong class="num">${esc(value)}</strong></li>`).join("")}</ul>` +
    compacted + `</div></section>`;
}

function requestHTML(r: ContextRequest): string {
  const request = requestRows(r);
  if (!request.length) return "";
  const prompted = (key: string): boolean => ["read", "write", "write_long", "input"].includes(key);
  const cached = request.filter((row) => prompted(row.key));
  const rest = request.filter((row) => !prompted(row.key));
  const cells = (row: (typeof request)[number]): string => `<span class="cx-name">${esc(row.name)}</span><span class="num">${esc(tokenCount(row.tokens))}</span>` +
    `<span class="num cx-pct">${prompted(row.key) ? esc(percent(row.tokens, r.prompt, 1)) : ""}</span>`;
  return head("cx-request", t("analysis.requestTitle")) + `<div class="mb-card cx-card">` +
    (r.prompt > 0 ? `<div class="cx-sum"><strong class="num">${esc(percent(r.cache_read, r.prompt, 1))}</strong><span>${esc(t("analysis.cacheHit", { p0: "" }).trim())}</span></div>` +
      `<div class="cx-track" aria-hidden="true"><div class="cx-bar">${cached.map((row) => `<i data-c="${row.key}" style="width:${width(row.tokens, r.prompt)}%"></i>`).join("")}</div></div>` : "") +
    (cached.length ? `<ul class="cx-rows">${cached.map((row) => `<li data-c="${row.key}"><i aria-hidden="true"></i>${cells(row)}</li>`).join("")}</ul>` : "") +
    (rest.length ? `<ul class="cx-rows cx-out">${rest.map((row) => `<li data-c="${row.key}">${cells(row)}</li>`).join("")}</ul>` : "") + `</div></section>`;
}

export function contextAnalysisHTML(r: ContextRequest, o: ContextAnalysisOptions): string {
  return contextHTML(r, o) + trendHTML(r) + requestHTML(r);
}

export function contextWaitHTML(reading: ContextRequest | null | undefined): string {
  const top = head("cx-context", t("analysis.contextTitle"));
  if (reading === undefined) return top + `<div class="mb-card mb-card-wait"><span class="spin" role="status" aria-label="${esc(t("common.loading"))}"></span></div></section>`;
  return top + `<p class="mb-card mp-empty">${esc(t("analysis.noRequest"))}</p></section>`;
}
