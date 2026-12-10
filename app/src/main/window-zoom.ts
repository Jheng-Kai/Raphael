export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 3;
export const ZOOM_STEP = 0.1;
export type ZoomAction = "in" | "out" | "reset";

const STORAGE_KEY = "raphael.zoom";

interface ZoomStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const within = (factor: number): number => Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, factor)) * 100) / 100;

export function nextZoom(current: number, action: ZoomAction): number {
  if (action === "reset") return 1;
  return within(current + (action === "in" ? ZOOM_STEP : -ZOOM_STEP));
}

export function zoomAction(event: KeyboardEvent): ZoomAction | null {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return null;
  switch (event.code) {
    case "Equal": case "NumpadAdd": return "in";
    case "Minus": case "NumpadSubtract": return "out";
    case "Digit0": case "Numpad0": return "reset";
    default: return null;
  }
}

function saved(storage: ZoomStorage | undefined): number {
  try {
    const value = Number(storage?.getItem(STORAGE_KEY));
    return Number.isFinite(value) && value > 0 ? within(value) : 1;
  } catch {
    return 1;
  }
}

export function installWindowZoom(
  target: EventTarget,
  setZoom: (factor: number) => Promise<void>,
  storage: ZoomStorage | undefined = globalThis.localStorage,
): () => void {
  let chosen = saved(storage);
  const apply = () => void setZoom(chosen).catch((error) => console.warn("window zoom failed", error));
  apply();
  const onKey = (event: Event) => {
    const action = zoomAction(event as KeyboardEvent);
    if (!action) return;
    event.preventDefault();
    chosen = nextZoom(chosen, action);
    try {
      storage?.setItem(STORAGE_KEY, String(chosen));
    } catch {
    }
    apply();
  };
  target.addEventListener("keydown", onKey, { capture: true });
  return () => target.removeEventListener("keydown", onKey, { capture: true });
}
