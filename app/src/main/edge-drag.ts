import { followLines } from "./reading-place";

export interface EdgeOptions {
  label: string;
  widthAt(x: number): number;
  width(): number;
  resize(width: number): boolean | void;
  done(): void;
  grow: 1 | -1;
  toggle?(): void;
}

const STEP = 16;

export const evenWidth = (width: number): number => 2 * Math.round(width / 2);

export function mountEdge(edge: HTMLElement, o: EdgeOptions): () => void {
  edge.setAttribute("role", "separator");
  edge.setAttribute("aria-orientation", "vertical");
  edge.setAttribute("aria-label", o.label);
  edge.tabIndex = 0;
  let pointer: number | null = null, grip = 0;
  let shield: HTMLElement | null = null;
  let letLinesGo: (() => void) | null = null;
  const end = (): void => {
    if (pointer === null) return;
    if (edge.hasPointerCapture(pointer)) edge.releasePointerCapture(pointer);
    pointer = null;
    edge.classList.remove("is-dragging");
    shield?.remove(); shield = null;
    letLinesGo?.(); letLinesGo = null;
    o.done();
  };
  const down = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    pointer = event.pointerId;
    const box = edge.getBoundingClientRect();
    grip = box.width ? (o.grow > 0 ? box.right : box.left) - event.clientX : 0;
    edge.setPointerCapture(event.pointerId);
    edge.classList.add("is-dragging");
    shield = document.createElement("div");
    shield.className = "edge-shield";
    shield.setAttribute("aria-hidden", "true");
    document.body.append(shield);
    letLinesGo = followLines();
  };
  const move = (event: PointerEvent): void => {
    if (pointer !== event.pointerId) return;
    if (o.resize(o.widthAt(event.clientX + grip)) === false) end();
  };
  const key = (event: KeyboardEvent): void => {
    const direction = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (direction) {
      event.preventDefault();
      if (o.resize(o.width() + direction * o.grow * STEP) !== false) o.done();
    } else if ((event.key === "Enter" || event.key === " ") && o.toggle) {
      event.preventDefault();
      o.toggle();
    }
  };
  edge.addEventListener("pointerdown", down);
  edge.addEventListener("pointermove", move);
  edge.addEventListener("pointerup", end);
  edge.addEventListener("pointercancel", end);
  edge.addEventListener("lostpointercapture", end);
  edge.addEventListener("keydown", key);
  return () => {
    end();
    edge.removeEventListener("pointerdown", down);
    edge.removeEventListener("pointermove", move);
    edge.removeEventListener("pointerup", end);
    edge.removeEventListener("pointercancel", end);
    edge.removeEventListener("lostpointercapture", end);
    edge.removeEventListener("keydown", key);
  };
}

export function savedWidth(key: string, min: number, max: number): number | null {
  try {
    const value = Number(localStorage.getItem(key));
    return Number.isFinite(value) && value >= min && value <= max ? Math.round(value) : null;
  } catch { return null; }
}

export function saveWidth(key: string, width: number | null): void {
  try {
    if (width === null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(Math.round(width)));
  } catch { }
}
