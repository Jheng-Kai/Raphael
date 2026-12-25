import { pixelScale, withoutRoundoff } from "./pixel-grid";
import { followLines } from "./reading-place";

export interface EdgeOptions {
  label: string;
  fixed(): number;
  width(): number;
  resize(width: number, keyboard?: boolean): boolean | void;
  done(): void;
  grow: 1 | -1;
  toggle?(): void;
}

const STEP = 16;
let active: HTMLElement | null = null;

export function mountEdge(edge: HTMLElement, o: EdgeOptions): () => void {
  edge.setAttribute("role", "separator");
  edge.setAttribute("aria-orientation", "vertical");
  edge.setAttribute("aria-label", o.label);
  edge.tabIndex = 0;
  let cancel: (() => void) | undefined;
  const down = (event: PointerEvent): void => {
    if (event.button !== 0 || active) return;
    event.preventDefault();
    const pointer = event.pointerId, scale = pixelScale();
    const box = edge.getBoundingClientRect();
    const grip = box.width ? ((o.grow > 0 ? box.right : box.left) - event.clientX) * scale : 0;
    const start = event.clientX * scale;
    let fixed = o.fixed(), x = start;
    let moved = false, applied = false, last: number | undefined, frame: number | undefined;
    try { edge.setPointerCapture(pointer); } catch { return; }
    active = edge;
    const listeners = new AbortController(), { signal } = listeners;
    const letLinesGo = followLines(() => cancel?.());
    edge.classList.add("is-dragging");
    const shield = document.createElement("div");
    shield.className = "edge-shield";
    shield.setAttribute("aria-hidden", "true");
    document.body.append(shield);

    const apply = (): boolean => {
      const width = withoutRoundoff(o.grow * ((x + grip) / pixelScale() - fixed));
      if (width === last) return true;
      applied = true;
      last = width;
      return o.resize(width) !== false;
    };
    const end = (release?: PointerEvent): void => {
      if (release && release.pointerId !== pointer) return;
      listeners.abort();
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (release?.type === "pointerup") {
        x = release.clientX * pixelScale();
        if (applied || withoutRoundoff(x - start)) apply();
      }
      active = null;
      cancel = undefined;
      shield.remove();
      edge.classList.remove("is-dragging");
      if (edge.hasPointerCapture(pointer)) edge.releasePointerCapture(pointer);
      letLinesGo();
      if (applied) o.done();
    };
    const schedule = (): void => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        if (!apply()) end();
      });
    };
    const measure = (): void => {
      fixed = o.fixed();
      if (moved) { last = undefined; schedule(); }
    };
    cancel = () => end();
    edge.addEventListener("pointermove", move => {
      if (move.pointerId !== pointer || (!moved && !withoutRoundoff(move.clientX * pixelScale() - start))) return;
      moved = true;
      x = move.clientX * pixelScale();
      schedule();
    }, { signal });
    edge.addEventListener("pointerup", end, { signal });
    edge.addEventListener("pointercancel", end, { signal });
    window.addEventListener("lostpointercapture", end, { signal, capture: true });
    window.addEventListener("blur", cancel, { signal });
    window.addEventListener("resize", measure, { signal });
    window.addEventListener("raphael:pixel-grid", measure, { signal });
  };
  const key = (event: KeyboardEvent): void => {
    if (active) return;
    const direction = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (direction) {
      event.preventDefault();
      if (o.resize(o.width() + direction * o.grow * STEP, true) !== false) o.done();
    } else if ((event.key === "Enter" || event.key === " ") && o.toggle) {
      event.preventDefault();
      o.toggle();
    }
  };
  edge.addEventListener("pointerdown", down);
  edge.addEventListener("keydown", key);
  return () => {
    cancel?.();
    edge.removeEventListener("pointerdown", down);
    edge.removeEventListener("keydown", key);
  };
}

export function savedWidth(key: string, min: number, max: number): number | null {
  try {
    const value = Number(localStorage.getItem(key));
    return Number.isFinite(value) && value >= min && value <= max ? value : null;
  } catch { return null; }
}

export function saveWidth(key: string, width: number | null): void {
  try {
    if (width === null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(width));
  } catch { }
}
