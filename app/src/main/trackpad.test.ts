// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GLIDE_MS, followTrackpad, glide, onceLifted, speedometer, stretched, trackpad } from "./trackpad";

beforeEach(() => { vi.useFakeTimers(); trackpad.down = null; });
afterEach(() => { vi.useRealTimers(); });

const FRAME = 16;
const path = (from: number, to: number, speed: number): number[] => {
  const steps: number[] = [];
  let ended = false;
  glide(from, to, speed, x => steps.push(x), () => { ended = true; });
  vi.advanceTimersByTime(GLIDE_MS + FRAME);
  expect(ended).toBe(true);
  return steps;
};
const slope = (from: number, to: number, speed: number): number => (path(from, to, speed)[1]! - from) / (to - from) * GLIDE_MS / FRAME;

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
  expect(slope(40, 90, 50 / GLIDE_MS)).toBeCloseTo(1, 0);
  expect(slope(40, 90, 100 / GLIDE_MS)).toBeCloseTo(2, 0);
  expect(slope(90, 0, 0.2)).toBeLessThan(0);
  expect(slope(0, 90, 50)).toBeLessThanOrEqual(4);
  expect(slope(0, 90, 0)).toBeLessThan(0.3);
  const steps = path(0, 90, 0);
  expect(90 - steps[steps.length - 2]!).toBeLessThan(0.5);
  expect(steps[steps.length - 1]).toBe(90);
});

test("a glide is drawn at every frame, takes its last step once and stops where it is told to", () => {
  const steps = path(0, 90, 0);
  expect(steps.length).toBeGreaterThan(20);
  expect(steps.every((x, i) => !i || x >= steps[i - 1]!)).toBe(true);
  expect(steps.filter(x => x === 90)).toHaveLength(1);
  const put = vi.fn(), done = vi.fn(), stop = glide(0, 90, 0, put, done);
  vi.advanceTimersByTime(GLIDE_MS / 2);
  stop();
  const drawn = put.mock.calls.length;
  vi.advanceTimersByTime(GLIDE_MS * 2);
  expect([put.mock.calls.length, done.mock.calls.length]).toEqual([drawn, 0]);
});

test("a glide goes on where it stood when the page was held up, and never jumps", () => {
  const frames: FrameRequestCallback[] = [], steps: number[] = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(step => frames.push(step));
  glide(0, 90, 0, x => steps.push(x), () => {});
  let now = performance.now();
  const next = (after: number): number => { now += after; frames.shift()!(now); return steps[steps.length - 1]! - steps[steps.length - 2]!; };
  for (let i = 0; i < 5; i++) next(16);
  const usual = next(16), held = next(400);
  expect(held).toBeLessThan(usual * 4);
  expect(steps[steps.length - 1]).toBeLessThan(90);
  vi.restoreAllMocks();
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
