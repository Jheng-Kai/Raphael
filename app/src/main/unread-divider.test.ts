// @vitest-environment happy-dom
import { expect, test, vi } from "vitest";
import { TRANSCRIPT_WINDOW } from "./transcript-window";
import { openUnread, unreadInTail } from "./unread-divider";

const opened = (line: number, header = ""): number => {
  document.body.innerHTML = '<div class="ra-scroll"><ol class="thread"><li class="thread-new"></li></ol></div>';
  const scroller = document.querySelector<HTMLElement>(".ra-scroll")!;
  scroller.style.setProperty("scroll-padding-top", header);
  Object.defineProperties(scroller, { scrollHeight: { value: 1500 }, clientHeight: { value: 500 } });
  vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue({ top: 0 } as DOMRect);
  vi.spyOn(scroller.querySelector(".thread-new")!, "getBoundingClientRect").mockReturnValue({ top: line } as DOMRect);
  openUnread(scroller, scroller.querySelector<HTMLElement>(".thread-new")!);
  return scroller.scrollTop;
};

test("a conversation with news opens with their line right under its header, so a tall header never covers the first one", () => {
  expect([opened(700), opened(700, "60px"), opened(700, "104px")]).toEqual([676, 640, 596]);
  expect(opened(1080, "104px")).toBe(976);
  expect(opened(1200, "104px")).toBe(1500);
});

test("a conversation that fits its view opens at its end, though its first news stands under the header", () => {
  document.body.innerHTML = '<div class="ra-scroll"><ol class="thread"><li class="thread-new"></li></ol></div>';
  const scroller = document.querySelector<HTMLElement>(".ra-scroll")!, line = scroller.querySelector<HTMLElement>(".thread-new")!;
  scroller.style.setProperty("scroll-padding-top", "104px");
  Object.defineProperties(scroller, { scrollHeight: { value: 500 }, clientHeight: { value: 500 } });
  vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue({ top: 0 } as DOMRect);
  vi.spyOn(line, "getBoundingClientRect").mockReturnValue({ top: 64 } as DOMRect);
  expect(openUnread(scroller, line)).toBe(false);
});

test("a first unseen turn inside the newest window leaves the window alone", () => {
  expect(unreadInTail(36 - 16, 36)).toBe(true);
  expect(unreadInTail(36 - TRANSCRIPT_WINDOW.initial, 36)).toBe(true);
  expect(unreadInTail(0, 5)).toBe(true);
});

test("a first unseen turn farther back than the newest window is centred, as a run that long opens at its line", () => {
  expect(unreadInTail(36 - TRANSCRIPT_WINDOW.initial - 1, 36)).toBe(false);
  expect(unreadInTail(10, 100)).toBe(false);
});
