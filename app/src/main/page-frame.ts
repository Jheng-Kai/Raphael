import { t } from "./i18n";
import { messageUrl } from "./markdown-text";
import { openDialog } from "./member-dialogs";
import { btn, esc } from "./ui";

let asking = false;
const POINTER_REACH = 96;
let lastInput: { kind: "move" | "press" | "tab" | "key"; x: number; y: number } | null = null;
let hearing: AbortController | undefined, listeners = 0;

export function hearInput(): () => void {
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

export function pressOf(frame: HTMLIFrameElement): "none" | "unsure" | "sure" {
  if (navigator.userActivation?.isActive !== true || document.activeElement !== frame) return "none";
  if (lastInput?.kind === "tab") return "sure";
  if (lastInput?.kind !== "move") return "unsure";
  const box = frame.getBoundingClientRect(), { x, y } = lastInput;
  return x >= box.left - POINTER_REACH && x <= box.right + POINTER_REACH && y >= box.top - POINTER_REACH && y <= box.bottom + POINTER_REACH ? "sure" : "unsure";
}

export const themeNow = (): "dark" | "light" => (document.documentElement.dataset.theme === "dark" ? "dark" : "light");

export function pressedPageLink(live: { frame: HTMLIFrameElement; refused: boolean }, url: unknown, open: (safe: string) => void): void {
  const shown = messageUrl(url);
  if (!shown?.startsWith("https:")) return;
  const act = () => { if (live.frame.isConnected) open(shown); };
  const press = pressOf(live.frame);
  if (press === "sure") { act(); return; }
  if (press === "none" || asking || live.refused) return;
  asking = true;
  openDialog({
    title: t("page.askOpen"), body: `<p class="pg-ask-words">${esc(shown)}</p>`, cls: "mb-confirm pg-ask", blockNavigation: true,
    actions: { secondary: btn(esc(t("common.cancel")), "", ' data-dlg="cancel"'), primary: { label: esc(t("page.askYes")), attrs: ' data-dlg="yes"' } },
    onAct(action, _target, dialog) {
      if (action === "yes") act(); else live.refused = true;
      dialog.close();
    },
    onClose() { asking = false; },
  });
}

export function newFrame(): HTMLIFrameElement {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts allow-forms");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.className = "pg-frame";
  return frame;
}

export const roomHTML = '<div class="pgv-head" aria-hidden="true"></div><div class="pgv-foot" aria-hidden="true"></div>';

export function frameRoom(area: HTMLElement) {
  const room = (name: string): number => Math.min(2000, area.querySelector<HTMLElement>(`:scope > ${name}`)?.offsetHeight ?? 0);
  return { foot: room(".pgv-foot"), head: room(".pgv-head") };
}

export function watchRoom(area: HTMLElement, resize: () => void): ResizeObserver | null {
  if (typeof ResizeObserver !== "function") return null;
  const observer = new ResizeObserver(resize);
  for (const name of [".pgv-foot", ".pgv-head"]) observer.observe(area.querySelector<HTMLElement>(`:scope > ${name}`)!);
  return observer;
}

export function tellFrameRoom(frame: HTMLIFrameElement, room: { foot: number; head: number }): void {
  for (const type of ["foot", "head"] as const) frame.contentWindow?.postMessage({ raphaelPage: 1, type, y: room[type] }, "*");
}
