import { claimTip, describeTip, dismissTip, releaseTip } from "./ui";

let typing = false;
let listening = false;

const KEEPS_ECHOES = ".page-dictation, .page-dict";
const words = (text: string): string => text.replace(/\s+/g, " ").trim();

export const typingNow = (): boolean => typing;

const cut = (part: HTMLElement): boolean =>
  (part.clientWidth > 0 && part.scrollWidth > part.clientWidth) ||
  (part.clientHeight > 0 && part.scrollHeight > part.clientHeight);

export function echoesItsText(element: HTMLElement, tip: string): boolean {
  const said = words(tip);
  if (!said || element.closest(KEEPS_ECHOES)) return false;
  const shown = words(element.innerText ?? element.textContent ?? "");
  if (!shown.includes(said) || cut(element)) return false;
  for (const part of element.querySelectorAll<HTMLElement>("*")) {
    if (part.textContent && words(part.textContent).includes(said) && cut(part)) return false;
  }
  return true;
}

export function dropEchoTitles(root: Document | HTMLElement = document): void {
  root.addEventListener("pointerover", event => {
    const at = event.target as Element | null;
    const svg = at instanceof SVGElement ? at.querySelector(":scope > title") ?? at.ownerSVGElement?.querySelector(":scope > title") : null;
    const row = at?.closest?.<HTMLElement>("[data-cut-tip]");
    const description = row?.querySelector<HTMLElement>(".ds");
    if (row && description && !cut(description)) {
      row.removeAttribute("title");
      return;
    }
    const line = at?.closest?.<HTMLElement>(".menu .mt, .menu .mdesc");
    const element = svg?.parentElement ?? at?.closest?.<HTMLElement>("[title]") ?? (description ? row : line && cut(line) ? line : null);
    if (!element) return;
    const read = () => svg ? svg.textContent : element.getAttribute("title");
    const write = (value: string) => { if (svg) svg.textContent = value; else element.setAttribute("title", value); };
    const temporary = element === row ? description : line === element ? line : null;
    if (element === row && read() !== null) return;
    if (temporary && read() === null) {
      if ((event as PointerEvent).pointerType === "touch") return;
      write(temporary.textContent ?? "");
    }
    const title = read();
    if (!title) return;
    if (!svg && echoesItsText(element, title)) {
      element.removeAttribute("title");
      element.addEventListener("pointerleave", () => { if (read() === null) write(title); }, { once: true });
      return;
    }
    const from = (event as PointerEvent).relatedTarget;
    if (element !== row && from instanceof Node && element.contains(from)) return;
    let named = false;
    const hide = (): void => {
      releaseTip(hide);
      if (read() !== title) return;
      named = !!svg && !element.hasAttribute("aria-label");
      if (named) element.setAttribute("aria-label", title);
      write("");
    };
    if (!claimTip(hide, element, element !== row)) hide();
    element.addEventListener("pointerleave", () => {
      releaseTip(hide);
      if (temporary && (read() === "" || read() === title)) element.removeAttribute("title");
      else if (read() === "") write(title);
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
    if (target) describeTip(target, tip.id, false);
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
    if (echoesItsText(button, button.dataset.tooltip) || !claimTip(hide, button)) return;
    target = button;
    tip.textContent = button.dataset.tooltip;
    tip.hidden = false;
    describeTip(button, tip.id, true);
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
