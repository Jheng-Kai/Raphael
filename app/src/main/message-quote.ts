import { newestMatch } from "./conversation";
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

const lettersOf = (text: string): string => text.replace(/[^\p{L}\p{N}]+/gu, "");
export function quotedTurn<T>(turns: readonly T[], textsOf: (turn: T) => readonly string[], quote: string): T | undefined {
  const letters = /[\n\t]/.test(quote) ? lettersOf(quote) : "";
  let near: T | undefined;
  return newestMatch(turns, turn => {
    const texts = textsOf(turn);
    if (letters && !near && texts.some(text => lettersOf(text).includes(letters))) near = turn;
    return texts.some(text => text.includes(quote));
  }) ?? near;
}

export function selectionQuote(options: {
  host: HTMLElement; thread: HTMLElement; active: () => boolean;
  author: (message: HTMLElement) => string; onQuote: (quote: MessageQuote) => void;
}): () => void {
  const { host, thread } = options;
  const pill = document.createElement("button");
  pill.type = "button";
  pill.className = "btn quote-pill";
  pill.hidden = true;
  host.append(pill);
  let selected: MessageQuote | null = null;
  const hide = (): void => { pill.hidden = true; selected = null; };
  const messageOf = (node: Node | null): HTMLElement | null =>
    (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>(".bubble, .message-text") ?? null;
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
  document.addEventListener("selectionchange", update);
  thread.addEventListener("pointerup", update);
  thread.addEventListener("keyup", event => {
    if (!event.altKey && !event.metaKey && !["Alt", "Meta", "Escape", "[", "]"].includes(event.key)) update();
  });
  host.addEventListener("scroll", hide, true);
  document.addEventListener("keydown", event => { if (event.key === "Escape") hide(); });
  document.addEventListener("pointerdown", event => { if (!pill.contains(event.target as Node)) hide(); });
  return hide;
}
