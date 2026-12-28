// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { fileZoom } from "./file-zoom";

test.each([1, .5])("document zoom keeps the pointer fixed and stays between %s and four", minimum => {
  const root = document.createElement("div"), stop = new AbortController();
  root.scrollTop = 120;
  const place = { scale: 1 };
  fileZoom(root, stop.signal, place, minimum, () => {});
  const wheel = (deltaY: number, ctrlKey = false, metaKey = false) =>
    root.dispatchEvent(Object.assign(new WheelEvent("wheel", { cancelable: true, deltaY }), { ctrlKey, metaKey, clientX: 60, clientY: 80 }));
  expect(wheel(-40)).toBe(true);
  expect(wheel(-40, true)).toBe(false);
  expect(place.scale).toBeGreaterThan(1);
  expect(root.scrollTop + 80).toBeCloseTo(200 * place.scale);
  expect(root.scrollLeft + 60).toBeCloseTo(60 * place.scale);
  for (let i = 0; i < 20; i++) wheel(-100, false, true);
  expect(place.scale).toBe(4);
  for (let i = 0; i < 30; i++) wheel(100, true);
  expect(place.scale).toBe(minimum);
  stop.abort();
  expect(wheel(-40, true)).toBe(true);
});

test("a two finger pinch changes the page at the midpoint without taking over a single touch", () => {
  const root = document.createElement("div"), stop = new AbortController(), place = { scale: 1 };
  fileZoom(root, stop.signal, place, 1, () => {});
  const gesture = (name: string, ...points: number[]) => root.dispatchEvent(Object.assign(new Event(name, { cancelable: true }), {
    touches: points.map(clientX => ({ clientX, clientY: 50 })),
  }));
  expect(gesture("touchstart", 60)).toBe(true);
  gesture("touchstart", 60, 140);
  expect(gesture("touchmove", 20, 180)).toBe(false);
  expect(place.scale).toBe(2);
  expect(root.scrollLeft).toBe(100);
  expect(root.scrollTop).toBe(50);
  gesture("touchend", 60);
  expect(gesture("touchmove", 70)).toBe(true);
  stop.abort();
});
