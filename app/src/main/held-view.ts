const AROUND_PX = 100;

export function unseenWhileHeld(root: HTMLElement): (element: Element) => boolean {
  const scroller = root.closest("[data-dragging]") ? root.closest(".ra-scroll") : null;
  if (!scroller) return () => false;
  const view = scroller.getBoundingClientRect();
  return element => {
    const box = (element.closest(".thread > li") ?? element).getBoundingClientRect();
    return box.bottom < view.top - AROUND_PX || box.top > view.bottom + AROUND_PX;
  };
}
