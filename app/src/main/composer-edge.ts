const LIST_ROOM = 4;
const MENU_EDGE = 1;

export function composerEdge(inside: Element, own?: DOMRect): DOMRect {
  const box = (inside.closest(".composer") ?? inside).getBoundingClientRect();
  const top = own?.top ?? box.top - LIST_ROOM;
  return new DOMRect(box.left, top, box.width, (own?.bottom ?? box.bottom) - top);
}

export function flushAnchor(rect: DOMRect): DOMRect {
  return new DOMRect(rect.left + MENU_EDGE, rect.top, rect.width - 2 * MENU_EDGE, rect.height);
}

export function heldWithin(anchor: Element, left: number, width: number): number {
  const box = anchor.parentElement?.closest(".composer")?.getBoundingClientRect();
  return box && width <= box.width ? Math.max(box.left, Math.min(left, box.right - width)) : left;
}
