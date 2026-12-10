// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import { ZOOM_MAX, ZOOM_MIN, ZOOM_STEP, installWindowZoom, nextZoom, zoomAction } from "./window-zoom";

const key = (code: string, init: Partial<KeyboardEventInit> = {}) =>
  new KeyboardEvent("keydown", { code, ctrlKey: true, cancelable: true, ...init });

function memory(initial?: string) {
  const values = new Map<string, string>(initial === undefined ? [] : [["raphael.zoom", initial]]);
  return { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => void values.set(k, v), values };
}

describe("window zoom", () => {
  test("steps of 10% from 50% to 300%, and no further", () => {
    expect([ZOOM_MIN, ZOOM_MAX, ZOOM_STEP]).toEqual([0.5, 3, 0.1]);
    expect(nextZoom(1, "in")).toBe(1.1);
    expect(nextZoom(1, "out")).toBe(0.9);
    expect(nextZoom(0.7, "out")).toBe(0.6);
    expect(nextZoom(0.5, "out")).toBe(0.5);
    expect(nextZoom(2.9, "in")).toBe(3);
    expect(nextZoom(3, "in")).toBe(3);
    expect(nextZoom(4, "out")).toBe(3);
    expect(nextZoom(2.4, "reset")).toBe(1);
  });

  test("Ctrl with plus, minus or zero on either keyboard row", () => {
    expect(zoomAction(key("Equal"))).toBe("in");
    expect(zoomAction(key("NumpadAdd"))).toBe("in");
    expect(zoomAction(key("Minus"))).toBe("out");
    expect(zoomAction(key("NumpadSubtract"))).toBe("out");
    expect(zoomAction(key("Digit0"))).toBe("reset");
    expect(zoomAction(key("Equal", { ctrlKey: false }))).toBeNull();
    expect(zoomAction(key("Equal", { altKey: true }))).toBeNull();
    expect(zoomAction(key("KeyA"))).toBeNull();
  });

  test("keys move the zoom within the limits, stop the browser's own zoom and remember the level", () => {
    const target = new EventTarget();
    const applied: number[] = [];
    const storage = memory("2.8");
    installWindowZoom(target, async (factor) => { applied.push(factor); }, storage);
    expect(applied).toEqual([2.8]);
    for (let i = 0; i < 4; i++) {
      const event = key("Equal");
      target.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    }
    expect(applied.slice(1)).toEqual([2.9, 3, 3, 3]);
    expect(storage.values.get("raphael.zoom")).toBe("3");
    target.dispatchEvent(key("Digit0"));
    for (let i = 0; i < 6; i++) target.dispatchEvent(key("Minus"));
    expect(applied.slice(5)).toEqual([1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.5]);
    expect(storage.values.get("raphael.zoom")).toBe("0.5");
  });

  test("a saved level comes back at once, the same on every screen", () => {
    const applied: number[] = [];
    installWindowZoom(new EventTarget(), async (factor) => { applied.push(factor); }, memory("0.6"));
    expect(applied).toEqual([0.6]);
  });

  test("a missing, broken or out-of-range saved value starts within the limits", () => {
    const applied: number[] = [];
    const zoom = async (factor: number) => { applied.push(factor); };
    installWindowZoom(new EventTarget(), zoom, memory());
    installWindowZoom(new EventTarget(), zoom, memory("nonsense"));
    installWindowZoom(new EventTarget(), zoom, memory("9"));
    installWindowZoom(new EventTarget(), zoom, memory("0.2"));
    expect(applied).toEqual([1, 1, 3, 0.5]);
  });
});
