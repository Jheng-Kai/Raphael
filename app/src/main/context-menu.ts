import { TEXT_ENTRY } from "./dismissals";
import { pressOverflow } from "./ui";

export interface OverflowRow {
  more: string;
  row: string;
}

export const OVERFLOW_ROWS: readonly OverflowRow[] = [
  { more: "[data-member-more]", row: ".mb-item" },
  { more: "[data-group-more]", row: ".mb-ghead" },
  { more: "[data-room-more]", row: ".au-room-row" },
  { more: "[data-room-menu]", row: ".au-room-pane > .page-head" },
  { more: '[data-desktop="menu"]', row: ".desktop-dock" },
  { more: '[data-res="skill-menu"]', row: ".mp-resource" },
  { more: '[data-res="command-menu"]', row: ".mp-resource" },
  { more: '[data-conn="server-menu"]', row: ".cs-page .cs-app" },
  { more: '[data-conn="account-menu"]', row: ".cs-acct" },
  { more: '[data-act="more-message"]', row: ".chat-message" },
  { more: '[data-dlg="more"]', row: ".rz-preview" },
  { more: '[data-rz="idea-more"]', row: '.rz-row[data-rz="idea"]' },
  { more: "[data-phone-more]", row: ".phone-row" },
];

export function overflowAt(target: EventTarget | null): { button: HTMLButtonElement; row: Element } | null {
  for (let node = target instanceof Element ? target : null; node; node = node.parentElement) {
    for (const { more, row } of OVERFLOW_ROWS) {
      if (!node.matches(row)) continue;
      const button = [...node.querySelectorAll<HTMLButtonElement>(more)].find((candidate) => !candidate.disabled && !candidate.hidden);
      if (button) return { button, row: node };
    }
  }
  return null;
}

export function uncoveredOverflows(root: ParentNode = document): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>("[data-overflow]")].filter((button) => {
    for (let node = button.parentElement; node; node = node.parentElement) {
      for (const { more, row } of OVERFLOW_ROWS) {
        if (button.matches(more) && node.matches(row)) return node.querySelectorAll(more).length !== 1;
      }
    }
    return true;
  });
}

let pointed: Element | null = null;
export const contextMenuTarget = (): Element | null => pointed;

export const DRAG_PX = 4;

export function installContextMenus(doc: Document = document): () => void {
  let press: { x: number; y: number } | null = null;
  const onPress = (event: MouseEvent): void => {
    press = event.button === 2 ? { x: event.clientX, y: event.clientY } : null;
  };
  const onMenu = (event: MouseEvent): void => {
    if (event.target instanceof Element && event.target.closest(TEXT_ENTRY)) return;
    const claimed = event.defaultPrevented;
    event.preventDefault();
    const pressed = press;
    press = null;
    if (claimed) return;
    if (event.target instanceof Element && event.target.closest(".modal-scrim:not([data-standalone])")) return;
    const found = overflowAt(event.target);
    if (!found) return;
    pointed = event.target instanceof Element ? event.target : null;
    try {
      const focused = doc.activeElement;
      const control = pointed?.closest<HTMLElement>('button, [tabindex="0"], a[href]');
      const invoker = control && found.row.contains(control) && control !== found.button ? control
        : focused instanceof HTMLElement && found.row.contains(focused) && focused !== found.button ? focused
        : found.row.querySelector<HTMLElement>('button:not([data-overflow]):not(:disabled), [tabindex="0"]') ?? undefined;
      if (event.button !== 2) {
        const box = (invoker?.closest(".au-room-heading") ?? found.row).getBoundingClientRect();
        pressOverflow(found.button, found.button.getClientRects().length > 0 ? undefined : { x: box.left + 16, y: box.top + box.height / 2 }, invoker);
      } else if (pressed === null || Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) <= DRAG_PX) {
        pressOverflow(found.button, { x: event.clientX, y: event.clientY }, invoker);
      }
    } finally { pointed = null; }
  };
  const onKey = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.metaKey || event.ctrlKey ||
        !(event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey))) return;
    const target = event.target;
    if (!(target instanceof Element) || target.closest(TEXT_ENTRY)) return;
    if (!overflowAt(target) && !target.closest(":is([data-room-message], [data-side-message]) .chat-message")) return;
    event.preventDefault();
    target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  };
  doc.addEventListener("keydown", onKey);
  doc.addEventListener("pointerdown", onPress, true);
  doc.addEventListener("contextmenu", onMenu);
  return () => {
    doc.removeEventListener("keydown", onKey);
    doc.removeEventListener("pointerdown", onPress, true);
    doc.removeEventListener("contextmenu", onMenu);
  };
}
