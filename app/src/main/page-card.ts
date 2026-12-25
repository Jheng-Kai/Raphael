import "./page-card.css";
import { FRAME_DRAG } from "./attachments";
import { cardFailure, cardFailureReason, cardHTML, cardStatusHTML, failedClose, cardAttempt } from "./card";
import * as api from "./api";
import { pageIcon } from "./attachments";
import { describeError } from "./format";
import { loadingHTML } from "./loading";
import { t } from "./i18n";
import { openDialog } from "./member-dialogs";
import { bindNavFrame } from "./nav-layers";
import { cancelGesture } from "../shared/cancel-gesture";
import { mountPageView, tellPage, type PageShell, type PageView } from "./page-view";
import { mountReportView, type ReportPeople, type ReportView } from "./report-page";
import type { AgentTurn, PageCard, PageOpened } from "./types";
import { btn, esc, ico, toaster } from "./ui";

const MIN_HEIGHT = 80, MAX_HEIGHT = 2400;
const ROOM_LIMIT = 2000;
type PageTone = "light" | "dark" | "mixed";
const toneOf = (value: unknown): PageTone | null => (value === "light" || value === "dark" || value === "mixed" ? value : null);
const showTone = (tone: PageTone | null): void => {
  if (tone) document.documentElement.dataset.pageTone = tone;
  else delete document.documentElement.dataset.pageTone;
};
const SEND_LIMIT = 4000, SEND_GAP_MS = 1000;
const CARD_WAIT_MS = 10000;
const DRAW_MS = 15000;
const SETTLE_MS = 200, SETTLE_LIMIT_MS = 3000;
const MCP_PROTOCOL = "2026-01-26";

const reportLinkHTML = (page: PageCard): string =>
  `<button type="button" class="btn attachment-file pg-link" data-page-act="report" data-page="${esc(page.id)}" data-page-rev="${page.rev}">` +
  `${pageIcon("report")}<span class="attachment-name"><span class="me-file-t">${esc(page.title)}</span><small>${esc(t("page.kind"))}</small></span></button>`;

type Failure = "open" | "draw";
const failureWords = (why: Failure): string => t(why === "draw" ? "page.notDrawn" : "page.failed");

function failedHTML(page: PageCard): string {
  const words = page.fallback?.trim();
  return `<div class="pg-failed" hidden><p class="card-body cc-state" role="alert">${esc(failureWords("open"))}</p>` +
    (words && words !== page.title.trim() ? `<p class="pg-fallback">${esc(words)}</p>` : "") +
    `<div class="card-actions">${btn(esc(t("page.retry")), "sm pri", ' data-page-act="retry"')}</div></div>`;
}

export function pageCardsHTML(turn: AgentTurn): string {
  return (turn.pages ?? []).map(page => page.kind === "report" ? reportLinkHTML(page) : cardHTML({ title: page.title, status: "ready",
    content: `<div class="pg-body" data-state="loading" data-page-act="expand" role="button" aria-disabled="true" aria-label="${esc(t("page.open", { title: page.title }))}">` +
      `<span class="pg-more" aria-hidden="true">${ico("expand")}</span></div>${failedHTML(page)}`,
    cls: "pg-card",
    attrs: ` data-page="${esc(page.id)}" data-page-rev="${page.rev}" style="--pg-h:${clampHeight(page.height)}px"`,
  })).join("");
}

const clampHeight = (height: unknown, max = MAX_HEIGHT): number => {
  const value = Number(height);
  return Number.isFinite(value) ? Math.min(max, Math.max(MIN_HEIGHT, Math.ceil(value))) : 320;
};

const POINTER_REACH = 96;
let lastInput: { kind: "move" | "press" | "tab" | "key"; x: number; y: number } | null = null;
let hearing: AbortController | undefined, listeners = 0;

function hearInput(): () => void {
  listeners++;
  const release = (): void => {
    if (--listeners) return;
    hearing?.abort(); hearing = undefined; lastInput = null;
  };
  if (hearing) return release;
  hearing = new AbortController();
  const { signal } = hearing;
  const heard = (kind: "move" | "press") => (event: Event): void => {
    const { clientX: x, clientY: y } = event as PointerEvent;
    lastInput = { kind, x, y };
  };
  window.addEventListener("pointermove", heard("move"), { capture: true, passive: true, signal });
  window.addEventListener("pointerdown", heard("press"), { capture: true, passive: true, signal });
  window.addEventListener("keydown", event => { lastInput = { kind: event.key === "Tab" ? "tab" : "key", x: 0, y: 0 }; }, { capture: true, passive: true, signal });
  return release;
}

function pressOf(frame: HTMLIFrameElement): "none" | "unsure" | "sure" {
  if (navigator.userActivation?.isActive !== true || document.activeElement !== frame) return "none";
  if (lastInput?.kind === "tab") return "sure";
  if (lastInput?.kind !== "move") return "unsure";
  const box = frame.getBoundingClientRect(), { x, y } = lastInput;
  return x >= box.left - POINTER_REACH && x <= box.right + POINTER_REACH && y >= box.top - POINTER_REACH && y <= box.bottom + POINTER_REACH ? "sure" : "unsure";
}

const themeNow = (): "dark" | "light" => (document.documentElement.dataset.theme === "dark" ? "dark" : "light");

interface Live {
  id: string;
  rev: number;
  theme: ReturnType<typeof themeNow>;
  request?: { rev: number; theme: ReturnType<typeof themeNow>; preview?: () => void };
  frame: HTMLIFrameElement;
  height: number | null;
  area: HTMLElement | null;
  box: HTMLElement | null;
  foot: number;
  head: number;
  roomWatch: ResizeObserver | null;
  opened: PageOpened | null;
  ready: boolean;
  failed: Failure | null;
  drawTimer: ReturnType<typeof setTimeout> | undefined;
  expanded: boolean;
  reading: number;
  next: HTMLIFrameElement | null;
  nextHeight: number | null;
  nextTone: PageTone | null;
  refused: boolean;
  tone: PageTone | null;
  settle: ReturnType<typeof setTimeout> | undefined;
}

function moveFrame(frame: HTMLIFrameElement, target: HTMLElement): void {
  const viewer = target.closest<HTMLElement>(".pgv");
  frame.toggleAttribute("inert", !viewer);
  if (viewer) bindNavFrame(frame, viewer);
  if (target.moveBefore && frame.isConnected) target.moveBefore(frame, null);
  else target.append(frame);
}

export interface PagesHost {
  dispose(): void;
  sync(): void;
  carry(from: Element, to: Element): () => void;
  sent(): Promise<void> | null;
  close(): void;
  shown(): { id: string; kind: "page" | "report"; title: string } | null;
  show(id: string, title: string, done: () => void): Promise<boolean>;
}

export function mountPages(thread: HTMLElement, o: { place(pageId: string, text: string): boolean; people?: () => ReportPeople; shell?: PageShell }): PagesHost {
  const frames = new Map<string, Live>();
  let lastSend = 0, asking = false;
  let waiting: string | null = null;
  const stopInput = hearInput();
  const controller = new AbortController(), { signal } = controller;
  let pageView: PageView | null = null;
  const view = (): PageView => pageView ??= mountPageView(thread.closest<HTMLElement>(".ra-stage") ?? thread.parentElement!, o.shell);
  let reports: ReportView | null = null;
  const reportView = (): ReportView => reports ??= mountReportView(view(), o.people ?? (() => ({ nameOf: () => "", colorOf: () => "var(--text-3)" })));

  const cardOf = (live: Live): HTMLElement | null => thread.querySelector<HTMLElement>(`.pg-card[data-page="${CSS.escape(live.id)}"]`);

  function setBodyState(live: Live, state: "loading" | "ready" | "failed"): void {
    const card = cardOf(live);
    if (!card) return;
    const pill = card.querySelector(".card-status");
    if (state === "failed") pill?.remove();
    else if (!pill) card.querySelector(".card-heading")!.insertAdjacentHTML("afterend", cardStatusHTML("ready"));
    else if (!pill.classList.contains("is-ready")) pill.outerHTML = cardStatusHTML("ready");
    const body = card.querySelector<HTMLElement>(".pg-body")!;
    body.dataset.state = state;
    body.hidden = state === "failed";
    if (state === "ready") { body.tabIndex = 0; body.removeAttribute("aria-disabled"); }
    else { body.removeAttribute("tabindex"); body.setAttribute("aria-disabled", "true"); }
    const failed = card.querySelector<HTMLElement>(".pg-failed")!;
    failed.hidden = state !== "failed";
    if (state === "failed") failed.querySelector(":scope > .card-body")!.textContent = failureWords(live.failed ?? "open");
    const head = card.querySelector<HTMLElement>(":scope > .card-head")!, close = head.querySelector(":scope > [data-card-failed-close]");
    if (state === "failed" && !close) head.insertAdjacentHTML("beforeend", failedClose());
    else if (state !== "failed") close?.remove();
  }

  function applyHeight(live: Live): void {
    if (!live.expanded && live.height !== null) cardOf(live)?.style.setProperty("--pg-h", `${live.height}px`);
  }
  const heard = (live: Live, height: unknown): void => { live.height = clampHeight(height); };

  const tellRoom = (live: Live, frame: HTMLIFrameElement = live.frame): void => {
    post(live, { raphaelPage: 1, type: "foot", y: live.foot }, frame);
    post(live, { raphaelPage: 1, type: "head", y: live.head }, frame);
  };
  function measureRoom(live: Live): void {
    const { area } = live;
    if (!live.expanded || !area) return;
    const room = (name: string): number => Math.min(ROOM_LIMIT, area.querySelector<HTMLElement>(`:scope > ${name}`)?.offsetHeight ?? 0);
    const foot = room(".pgv-foot"), head = room(".pgv-head");
    if (foot === live.foot && head === live.head) return;
    live.foot = foot;
    live.head = head;
    tellRoom(live);
    if (live.next) tellRoom(live, live.next);
  }
  const placeAt = (live: Live, y: number, frame: HTMLIFrameElement = live.frame): void => { post(live, { raphaelPage: 1, type: "scroll-to", y }, frame); };

  const settling = (live: Live): boolean => live.area?.hasAttribute("data-settling") === true;
  function reveal(live: Live): void {
    clearTimeout(live.settle);
    live.settle = undefined;
    const area = live.area;
    if (!area || !settling(live)) return;
    requestAnimationFrame(() => {
      if (live.area !== area) return;
      area.removeAttribute("data-settling");
      if (live.tone) showTone(live.tone);
    });
  }
  function settleSoon(live: Live): void {
    clearTimeout(live.settle);
    live.settle = setTimeout(() => reveal(live), SETTLE_MS);
  }

  function cancelReplacement(live: Live): void {
    live.request = undefined;
    live.next?.remove();
    live.next = null;
    live.nextHeight = null;
    live.nextTone = null;
    clearTimeout(live.drawTimer);
  }

  async function open(live: Live, rev = live.rev): Promise<void> {
    cancelReplacement(live);
    const request: NonNullable<Live["request"]> = { rev, theme: themeNow() };
    live.request = request;
    const current = () => frames.get(live.id) === live && live.request === request;
    if (!live.ready) {
      live.rev = request.rev;
      live.theme = request.theme;
      live.opened = null;
      live.failed = null;
      setBodyState(live, "loading");
    }
    let opened: PageOpened;
    try { opened = await api.pagesOpen(live.id, request.theme); }
    catch {
      if (!current()) return;
      live.request = undefined;
      if (!live.ready) { live.failed = "open"; setBodyState(live, "failed"); }
      return;
    }
    if (!current()) return;
    const commit = (): void => {
      live.request = undefined;
      live.opened = opened;
      live.rev = request.rev;
      live.theme = request.theme;
    };
    if (live.expanded) {
      request.preview = () => { cancelReplacement(live); commit(); preview(live, opened); };
      replaceInPlace(live, opened, commit);
    } else { commit(); preview(live, opened); }
  }

  function preview(live: Live, opened: PageOpened): void {
    live.ready = false;
    setBodyState(live, "loading");
    live.frame.title = opened.title;
    live.frame.src = opened.url;
    live.drawTimer = setTimeout(() => {
      if (frames.get(live.id) !== live || live.ready || live.failed) return;
      live.failed = "draw";
      setBodyState(live, "failed");
    }, DRAW_MS);
  }

  function drawn(live: Live): void {
    if (!live.opened || live.ready || live.failed === "open") return;
    clearTimeout(live.drawTimer);
    live.ready = true;
    live.failed = null;
    setBodyState(live, "ready");
  }

  function newFrame(live: Live): HTMLIFrameElement {
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts allow-forms");
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.className = "pg-frame";
    frame.setAttribute("inert", "");
    frame.addEventListener("load", () => {
      if (frame === live.frame) drawn(live);
      if (live.expanded && (live.foot > 0 || live.head > 0) && (frame === live.frame || frame === live.next)) tellRoom(live, frame);
    });
    return frame;
  }

  function make(id: string, rev: number): Live {
    const live = { id, rev, theme: themeNow(), height: null, area: null, box: null, foot: 0, head: 0, roomWatch: null, opened: null, ready: false, failed: null, drawTimer: undefined, expanded: false, reading: 0, next: null, nextHeight: null, nextTone: null, refused: false, tone: null, settle: undefined } as unknown as Live;
    live.frame = newFrame(live);
    frames.set(id, live);
    return live;
  }

  function replaceInPlace(live: Live, opened: PageOpened, commit: () => void): void {
    const box = live.box!;
    const next = newFrame(live);
    live.next = next;
    next.removeAttribute("inert");
    next.title = opened.title;
    next.style.visibility = "hidden";
    const swap = (): void => {
      if (live.next !== next || frames.get(live.id) !== live) return;
      clearTimeout(live.drawTimer);
      commit();
      live.next = null;
      const old = live.frame;
      live.frame = next;
      pageView?.rename(live.id, opened.title);
      if (live.nextHeight !== null) { live.height = live.nextHeight; live.nextHeight = null; applyHeight(live); }
      if (live.nextTone) showTone(live.nextTone);
      live.nextTone = null;
      next.style.visibility = "";
      old.remove();
    };
    const failed = (): void => { if (live.next === next) cancelReplacement(live); };
    live.drawTimer = setTimeout(failed, DRAW_MS);
    next.addEventListener("load", () => {
      if (live.next !== next) return;
      if (live.reading > 0) placeAt(live, live.reading, next);
      clearTimeout(live.drawTimer);
      requestAnimationFrame(swap);
      live.drawTimer = setTimeout(swap, 250);
    }, { once: true });
    next.src = opened.url;
    moveFrame(next, box);
  }

  function refresh(live: Live, rev: number): void {
    const theme = themeNow();
    const wanted = Math.max(live.rev, live.request?.rev ?? rev, rev);
    if (live.request?.rev === wanted && live.request.theme === theme) return;
    if (live.rev !== wanted || live.theme !== theme) void open(live, wanted);
    else if (live.request) cancelReplacement(live);
  }

  function sync(): void {
    if (signal.aborted) return;
    const seen = new Set<string>();
    for (const card of thread.querySelectorAll<HTMLElement>(".pg-card[data-page]")) {
      const id = card.dataset.page!, rev = Number(card.dataset.pageRev);
      seen.add(id);
      const body = card.querySelector<HTMLElement>(".pg-body")!;
      const live = frames.get(id);
      if (!live) {
        const fresh = make(id, rev);
        body.append(fresh.frame);
        void open(fresh);
        continue;
      }
      if (!live.expanded && live.frame.parentElement !== body) body.append(live.frame);
      applyHeight(live);
      if (live.failed) setBodyState(live, "failed");
      else if (live.ready) setBodyState(live, "ready");
      refresh(live, rev);
    }
    for (const [id, live] of [...frames]) if (!seen.has(id)) { cancelReplacement(live); frames.delete(id); }
    followPage();
  }

  function followPage(): void {
    const shown = pageView?.shown();
    if (!shown || waiting === shown.id) return;
    if (shown.kind === "page") {
      if (!thread.querySelector(`.pg-card[data-page="${CSS.escape(shown.id)}"]`)) pageView!.close();
      return;
    }
    const open = reports?.shown();
    const link = thread.querySelector<HTMLElement>(`.pg-link[data-page="${CSS.escape(shown.id)}"]`);
    if (!link) reports?.close();
    else if (open && Number(link.dataset.pageRev) !== open.rev) void reports!.refresh();
  }
  const changes = new MutationObserver(followPage);
  changes.observe(thread, { childList: true });

  function carry(from: Element, to: Element): () => void {
    const moves = [...from.querySelectorAll<HTMLElement>(".pg-card[data-page]")].flatMap(card => {
      const frame = card.querySelector("iframe"), target = to.querySelector<HTMLElement>(`.pg-card[data-page="${CSS.escape(card.dataset.page!)}"] .pg-body`);
      return frame && target ? [{ frame, target }] : [];
    });
    return () => {
      for (const { frame, target } of moves) moveFrame(frame, target);
    };
  }

  function whenPressed(live: Live, title: "page.askOpen", shown: string, act: () => void): void {
    const press = pressOf(live.frame);
    if (press === "sure") { act(); return; }
    if (press === "none" || asking || live.refused) return;
    asking = true;
    openDialog({
      title: t(title), body: `<p class="pg-ask-words">${esc(shown)}</p>`, cls: "mb-confirm pg-ask", blockNavigation: true,
      actions: { secondary: btn(esc(t("common.cancel")), "", ' data-dlg="cancel"'), primary: { label: esc(t("page.askYes")), attrs: ' data-dlg="yes"' } },
      onAct(action, _target, dialog) {
        if (action === "yes") act(); else live.refused = true;
        dialog.close();
      },
      onClose() { asking = false; },
    });
  }

  function placeText(live: Live, text: unknown): boolean {
    if (typeof text !== "string" || !text.trim() || text.length > SEND_LIMIT) return false;
    const now = Date.now();
    if (!live.expanded || now - lastSend < SEND_GAP_MS || pressOf(live.frame) === "none" || !cardOf(live)) return false;
    if (!o.place(live.id, text.trim())) return false;
    lastSend = now;
    return true;
  }

  function openLink(live: Live, url: unknown): void {
    if (typeof url !== "string") return;
    let safe: URL;
    try { safe = new URL(url); } catch { return; }
    if (safe.protocol !== "https:") return;
    const open = (): void => {
      const pressed = cardOf(live), failed = pressed && cardAttempt(thread, pressed, open);
      void api.openExternalUrl(safe.href).catch(error => {
        if (live.expanded) toaster.show(t("cards.failed"));
        else if (!failed?.(cardFailureReason(error))) cardFailure(cardOf(live), open, undefined, cardFailureReason(error));
      });
    };
    whenPressed(live, "page.askOpen", safe.href, open);
  }

  const post = (live: Live, message: object, frame: HTMLIFrameElement = live.frame): void => { frame.contentWindow?.postMessage(message, "*"); };

  function hostContext(): object {
    return { theme: themeNow(), displayMode: "inline", availableDisplayModes: ["inline"], locale: document.documentElement.lang };
  }

  async function rpc(live: Live, message: { id?: string | number; method?: string; params?: Record<string, unknown> }): Promise<void> {
    const { id, method, params = {} } = message;
    const answer = (result: unknown): void => { if (id !== undefined) post(live, { jsonrpc: "2.0", id, result }); };
    const refuse = (code: number, words: string): void => { if (id !== undefined) post(live, { jsonrpc: "2.0", id, error: { code, message: words } }); };
    switch (method) {
      case "ui/initialize":
        return answer({ protocolVersion: MCP_PROTOCOL, hostInfo: { name: "raphael", version: "1" }, hostCapabilities: { openLinks: {}, serverTools: {} }, hostContext: hostContext() });
      case "ui/notifications/initialized":
        post(live, { jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: live.opened?.tool_input ?? {} } });
        post(live, { jsonrpc: "2.0", method: "ui/notifications/tool-result", params: live.opened?.tool_result ?? { content: [] } });
        return;
      case "ui/notifications/size-changed":
        heard(live, params.height);
        return applyHeight(live);
      case "ping":
        return answer({});
      case "ui/open-link":
        openLink(live, params.url);
        return answer({});
      case "ui/message": {
        const content = Array.isArray(params.content) ? params.content : [params.content];
        const words = content.map(part => part && typeof part === "object" && part.type === "text" && typeof part.text === "string" ? part.text : "").join("\n");
        return placeText(live, words) ? answer({ status: "placed" }) : refuse(-32000, "The page text was not placed in the composer.");
      }
      case "tools/call":
        if (typeof params.name !== "string" || !params.name) return refuse(-32602, "tools/call needs {name, arguments?}.");
        try {
          const called = await api.pagesToolCall(live.id, params.name, (params.arguments ?? {}) as object);
          if (called.status === "confirm") return refuse(-32000, t("page.waitingYes"));
          return called.ok ? answer(called.tool_result ?? { content: [] }) : refuse(-32000, called.error ?? t("page.failed"));
        } catch (error) {
          return refuse(-32000, describeError(error));
        }
      default:
        return refuse(-32601, "Method not found");
    }
  }

  window.addEventListener("message", event => {
    const live = event.source ? [...frames.values()].find(item => item.frame.contentWindow === event.source || item.next?.contentWindow === event.source) : undefined;
    const data = event.data as { raphaelPage?: number; jsonrpc?: string; type?: string; text?: unknown; url?: unknown; height?: unknown; y?: unknown; tone?: unknown; state?: unknown } | null;
    if (!live || !data || typeof data !== "object") return;
    const loading = live.next !== null && live.next.contentWindow === event.source;
    if (loading && data.raphaelPage === 1 && data.type === "height") live.nextHeight = clampHeight(data.height);
    if (loading && data.raphaelPage === 1 && data.type === "tone") live.nextTone = toneOf(data.tone);
    if (!loading && (data.raphaelPage === 1 || data.jsonrpc === "2.0")) drawn(live);
    if (data.jsonrpc === "2.0") {
      if (live.opened?.source === "mcp" && !loading) void rpc(live, data as Parameters<typeof rpc>[1]);
      return;
    }
    if (data.raphaelPage !== 1) return;
    if (loading) return;
    if (data.type === "scroll") { if (live.expanded && Number.isFinite(data.y)) live.reading = Math.max(0, Math.round(Number(data.y))); return; }
    if (data.type === "tone") {
      const tone = toneOf(data.tone);
      if (!tone || !live.expanded) return;
      live.tone = tone;
      if (settling(live)) settleSoon(live); else showTone(tone);
    }
    else if (data.type === "height") { heard(live, data.height); applyHeight(live); }
    else if (data.type === "drag") live.frame.dispatchEvent(new CustomEvent(FRAME_DRAG, { bubbles: true }));
    else if (data.type === "send" && placeText(live, data.text)) post(live, { raphaelPage: 1, type: "result", status: "placed" });
    else if (data.type === "open") openLink(live, data.url);
    else if (data.type === "state" && data.state && typeof data.state === "object" && JSON.stringify(data.state).length <= 64 * 1024) {
      api.pagesState(live.id, data.state).catch((error) => console.warn("page-card: the page's state was not kept", describeError(error)));
    }
    else if (data.type === "escape" && live.expanded && pressOf(live.frame) !== "none" && !cancelGesture().hasTarget()) pageView?.close();
  }, { signal });

  let sharing = false;
  async function share(live: Live): Promise<void> {
    if (sharing) return;
    sharing = true;
    try {
      await api.pageSave(live.id);
    } catch {
      toaster.show(t("page.report.saveFailed"));
    } finally {
      sharing = false;
    }
  }

  function expand(live: Live, card: HTMLElement): void {
    const host = view();
    const title = live.opened?.title ?? card.querySelector(".card-title")?.textContent ?? "";
    host.body.innerHTML = `<div class="pgv-page" tabindex="-1" data-settling><div class="pgv-frame-box"></div><div class="pgv-head" aria-hidden="true"></div><div class="pgv-foot" aria-hidden="true"></div>${loadingHTML()}</div>`;
    const area = host.body.querySelector<HTMLElement>(".pgv-page")!, box = area.querySelector<HTMLElement>(".pgv-frame-box")!;
    live.expanded = true;
    live.area = area;
    live.box = box;
    live.tone = null;
    clearTimeout(live.settle);
    live.settle = setTimeout(() => reveal(live), SETTLE_LIMIT_MS);
    host.open({
      id: live.id, title, kind: "page", opener: card.querySelector<HTMLElement>(".pg-body"),
      reopen: () => { void show(live.id, live.opened?.title ?? title, () => {}); },
      action: live.opened?.source === "mcp" ? undefined : { icon: "fileDown", label: t("page.report.share"), run: () => { void share(live); } },
      leave() {
        live.expanded = false;
        live.area = null;
        live.box = null;
        clearTimeout(live.settle);
        live.settle = undefined;
        live.tone = null;
        live.roomWatch?.disconnect();
        live.roomWatch = null;
        if (live.foot > 0 || live.head > 0) { live.foot = 0; live.head = 0; tellRoom(live); }
        showTone(null);
        const card = cardOf(live), home = card?.querySelector<HTMLElement>(".pg-body");
        if (!card || !home || signal.aborted) cancelReplacement(live);
        else {
          moveFrame(live.frame, home);
          refresh(live, Number(card.dataset.pageRev));
          live.request?.preview?.();
        }
        placeAt(live, 0);
        host.body.replaceChildren();
        applyHeight(live);
      },
    });
    moveFrame(live.frame, box);
    if (typeof ResizeObserver === "function") {
      live.roomWatch = new ResizeObserver(() => measureRoom(live));
      for (const name of [".pgv-foot", ".pgv-head"]) live.roomWatch.observe(area.querySelector<HTMLElement>(`:scope > ${name}`)!);
    }
    measureRoom(live);
    if (live.reading > 0) {
      const frame = live.frame, at = live.reading;
      placeAt(live, at);
      frame.addEventListener("load", () => { if (live.expanded && live.frame === frame) placeAt(live, at); }, { once: true });
    }
  }

  function enlarge(card: HTMLElement): void {
    const live = frames.get(card.dataset.page!);
    if (live && card.querySelector<HTMLElement>(".pg-body")?.dataset.state === "ready") expand(live, card);
  }

  thread.addEventListener("click", event => {
    const from = event.target as Element;
    const target = from.closest<HTMLElement>("[data-page-act]");
    if (target?.dataset.pageAct === "report") { void reportView().open(target.dataset.page!, target); return; }
    const card = (target ?? from).closest<HTMLElement>(".pg-card");
    const live = card ? frames.get(card.dataset.page!) : undefined;
    if (!card || !live) return;
    if (target?.dataset.pageAct === "retry") void open(live, Number(card.dataset.pageRev));
    else if (target?.dataset.pageAct === "expand" || (!target && from.closest(".pg-card > .card-head") && !from.closest("button"))) enlarge(card);
  }, { signal });
  thread.addEventListener("keydown", event => {
    const body = event.target as Element;
    if ((event.key !== "Enter" && event.key !== " ") || !body.matches('.pg-body[data-page-act="expand"]')) return;
    event.preventDefault();
    enlarge(body.closest<HTMLElement>(".pg-card")!);
  }, { signal });

  let theme = themeNow();
  const themes = new MutationObserver(() => {
    if (themeNow() === theme) return;
    theme = themeNow();
    for (const live of frames.values()) {
      refresh(live, Number(cardOf(live)?.dataset.pageRev ?? live.rev));
    }
  });
  themes.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  function cardFor(id: string): Promise<HTMLElement | null> {
    const find = (): HTMLElement | null => {
      const link = thread.querySelector<HTMLElement>(`.pg-link[data-page="${CSS.escape(id)}"]`);
      if (link) return link;
      const card = thread.querySelector<HTMLElement>(`.pg-card[data-page="${CSS.escape(id)}"]`);
      return card?.querySelector<HTMLElement>(".pg-body")?.dataset.state === "ready" ? card : null;
    };
    const failed = (): boolean => thread.querySelector(`.pg-card[data-page="${CSS.escape(id)}"] .pg-body[data-state="failed"]`) !== null;
    return new Promise(resolve => {
      let finish: (card: HTMLElement | null) => void;
      const watch = new MutationObserver(() => { const card = find(); if (card || failed()) finish(card); });
      const timer = setTimeout(() => finish(null), CARD_WAIT_MS);
      const cancel = (): void => finish(null);
      finish = card => { watch.disconnect(); clearTimeout(timer); signal.removeEventListener("abort", cancel); resolve(card); };
      signal.addEventListener("abort", cancel, { once: true });
      const now = find();
      if (now) { finish(now); return; }
      watch.observe(thread, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-state"] });
    });
  }

  async function show(id: string, title: string, done: () => void): Promise<boolean> {
    if (signal.aborted) return false;
    const host = view();
    waiting = id;
    host.watchClose(() => { if (waiting === id) waiting = null; done(); });
    host.open({
      id, title, kind: "page", leave() { },
      reopen: () => { void show(id, title, () => {}); },
    });
    const card = await cardFor(id);
    if (waiting !== id || host.shown()?.id !== id) return false;
    waiting = null;
    const live = frames.get(id);
    if (!card || (!live && !card.matches(".pg-link"))) { host.close(); toaster.info(t("page.failed")); return false; }
    if (card.matches(".pg-link")) {
      await reportView().open(id, card);
      if (reports?.shown()?.id !== id) { host.close(); return false; }
    } else expand(live!, card);
    return host.shown()?.id === id;
  }

  function dispose(): void {
    if (signal.aborted) return;
    controller.abort(); stopInput();
    changes.disconnect(); themes.disconnect();
    reports?.close(); pageView?.dispose();
    for (const live of frames.values()) {
      clearTimeout(live.drawTimer); clearTimeout(live.settle);
      live.roomWatch?.disconnect();
      live.next?.remove(); live.next = null; live.frame.remove();
    }
    frames.clear();
  }
  return { dispose, sync, carry, sent: () => (pageView ? pageView.sent() : tellPage(null)), close: () => pageView?.close(), shown: () => pageView?.shown() ?? null, show };
}

export type { PageCard };
