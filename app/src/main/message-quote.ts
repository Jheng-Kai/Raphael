import { bindNavLayer } from "./nav-layers";
import { t } from "./i18n";
import { quotedPicture, quotedVideo } from "./picture-message";
import type { MessageQuote, RoomMessage } from "./types";
import { esc, ico, iconButton, patchHTML } from "./ui";

export const QUOTE_MAX_CHARS = 20_000;

function passage(quote: MessageQuote, room: boolean, draft: boolean) {
  const picture = quotedPicture(quote.text), video = !picture && quotedVideo(quote.text);
  const thumb = picture ? `<img class="quote-thumb" data-attachment="${esc(picture.id)}" alt="">`
    : video ? `<span class="quote-thumb quote-mark" aria-hidden="true"><video muted playsinline preload="metadata" data-attachment="${esc(video.id)}"></video>${ico("play")}</span>` : "";
  const text = picture ? t("chat.image") : video ? t("chat.video") : quote.text;
  const author = room && quote.author ? `<span class="quote-author">${esc(quote.author)}</span> ` : "";
  const words = `<span class="quote-text">${esc(text)}</span>`;
  const line = draft ? t("chat.quoted", { p0: words }) : words;
  return { text, mark: thumb ? " has-picture" : "", html: `${thumb}<span class="quote-passage">${author}${line}</span>` };
}

export function quoteHTML(quote: MessageQuote, jump = false, source?: RoomMessage["reply_reference"]): string {
  const { text, mark, html } = passage(quote, !!source, false);
  const extra = `${mark}${source ? " room-quote" : ""}${source?.unavailable ? " is-missing" : ""}`;
  if (!jump || source?.unavailable) return `<span class="message-quote${extra}">${html}</span>`;
  const target = source ? `data-room-act="jump-reply" data-message="${source.message_id}" aria-label="${esc(t("rooms.replyTo", { p0: quote.author }) + (text ? `: ${text}` : ""))}"`
    : 'data-act="jump-quote"';
  return `<button type="button" class="message-quote${extra}" ${target}>${html}</button>`;
}

export function mountComposerQuote(composer: HTMLElement, clear: () => void, room = false) {
  const row = composer.querySelector<HTMLElement>(".cmp-quote")!;
  row.addEventListener("click", event => {
    if (!(event.target as Element).closest('[data-act="remove-quote"]')) return;
    event.stopPropagation();
    clear();
  });
  return (quote?: MessageQuote): void => {
    row.hidden = !quote;
    if (!quote) { row.replaceChildren(); return; }
    const { mark, html } = passage(quote, room, true);
    patchHTML(row, ico("reply") + `<span class="message-quote${mark}" role="group" aria-label="${esc(quote.author)}">${html}</span>` +
      iconButton("x", t("chat.removeQuote"), ' data-act="remove-quote"').replace(" title=", " data-tooltip="));
  };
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

export function showQuoted(turn: Element | null, quote: string): void {
  const passages = turn ? [...turn.querySelectorAll(".bubble, .message-text"), ...turn.querySelectorAll(".message-text > *")] : [];
  const words = quoteMatch(passages, node => [node.textContent ?? ""], quote);
  (words?.turn ?? turn)?.scrollIntoView({ block: "center" });
}

export function selectionQuote(options: {
  host: HTMLElement; thread: HTMLElement; active: () => boolean;
  author: (message: HTMLElement) => string; onQuote: (quote: MessageQuote, source: HTMLElement) => void; side?: (quote: MessageQuote) => void;
}): { hide(): void; dispose(): void } {
  const { host, thread } = options;
  const pill = document.createElement("div");
  pill.className = "quote-pill";
  pill.setAttribute("role", "group");
  pill.hidden = true;
  host.append(pill);
  let selected: { quote: MessageQuote; message: HTMLElement } | null = null;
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
    if (!text || [...text].length > QUOTE_MAX_CHARS) { hide(); return; }
    const range = selection.getRangeAt(0), rects = Array.from(range.getClientRects());
    const end = rects[rects.length - 1];
    if (!end) { hide(); return; }
    selected = { quote: { text, author: options.author(message) }, message };
    const button = (action: string, label: string) => `<button type="button" class="btn quote-action" data-quote-action="${action}"><span>${esc(label)}</span></button>`;
    patchHTML(pill, (options.side ? button("side", t("chat.askSide")) : "") + button("quote", t("chat.quote")));
    if (pill.hidden) bindNavLayer(pill, hide);
    pill.hidden = false;
    const size = pill.getBoundingClientRect();
    const top = Math.min(...rects.map(rect => rect.top)) - Math.max(size.height, 32) - 8;
    if (top < 4 || end.top >= window.innerHeight) { hide(); return; }
    pill.style.top = `${top}px`;
    pill.style.left = `${Math.max(8, Math.min(window.innerWidth - Math.max(size.width, 74) - 8, end.right - Math.max(size.width, 74)))}px`;
  };
  pill.addEventListener("pointerdown", event => event.preventDefault());
  pill.addEventListener("click", event => {
    const action = (event.target as Element).closest<HTMLElement>("[data-quote-action]")?.dataset.quoteAction;
    if (!selected || !action) return;
    const { quote, message } = selected;
    hide();
    document.getSelection()?.removeAllRanges();
    if (action === "side") options.side?.(quote);
    else options.onQuote(quote, message);
  });
  const controller = new AbortController(), { signal } = controller;
  document.addEventListener("selectionchange", update, { signal });
  thread.addEventListener("pointerup", update, { signal });
  thread.addEventListener("keyup", event => {
    if (!event.altKey && !event.metaKey && !["Alt", "Meta", "Escape", "[", "]"].includes(event.key)) update();
  }, { signal });
  host.addEventListener("scroll", hide, { capture: true, signal });
  window.addEventListener("resize", hide, { signal });
  document.addEventListener("keydown", event => {
    if (pill.hidden) return;
    if (event.key === "Escape") { hide(); return; }
    if (event.key !== "Tab" || pill.contains(document.activeElement)) return;
    event.preventDefault();
    pill.querySelector<HTMLButtonElement>(event.shiftKey ? "button:last-child" : "button")?.focus({ preventScroll: true });
  }, { signal });
  pill.addEventListener("focusout", event => { if (!pill.contains(event.relatedTarget as Node | null)) hide(); }, { signal });
  document.addEventListener("pointerdown", event => { if (!pill.contains(event.target as Node)) hide(); }, { signal });
  return { hide, dispose() { controller.abort(); pill.remove(); } };
}
