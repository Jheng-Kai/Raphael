import type { Window as TauriWindow } from "@tauri-apps/api/window";

let perPx = 1;

export const pixelScale = (): number => perPx;

export function setPixelGrid(pixels: number): void {
  if (!Number.isFinite(pixels) || pixels <= 0) return;
  const decimal = Number(pixels.toFixed(6));
  const scale = Math.fround(decimal) === pixels ? decimal : pixels;
  if (scale === perPx) return;
  perPx = scale;
  document.documentElement.style.setProperty("--px", `${1 / scale}px`);
  window.dispatchEvent(new Event("raphael:pixel-grid"));
}

export function followDisplay(view: Window = window): void {
  const update = (): void => setPixelGrid(view.devicePixelRatio);
  const watch = (): void => {
    update();
    view.matchMedia(`(resolution: ${view.devicePixelRatio}dppx)`).addEventListener("change", watch, { once: true });
  };
  watch();
  view.addEventListener?.("resize", update);
}

export function followWindowScale(host: Pick<TauriWindow, "scaleFactor" | "onScaleChanged">): (zoom: number) => void {
  let scale = window.devicePixelRatio, zoom = 1, changed = false;
  const update = (next: number): void => {
    if (!Number.isFinite(next) || next <= 0) return;
    scale = next;
    setPixelGrid(scale * zoom);
  };
  update(scale);
  void host.onScaleChanged(({ payload }) => {
    changed = true;
    update(payload.scaleFactor);
  }).catch(() => window.addEventListener("resize", () => void host.scaleFactor().then(update).catch(() => {})));
  void host.scaleFactor().then(initial => { if (!changed) update(initial); }).catch(() => {});
  return factor => { zoom = factor; update(scale); };
}

export function withoutRoundoff(value: number): number {
  const whole = Math.round(value);
  return Math.abs(value - whole) < 1e-9 ? whole : value;
}

export function evenWidth(width: number, direction: "up" | "down" | "nearest" = "nearest"): number {
  const pairs = withoutRoundoff(width * perPx) / 2;
  const snapped = direction === "down" ? Math.floor(pairs) : direction === "up" ? Math.ceil(pairs) : Math.round(pairs);
  return withoutRoundoff(2 * snapped / perPx);
}
