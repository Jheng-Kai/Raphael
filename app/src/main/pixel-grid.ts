let perPx = 1;

const upTo = (digits: number, value: number): number => Math.ceil(value * 10 ** digits) / 10 ** digits;

export function setPixelGrid(pixels: number): void {
  if (!Number.isFinite(pixels) || pixels <= 0 || pixels === perPx) return;
  perPx = pixels;
  document.documentElement.style.setProperty("--px", `${1 / pixels}px`);
}

export function followDisplay(view: Window = window): void {
  setPixelGrid(view.devicePixelRatio);
  view.matchMedia(`(resolution: ${view.devicePixelRatio}dppx)`).addEventListener("change", () => followDisplay(view), { once: true });
}

export const evenWidth = (width: number): number => upTo(4, 2 * Math.round(width * perPx / 2) / perPx);
