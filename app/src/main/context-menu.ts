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
  { more: '[data-msg="user-menu"]', row: ':is([data-msg-kind="slack"], [data-msg-kind="discord"]) .msg-sub' },
  { more: '[data-act="local-menu"]', row: ".lm-row" },
  { more: '[data-act="word-menu"]', row: ".wrow" },
  { more: '[data-act="history-menu"]', row: ".hrow" },
  { more: '[data-conn="server-menu"]', row: ".cs-page .cs-summary" },
  { more: '[data-conn="account-menu"]', row: ".cs-acct" },
  { more: '[data-act="more-message"]', row: ".chat-message" },
  { more: '[data-au="event-more"]', row: ".au-event" },
  { more: '[data-pop="more"]', row: ".au-pop-detail" },
  { more: '[data-ms="skill-more"]', row: ".ms-subhead" },
  { more: '[data-ms="command-more"]', row: ".ms-subhead" },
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

const DRAG_PX = 4;

export function installContextMenus(doc: Document = document): () => void {
  let press: { x: number; y: number } | null = null;
  const onPress = (event: MouseEvent): void => {
    press = event.button === 2 ? { x: event.clientX, y: event.clientY } : null;
  };
  const onMenu = (event: MouseEvent): void => {
    if (event.target instanceof HTMLInputElement) return;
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
      if (event.button !== 2) {
        const box = found.row.getBoundingClientRect();
        pressOverflow(found.button, found.button.getClientRects().length > 0 ? undefined : { x: box.left + 16, y: box.top + box.height / 2 });
      } else if (pressed === null || Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) <= DRAG_PX) {
        pressOverflow(found.button, { x: event.clientX, y: event.clientY });
      }
    } finally { pointed = null; }
  };
  doc.addEventListener("pointerdown", onPress, true);
  doc.addEventListener("contextmenu", onMenu);
  return () => {
    doc.removeEventListener("pointerdown", onPress, true);
    doc.removeEventListener("contextmenu", onMenu);
  };
}
