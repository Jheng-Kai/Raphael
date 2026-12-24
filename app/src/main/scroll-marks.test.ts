// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { markScrolled, markScrolling } from "./scroll-marks";

beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ""; });

const scrollTo = (area: HTMLElement, top: number): void => { area.scrollTop = top; area.dispatchEvent(new Event("scroll")); };
const at = (el: Element, top: number, bottom: number): void => { el.getBoundingClientRect = () => ({ top, bottom }) as DOMRect; };

test("a scrolling area is marked while it moves and for a moment after, and only an area that carries a bar", () => {
  document.body.innerHTML = `<div class="modal-body"></div><div class="other"></div>`;
  const area = document.querySelector<HTMLElement>(".modal-body")!, other = document.querySelector<HTMLElement>(".other")!;
  const stop = markScrolling(document);
  scrollTo(area, 40);
  scrollTo(other, 40);
  expect([area.hasAttribute("data-scrolling"), other.hasAttribute("data-scrolling")]).toEqual([true, false]);
  vi.advanceTimersByTime(800);
  scrollTo(area, 60);
  vi.advanceTimersByTime(800);
  expect(area.hasAttribute("data-scrolling")).toBe(true);
  vi.advanceTimersByTime(200);
  expect(area.hasAttribute("data-scrolling")).toBe(false);
  scrollTo(area, 80);
  stop();
  expect(area.hasAttribute("data-scrolling")).toBe(false);
});

test("a frame is marked once its area has left the top", () => {
  document.body.innerHTML = `<div class="frame"><div class="area"></div></div>`;
  const frame = document.querySelector<HTMLElement>(".frame")!, area = document.querySelector<HTMLElement>(".area")!;
  markScrolled(area, frame, 8);
  scrollTo(area, 8);
  expect(frame.hasAttribute("data-scrolled")).toBe(false);
  scrollTo(area, 9);
  expect(frame.hasAttribute("data-scrolled")).toBe(true);
  scrollTo(area, 0);
  expect(frame.hasAttribute("data-scrolled")).toBe(false);
});

test("a bar that sticks is marked as it nears the top, and its frame when it arrives", () => {
  document.body.innerHTML = `<div class="frame"><div class="area"><div data-stick></div></div></div>`;
  const frame = document.querySelector<HTMLElement>(".frame")!, area = document.querySelector<HTMLElement>(".area")!, bar = area.querySelector<HTMLElement>("[data-stick]")!;
  at(area, 100, 500);
  markScrolled(area, frame);
  at(bar, 130, 160);
  scrollTo(area, 50);
  expect([bar.hasAttribute("data-near"), frame.hasAttribute("data-scrolled")]).toEqual([true, false]);
  at(bar, 100, 130);
  scrollTo(area, 80);
  expect([bar.hasAttribute("data-near"), frame.hasAttribute("data-scrolled")]).toEqual([true, true]);
  at(bar, 200, 230);
  scrollTo(area, 10);
  expect([bar.hasAttribute("data-near"), frame.hasAttribute("data-scrolled")]).toEqual([false, false]);
});

test("a title that comes late is marked once the heading under it has passed behind it", () => {
  document.body.innerHTML = `<div class="frame"><div class="area"><div data-late-title></div><h2></h2></div></div>`;
  const frame = document.querySelector<HTMLElement>(".frame")!, area = document.querySelector<HTMLElement>(".area")!;
  const late = area.querySelector<HTMLElement>("[data-late-title]")!, head = area.querySelector("h2")!;
  at(late, 100, 140);
  markScrolled(area, frame);
  at(head, 150, 180);
  scrollTo(area, 10);
  expect(late.hasAttribute("data-past")).toBe(false);
  at(head, 100, 130);
  scrollTo(area, 60);
  expect(late.hasAttribute("data-past")).toBe(true);
});

test("the composer's long words show their scroll bar only while they scroll, as panes and dialogs do", () => {
  document.body.innerHTML = '<div class="cmp-input"></div>';
  const field = document.querySelector<HTMLElement>(".cmp-input")!;
  const stop = markScrolling(document);
  field.dispatchEvent(new Event("scroll"));
  expect(field.hasAttribute("data-scrolling")).toBe(true);
  vi.advanceTimersByTime(1000);
  expect(field.hasAttribute("data-scrolling")).toBe(false);
  stop();
  expect(readFileSync("src/main/styles.css", "utf8")).toContain(":is(.main, .modal-body, [data-pane-scroll], .mc-scroll, .cmp-input):not([data-scrolling])::-webkit-scrollbar-thumb:not(:hover, :active) { background-color: transparent; }");
});
