import { t } from "./i18n";
import { btn, esc } from "./ui";

export function messageExpandHTML(text: string, expanded: boolean): string {
  const likelyLong = text.length > 600 || text.split("\n").length > 8;
  return btn(esc(t(expanded ? "chat.showLess" : "chat.showAll")), "sm message-expand", ` data-act="expand-message" aria-expanded="${expanded}"${expanded || likelyLong ? "" : " hidden"}`);
}

const measured = new WeakSet<HTMLElement>();
const SHORT_MESSAGE = 100;

export interface PreviewScope {
  turns: HTMLElement[];
  visible?: { turns: HTMLElement[]; top: number; bottom: number };
}

function previews(turn: HTMLElement): HTMLElement[] {
  return turn.matches("[data-expandable]") ? [turn] : [...turn.querySelectorAll<HTMLElement>("[data-expandable]")];
}

function scopedPreviews({ turns, visible }: PreviewScope): HTMLElement[] {
  const messages = turns.flatMap(previews);
  if (visible) {
    for (const message of visible.turns.flatMap(previews)) {
      const box = message.getBoundingClientRect();
      if (box.bottom > visible.top && box.top < visible.bottom) messages.push(message);
    }
  }
  return messages;
}

export function measureMessagePreviews(root: HTMLElement, { all = false, scope }: { all?: boolean; scope?: PreviewScope } = {}): void {
  if (!scope && root.closest("[data-dragging]")) return;
  const messages = scope ? scopedPreviews(scope) : root.querySelectorAll<HTMLElement>("[data-expandable]");
  const updates: (() => void)[] = [];
  for (const message of messages) {
    if (message.classList.contains("is-search-expanded") || (!all && measured.has(message)) || message.closest("li[data-far]")) continue;
    const text = message.querySelector<HTMLElement>(".message-text");
    const toggle = message.querySelector<HTMLButtonElement>('[data-act="expand-message"]');
    if (!text || !toggle) continue;
    const words = text.textContent ?? "";
    if (words.length <= SHORT_MESSAGE && !words.includes("\n") && text.childElementCount < 2 && !text.querySelector("br, li, blockquote, img, svg, details, table, pre, .rich-block")) {
      measured.add(message);
      if (!toggle.hidden) updates.push(() => { toggle.hidden = true; });
      continue;
    }
    const height = text.clientHeight;
    if (height <= 0) continue;
    measured.add(message);
    const expanded = message.classList.contains("is-expanded");
    const clipped = !expanded && text.scrollHeight > height + 1;
    if (message.classList.contains("is-clipped") !== clipped) updates.push(() => message.classList.toggle("is-clipped", clipped));
    const hidden = !expanded && !clipped;
    if (toggle.hidden !== hidden) updates.push(() => { toggle.hidden = hidden; });
  }
  for (const update of updates) update();
}

export function messagePreviewMeasure(root: HTMLElement, scroller?: HTMLElement) {
  let frame = 0, width = -1;
  const measure = (): void => {
    if (frame || root.closest("[data-dragging]")) return;
    frame = requestAnimationFrame(() => { frame = 0; if (root.isConnected) measureMessagePreviews(root, { all: true }); });
  };
  const resize = (entries: ResizeObserverEntry[]): void => {
    const next = entries?.[0]?.contentRect?.width;
    if (next === undefined) return measure();
    if (next === width) return;
    width = next;
    measure();
  };
  scroller?.addEventListener("conversation-measure", event => {
    if (frame) { cancelAnimationFrame(frame); frame = 0; }
    measureMessagePreviews(root, { all: true, scope: (event as CustomEvent<PreviewScope>).detail });
  });
  root.addEventListener("load", event => { if (event.target instanceof HTMLImageElement && event.target.closest("[data-expandable]")) measure(); }, true);
  root.addEventListener("toggle", event => {
    const details = event.target, message = details instanceof HTMLDetailsElement ? details.closest<HTMLElement>("[data-expandable]") : null;
    if (!message || message.classList.contains("is-search-expanded")) return;
    measureMessagePreviews(root, { all: true });
    if (details instanceof HTMLDetailsElement && details.open && message.classList.contains("is-clipped"))
      message.querySelector<HTMLElement>('[data-act="expand-message"]')?.click();
  }, true);
  return Object.assign(measure, { resize });
}
