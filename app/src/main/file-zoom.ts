import { wheelFactor, ZOOM_IN_MOST } from "./diagram-zoom";

interface Offset { left: number; top: number }
interface Viewport {
  read(): Offset;
  move(offset: Offset): void;
}

export function fileZoom(
  root: HTMLElement, signal: AbortSignal, place: { scale: number }, minimum: number, resize: (scale: number, ratio: number) => void,
  viewport: Viewport = {
    read: () => ({ left: root.scrollLeft, top: root.scrollTop }),
    move: ({ left, top }) => { root.scrollLeft = left; root.scrollTop = top; },
  },
): void {
  const options = { signal, capture: true, passive: false };
  let distance = 0, gesture = 0;
  function zoom(event: Event, factor: number, clientX: number, clientY: number): void {
    event.preventDefault();
    event.stopPropagation();
    const scale = Math.max(minimum, Math.min(ZOOM_IN_MOST, place.scale * factor));
    if (scale === place.scale || !Number.isFinite(scale)) return;
    const ratio = scale / place.scale, rect = root.getBoundingClientRect();
    const x = Number.isFinite(clientX) ? clientX - rect.left : rect.width / 2;
    const y = Number.isFinite(clientY) ? clientY - rect.top : rect.height / 2;
    const { left, top } = viewport.read();
    place.scale = scale;
    resize(scale, ratio);
    viewport.move({ left: (left + x) * ratio - x, top: (top + y) * ratio - y });
  }
  root.addEventListener("wheel", e => {
    if (!e.metaKey && !e.ctrlKey) return;
    zoom(e, wheelFactor(e, root.clientHeight), e.clientX, e.clientY);
  }, options);
  const pinch = (event: TouchEvent): void => {
    if (event.touches.length !== 2) { distance = 0; return; }
    const a = event.touches[0]!, b = event.touches[1]!;
    const next = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
    zoom(event, distance && next ? next / distance : 1, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
    distance = next;
  };
  for (const type of ["touchstart", "touchmove", "touchend", "touchcancel"] as const) root.addEventListener(type, pinch, options);
  for (const type of ["gesturestart", "gesturechange", "gestureend"]) root.addEventListener(type, event => {
    const { scale, clientX, clientY } = event as MouseEvent & { scale: number };
    zoom(event, !distance && gesture && type === "gesturechange" ? scale / gesture : 1, clientX, clientY);
    gesture = type === "gestureend" ? 0 : scale;
  }, options);
}
