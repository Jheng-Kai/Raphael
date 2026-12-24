// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { markScrolled, markScrolling, markUnder } from "./scroll-marks";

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

test("the bar draws in while it is still clear of the close, and is in place at once when a jump takes it there", () => {
  document.body.innerHTML = `<div class="frame"><div class="area"><div data-stick></div></div></div>`;
  const frame = document.querySelector<HTMLElement>(".frame")!, area = document.querySelector<HTMLElement>(".area")!, bar = area.querySelector<HTMLElement>("[data-stick]")!;
  at(area, 100, 500);
  markScrolled(area, frame);
  const marks = (top: number): boolean[] => {
    at(bar, top, top + 30);
    scrollTo(area, 200 - top);
    return [bar.hasAttribute("data-near"), bar.hasAttribute("data-under")];
  };
  expect(marks(180)).toEqual([false, false]);
  expect(marks(160)).toEqual([true, false]);
  expect(marks(120)).toEqual([true, true]);
  const css = readFileSync(join(__dirname, "connections.css"), "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain("@media (prefers-reduced-motion: no-preference) {\n  .cs-bar, .cs-bar .field { transition: padding 0.14s ease, height 0.14s ease; }\n}\n.cs-bar[data-under], .cs-bar[data-under] .field { transition: none; }");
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

test("the list of members is marked only while rows lie above it, and fades its head then, open or folded", () => {
  document.body.innerHTML = `<aside class="side"><nav class="mb-scroll"></nav></aside><nav class="mb-scroll"></nav>`;
  const [list, other] = [...document.querySelectorAll<HTMLElement>(".mb-scroll")] as [HTMLElement, HTMLElement];
  const stop = markUnder(document);
  scrollTo(list, 1);
  scrollTo(other, 1);
  expect([list.hasAttribute("data-under"), other.hasAttribute("data-under")]).toEqual([true, false]);
  scrollTo(list, 0);
  expect(list.hasAttribute("data-under")).toBe(false);
  stop();
  scrollTo(list, 5);
  expect(list.hasAttribute("data-under")).toBe(false);
  const css = readFileSync("src/main/sidebar.css", "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain(".side .mb-scroll[data-under] { mask-image: linear-gradient(to bottom, transparent, var(--text) var(--sp-5), var(--text) calc(100% - var(--side-fade)), transparent); }");
  expect(css.match(/data-under/g)).toHaveLength(1);
  expect(readFileSync("src/main/main.ts", "utf8")).toContain("markUnder(document);");
});
