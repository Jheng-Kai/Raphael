import { claimTip, dismissTip, releaseTip } from "./ui";

let typing = false;
let listening = false;

const KEEPS_ECHOES = ".page-dictation, .page-dict";
const words = (text: string): string => text.replace(/\s+/g, " ").trim();

export const typingNow = (): boolean => typing;

export function echoesItsText(element: HTMLElement, tip: string): boolean {
  const said = words(tip);
  if (!said || element.closest(KEEPS_ECHOES)) return false;
  const shown = words(element.innerText ?? element.textContent ?? "");
  return shown.length > 0 && shown.includes(said);
}

export function dropEchoTitles(root: Document | HTMLElement = document): void {
  root.addEventListener("pointerover", event => {
    const at = event.target as Element | null;
    const svg = at instanceof SVGElement ? at.querySelector(":scope > title") ?? at.ownerSVGElement?.querySelector(":scope > title") : null;
    const element = svg?.parentElement ?? at?.closest?.<HTMLElement>("[title]");
    if (!element) return;
    const read = () => svg ? svg.textContent : element.getAttribute("title");
    const write = (value: string) => { if (svg) svg.textContent = value; else element.setAttribute("title", value); };
    const title = read();
    if (!title) return;
    if (!svg && echoesItsText(element, title)) { element.removeAttribute("title"); return; }
    const from = (event as PointerEvent).relatedTarget;
    if (from instanceof Node && element.contains(from)) return;
    let named = false;
    const hide = (): void => {
      releaseTip(hide);
      if (read() !== title) return;
      named = !!svg && !element.hasAttribute("aria-label");
      if (named) element.setAttribute("aria-label", title);
      write("");
    };
    if (!claimTip(hide)) hide();
    element.addEventListener("pointerleave", () => {
      releaseTip(hide);
      if (read() === "") write(title);
      if (named && element.getAttribute("aria-label") === title) element.removeAttribute("aria-label");
    }, { once: true });
  }, true);
}

export function messageTooltip(host: HTMLElement): () => void {
  if (!listening) {
    listening = true;
    document.addEventListener("keydown", event => {
      if (typing || !(event.target instanceof Element) || !event.target.closest('input, textarea, [contenteditable="true"]')) return;
      typing = true;
      dismissTip();
    }, true);
    document.addEventListener("pointermove", event => {
      if (event.movementX || event.movementY) typing = false;
    }, true);
  }
  const tip = document.createElement("div");
  tip.className = "message-tooltip";
  tip.id = `message-tip-${crypto.randomUUID()}`;
  tip.setAttribute("role", "tooltip");
  tip.hidden = true;
  host.append(tip);
  let target: HTMLElement | null = null;
  const observer = new MutationObserver(() => {
    if (!target) return;
    const words = target.dataset.tooltip ?? "";
    if (!words || !target.isConnected || echoesItsText(target, words)) { hide(); return; }
    if (tip.textContent !== words) { tip.textContent = words; place(); }
  });
  const place = (): void => {
    if (!target) return;
    const box = target.getBoundingClientRect(), size = tip.getBoundingClientRect();
    const chrome = document.querySelector(".window-chrome")?.getBoundingClientRect().bottom ?? 32;
    const above = box.top - size.height - 6;
    const below = target.closest(".mb-head") || above < chrome + 8;
    tip.style.left = `${Math.max(8, Math.min(window.innerWidth - size.width - 8, box.left + (box.width - size.width) / 2))}px`;
    tip.style.top = `${Math.max(chrome + 8, Math.min(window.innerHeight - size.height - 8, below ? box.bottom + 6 : above))}px`;
  };
  const hide = (): void => {
    if (!target && tip.hidden) return;
    releaseTip(hide);
    observer.disconnect();
    target?.removeAttribute("aria-describedby");
    target = null;
    tip.hidden = true;
  };
  const show = (event: Event): void => {
    if (event.type === "focusin") typing = false;
    else if (typing) return;
    const button = (event.target as Element).closest<HTMLElement>("[data-tooltip]");
    if (button && document.documentElement.hasAttribute("data-sidebar-collapsed") && button.closest(".mb-row, .rz-entry")) { hide(); return; }
    if (button === target) return;
    hide();
    if (!button?.dataset.tooltip || !host.contains(button) || host.querySelector('[data-cancel-armed="true"]')) return;
    if (echoesItsText(button, button.dataset.tooltip) || !claimTip(hide)) return;
    target = button;
    tip.textContent = button.dataset.tooltip;
    tip.hidden = false;
    button.setAttribute("aria-describedby", tip.id);
    place();
    observer.observe(button, {attributes: true, attributeFilter: ["data-tooltip"]});
  };
  host.addEventListener("pointerover", show);
  host.addEventListener("pointermove", event => {
    if (event.movementX || event.movementY) show(event);
  });
  host.addEventListener("focusin", show);
  host.addEventListener("pointerout", event => {
    if (target?.contains(event.relatedTarget as Node | null)) return;
    hide();
  });
  host.addEventListener("focusout", hide);
  host.addEventListener("scroll", hide, true);
  host.addEventListener("keydown", hide);
  host.addEventListener("cancel-gesture-armed", hide);
  return hide;
}
