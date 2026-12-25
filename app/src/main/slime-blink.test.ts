// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { startBlinking } from "./slime-blink";

const played: { face: string; options: KeyframeAnimationOptions }[] = [];
let stop = (): void => {};
let hidden = false;

const face = (id: string, { eyes = "idle", extra = "", attrs = "", left = 10 } = {}): string =>
  `<span class="slime-surface" id="${id}" data-left="${left}" ${attrs}>${extra}<svg><g><g class="slime-shape" data-eyes="${eyes}"><path/></g></g></svg></span>`;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const left = Number((this as HTMLElement).dataset.left);
    return { left, right: left + 40, top: 10, bottom: 50, width: 40, height: 40 } as DOMRect;
  });
  SVGElement.prototype.animate = function (this: SVGElement, _frames: unknown, options?: number | KeyframeAnimationOptions) {
    played.push({ face: this.closest(".slime-surface")!.id, options: options as KeyframeAnimationOptions });
    return {} as Animation;
  };
});

afterEach(() => {
  stop();
  delete (SVGElement.prototype as { animate?: unknown }).animate;
  played.length = 0;
  hidden = false;
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("one face blinks at a time, each about every five seconds, and the wait never goes under 300 ms", () => {
  document.body.innerHTML = face("a") + face("b", { eyes: "working" });
  stop = startBlinking();
  vi.advanceTimersByTime(5199);
  expect(played).toHaveLength(0);
  vi.advanceTimersByTime(1);
  expect(played).toHaveLength(1);
  vi.advanceTimersByTime(2600);
  expect(played).toHaveLength(2);
  document.body.innerHTML = Array.from({ length: 40 }, (_, index) => face(`f${index}`)).join("");
  vi.advanceTimersByTime(2600);
  const count = played.length;
  vi.advanceTimersByTime(299);
  expect(played).toHaveLength(count);
  vi.advanceTimersByTime(1);
  expect(played).toHaveLength(count + 1);
});

test("every blink is a finite animation of 180 ms, and one in seven blinks twice", () => {
  document.body.innerHTML = face("a");
  stop = startBlinking();
  vi.advanceTimersByTime(5200);
  vi.mocked(Math.random).mockReturnValue(0.1);
  vi.advanceTimersByTime(5200);
  expect(played.map(blink => blink.options)).toEqual([{ duration: 180, iterations: 1 }, { duration: 180, iterations: 2 }]);
});

test("faces that are hidden, closed-eyed, looping, in dots or off the window never blink", () => {
  document.body.innerHTML = face("asleep", { eyes: "sleeping" }) + face("done", { eyes: "done" }) + face("away", { attrs: "data-offscreen" }) +
    face("out", { left: 5000 }) + face("loop", { extra: '<span class="slime-loop"></span>' }) + face("dots", { extra: '<span class="slime-dots"></span>' }) +
    face("unseen") + face("ok", { eyes: "blocked" });
  Object.defineProperty(document.querySelector("#unseen .slime-shape")!, "checkVisibility", { value: () => false });
  stop = startBlinking();
  vi.advanceTimersByTime(20800);
  expect(new Set(played.map(blink => blink.face))).toEqual(new Set(["ok"]));
});

test("no timer runs while the window is hidden or motion is reduced, and blinking starts again on return", () => {
  document.body.innerHTML = face("a");
  stop = startBlinking();
  hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  expect(vi.getTimerCount()).toBe(0);
  hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  vi.advanceTimersByTime(5200);
  expect(played).toHaveLength(1);
  stop();
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  stop = startBlinking();
  expect(vi.getTimerCount()).toBe(0);
});
