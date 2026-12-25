const SHOWN_MS = 900;
const BAR_AFTER = 24;
const NEAR_BAR = 72;
const UNDER_CLOSE = 36;

export function markScrolling(root: EventTarget, bars = ".main, .modal-body, [data-pane-scroll], .mc-scroll, .cmp-input"): () => void {
  const timers = new Map<HTMLElement, ReturnType<typeof setTimeout>>();
  const scrolled = (event: Event): void => {
    const area = event.target;
    if (!(area instanceof HTMLElement) || !area.matches(bars)) return;
    area.dataset.scrolling = "";
    clearTimeout(timers.get(area));
    timers.set(area, setTimeout(() => { timers.delete(area); delete area.dataset.scrolling; }, SHOWN_MS));
  };
  root.addEventListener("scroll", scrolled, { capture: true, passive: true });
  return () => {
    root.removeEventListener("scroll", scrolled, { capture: true });
    for (const [area, timer] of timers) { clearTimeout(timer); delete area.dataset.scrolling; }
    timers.clear();
  };
}

export function markUnder(root: EventTarget, areas = ".side .mb-scroll"): () => void {
  const scrolled = (event: Event): void => {
    const area = event.target;
    if (area instanceof HTMLElement && area.matches(areas)) area.toggleAttribute("data-under", area.scrollTop > 0);
  };
  root.addEventListener("scroll", scrolled, { capture: true, passive: true });
  return () => root.removeEventListener("scroll", scrolled, { capture: true });
}

export function markScrolled(area: HTMLElement, frame: HTMLElement, after = BAR_AFTER): () => void {
  const follow = (): void => {
    const bar = area.querySelector<HTMLElement>("[data-stick]"), pane = area.querySelector("[data-pane-scroll]");
    const gap = bar && area.scrollTop > 0 ? bar.getBoundingClientRect().top - area.getBoundingClientRect().top : Infinity;
    bar?.toggleAttribute("data-near", gap < NEAR_BAR);
    bar?.toggleAttribute("data-under", gap < UNDER_CLOSE);
    frame.toggleAttribute("data-scrolled", bar ? gap < 1 : pane ? pane.scrollTop > 0 : area.scrollTop > after);
    const late = area.querySelector<HTMLElement>("[data-late-title]"), head = late?.nextElementSibling;
    if (late && head) late.toggleAttribute("data-past", head.getBoundingClientRect().bottom <= late.getBoundingClientRect().bottom);
  };
  area.addEventListener("scroll", follow, { capture: true, passive: true });
  return follow;
}
