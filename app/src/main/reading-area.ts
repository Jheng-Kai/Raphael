export function readingArea(scroller: HTMLElement) {
  const box = scroller.getBoundingClientRect(), style = getComputedStyle(scroller);
  const stage = scroller.parentElement;
  const find = stage?.previousElementSibling;
  const dock = stage?.querySelector(":scope > .ra-dock")?.getBoundingClientRect();
  const start = Math.max(box.top + (parseFloat(style.scrollPaddingTop) || 0),
    find?.matches(".ra-find:not([hidden])") ? find.getBoundingClientRect().bottom : box.top);
  const end = box.bottom ?? box.top + scroller.clientHeight;
  const bottom = Math.min(end - (parseFloat(style.scrollPaddingBottom) || 0), dock?.height ? dock.top : end);
  return { top: start, bottom, height: Math.max(0, bottom - start), insetTop: start - box.top, insetBottom: end - bottom };
}
