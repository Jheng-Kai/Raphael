// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { markScrolling } from "./scroll-marks";

test("the composer's long words show their scroll bar only while they scroll, as panes and dialogs do", () => {
  vi.useFakeTimers();
  document.body.innerHTML = '<div class="cmp-input"></div>';
  const field = document.querySelector<HTMLElement>(".cmp-input")!;
  const stop = markScrolling(document);
  field.dispatchEvent(new Event("scroll"));
  expect(field.hasAttribute("data-scrolling")).toBe(true);
  vi.advanceTimersByTime(1000);
  expect(field.hasAttribute("data-scrolling")).toBe(false);
  stop();
  vi.useRealTimers();
  expect(readFileSync("src/main/styles.css", "utf8")).toContain(":is(.main, .modal-body, [data-pane-scroll], .mc-scroll, .cmp-input):not([data-scrolling])::-webkit-scrollbar-thumb:not(:hover, :active) { background-color: transparent; }");
});
