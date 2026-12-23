const SHOWN_MS = 900;
const BAR_AFTER = 24;

export function markScrolling(root: EventTarget, bars = ".main, .modal-body, .cs-results"): () => void {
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

export function markScrolled(area: HTMLElement, frame: HTMLElement, after = BAR_AFTER): () => void {
  const follow = (): void => { frame.toggleAttribute("data-scrolled", area.scrollTop > after); };
  area.addEventListener("scroll", follow, { passive: true });
  return follow;
}
