import { rememberLayerBack } from "./nav-history";
import { bindNavLayer } from "./nav-layers";
import "./page-view.css";
import { cancelGesture } from "../shared/cancel-gesture";
import * as api from "./api";
import { t } from "./i18n";
import { mountShimmers } from "./shimmer";
import { type IconName, esc, ico, backButton, iconButton } from "./ui";

export interface PageViewOpen {
  id: string;
  title: string;
  kind: "page" | "report";
  opener?: HTMLElement | null;
  reopen?(): void;
  action?: { icon: IconName; label: string; run(): void };
  leave(): void;
}

export interface PageView {
  readonly body: HTMLElement;
  open(page: PageViewOpen): void;
  rename(id: string, title: string): void;
  close(): void;
  dispose(): void;
  shown(): { id: string; kind: "page" | "report"; title: string } | null;
  watchClose(done: () => void): void;
  sent(): Promise<void> | null;
}

let told: string | null = null;

export function tellPage(id: string | null): Promise<void> | null {
  if (id === null && told === null) return null;
  return api.pagesViewing(id).then(() => { told = id; }, () => { });
}

function replyOpening(thread: HTMLElement | null) {
  const bubbles = [...thread?.querySelectorAll<HTMLElement>(".ans:not(.progress) > .message-text") ?? []];
  const last = bubbles[bubbles.length - 1];
  const item = last?.closest<HTMLElement>(".tn");
  const owner = item ?? last?.closest(".chat-message") ?? thread;
  const key = item?.dataset.id ?? item?.dataset.roomMessage ?? item?.dataset.sideMessage ?? item?.dataset.key;
  let text = "";
  function read(node: Node): void {
    if (node.nodeType === Node.TEXT_NODE) { text += node.textContent; return; }
    if (!(node instanceof Element) || node.matches(".message-table, .message-code, table, pre, code, button, svg, .rich-head, .rich-form, .message-image")) return;
    for (const child of node.childNodes) {
      read(child);
      if (text.length >= 240) break;
    }
    if (node.matches("p, div, section, li, h1, h2, h3, h4, h5, h6, br, hr, summary, blockquote")) text += " ";
  }
  for (const bubble of bubbles) {
    if (owner?.contains(bubble) || item?.dataset.id && bubble.closest<HTMLElement>(".tn")?.dataset.id === item.dataset.id) read(bubble);
    if (text.length >= 240) break;
  }
  return { key, speaker: last?.closest(".ra")?.querySelector(":scope > .ra-face"), words: text.replace(/\s+/g, " ").trim().slice(0, 240) };
}

export interface PageShell { fold(): void; unfold(): void; face?(size: number): string }

export function mountPageView(stage: HTMLElement, shell?: PageShell): PageView {
  const side = stage.matches(".room-side-thread");
  const pane = side ? stage : stage.parentElement;
  const thread = stage.querySelector<HTMLElement>(".room-side-scroll > .thread, .ra-scroll > .thread") ?? stage.querySelector<HTMLElement>(".thread");
  let view: HTMLElement | null = null;
  let body: HTMLElement;
  let status: HTMLElement;
  let back: HTMLButtonElement | null = null;
  let tools: HTMLElement | null = null;
  let act: HTMLButtonElement | null = null;
  let pill: HTMLElement | null = null;
  const closing: (() => void)[] = [];
  let current: PageViewOpen | null = null;
  let awaiting: { key?: string; words: string } | null = null;
  let observer: MutationObserver | null = null;
  let frame = 0;
  const dock = stage.querySelector<HTMLElement>(":scope > .ra-dock, :scope > .room-thread-dock");
  let foot: ResizeObserver | null = null;
  const gesture = cancelGesture();

  const faceOf = (presence: Element | null | undefined): string => {
    const face = presence?.querySelector(":scope > .av")?.cloneNode(true) as HTMLElement | undefined;
    if (!face) return shell?.face?.(19) ?? "";
    face.style.setProperty("--av", "19px");
    face.querySelector("[data-offscreen]")?.removeAttribute("data-offscreen");
    return face.outerHTML;
  };

  function drawStatus(): void {
    frame = 0;
    if (!current || !view) return;
    const updates = awaiting && thread?.querySelectorAll(".live-presence .live-action, .ans:not(.progress) > .message-text");
    const action = updates ? updates[updates.length - 1] : undefined;
    const working = action?.matches(".live-action") && action.textContent?.trim();
    let html = "";
    const strip = (kind: string, speaker: Element | null | undefined, words: string): string =>
      `<div class="pgv-join"><div class="pgv-strip${kind}">${faceOf(speaker)}${words}</div></div>`;
    if (awaiting && working) html = strip(" live-presence pgv-live", action?.closest(".live-presence"), `<span class="live-action shimmer">${esc(working)}</span>`);
    else if (awaiting) {
      const { key, words, speaker } = replyOpening(thread);
      if (words && (key !== awaiting.key || words !== awaiting.words)) html = strip("", speaker, `<p class="pgv-reply">${esc(words)}</p>`);
    }
    status.hidden = !html;
    const same = status.dataset.drawn === html;
    if (!same) { status.dataset.drawn = html; status.innerHTML = html; mountShimmers(status); measureFoot(); }
  }
  const schedule = (): void => { if (!frame) frame = requestAnimationFrame(drawStatus); };

  function measureFoot(): void {
    if (!current) return;
    const set = (name: string, px: number): void => {
      const value = `${Math.round(px)}px`;
      if (stage.style.getPropertyValue(name) !== value) stage.style.setProperty(name, value);
    };
    set("--pgv-dock", dock?.offsetHeight ?? 0);
    set("--pgv-say", status.hidden ? 0 : status.querySelector<HTMLElement>(".pgv-strip")?.offsetHeight ?? 0);
  }
  function watchFoot(): void {
    measureFoot();
    if (foot || typeof ResizeObserver !== "function") return;
    foot = new ResizeObserver(measureFoot);
    if (dock) foot.observe(dock);
    foot.observe(status);
  }
  function unwatchFoot(): void {
    foot?.disconnect();
    foot = null;
    stage.style.removeProperty("--pgv-dock");
    stage.style.removeProperty("--pgv-say");
  }

  function element(): HTMLElement {
    if (view) return view;
    view = document.createElement("div");
    view.className = "pgv";
    view.setAttribute("role", "region");
    view.hidden = true;
    view.innerHTML = `<div class="pgv-body"></div><div class="pgv-status" role="status" hidden></div>`;
    body = view.querySelector<HTMLElement>(".pgv-body")!;
    status = view.querySelector<HTMLElement>(".pgv-status")!;
    stage.insertBefore(view, dock);
    return view;
  }

  function attachHeader(): void {
    const slot = pane?.querySelector<HTMLElement>(side ? ":scope > header" : ":scope > .mb-head .mb-head-l, :scope > .mb-head .room-picker");
    if (slot) {
      slot.insertAdjacentHTML("afterbegin", backButton(t("chooser.back"), ' data-page-back hidden', "ra-tool pgv-back"));
      back = slot.firstElementChild as HTMLButtonElement;
      back.addEventListener("click", goBack);
    }
    tools = pane?.querySelector<HTMLElement>(side ? ":scope > header" : ":scope > .mb-head .ra-tools") ?? null;
    const centre = pane?.querySelector<HTMLElement>(":scope > .mb-head .mb-head-c");
    if (centre) {
      centre.insertAdjacentHTML("beforeend", '<span class="pgv-pill" hidden></span>');
      pill = centre.lastElementChild as HTMLElement;
    }
  }

  function detachHeader(): void {
    back?.removeEventListener("click", goBack);
    back?.remove();
    back = null;
    pill?.remove();
    pill = null;
    drawAction();
    tools = null;
  }

  function drawPill(): void {
    if (!pill) return;
    pill.hidden = !current;
    pill.innerHTML = current ? `${ico("report")}<span class="pgv-pill-t">${esc(current.title)}</span>` : "";
  }

  function runAction(): void { current?.action?.run(); }

  function drawAction(): void {
    act?.removeEventListener("click", runAction);
    act?.remove();
    act = null;
    const action = current?.action;
    if (!action || !tools) return;
    const close = tools.querySelector(":scope > [data-thread-close]");
    (close ?? tools).insertAdjacentHTML(close ? "beforebegin" : "afterbegin", iconButton(action.icon, action.label, " data-page-act", "ra-tool pgv-act"));
    act = (close ? close.previousElementSibling : tools.firstElementChild) as HTMLButtonElement;
    act.addEventListener("click", runAction);
  }

  function open(page: PageViewOpen): void {
    const host = element();
    const same = current?.id === page.id && !host.hidden;
    if (!current) attachHeader();
    current = page;
    window.addEventListener("keydown", escape);
    host.setAttribute("aria-label", page.title);
    stage.dataset.pageKind = page.kind;
    drawPill();
    if (same) { drawAction(); return; }
    awaiting = null;
    status.hidden = true;
    status.replaceChildren();
    delete status.dataset.drawn;
    host.hidden = false;
    bindNavLayer(host, goBack);
    shell?.fold();
    stage.classList.add("is-page");
    pane?.setAttribute("data-conversation-page", "");
    watchFoot();
    if (back) { back.hidden = false; back.setAttribute("aria-label", t("chooser.back")); back.title = t("chooser.back"); }
    drawAction();
  }

  function goBack(): void {
    const reopen = current?.reopen;
    if (reopen) rememberLayerBack(close, reopen); else close();
  }

  function close(): void {
    const page = current;
    if (!page || !view) return;
    current = null;
    window.removeEventListener("keydown", escape);
    awaiting = null;
    observer?.disconnect();
    cancelAnimationFrame(frame);
    frame = 0;
    view.hidden = true;
    status.hidden = true;
    status.replaceChildren();
    delete status.dataset.drawn;
    stage.classList.remove("is-page");
    pane?.removeAttribute("data-conversation-page");
    delete stage.dataset.pageKind;
    unwatchFoot();
    detachHeader();
    page.leave();
    shell?.unfold();
    if (page.opener?.isConnected) page.opener.focus({ preventScroll: true });
    for (const done of closing.splice(0)) done();
  }

  function escape(event: KeyboardEvent): void {
    if (!current || event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.repeat) return;
    if (stage.closest("[hidden]") || !stage.isConnected) return;
    if ([...document.querySelectorAll('#app-popover, .mb-scrim, .modal-scrim, [role="dialog"], [role="menu"], [role="listbox"]')].some(layer => !layer.closest("[hidden], [inert]"))) return;
    if (gesture.hasTarget()) return;
    event.preventDefault();
    goBack();
  }

  return {
    get body() { element(); return body; },
    open,
    rename(id, title) {
      if (!current || current.id !== id || current.title === title) return;
      current.title = title;
      view?.setAttribute("aria-label", title);
      const label = pill?.querySelector(".pgv-pill-t");
      if (label) label.textContent = title;
    },
    close,
    dispose() { close(); view?.remove(); },
    shown: () => (current ? { id: current.id, kind: current.kind, title: current.title } : null),
    watchClose: done => { closing.push(done); },
    sent() {
      const id = current?.id ?? null;
      if (current) {
        const { key, words } = replyOpening(thread);
        awaiting = { key, words };
        if (thread) (observer ??= new MutationObserver(schedule)).observe(thread, { childList: true, subtree: true, characterData: true });
        schedule();
      }
      return tellPage(id);
    },
  };
}
