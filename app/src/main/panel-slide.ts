import { reducedMotion } from "./ui";

export const PANEL_SLIDE_MS = 320;
const TIMING = { duration: PANEL_SLIDE_MS, easing: "cubic-bezier(0.32, 0.72, 0, 1)" };
const PARTS = [".mb-head-l", ".conversation-head", ".ra-tools", ".ra-find", ".ra-older", ".ra-none", ".sr-slot", ".ra-wait > *", ".ra-dock > *", ".thread > :not(.tn)", ".thread > .tn > *"]
  .map(part => `:scope > .mb-chat:not(.au-room-pane) ${part}`).join(", ");
const SCROLLERS = ":scope > .mb-chat:not(.au-room-pane) .ra-scroll";
const AT_RIGHT = ".ra-tools, .me", CENTRED = ".conversation-head, .ra-find, .ra-none, .ra-wait > *, .ra-dock > *, .day, .thread-new";

function edgeOf(part: Element): number | null {
  const box = part.getBoundingClientRect();
  if (!box.width || box.bottom < 0 || box.top > innerHeight) return null;
  return part.matches(AT_RIGHT) ? box.right : part.matches(CENTRED) ? (box.left + box.right) / 2 : box.left;
}

export interface PanelSlide {
  run(change: () => void): void;
  stop(): void;
}

export function panelSlide(panel: HTMLElement): PanelSlide {
  let moving: Animation[] = [], widened: HTMLElement[] = [];
  const narrow = (): void => {
    for (const scroller of widened) scroller.style.marginRight = scroller.style.paddingRight = "";
    widened = [];
  };
  const widen = (scroller: HTMLElement, by: number): void => {
    scroller.style.paddingRight = `calc(${getComputedStyle(scroller).paddingRight || "0px"} + ${by}px)`;
    scroller.style.marginRight = `${-by}px`;
    widened.push(scroller);
  };
  const stop = (): void => {
    for (const animation of moving) animation.cancel();
    moving = [];
    narrow();
  };
  const play = (el: Element, from: Keyframe, to: Keyframe, hold: boolean): void => {
    const animation = el.animate([from, to], { ...TIMING, fill: hold ? "forwards" : "none" });
    animation.finished.catch(() => {});
    moving.push(animation);
  };
  const glide = (el: Element, from: number, to = 0): void => {
    if (Math.abs(from - to) >= 1) play(el, { translate: `${from}px 0` }, { translate: `${to}px 0` }, to !== 0);
  };
  return {
    stop,
    run(change) {
      const page = panel.parentElement;
      if (!page || page.hidden || reducedMotion() || typeof panel.animate !== "function") {
        stop();
        change();
        return;
      }
      const parts = [...page.querySelectorAll(PARTS)].map(part => [part, edgeOf(part)] as const);
      const scrim = page.querySelector<HTMLElement>(":scope > .mb-det-scrim");
      const shaded = (): boolean => !!scrim && getComputedStyle(scrim).display !== "none";
      const shade = shaded() ? Number(getComputedStyle(scrim!).opacity) : 0;
      const at = panel.hidden ? null : panel.getBoundingClientRect().left;
      stop();
      change();
      const box = panel.getBoundingClientRect(), closing = panel.classList.contains("leaving");
      glide(panel, at === null ? box.width : at - box.left, closing ? box.width : 0);
      if (shaded()) play(scrim!, { opacity: shade }, { opacity: closing ? 0 : 1 }, closing);
      const shifts = parts.map(([part, from]) => { const to = from === null ? null : edgeOf(part); return from === null || to === null ? 0 : from - to; });
      const past = Math.max(0, ...shifts);
      if (past >= 1) for (const scroller of page.querySelectorAll<HTMLElement>(SCROLLERS)) widen(scroller, past);
      parts.forEach(([part], index) => glide(part, shifts[index]!));
      const mine = moving;
      void Promise.allSettled(mine.map(animation => animation.finished)).then(() => { if (moving === mine) narrow(); });
    },
  };
}
