import { mountFilePages } from "./file-page";
import { mountPageView, type PageView } from "./page-view";
import { t } from "./i18n";
import { followRichScroll, mountRichContent, preserveRichScroll, releaseRichScroll } from "./message-rich";
import { bindNavLayer } from "./nav-layers";
import { keepReadingPlace } from "./reading-place";
import { messageSwipe } from "./message-swipe";
import { esc, iconButton } from "./ui";

export interface ConversationPage { key: string; title: string; head: string; rows: string }
export interface ConversationView { readonly el: HTMLElement; update(): void; close(): void; changed?(taskId: number): void }

export function conversationHTML(page: ConversationPage): string {
  return `<header data-window-drag><div class="peer-head">${page.head}</div></header>` +
    `<div class="peer-scroll"><ol class="thread peer-thread">${page.rows}</ol></div>` +
    iconButton("arrowDown", t("chat.latest"), ' data-peer="latest" hidden', "conversation-latest peer-latest") +
    `<div class="peer-foot"><button type="button" class="btn peer-close" data-peer="close">${esc(t("peer.close"))}</button></div>`;
}

const openViews = new WeakMap<HTMLElement, () => void>();

interface ConversationOptions {
  opener: string;
  draw(): ConversationPage | null;
  closed(): void;
  first?: string;
  move?(by: number): void;
}

export function openConversation(container: HTMLElement, trigger: HTMLElement, options: ConversationOptions): ConversationView | null {
  const firstPage = options.draw();
  if (!firstPage) return null;
  let page = firstPage;
  openViews.get(container)?.();
  const el = document.createElement("div");
  el.className = "peer-chat";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-modal", "true");
  el.setAttribute("aria-label", page.title);
  el.innerHTML = conversationHTML(page);
  container.dataset.peerOpen = "";
  container.append(el);
  const head = el.querySelector<HTMLElement>(".peer-head")!;
  const scroll = el.querySelector<HTMLElement>(".peer-scroll")!;
  const thread = el.querySelector<HTMLElement>(".peer-thread")!;
  const latest = el.querySelector<HTMLButtonElement>("[data-peer='latest']")!;
  const dismiss = el.querySelector<HTMLButtonElement>(".peer-close")!;
  const places = new Map<string, number>();
  const gap = () => scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight;
  const sync = (): void => {
    latest.hidden = gap() <= 80;
    el.dispatchEvent(new CustomEvent("conversation-near-bottom", { detail: latest.hidden }));
  };
  const stopRich = mountRichContent(scroll);
  let filePage: PageView | undefined;
  const stopFiles = mountFilePages(thread, () => filePage ??= mountPageView(el));
  const stopReading = keepReadingPlace(scroll, ".thread > li");
  messageSwipe(scroll);
  const observer = new ResizeObserver(sync);
  observer.observe(thread);
  observer.observe(scroll);
  scroll.addEventListener("scroll", sync, { passive: true });
  const opener = () => trigger.isConnected ? trigger : container.querySelector<HTMLElement>(options.opener);
  let open = true;
  const close = (): void => {
    if (!open) return;
    open = false;
    openViews.delete(container);
    observer.disconnect();
    stopReading();
    stopFiles();
    filePage?.dispose();
    stopRich();
    document.removeEventListener("keydown", key, true);
    el.remove();
    container.removeAttribute("data-peer-open");
    opener()?.focus({ preventScroll: true });
    options.closed();
  };
  const update = (): void => {
    if (!open) return;
    const next = options.draw();
    if (!next) { close(); return; }
    const changed = page.key !== next.key;
    if (changed) places.set(page.key, gap() <= 2 ? Infinity : scroll.scrollTop);
    if (page.head !== next.head) {
      const focus = head.contains(document.activeElement) && (document.activeElement as HTMLElement).dataset.peer;
      head.innerHTML = next.head;
      el.setAttribute("aria-label", next.title);
      if (focus) (head.querySelector<HTMLElement>(`[data-peer="${CSS.escape(focus)}"]:enabled`) ?? dismiss).focus({ preventScroll: true });
    }
    if (changed) {
      thread.innerHTML = next.rows;
      const top = places.get(next.key) ?? Infinity;
      if (top === Infinity) { followRichScroll(scroll); scroll.scrollTop = scroll.scrollHeight; }
      else { releaseRichScroll(scroll); scroll.scrollTop = top; scroll.dispatchEvent(new Event("conversation-hold")); }
    } else if (page.rows !== next.rows) {
      if (gap() > 2) scroll.dispatchEvent(new Event("conversation-hold"));
      preserveRichScroll(scroll, () => { thread.innerHTML = next.rows; }, true);
    }
    page = next;
    sync();
  };
  const key = (event: KeyboardEvent): void => {
    if (!el.isConnected || event.isComposing || filePage?.shown()) return;
    if (event.key === "Escape") {
      event.preventDefault(); event.stopPropagation();
      close();
      return;
    }
    if (!options.move || !head.querySelector("[data-peer]") || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const target = event.target instanceof Element ? event.target : document.activeElement;
    if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')) return;
    event.preventDefault(); event.stopPropagation();
    options.move(event.key === "ArrowLeft" ? -1 : 1);
  };
  el.addEventListener("click", event => {
    const action = (event.target as Element).closest<HTMLElement>("[data-peer]")?.dataset.peer;
    if (!action) return;
    event.stopPropagation();
    if (action === "latest") {
      scroll.dispatchEvent(new Event("conversation-latest"));
      scroll.scrollTo({ top: scroll.scrollHeight, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
      sync();
    } else if (action === "close") close();
    else if (action === "previous" || action === "next") options.move?.(action === "previous" ? -1 : 1);
  });
  openViews.set(container, close);
  bindNavLayer(el, close, { restore: () => () => opener()?.click() });
  document.addEventListener("keydown", key, true);
  scroll.scrollTop = scroll.scrollHeight;
  const first = options.first && thread.querySelector<HTMLElement>(options.first);
  if (first && first.offsetTop < scroll.scrollTop) {
    scroll.scrollTop = Math.max(0, first.offsetTop - 24);
    scroll.dispatchEvent(new Event("conversation-hold"));
  }
  sync();
  dismiss.focus({ preventScroll: true });
  return { el, update, close };
}
