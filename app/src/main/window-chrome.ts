import type { Window } from "@tauri-apps/api/window";

type ResizeDirection = Parameters<Window["startResizeDragging"]>[0];

export interface WindowChromeWindow {
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  close(): Promise<void>;
  startDragging(): Promise<void>;
  startResizeDragging(direction: ResizeDirection): Promise<void>;
  isMaximized(): Promise<boolean>;
  isFullscreen(): Promise<boolean>;
  onResized(handler: (event: { payload: { height: number } }) => void): Promise<() => void>;
}

interface WindowState {
  maximized: boolean;
  fullscreen: boolean;
}

const DIRECTIONS = new Set<ResizeDirection>([
  "North", "NorthEast", "East", "SouthEast", "South", "SouthWest", "West", "NorthWest",
]);
const INTERACTIVE = "button, a, input, select, textarea, [contenteditable], [role='button']";
export const RESIZE_SETTLE_MS = 100;

export function followConversationChrome(main: HTMLElement, chrome: HTMLElement): () => void {
  const body = main.ownerDocument.body;
  const parts = new MutationObserver(update);
  const bodyChildren = new MutationObserver(records => {
    const coversHeader = (node: Node): boolean => node instanceof Element && node.matches(".mb-scrim, .side-search");
    if (records.some(record => [...record.addedNodes, ...record.removedNodes].some(coversHeader))) update();
  });
  bodyChildren.observe(body, { childList: true });
  update();
  return () => { parts.disconnect(); bodyChildren.disconnect(); };

  function update(): void {
    parts.disconnect();
    parts.observe(main, { childList: true });
    const page = main.querySelector<HTMLElement>(":scope > .page-agent");
    const chats = page?.querySelectorAll<HTMLElement>(":scope > .mb-chat") ?? [];
    const settings = page?.querySelector<HTMLElement>(":scope > .ms-pane");
    if (page) parts.observe(page, { childList: true, attributes: true, attributeFilter: ["hidden", "class", "data-det"] });
    for (const chat of chats) parts.observe(chat, { childList: true, attributes: true, attributeFilter: ["hidden"] });
    if (settings) parts.observe(settings, { attributes: true, attributeFilter: ["hidden"] });
    const conversation = !!page && !page.hidden;
    const header = conversation && [...chats].some(chat => !chat.hidden && chat.querySelector(":scope > .mb-head"));
    const scrims = [...body.querySelectorAll(":scope > .mb-scrim")];
    const search = body.querySelector(":scope > .side-search");
    for (const scrim of scrims) parts.observe(scrim, { attributes: true, attributeFilter: ["class"] });
    const covered = scrims.length > 0 || !!search;
    const dialog = scrims.some(scrim => !scrim.classList.contains("store-scrim"));
    chrome.toggleAttribute("data-conversation-caption", conversation);
    chrome.toggleAttribute("data-conversation-details", conversation && page.dataset.det === "open" && !page.classList.contains("is-room") && settings?.hidden !== false);
    chrome.toggleAttribute("data-creator-caption", scrims.length > 0 && scrims.every(scrim => scrim.classList.contains("cr-scrim")));
    chrome.toggleAttribute("data-member-dialog", dialog);
    chrome.toggleAttribute("data-caption-dimmed", !!search || dialog);
    const storeAlone = scrims.length > 0 && !dialog && !search;
    chrome.toggleAttribute("data-conversation-drag", storeAlone || (header && !covered));
  }
}

export interface WindowControlLabels {
  controls: string;
  minimize: string;
  maximize: string;
  close: string;
}

export function labelWindowControls(chrome: ParentNode, labels: WindowControlLabels): void {
  chrome.querySelector(".window-controls")?.setAttribute("aria-label", labels.controls);
  for (const action of ["minimize", "maximize", "close"] as const) {
    const button = chrome.querySelector<HTMLElement>(`[data-window-action="${action}"]`);
    if (!button) continue;
    button.setAttribute("aria-label", labels[action]);
    button.title = labels[action];
  }
}

export function showMaximized(chrome: ParentNode, maximized: boolean): void {
  chrome.querySelector('[data-window-action="maximize"]')?.setAttribute("aria-pressed", String(maximized));
}

export function installWindowChrome(
  target: EventTarget,
  window: WindowChromeWindow,
  render: (state: WindowState) => void,
  report: (error: unknown) => void = (error) => console.warn("window chrome request failed", error),
): () => void {
  let active = true;
  let generation = 0;
  let handledDoubleClick = false;
  let titlebarPressed = false;
  let strayDoubleClick = false;
  let unlisten: (() => void) | undefined;
  let drawn: WindowState | undefined;
  let height = 0;
  let fullHeight = 0;
  let settling: ReturnType<typeof setTimeout> | undefined;
  const run = (operation: () => Promise<unknown>): void => {
    void operation().catch((error) => { if (active) report(error); });
  };
  const refresh = async (): Promise<void> => {
    const request = ++generation;
    const [maximized, saidFull] = await Promise.all([window.isMaximized(), window.isFullscreen()]);
    if (!active || request !== generation) return;
    fullHeight = saidFull ? Math.max(fullHeight, height) : 0;
    const fullscreen = saidFull && height === fullHeight;
    if (drawn?.maximized === maximized && drawn.fullscreen === fullscreen) return;
    drawn = { maximized, fullscreen };
    render(drawn);
  };
  const resized = (event: { payload: { height: number } }): void => {
    height = event.payload.height;
    clearTimeout(settling);
    settling = setTimeout(() => run(refresh), RESIZE_SETTLE_MS);
  };
  const toggle = async (): Promise<void> => {
    if (typeof document !== "undefined" && document.documentElement.dataset.windowFixed === "true") return;
    await window.toggleMaximize();
    await refresh();
  };
  const element = (event: Event): Element | null => {
    const node = event.target;
    return node && "closest" in node && typeof node.closest === "function" ? node as Element : null;
  };
  const click = (event: Event): void => {
    const action = element(event)?.closest<HTMLElement>("[data-window-action]")?.dataset.windowAction;
    if (action === "minimize") run(() => window.minimize());
    if (action === "maximize") run(toggle);
    if (action === "close") run(() => window.close());
  };
  const press = (event: Event): void => {
    const mouse = event as MouseEvent;
    if (mouse.button !== 0) return;
    const node = element(event);
    const onTitlebar = !!node?.closest("[data-window-drag]") && !node.closest(INTERACTIVE);
    strayDoubleClick = mouse.detail === 2 && !(titlebarPressed && onTitlebar);
    titlebarPressed = onTitlebar;
    const direction = node?.closest<HTMLElement>("[data-window-resize]")?.dataset.windowResize as ResizeDirection | undefined;
    if (direction && DIRECTIONS.has(direction)) {
      if (!drawn?.maximized) {
        event.preventDefault();
        run(() => window.startResizeDragging(direction));
      }
      return;
    }
    if (!onTitlebar || strayDoubleClick) return;
    event.preventDefault();
    handledDoubleClick = mouse.detail === 2;
    if (handledDoubleClick) run(toggle);
    else run(() => window.startDragging());
  };
  const doubleClick = (event: Event): void => {
    const node = element(event);
    if ((event as MouseEvent).button !== 0 || !node?.closest("[data-window-drag]") || node.closest(INTERACTIVE)) return;
    event.preventDefault();
    if (!handledDoubleClick && !strayDoubleClick) run(toggle);
    handledDoubleClick = false;
  };
  target.addEventListener("click", click);
  target.addEventListener("mousedown", press);
  target.addEventListener("dblclick", doubleClick);
  run(refresh);
  run(async () => {
    const stop = await window.onResized(resized);
    if (active) unlisten = stop;
    else stop();
  });
  return () => {
    active = false;
    generation++;
    clearTimeout(settling);
    target.removeEventListener("click", click);
    target.removeEventListener("mousedown", press);
    target.removeEventListener("dblclick", doubleClick);
    unlisten?.();
  };
}
