export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 3;
export const ZOOM_STEP = 0.1;
export const ZOOM_FAR = 2;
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
  let chosen = saved(storage), applied = 1, busy = false;
  const apply = async (remember: boolean): Promise<void> => {
    if (busy) return;
    busy = true;
    const factor = chosen;
    try {
      await setZoom(factor);
      applied = factor;
      document.documentElement.toggleAttribute("data-zoom-far", factor > ZOOM_FAR);
      if (remember) {
        try { storage?.setItem(STORAGE_KEY, String(factor)); } catch { }
      }
    } catch (error) {
      if (chosen === factor) chosen = applied;
      console.warn("window zoom failed", error);
    }
    busy = false;
    if (chosen !== applied) void apply(true);
  };
  void apply(false);
  const onKey = (event: Event) => {
    const action = zoomAction(event as KeyboardEvent);
    if (!action) return;
    event.preventDefault();
    chosen = nextZoom(chosen, action);
    void apply(true);
  };
  target.addEventListener("keydown", onKey, { capture: true });
  return () => target.removeEventListener("keydown", onKey, { capture: true });
}
