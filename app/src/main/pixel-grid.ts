let perPx = 1;

export function setPixelGrid(pixels: number): void {
  if (!Number.isFinite(pixels) || pixels <= 0 || pixels === perPx) return;
  perPx = pixels;
  document.documentElement.style.setProperty("--px", `${1 / pixels}px`);
  window.dispatchEvent(new Event("raphael:pixel-grid"));
}

export function followDisplay(view: Window = window): void {
  setPixelGrid(view.devicePixelRatio);
  view.matchMedia(`(resolution: ${view.devicePixelRatio}dppx)`).addEventListener("change", () => followDisplay(view), { once: true });
}

export function evenWidth(width: number, direction: "up" | "down" | "nearest" = "nearest"): number {
  const pairs = width * perPx / 2;
  const snapped = direction === "down" ? Math.floor(pairs + 1e-9) : direction === "up" ? Math.ceil(pairs - 1e-9) : Math.round(pairs);
  const result = 2 * snapped / perPx;
  return Math.abs(result - Math.round(result)) < 1e-9 ? Math.round(result) : result;
}
