import type { MainEvent } from "./types";
import { reducedMotion } from "./ui";

const LIFTED = "raphael:fingers-lifted", RESTS_MS = 60, STEEPEST = 4, CARRY = 1, LEAVES = 0.3, SETTLES = 0.2, LONGEST_STEP_MS = 32;
export const GLIDE_MS = 340;

export const trackpad: { down: boolean | null; touch: number } = { down: null, touch: 0 };

export function followTrackpad(event: MainEvent): void {
  if (event.type !== "Trackpad") return;
  if (event.down) trackpad.touch++;
  trackpad.down = event.down;
  if (!event.down) window.dispatchEvent(new Event(LIFTED));
}

export function onceLifted(act: () => void): () => void {
  const heard = new AbortController();
  for (const kind of [LIFTED, "blur"]) window.addEventListener(kind, () => { heard.abort(); act(); }, { signal: heard.signal });
  return () => heard.abort();
}

function bezier(time: number, pace: number): number {
  let low = 0, high = 1;
  for (let i = 0; i < 20; i++) {
    const at = (low + high) / 2;
    if (3 * at * (1 - at) * (LEAVES * (1 - at) + SETTLES * at) + at ** 3 < time) low = at; else high = at;
  }
  return 3 * low * (1 - low) * (pace * LEAVES * (1 - low) + low) + low ** 3;
}

export function glide(from: number, to: number, speed: number, put: (x: number) => void, done: () => void): () => void {
  const pace = to === from ? 0 : Math.max(-CARRY, Math.min(STEEPEST, speed * GLIDE_MS / (to - from)));
  let frame = 0, last = performance.now(), time = reducedMotion() ? 1 : 0;
  const step = (now: number): void => {
    time += Math.max(0, Math.min(now - last, LONGEST_STEP_MS)) / GLIDE_MS;
    last = now;
    if (time >= 1) { put(to); done(); return; }
    put(from + (to - from) * bezier(time, pace));
    frame = requestAnimationFrame(step);
  };
  step(last);
  return () => cancelAnimationFrame(frame);
}

const SPRING = 0.55;
export const stretched = (over: number, give: number): number => give * (1 - 1 / (over * SPRING / give + 1));
export function unstretched(seen: number, give: number): number {
  const by = Math.max(0, Math.min(seen, give * 0.98));
  return by * give / (SPRING * (give - by));
}

export function onRedrawn(root: HTMLElement, what: string, act: () => void): () => void {
  const seen = new MutationObserver(records => {
    if (records.some(record => [...record.addedNodes].some(node => node instanceof Element && (node.matches(what) || node.querySelector(what))))) act();
  });
  seen.observe(root, { childList: true, subtree: true });
  return () => seen.disconnect();
}

export function speedometer(): { note(by: number): void; read(): number; reset(): void } {
  let speed = 0, at = 0;
  return {
    note(by) {
      const now = performance.now(), gap = now - at;
      if (gap <= 0) return;
      speed = gap > RESTS_MS ? 0 : speed * 0.6 + by / gap * 0.4;
      at = now;
    },
    read: () => performance.now() - at > RESTS_MS ? 0 : speed,
    reset() { speed = 0; at = performance.now(); },
  };
}
