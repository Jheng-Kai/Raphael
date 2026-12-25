import type { SlimeState } from "./slime";

interface Reach { side: number; up: number; down: number }
interface EyeShape { path: string; middle: number; reach: Reach }

const FREE: Reach = { side: 9, up: 2.5, down: 5 };
const ROAMING: Reach = { side: 5, up: 2.5, down: 2 };
const WIDE_OPEN: Reach = { side: 6, up: 0, down: 4 };
const OPEN = "M 42.5 44.5 Q 43 48 43.5 51.5 M 55.5 44.5 Q 56 48 56.5 51.5";

export const EYES: Record<SlimeState, EyeShape> = {
  idle: { path: OPEN, middle: 50, reach: FREE },
  arriving: { path: OPEN, middle: 50, reach: FREE },
  thinking: { path: OPEN, middle: 50, reach: FREE },
  searching: { path: OPEN, middle: 50, reach: ROAMING },
  working: { path: "M 40.8 48.53 Q 43 49 45.2 49.47 M 54.8 49.47 Q 57 49 59.2 48.53", middle: 51, reach: FREE },
  computer: { path: "M 42.21 45.24 Q 43 48 43.79 50.76 M 55.21 45.24 Q 56 48 56.79 50.76", middle: 50, reach: ROAMING },
  waiting: { path: "M 40 48 Q 44 48 48 48 M 56 48 Q 60 48 64 48", middle: 50, reach: ROAMING },
  blocked: { path: "M 42 43 Q 42 46 42 49 M 58 43 Q 58 46 58 49", middle: 46, reach: WIDE_OPEN },
  error: { path: "M 38 52 Q 43 57 48 52 M 52 52 Q 57 57 62 52", middle: 54, reach: FREE },
  done: { path: "M 38.5 50.25 Q 43 41.25 47.5 50.25 M 52.5 50.25 Q 57 41.25 61.5 50.25", middle: 50, reach: FREE },
  sleeping: { path: "M 38.51 50.31 Q 43 50 47.49 49.69 M 52.51 49.69 Q 57 50 61.49 50.31", middle: 52, reach: FREE },
};

export const eyesHTML = (state: SlimeState): string =>
  `<g class="slime-shape" data-eyes="${state}" style="--middle:${EYES[state].middle}px"><path class="slime-eyes" d="${EYES[state].path}"/></g>`;

export const calm = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

const SHUT_MS = 90;
const BLINK_MS = 220;
const SHUT = "1.06 0.1";
const OPENING: Keyframe[] = [
  { opacity: 0, scale: SHUT, offset: 0 }, { opacity: 0, scale: SHUT, offset: SHUT_MS / BLINK_MS },
  { opacity: 1, scale: SHUT, offset: SHUT_MS / BLINK_MS, easing: "cubic-bezier(0.2, 0.7, 0.3, 1)" }, { opacity: 1, scale: "1 1", offset: 1 },
];
const CLOSING: Keyframe[] = [{ opacity: 1, scale: SHUT, offset: 0.99 }, { opacity: 0, scale: SHUT }];
const shutting = new WeakMap<Element, number>();

function shapeNode(state: SlimeState): SVGElement {
  const holder = document.createElementNS("http://www.w3.org/2000/svg", "g");
  holder.innerHTML = eyesHTML(state);
  return holder.firstElementChild as SVGElement;
}

export function changeEyes(holder: Element, state: SlimeState, seen = true): void {
  const was = holder.lastElementChild as SVGElement;
  if (EYES[was.dataset.eyes as SlimeState].path === EYES[state].path) { was.dataset.eyes = state; return; }
  const next = shapeNode(state);
  if (!seen || calm() || typeof next.animate !== "function") { holder.replaceChildren(next); return; }
  const now = performance.now(), since = now - (shutting.get(holder) ?? -Infinity), midway = since < SHUT_MS;
  if (midway) was.replaceWith(next);
  else {
    shutting.set(holder, now);
    was.previousElementSibling?.remove();
    was.after(next);
    was.firstElementChild!.animate(CLOSING, { duration: SHUT_MS, easing: "cubic-bezier(0.6, 0, 0.9, 0.4)", fill: "forwards" }).onfinish = () => was.remove();
  }
  const opening = next.firstElementChild!.animate(OPENING, { duration: BLINK_MS });
  if (midway) opening.currentTime = since;
}

const BOX = 92;
const FACE = 1.25;
const EYE_GAP = 13;
const FITTED_PX = 48;
const facePixel = (size: number): number => size <= FITTED_PX ? Math.round(EYE_GAP * FACE * size / BOX) / EYE_GAP : FACE * size / BOX;

export function gazeToward(dx: number, dy: number, size: number, { side, up, down } = FREE): { x: number; y: number } {
  const distance = Math.hypot(dx, dy);
  if (distance === 0 || size <= 0) return { x: 0, y: 0 };
  const pull = Math.min(1, distance / (size / 2)) / distance, pixel = facePixel(size) * (window.devicePixelRatio || 1);
  const whole = (units: number): number => +(Math.round(units * pixel) / pixel).toFixed(2) || 0;
  return { x: whole(dx * pull * side), y: whole(dy * pull * (dy < 0 ? up : down)) };
}

const ROWS = ".mb-item, .au-room-row, .au-room-heading, .room-row, .room-board-member, .rv-who";
const CHOICES = ".mb-item, .au-room-row, .rz-entry, .mb-preset-slime, .template-starter, .side-search-row";
const AREAS = [[".mb-panel-identity", ".mb-det"], [".ms-id", ".ms-pane"]] as const;
const CURRENT = '[aria-current="true"], .side-search-row[data-lit]';
const HOLDERS = "button, a, li, tr, article, .conversation-card, [role='dialog'], .ob";
const SURFACE = ".slime-surface";
const areaOf = (face: Element): Element | null => AREAS.reduce<Element | null>((found, [subject, area]) => found ?? (face.closest(subject) && face.closest(area)), null);
const placeOf = (face: Element): Element => areaOf(face) ?? face.closest(ROWS) ?? face.closest(HOLDERS) ?? face;
const PLACES = `${ROWS}, ${HOLDERS}, ${SURFACE}, ${AREAS.map(([, area]) => area).join(", ")}`;

function facesAt(target: Element | null): Set<HTMLElement> {
  const faces = new Set<HTMLElement>();
  for (let place = target; place; place = place.parentElement) {
    if (!place.matches(PLACES)) continue;
    const held = place.matches(SURFACE) ? [place as HTMLElement] : place.querySelectorAll<HTMLElement>(`${SURFACE}:not([data-offscreen])`);
    for (const face of held) if (placeOf(face) === place) faces.add(face);
  }
  return faces;
}

let pointer: { x: number; y: number; target: Element | null } | null = null;
let gazeFrame = 0;
let gazing = new Set<HTMLElement>();

function openEyes(face: HTMLElement, open: boolean): void {
  if (face.dataset.state === "sleeping") changeEyes(face.querySelector(".slime-gaze")!, open || face.closest(CURRENT) ? "idle" : "sleeping");
}

function gaze(): void {
  gazeFrame = 0;
  const faces = facesAt(pointer?.target ?? null), still = calm();
  for (const face of gazing) {
    if (faces.has(face)) continue;
    delete face.dataset.slimeGazing;
    face.style.removeProperty("--slime-gaze-x");
    face.style.removeProperty("--slime-gaze-y");
    openEyes(face, false);
  }
  gazing = faces;
  if (!pointer) return;
  for (const face of faces) {
    const box = face.getBoundingClientRect();
    const eyes = still || face.closest(CHOICES) ? { x: 0, y: 0 } : gazeToward(pointer.x - (box.left + box.width / 2), pointer.y - (box.top + box.height / 2), box.width, EYES[face.dataset.state as SlimeState].reach);
    face.style.setProperty("--slime-gaze-x", `${eyes.x}px`);
    face.style.setProperty("--slime-gaze-y", `${eyes.y}px`);
    if (face.dataset.slimeGazing !== undefined) continue;
    face.dataset.slimeGazing = "";
    openEyes(face, true);
  }
}

export function lookAgain(): void {
  for (const face of document.querySelectorAll<HTMLElement>(`${SURFACE}[data-state="sleeping"]`)) openEyes(face, gazing.has(face));
  if (gazing.size && !gazeFrame) gazeFrame = requestAnimationFrame(gaze);
}

function lookAt(next: typeof pointer): void {
  if (next === null && pointer === null) return;
  pointer = next;
  if (!gazeFrame) gazeFrame = requestAnimationFrame(gaze);
}

export function followPointer(): void {
  document.addEventListener("pointermove", event => {
    lookAt(event.pointerType === "touch" ? null : { x: event.clientX, y: event.clientY, target: event.target instanceof Element ? event.target : null });
  }, { passive: true });
  document.addEventListener("pointerout", event => { if (!event.relatedTarget) lookAt(null); });
  window.addEventListener("blur", () => lookAt(null));
}
