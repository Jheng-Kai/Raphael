import { calm } from "./slime-eyes";
import { windowVisible } from "./window-visibility";

const OPEN = new Set(["idle", "arriving", "blocked", "computer", "working"]);
const ROUND_MS = 5200;
const SOONEST_MS = 300;
const BLINK_MS = 180;
const TWICE = 1 / 7;
const SHUT = "1.06 0.1";
const BLINK: Keyframe[] = [{ scale: "1 1", offset: 0 }, { scale: SHUT, offset: 0.45 }, { scale: SHUT, offset: 0.55 }, { scale: "1 1", offset: 1 }];
const REDUCED = "(prefers-reduced-motion: reduce)";

function openShape(face: Element): SVGElement | null {
  if (face.querySelector(":scope > .slime-loop, :scope > .slime-dots")) return null;
  const shape = face.querySelector<SVGElement>(".slime-shape:last-child");
  if (!shape || !OPEN.has(shape.dataset.eyes!) || typeof shape.animate !== "function") return null;
  if (shape.parentElement!.children.length > 1 || shape.firstElementChild!.getAnimations?.().length) return null;
  const box = face.getBoundingClientRect();
  if (!(box.width > 0 && box.right > 0 && box.bottom > 0 && box.left < window.innerWidth && box.top < window.innerHeight)) return null;
  return shape.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? true ? shape : null;
}

export function startBlinking(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const awake = (): boolean => windowVisible() && !calm();
  const wait = (ms: number): void => { timer = setTimeout(turn, ms); };
  function turn(): void {
    if (!awake()) return;
    const shapes = [...document.querySelectorAll(".slime-surface:not([data-offscreen])")].flatMap(face => openShape(face) ?? []);
    const shape = shapes[Math.floor(Math.random() * shapes.length)];
    shape?.animate(BLINK, { duration: BLINK_MS, iterations: Math.random() < TWICE ? 2 : 1 });
    wait(shape ? Math.max(SOONEST_MS, ROUND_MS / shapes.length * (0.5 + Math.random())) : ROUND_MS);
  }
  const again = (): void => {
    clearTimeout(timer);
    if (awake()) wait(ROUND_MS);
  };
  const motion = typeof matchMedia === "function" ? matchMedia(REDUCED) : null;
  document.addEventListener("visibilitychange", again);
  motion?.addEventListener?.("change", again);
  again();
  return () => {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", again);
    motion?.removeEventListener?.("change", again);
  };
}
