import { bindNavLayer } from "./nav-layers";
import { t } from "./i18n";
import { quotedPicture, quotedVideo } from "./picture-message";
import type { MessageQuote } from "./types";
import { esc, ico } from "./ui";

export const QUOTE_MAX_CHARS = 20_000;

export function quoteHTML(quote: MessageQuote, jump = false): string {
  const tag = jump ? 'button type="button" data-act="jump-quote"' : "span";
  const picture = quotedPicture(quote.text);
  const video = picture ? null : quotedVideo(quote.text);
  const shown = picture ? `<img class="quote-thumb" data-attachment="${esc(picture.id)}" alt=""><span class="quote-text">${esc(t("chat.image"))}</span>`
    : video ? `<span class="quote-thumb quote-mark" aria-hidden="true">${ico("play")}</span><span class="quote-text">${esc(t("chat.video"))}</span>`
      : `<span class="quote-text">${esc(quote.text)}</span>`;
  return `<${tag} class="message-quote${picture || video ? " has-picture" : ""}"><span class="quote-author">${esc(quote.author)}</span>${shown}</${jump ? "button" : "span"}>`;
}

const separated = (text: string): string => text.replace(/[,|][^\S\r\n]+|\t+/g, "\t")
  .replace(/[^\S\r\n\t]+/g, " ").replace(/ *[\r\n]+ */g, "\n").trim();
const spaced = (text: string): string => text.replace(/[\s|]+/g, " ");
const looseWords = (text: string): string => text.replace(/(?<!\p{N}),|,(?!\p{N})/gu, "")
  .replace(/[^\p{L}\p{N}\p{Sc}\p{Pd}+.,−%‰٪％＋．٫]+/gu, " ").replace(/(?<!\p{N}) | (?!\p{N})/gu, "");
const amountMark = /[\p{N}\p{Sc}\p{Pd}+−%‰٪％＋]/u;
function continuesAmount(text: string, at: number, step: number): boolean {
  const next = text.charAt(at);
  return amountMark.test(next) || /[.,．٫]/.test(next) && /\p{N}/u.test(text.charAt(at + step));
}

function containsQuote(text: string, quote: string): boolean {
  if (!quote) return false;
  for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + 1)) {
    if (/^\p{N}/u.test(quote) && continuesAmount(text, at - 1, -1)) continue;
    if (/\p{N}$/u.test(quote) && continuesAmount(text, at + quote.length, 1)) continue;
    return true;
  }
  return false;
}

export function quoteMatch<T>(turns: readonly T[], textsOf: (turn: T) => readonly string[], quote: string) {
  const cells = separated(quote), words = spaced(cells), loose = /[\n\t]/.test(quote) ? looseWords(quote) : "";
  let best: { turn: T; rank: number } | undefined;
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]!;
    for (const text of textsOf(turn)) {
      if (containsQuote(text, quote)) return { turn, rank: 4 };
      if (!cells || best?.rank === 3) continue;
      const candidate = separated(text);
      if (containsQuote(candidate, cells)) best = { turn, rank: 3 };
      else if ((best?.rank ?? 0) < 2 && containsQuote(spaced(candidate), words)) best = { turn, rank: 2 };
      else if (loose && !best && containsQuote(looseWords(text), loose)) best = { turn, rank: 1 };
    }
  }
  return best;
}

export function quotedTurn<T>(turns: readonly T[], textsOf: (turn: T) => readonly string[], quote: string): T | undefined {
  return quoteMatch(turns, textsOf, quote)?.turn;
}

export function selectionQuote(options: {
  host: HTMLElement; thread: HTMLElement; active: () => boolean;
  author: (message: HTMLElement) => string; onQuote: (quote: MessageQuote) => void;
}): { hide(): void; dispose(): void } {
  const { host, thread } = options;
  const pill = document.createElement("button");
  pill.type = "button";
  pill.className = "btn quote-pill";
  pill.hidden = true;
  host.append(pill);
  let selected: MessageQuote | null = null;
  const hide = (): void => { pill.hidden = true; selected = null; };
  const messageOf = (node: Node | null): HTMLElement | null => {
    const el = node instanceof Element ? node : node?.parentElement;
    return el?.closest<HTMLElement>(".bubble, .ans") ?? el?.closest<HTMLElement>(".message-text") ?? null;
  };
  const update = (): void => {
    const focused = document.activeElement;
    if (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement || (focused as HTMLElement | null)?.isContentEditable) { hide(); return; }
    const selection = document.getSelection();
    if (!options.active() || !selection || selection.isCollapsed || selection.rangeCount !== 1) { hide(); return; }
    const message = messageOf(selection.anchorNode);
    if (!message || !thread.contains(message) || messageOf(selection.focusNode) !== message) { hide(); return; }
    const text = selection.toString().trim();
    if (!text || text.length > QUOTE_MAX_CHARS) { hide(); return; }
    const range = selection.getRangeAt(0), rects = Array.from(range.getClientRects());
    const end = rects[rects.length - 1];
    if (!end) { hide(); return; }
    selected = { text, author: options.author(message) };
    pill.innerHTML = ico("copy") + `<span>${esc(t("chat.quote"))}</span>`;
    if (pill.hidden) bindNavLayer(pill, hide);
    pill.hidden = false;
    const size = pill.getBoundingClientRect();
    const top = Math.min(...rects.map(rect => rect.top)) - Math.max(size.height, 32) - 8;
    if (top < 4 || end.top >= window.innerHeight) { hide(); return; }
    pill.style.top = `${top}px`;
    pill.style.left = `${Math.max(8, Math.min(window.innerWidth - Math.max(size.width, 74) - 8, end.right - Math.max(size.width, 74)))}px`;
  };
  pill.addEventListener("pointerdown", event => event.preventDefault());
  pill.addEventListener("click", () => {
    if (selected) options.onQuote(selected);
    hide();
  });
  const controller = new AbortController(), { signal } = controller;
  document.addEventListener("selectionchange", update, { signal });
  thread.addEventListener("pointerup", update, { signal });
  thread.addEventListener("keyup", event => {
    if (!event.altKey && !event.metaKey && !["Alt", "Meta", "Escape", "[", "]"].includes(event.key)) update();
  }, { signal });
  host.addEventListener("scroll", hide, { capture: true, signal });
  document.addEventListener("keydown", event => { if (event.key === "Escape") hide(); }, { signal });
  document.addEventListener("pointerdown", event => { if (!pill.contains(event.target as Node)) hide(); }, { signal });
  return { hide, dispose() { controller.abort(); pill.remove(); } };
}
