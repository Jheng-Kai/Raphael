export const NEAR_BOTTOM_PX = 80;

export function readingArea(scroller: HTMLElement) {
  const box = scroller.getBoundingClientRect(), style = getComputedStyle(scroller);
  const stage = scroller.parentElement;
  const find = stage?.previousElementSibling;
  const dock = stage && [...stage.children].find(node => node.classList.contains("ra-dock"))?.getBoundingClientRect();
  const start = Math.max(box.top + (parseFloat(style.scrollPaddingTop) || 0),
    find?.matches(".ra-find:not([hidden])") ? find.getBoundingClientRect().bottom : box.top);
  const end = box.bottom ?? box.top + scroller.clientHeight;
  const bottom = Math.min(end - (parseFloat(style.scrollPaddingBottom) || 0), dock?.height ? dock.top : end);
  return { left: box.left, right: box.right, top: start, bottom, height: Math.max(0, bottom - start), insetTop: start - box.top, insetBottom: end - bottom };
}
