import "./context-analysis.css";
import { percent, requestRows } from "./context-meter";
import { getLocale, t } from "./i18n";
import { partLabel, tokenCount, tokenShort } from "./spend-parts";
import { esc, ico } from "./ui";
import type { ContextRequest } from "./usage-analytics-types";

export type ContextPart = "messages" | "tool_results" | "system" | "builtin" | "connected" | "skills" | "memory" | "harness" | "unknown";
export interface ContextShare { key: ContextPart; name: string; tokens: number; items: { name: string; tokens: number }[] }

const count = (n: unknown): number => (typeof n === "number" && n > 0 ? n : 0);

export function contextShares(r: ContextRequest): ContextShare[] {
  const m = r.makeup ?? {};
  const items = Object.entries(m.tool_results ?? {}).filter(([, n]) => count(n) > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, tokens]) => ({ name: name === "other" ? t("usage.other") : name, tokens }));
  const part = (key: ContextPart, name: string, tokens: number, list: ContextShare["items"] = []): ContextShare => ({ key, name, tokens, items: list });
  const prompt = [
    part("messages", partLabel("messages", null), count(m.messages)),
    part("tool_results", t("analysis.toolResults"), items.reduce((n, item) => n + item.tokens, 0), items),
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

export interface ContextAnalysisOptions { model(ref: string): string; toolsOpen: boolean }

export function contextAnalysisHTML(r: ContextRequest, o: ContextAnalysisOptions): string {
  const shares = contextShares(r);
  const whole = Math.max(r.window ?? 0, r.used);
  const free = r.window ? Math.max(0, r.window - r.used) : 0;
  const of = (tokens: number): string => percent(tokens, whole, 1);
  const cell = (tokens: number): string => `<span class="num">${esc(tokenCount(tokens))}</span><span class="num cx-pct">${esc(of(tokens))}</span>`;
  const rows = shares.map((share) => {
    if (!share.items.length) return `<li data-c="${share.key}"><i aria-hidden="true"></i><span class="cx-name">${esc(share.name)}</span>${cell(share.tokens)}</li>`;
    const toggle = `<button type="button" class="btn cx-open" data-det="cx-tools" data-k="cx-tools" aria-expanded="${o.toolsOpen}"` +
      `${o.toolsOpen ? ' aria-controls="cx-tools"' : ""}>${ico(o.toolsOpen ? "down" : "right")}<span class="cx-name">${esc(share.name)}</span></button>`;
    const list = o.toolsOpen
      ? `<ul class="cx-items" id="cx-tools">${share.items.map((item) => `<li><span class="cx-name">${esc(item.name)}</span>${cell(item.tokens)}</li>`).join("")}</ul>`
      : "";
    return `<li data-c="${share.key}"><i aria-hidden="true"></i>${toggle}${cell(share.tokens)}${list}</li>`;
  }).join("");
  const freeRow = r.window ? `<li data-c="free"><i aria-hidden="true"></i><span class="cx-name">${esc(t("analysis.free"))}</span>${cell(free)}</li>` : "";
  const marked = r.window && r.summarize_at && r.summarize_at < r.window ? r.summarize_at : null;
  const bar = `<div class="cx-track" aria-hidden="true"><div class="cx-bar">` +
    shares.map((share) => `<i data-c="${share.key}" style="width:${width(share.tokens, whole)}%"></i>`).join("") +
    `</div>${marked ? `<span class="cx-mark" style="left:${width(marked, whole)}%"></span>` : ""}</div>`;
  const when = new Intl.DateTimeFormat(getLocale(), { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(r.at_ms);
  const sum = r.window
    ? `<strong class="num">${esc(percent(r.used, r.window))}</strong><span>${esc(t("analysis.used", { p0: tokenShort(r.used), p1: tokenShort(r.window) }))}</span>`
    : `<strong class="num">${esc(t("analysis.tokens", { p0: tokenShort(r.used) }))}</strong>`;
  const context = `<section data-k="cx-context"><div class="mb-dh"><span>${esc(t("analysis.contextTitle"))}</span></div>` +
    `<div class="mb-card cx-card"><div class="cx-sum">${sum}</div>` +
    `<p class="cx-meta">${esc([r.model ? o.model(r.model) : "", when].filter(Boolean).join(" · "))}</p>${bar}` +
    (marked ? `<p class="cx-note"><i class="cx-mark-key" aria-hidden="true"></i>${esc(t("analysis.summarizeAt", { p0: tokenShort(marked) }))}</p>` : "") +
    `<ul class="cx-rows">${rows}${freeRow}</ul>` +
    (r.makeup?.estimated ? `<p class="cx-note">${esc(t("analysis.estimated"))}</p>` : "") + `</div></section>`;
  const request = requestRows(r);
  const prompted = (key: string): boolean => ["read", "write", "write_long", "input"].includes(key);
  const cached = request.filter((row) => prompted(row.key));
  const requestCard = request.length
    ? `<section data-k="cx-request"><div class="mb-dh"><span>${esc(t("analysis.requestTitle"))}</span></div><div class="mb-card cx-card">` +
      (r.prompt > 0 ? `<div class="cx-sum"><span>${esc(t("analysis.cacheHit", { p0: percent(r.cache_read, r.prompt) }))}</span></div>` +
        `<div class="cx-track" aria-hidden="true"><div class="cx-bar">${cached.map((row) => `<i data-c="${row.key}" style="width:${width(row.tokens, r.prompt)}%"></i>`).join("")}</div></div>` : "") +
      `<ul class="cx-rows">${request.map((row) => `<li data-c="${row.key}"><i aria-hidden="true"></i><span class="cx-name">${esc(row.name)}</span>` +
        `<span class="num">${esc(tokenCount(row.tokens))}</span><span class="num cx-pct">${prompted(row.key) ? esc(percent(row.tokens, r.prompt, 1)) : ""}</span></li>`).join("")}</ul></div></section>`
    : "";
  return context + requestCard;
}

export function contextWaitHTML(reading: ContextRequest | null | undefined): string {
  const head = `<section data-k="cx-context"><div class="mb-dh"><span>${esc(t("analysis.contextTitle"))}</span></div>`;
  if (reading === undefined) return head + `<div class="mb-card mb-card-wait"><span class="spin" role="status" aria-label="${esc(t("common.loading"))}"></span></div></section>`;
  return head + `<p class="mb-card mp-empty">${esc(t("analysis.noRequest"))}</p></section>`;
}
