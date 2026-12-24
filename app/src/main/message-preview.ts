import { t } from "./i18n";
import { btn, esc } from "./ui";

export function messageExpandHTML(text: string, expanded: boolean): string {
  const likelyLong = text.length > 600 || text.split("\n").length > 8;
  return btn(esc(t(expanded ? "chat.showLess" : "chat.showAll")), "sm message-expand", ` data-act="expand-message" aria-expanded="${expanded}"${expanded || likelyLong ? "" : " hidden"}`);
}

const measured = new WeakSet<HTMLElement>();
const SHORT_MESSAGE = 100;

export function measureMessagePreviews(root: HTMLElement, { all = false } = {}): void {
  for (const message of root.querySelectorAll<HTMLElement>("[data-expandable]")) {
    if (message.classList.contains("is-search-expanded") || !all && measured.has(message)) continue;
    const text = message.querySelector<HTMLElement>(".message-text");
    const toggle = message.querySelector<HTMLButtonElement>('[data-act="expand-message"]');
    if (!text || !toggle) continue;
    const words = text.textContent ?? "";
    if (words.length <= SHORT_MESSAGE && !words.includes("\n") && text.childElementCount < 2 && !text.querySelector("br, li, blockquote, img, svg, details, table, pre, .rich-block")) {
      measured.add(message);
      if (!toggle.hidden) toggle.hidden = true;
      continue;
    }
    if (message.closest("li[data-far]") || text.clientHeight <= 0) continue;
    measured.add(message);
    const expanded = message.classList.contains("is-expanded");
    const clipped = !expanded && text.scrollHeight > text.clientHeight + 1;
    message.classList.toggle("is-clipped", clipped);
    toggle.hidden = !expanded && !clipped;
  }
}

export function messagePreviewMeasure(root: HTMLElement): () => void {
  let queued = false;
  const measure = (): void => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; if (root.isConnected) measureMessagePreviews(root, { all: true }); });
  };
  root.addEventListener("load", event => { if (event.target instanceof HTMLImageElement && event.target.closest("[data-expandable]")) measure(); }, true);
  root.addEventListener("toggle", event => {
    const details = event.target, message = details instanceof HTMLDetailsElement ? details.closest<HTMLElement>("[data-expandable]") : null;
    if (!message || message.classList.contains("is-search-expanded")) return;
    measureMessagePreviews(root, { all: true });
    if (details instanceof HTMLDetailsElement && details.open && message.classList.contains("is-clipped"))
      message.querySelector<HTMLElement>('[data-act="expand-message"]')?.click();
  }, true);
  return measure;
}
