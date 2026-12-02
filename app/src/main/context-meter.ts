import { getLocale, t } from "./i18n";
import { partLabel, tokenCount, tokenShort } from "./spend-parts";
import { btn, esc } from "./ui";
import type { ContextRequest, ConversationContext, PromptMakeup, SpendPart } from "./usage-analytics-types";

const percent = (part: number, whole: number): string =>
  new Intl.NumberFormat(getLocale(), { style: "percent", maximumFractionDigits: 0 }).format(whole > 0 ? part / whole : 0);

export function contextSummary(r: ContextRequest): string {
  const size = r.window ? `${tokenShort(r.used)} / ${tokenShort(r.window)}` : t("analysis.tokens", { p0: tokenShort(r.used) });
  return [r.window ? `${t("analysis.contextTitle")} ${percent(r.used, r.window)}` : t("analysis.contextTitle"), size,
    ...(r.prompt > 0 ? [t("analysis.cacheHit", { p0: percent(r.cache_read, r.prompt) })] : [])].join(" · ");
}

export function makeupRows(makeup: PromptMakeup | null): { name: string; tokens: number }[] {
  if (!makeup) return [];
  const leaf = (part: SpendPart, name: string | null, tokens: unknown) =>
    typeof tokens === "number" && tokens > 0 ? [{ name: partLabel(part, name), tokens }] : [];
  const results = Object.entries(makeup.tool_results ?? {}).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return [...leaf("system", null, makeup.system), ...leaf("tools", "builtin", makeup.tools?.builtin),
    ...leaf("tools", "connected", makeup.tools?.connected), ...leaf("skills", null, makeup.skills),
    ...leaf("memory", null, makeup.memory), ...leaf("messages", null, makeup.messages),
    ...results.flatMap(([name, tokens]) => leaf("tool_results", name, tokens)), ...leaf("harness", null, makeup.harness)];
}

export function requestRows(r: ContextRequest): { name: string; tokens: number }[] {
  return ([["analysis.cacheRead", r.cache_read], ["analysis.cacheWrite", r.cache_write], ["analysis.cacheWriteLong", r.cache_write_long],
    ["analysis.input", r.input], ["analysis.output", r.output], ["analysis.reasoning", r.reasoning]] as const)
    .filter(([, tokens]) => tokens > 0).map(([key, tokens]) => ({ name: t(key), tokens }));
}

const listHTML = (title: string, rows: { name: string; tokens: number }[]): string => rows.length
  ? `<section><p class="context-head">${esc(title)}</p><dl>${rows.map((row) => `<div><dt>${esc(row.name)}</dt><dd class="num">${esc(tokenCount(row.tokens))}</dd></div>`).join("")}</dl></section>`
  : "";

export function contextMeterHTML(r: ContextRequest, open: boolean): string {
  const detail = open
    ? `<div class="context-detail" id="context-detail">${listHTML(t("analysis.promptTitle"), makeupRows(r.makeup))}` +
      `${listHTML(t("analysis.requestTitle"), requestRows(r))}` +
      `${r.makeup?.estimated ? `<p class="context-note">${esc(t("analysis.estimated"))}</p>` : ""}</div>`
    : "";
  return `<div class="quota-chip context-chip"><span>${esc(contextSummary(r))}</span>` +
    btn(esc(t("analysis.details")), "sm", ` data-act="context-detail" aria-expanded="${open}"${open ? ' aria-controls="context-detail"' : ""}`) +
    `</div>${detail}`;
}

export interface ContextMeter {
  el: HTMLElement;
  read(conversation: number | undefined, stamp: string): void;
}

export function createContextMeter(o: { usageContext(conversation: number): Promise<ConversationContext> }): ContextMeter {
  const el = document.createElement("div");
  el.className = "context-meter";
  el.hidden = true;
  let open = false, shown: ContextRequest | null = null, conversation: number | undefined, stamp = "", asked = 0;
  function draw(): void {
    const focused = el.contains(document.activeElement);
    el.hidden = shown === null;
    el.innerHTML = shown ? contextMeterHTML(shown, open) : "";
    if (focused) el.querySelector<HTMLElement>('[data-act="context-detail"]')?.focus({ preventScroll: true });
  }
  el.addEventListener("click", (event) => {
    if (!(event.target as Element).closest('[data-act="context-detail"]')) return;
    open = !open;
    draw();
  });
  return {
    el,
    read(next, nextStamp) {
      if (next === conversation && nextStamp === stamp) return;
      if (next !== conversation) { shown = null; open = false; draw(); }
      conversation = next;
      stamp = nextStamp;
      const mine = ++asked;
      if (next === undefined) return;
      void o.usageContext(next).then((reading) => {
        if (mine !== asked || reading.conversation_id !== conversation) return;
        shown = reading.request;
        draw();
      }, () => {});
    },
  };
}
