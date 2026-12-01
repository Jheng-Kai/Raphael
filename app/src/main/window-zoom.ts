export const ZOOM_LEVELS = [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3] as const;
export type ZoomAction = "in" | "out" | "reset";

const STORAGE_KEY = "raphael.zoom";
const EPSILON = 1e-6;

interface ZoomStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ScreenScale {
  read(): Promise<number>;
  watch(listener: (scale: number) => void): Promise<unknown> | void;
}

export function zoomLevels(scale: number): number[] {
  const known = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return ZOOM_LEVELS.filter((level) => level >= 1 || level * known >= 1 - EPSILON);
}

function nearest(levels: readonly number[], factor: number): number {
  return levels.reduce((best, level) => (Math.abs(level - factor) < Math.abs(best - factor) ? level : best), 1);
}

export function nextZoom(current: number, action: ZoomAction, levels: readonly number[] = ZOOM_LEVELS): number {
  if (action === "reset") return 1;
  const index = levels.indexOf(nearest(levels, current)) + (action === "in" ? 1 : -1);
  return levels[Math.min(levels.length - 1, Math.max(0, index))]!;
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
    return Number.isFinite(value) && value > 0 ? nearest(ZOOM_LEVELS, value) : 1;
  } catch {
    return 1;
  }
}

export function installWindowZoom(
  target: EventTarget,
  setZoom: (factor: number) => Promise<void>,
  screen: ScreenScale,
  storage: ZoomStorage | undefined = globalThis.localStorage,
): () => void {
  let chosen = saved(storage);
  let scale: number | undefined;
  const levels = () => zoomLevels(scale ?? 1);
  const apply = () => {
    if (scale === undefined) return;
    void setZoom(nearest(levels(), chosen)).catch((error) => console.warn("window zoom failed", error));
  };
  let live = true, moved = false;
  const heard = (value: number) => {
    if (!live) return;
    scale = value;
    apply();
  };
  void Promise.resolve()
    .then(() => screen.watch((value) => {
      moved = true;
      heard(value);
    }))
    .catch((error) => console.warn("window zoom: a change of screen is not followed", error))
    .then(() => screen.read())
    .then((value) => { if (!moved) heard(value); }, (error) => {
      console.warn("window zoom: the screen's scale is unknown", error);
      if (!moved) heard(1);
    });
  const onKey = (event: Event) => {
    const action = zoomAction(event as KeyboardEvent);
    if (!action) return;
    event.preventDefault();
    chosen = nextZoom(chosen, action, levels());
    try {
      storage?.setItem(STORAGE_KEY, String(chosen));
    } catch {
    }
    apply();
  };
  target.addEventListener("keydown", onKey, { capture: true });
  return () => {
    live = false;
    target.removeEventListener("keydown", onKey, { capture: true });
  };
}
