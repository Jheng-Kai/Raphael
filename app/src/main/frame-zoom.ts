let pageZoom = 1;
let missed = false;

function apply(): void {
  document.documentElement.style.setProperty("--frame-zoom", String(missed ? pageZoom : 1));
}

export function setPageZoom(factor: number): void {
  pageZoom = factor;
  document.documentElement.style.setProperty("--page-zoom", String(factor));
  apply();
}

export function screenMeasured(frame: HTMLElement, pixels: unknown): void {
  const given = frame.clientWidth * devicePixelRatio;
  if (pageZoom === 1 || !given || typeof pixels !== "number" || !Number.isFinite(pixels) || pixels <= 0) return;
  const ratio = given / pixels;
  missed = Math.abs(ratio - pageZoom) < Math.abs(ratio - 1);
  apply();
}
