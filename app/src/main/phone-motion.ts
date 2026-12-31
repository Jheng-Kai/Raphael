import { reducedMotion } from "./ui";

export function play(el: Element | null | undefined, frames: Keyframe[], ms: number): void {
  el?.animate?.(reducedMotion() ? [{ opacity: 0.25 }, { opacity: 1 }] : frames,
    { duration: reducedMotion() ? 150 : ms, easing: "cubic-bezier(.2, .8, .2, 1)" });
}

export const enter = (el: Element | null | undefined, from: string, ms: number): void =>
  play(el, [{ transform: from, opacity: 0 }, { transform: "none", opacity: 1 }], ms);
