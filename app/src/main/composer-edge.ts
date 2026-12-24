const LIST_ROOM = 4;

export function composerEdge(inside: Element, own?: DOMRect): DOMRect {
  const box = (inside.closest(".composer") ?? inside).getBoundingClientRect();
  const top = own?.top ?? box.top - LIST_ROOM;
  return new DOMRect(box.left, top, box.width, (own?.bottom ?? box.bottom) - top);
}
