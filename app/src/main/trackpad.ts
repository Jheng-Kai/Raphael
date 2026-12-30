import type { MainEvent } from "./types";
import { reducedMotion } from "./ui";

const LIFTED = "raphael:fingers-lifted", RESTS_MS = 60, STEEPEST = 4, CARRY = 1, LEAVES = 0.3;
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

export interface Glide { ms: number; curve: string }

export function glide(from: number, to: number, speed = 0): Glide {
  const pace = to === from ? 0 : Math.max(-CARRY, Math.min(STEEPEST, speed * GLIDE_MS / (to - from)));
  return { ms: reducedMotion() ? 0 : GLIDE_MS, curve: `cubic-bezier(${LEAVES}, ${Number((pace * LEAVES).toFixed(3))}, 0.2, 1)` };
}

const SPRING = 0.55;
export const stretched = (over: number, give: number): number => give * (1 - 1 / (over * SPRING / give + 1));
export function unstretched(seen: number, give: number): number {
  const by = Math.max(0, Math.min(seen, give * 0.98));
  return by * give / (SPRING * (give - by));
}

export const standsAt = (part: HTMLElement): number => parseFloat(getComputedStyle(part).translate) || 0;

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
