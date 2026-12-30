// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GLIDE_MS, followTrackpad, glide, onceLifted, speedometer, stretched, trackpad } from "./trackpad";

beforeEach(() => { vi.useFakeTimers(); trackpad.down = null; });
afterEach(() => { vi.useRealTimers(); });

const slope = (from: number, to: number, speed: number): number => {
  const [x, y] = glide(from, to, speed).curve.match(/-?[\d.]+/g)!.map(Number);
  return y! / x!;
};

test("nothing is known of the fingers until the shell tells, and every touch counts as a new one", () => {
  expect(trackpad.down).toBeNull();
  const before = trackpad.touch;
  followTrackpad({ type: "Trackpad", down: true });
  followTrackpad({ type: "Trackpad", down: false });
  followTrackpad({ type: "Trackpad", down: true });
  expect([trackpad.down, trackpad.touch - before]).toEqual([true, 2]);
});

test("a lift is heard once, a window that loses the front counts as one, and nothing is heard after leaving", () => {
  const heard = vi.fn();
  onceLifted(heard);
  followTrackpad({ type: "Trackpad", down: false });
  followTrackpad({ type: "Trackpad", down: false });
  expect(heard).toHaveBeenCalledTimes(1);
  onceLifted(heard);
  window.dispatchEvent(new Event("blur"));
  onceLifted(heard)();
  followTrackpad({ type: "Trackpad", down: false });
  expect(heard).toHaveBeenCalledTimes(2);
});

test("a glide leaves at the speed of the fingers and ends without a jolt", () => {
  expect(slope(40, 90, 50 / GLIDE_MS)).toBeCloseTo(1, 1);
  expect(slope(40, 90, 100 / GLIDE_MS)).toBeCloseTo(2, 1);
  expect(slope(90, 0, 0.2)).toBeLessThan(0);
  expect(slope(0, 90, 50)).toBeLessThanOrEqual(4);
  expect(slope(0, 90, 0)).toBe(0);
  expect(glide(0, 90).curve).toMatch(/, 1\)$/);
});

test("the speed follows the last moves and is gone once the fingers rest", () => {
  const speed = speedometer();
  speed.reset();
  for (let i = 0; i < 12; i++) { vi.advanceTimersByTime(8); speed.note(8); }
  expect(speed.read()).toBeCloseTo(1, 1);
  vi.advanceTimersByTime(200);
  expect(speed.read()).toBe(0);
});

test("a stretch follows at first and never passes what it gives", () => {
  expect(stretched(0, 60)).toBe(0);
  expect(stretched(10, 60)).toBeGreaterThan(4);
  expect(stretched(10_000, 60)).toBeLessThan(60);
});
