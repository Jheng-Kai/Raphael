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
  close(): void;
  shown(): { id: string; kind: "page" | "report"; title: string } | null;
  watchClose(done: () => void): void;
  sent(): Promise<void> | null;
}

let told: string | null = null;

export function tellPage(id: string | null): Promise<void> | null {
  if (id === null && told === null) return null;
  return api.pagesViewing(id).then(() => { told = id; }, () => { });
}

const clip = (text: string): string => text.replace(/\s+/g, " ").trim().slice(0, 240);

export interface PageShell { fold(): void; unfold(): void }

export function mountPageView(stage: HTMLElement, shell?: PageShell): PageView {
  const pane = stage.parentElement;
  const thread = stage.querySelector<HTMLElement>(".thread");
  let view: HTMLElement | null = null;
  let body: HTMLElement;
  let status: HTMLElement;
  let back: HTMLButtonElement | null = null;
  let tools: HTMLElement | null = null;
  let act: HTMLButtonElement | null = null;
  let pill: HTMLElement | null = null;
  const closing: (() => void)[] = [];
  let current: PageViewOpen | null = null;
  let awaiting: { baseline: string; face?: string } | null = null;
  let observer: MutationObserver | null = null;
  let frame = 0;
  const dock = stage.querySelector<HTMLElement>(":scope > .ra-dock");
  let foot: ResizeObserver | null = null;
  const gesture = cancelGesture();

  const lastReply = (): string => {
    const replies = thread?.querySelectorAll(".ans > .message-text") ?? [];
    return clip([...replies[replies.length - 1]?.children ?? []].filter(part => !part.matches(".rich-block")).map(part => part.textContent).join(" "));
  };

  const faceOf = (presence: Element | null | undefined): string => {
    const face = presence?.querySelector(":scope > .av")?.cloneNode(true) as HTMLElement | undefined;
    if (!face) return "";
    face.style.setProperty("--av", "19px");
    face.querySelector("[data-offscreen]")?.removeAttribute("data-offscreen");
    return face.outerHTML;
  };

  function drawStatus(): void {
    frame = 0;
    if (!current || !view) return;
    const working = thread?.querySelector<HTMLElement>(".live-presence .live-action")?.textContent?.trim();
    let html = "";
    if (awaiting) awaiting.face ||= faceOf(thread?.querySelector(".live-presence"));
    const strip = (kind: string, words: string): string => `<div class="pgv-join"><div class="pgv-strip${kind}">${awaiting?.face ?? ""}${words}</div></div>`;
    if (awaiting && working) html = strip(" live-presence pgv-live", `<span class="live-action shimmer">${esc(working)}</span>`);
    else if (awaiting) {
      const words = lastReply();
      if (words && words !== awaiting.baseline) html = strip("", `<p class="pgv-reply">${esc(words)}</p>`);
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
    stage.insertBefore(view, stage.querySelector(":scope > .ra-dock"));
    const slot = pane?.querySelector<HTMLElement>(":scope > .mb-head .mb-head-l, :scope > .mb-head .room-picker");
    if (slot) {
      slot.insertAdjacentHTML("afterbegin", backButton(t("chooser.back"), ' data-page-back hidden', "ra-tool pgv-back"));
      back = slot.querySelector<HTMLButtonElement>("[data-page-back]");
      back!.addEventListener("click", goBack);
    }
    tools = pane?.querySelector<HTMLElement>(":scope > .mb-head .ra-tools") ?? null;
    const centre = pane?.querySelector<HTMLElement>(":scope > .mb-head .mb-head-c");
    if (centre) {
      centre.insertAdjacentHTML("beforeend", '<span class="pgv-pill" hidden></span>');
      pill = centre.querySelector<HTMLElement>(":scope > .pgv-pill");
    }
    return view;
  }

  function drawPill(): void {
    if (!pill) return;
    pill.hidden = !current;
    pill.innerHTML = current ? `${ico("report")}<span class="pgv-pill-t">${esc(current.title)}</span>` : "";
  }

  function drawAction(): void {
    act?.remove();
    act = null;
    const action = current?.action;
    if (!action || !tools) return;
    tools.insertAdjacentHTML("afterbegin", iconButton(action.icon, action.label, " data-page-act", "ra-tool pgv-act"));
    act = tools.querySelector<HTMLButtonElement>(":scope > [data-page-act]");
    act!.addEventListener("click", () => current?.action?.run());
  }

  function open(page: PageViewOpen): void {
    const host = element();
    const same = current?.id === page.id && !host.hidden;
    current = page;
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
    if (back) back.hidden = true;
    drawPill();
    drawAction();
    page.leave();
    shell?.unfold();
    if (page.opener?.isConnected) page.opener.focus({ preventScroll: true });
    for (const done of closing.splice(0)) done();
  }

  window.addEventListener("keydown", event => {
    if (!current || event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.repeat) return;
    if (stage.closest("[hidden]") || !stage.isConnected) return;
    if ([...document.querySelectorAll('#app-popover, .mb-scrim, .modal-scrim, [role="dialog"], [role="menu"], [role="listbox"]')].some(layer => !layer.closest("[hidden], [inert]"))) return;
    if (gesture.hasTarget()) return;
    event.preventDefault();
    goBack();
  });

  return {
    get body() { element(); return body; },
    open,
    close,
    shown: () => (current ? { id: current.id, kind: current.kind, title: current.title } : null),
    watchClose: done => { closing.push(done); },
    sent() {
      const id = current?.id ?? null;
      if (current) {
        awaiting = { baseline: lastReply() };
        if (thread) (observer ??= new MutationObserver(schedule)).observe(thread, { childList: true, subtree: true, characterData: true });
        schedule();
      }
      return tellPage(id);
    },
  };
}
