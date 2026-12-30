// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { beforeEach, expect, test, vi } from "vitest";
import { t } from "./i18n";
import { unreadMore } from "./unread-more";

let nav: HTMLElement, scrolled = 0, stop = (): void => {};
const frames = (): Promise<void> => new Promise(done => setTimeout(done, 40));
const row = (light: string, top: number, height = 54): string => `<div class="nav mb-row" data-top="${top}" data-height="${height}">${light && `<span class="mb-dot" data-light="${light}"></span>`}</div>`;
const pill = (where: "above" | "below"): HTMLButtonElement => document.querySelector<HTMLButtonElement>(`.is-${where} > .unread-more`)!;
const shown = (): boolean[] => [!pill("above").hidden, !pill("below").hidden];

async function draw(...rows: string[]): Promise<void> {
  nav.querySelector(".mb-list")!.innerHTML = rows.join("");
  nav.querySelectorAll<HTMLElement>(".mb-row").forEach(line => { line.getBoundingClientRect = () => new DOMRect(0, Number(line.dataset.top) - scrolled, 200, Number(line.dataset.height)); });
  nav.dispatchEvent(new Event("scroll"));
  await frames();
}

beforeEach(() => {
  stop();
  scrolled = 0;
  document.body.innerHTML = '<aside class="mb-col"><div class="mb-top"></div><nav class="mb-scroll"><div class="mb-list"></div></nav></aside>';
  nav = document.querySelector<HTMLElement>(".mb-scroll")!;
  nav.getBoundingClientRect = () => new DOMRect(0, 0, 200, 400);
  nav.scrollBy = vi.fn((options: ScrollToOptions) => { scrolled += options.top!; }) as unknown as typeof nav.scrollBy;
  stop = unreadMore(nav);
});

test("an unread member out of view brings a button on its side, and a press goes to the nearest one", async () => {
  await draw(row("message", -300), row("done", -100), row("message", 100), row("message", 600), row("message", 900));
  expect(shown()).toEqual([true, true]);
  expect([pill("above").textContent, pill("above").getAttribute("aria-label"), pill("above").title]).toEqual(Array(3).fill(t("members.moreUnread")));
  pill("below").click();
  expect(scrolled).toBe(600 + 27 - 200);
  scrolled = 0;
  pill("above").click();
  expect(scrolled).toBe(-100 + 27 - 200);
});

test("nothing shows for what is in view, is read, waits or is folded away", async () => {
  await draw(row("message", 0), row("", 700), row("waiting", 800), row("failed", 900), row("message", 1000, 0));
  expect(shown()).toEqual([false, false]);
  await draw(row("message", 600));
  expect(shown()).toEqual([false, true]);
  scrolled = 400;
  nav.dispatchEvent(new Event("scroll"));
  await frames();
  expect(shown()).toEqual([false, false]);
});

test("in the narrow sidebar only its round arrow is drawn", () => {
  const css = readFileSync("src/main/sidebar.css", "utf8");
  expect(css).toContain(":root[data-sidebar-collapsed] .side .btn.unread-more span { display: none; }");
  expect(css).toContain(":root[data-sidebar-collapsed] .side .btn.unread-more { width: var(--h-menu); height: var(--h-menu); min-height: var(--h-menu); padding: 0; }");
});
