const SHOWN_MS = 900;
const BAR_AFTER = 24;
const NEAR_BAR = 36;

export function markScrolling(root: EventTarget, bars = ".main, .modal-body, [data-pane-scroll], .mc-scroll"): () => void {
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

export function markScrolled(area: HTMLElement, frame: HTMLElement): () => void {
  const follow = (): void => {
    const bar = area.querySelector<HTMLElement>("[data-stick]");
    const gap = bar && area.scrollTop > 0 ? bar.getBoundingClientRect().top - area.getBoundingClientRect().top : Infinity;
    bar?.toggleAttribute("data-near", gap < NEAR_BAR);
    frame.toggleAttribute("data-scrolled", bar ? gap < 1 : (area.querySelector("[data-pane-scroll]") ?? area).scrollTop > (area.querySelector("[data-pane-scroll]") ? 0 : BAR_AFTER));
    const late = area.querySelector<HTMLElement>("[data-late-title]"), head = late?.nextElementSibling;
    if (late && head) late.toggleAttribute("data-past", head.getBoundingClientRect().bottom <= late.getBoundingClientRect().bottom);
  };
  area.addEventListener("scroll", follow, { capture: true, passive: true });
  return follow;
}
