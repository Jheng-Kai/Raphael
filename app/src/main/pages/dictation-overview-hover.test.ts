// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import type { AppContext, DeviceSettings, StatsSummary } from "../types";

const period = { dictations: 4, words: 1200, audio_seconds: 300, cost_usd: 0.1 };
const stats: StatsSummary = {
  today: period, week: period, month: period, all: period, streak_days: 2, active_days: 3, longest_streak_days: 5, speed_wpm: 80, time_saved_seconds: 1800,
  by_day: [{ date: "2026-10-19", dictations: 0, words: 0 }, { date: "2026-10-20", dictations: 4, words: 1200 }, { date: "2026-10-21", dictations: 2, words: 300 }],
};

vi.mock("@tauri-apps/api/app", () => ({ getVersion: () => Promise.resolve("0.0.0") }));
vi.mock("../api", () => ({ statsSummary: vi.fn(() => Promise.resolve(stats)) }));

import { closeMenu, openPopover } from "../ui";
import { setLocale } from "../i18n";
import { createDictationOverview } from "./dictation-overview";

afterEach(() => { document.body.replaceChildren(); setLocale("zh-TW"); });

const device = { dictation_keys: ["AltRight"], paste_last_keys: [], agent_keys: [], tidy_keys: [], dictation_mode: "toggle" } as unknown as DeviceSettings;
const app = { device: () => device, cleared: { on: vi.fn() }, go: vi.fn() } as unknown as AppContext;

async function opened(): Promise<HTMLElement> {
  const page = createDictationOverview(app);
  document.body.append(page.el);
  page.show();
  await vi.waitFor(() => expect(page.el.querySelector('.heat rect[data-date="2026-10-20"]')).not.toBeNull());
  return page.el;
}

describe("a day of the activity grid", () => {
  test("says its words under the pointer, outlined, and puts them away when the pointer leaves it", async () => {
    const el = await opened();
    const tip = el.querySelector<HTMLElement>(".heat-tip")!;
    const day = el.querySelector<SVGRectElement>('.heat rect[data-date="2026-10-20"]')!;
    expect(tip.hidden).toBe(true);
    day.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe("10 月 20 日：1,200 字");
    expect(tip.getAttribute("role")).toBe("tooltip");
    expect(day.classList.contains("is-picked")).toBe(true);
    const next = el.querySelector<SVGRectElement>('.heat rect[data-date="2026-10-21"]')!;
    day.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: next }));
    next.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    expect(tip.textContent).toBe("10 月 21 日：300 字");
    expect(day.classList.contains("is-picked")).toBe(false);
    next.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: el }));
    expect(tip.hidden).toBe(true);
    expect(next.classList.contains("is-picked")).toBe(false);
  });

  test("a popover clears the reading and the selected day together", async () => {
    const el = await opened(), day = el.querySelector(".heat rect[data-tip]")!;
    day.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    expect(day.classList.contains("is-picked")).toBe(true);
    try {
      openPopover(el, "", { role: "dialog", className: "menu" });
      expect(day.classList.contains("is-picked")).toBe(false);
      expect(el.querySelector<HTMLElement>(".heat-tip")!.hidden).toBe(true);
    } finally { closeMenu(); }
  });

  test("the words go when what holds the page is scrolled", async () => {
    const el = await opened(), day = el.querySelector(".heat rect[data-tip]")!;
    const scroller = document.createElement("main");
    document.body.append(scroller);
    scroller.append(el);
    day.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    scroller.dispatchEvent(new Event("scroll"));
    expect(el.querySelector<HTMLElement>(".heat-tip")!.hidden).toBe(true);
    expect(day.classList.contains("is-picked")).toBe(false);
  });

  test("a press adds nothing: no history opens and the words stay what the pointer showed", async () => {
    const el = await opened();
    const day = el.querySelector<SVGRectElement>('.heat rect[data-date="2026-10-20"]')!;
    day.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    day.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(el.querySelector<HTMLElement>(".heat-tip")!.hidden).toBe(false);
    expect(app.go).not.toHaveBeenCalled();
  });
});

test("arrows read a day or week, Home and End reach recorded days and Escape clears the reading", async () => {
  const { statsSummary } = await import("../api");
  const by_day = Array.from({ length: 15 }, (_, i) => ({
    date: `2026-10-${i + 10}`, dictations: i === 0 || i === 5 ? 0 : 1, words: i === 5 ? 0 : i * 10,
  }));
  vi.mocked(statsSummary).mockResolvedValueOnce({ ...stats, by_day: by_day.slice(0, 13) });
  const el = await opened();
  const chart = el.querySelector<SVGSVGElement>(".heat[tabindex]")!;
  const tip = el.querySelector<HTMLElement>(".heat-tip")!;
  const press = (key: string) => chart.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  const read = (day: number) => {
    expect(chart.querySelectorAll(".is-picked")).toHaveLength(1);
    const marked = chart.querySelector<SVGRectElement>(".is-picked")!;
    expect(marked.dataset.date).toBe(`2026-10-${day}`);
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe(marked.dataset.tip);
    expect(tip.getAttribute("aria-live")).toBe("polite");
    expect(document.getElementById(chart.getAttribute("aria-describedby")!)).toBe(tip);
  };
  chart.focus();
  read(22);
  expect(press("ArrowLeft")).toBe(false); read(15);
  expect(tip.textContent).toBe("10 月 15 日：0 字");
  press("ArrowUp"); read(14);
  press("ArrowRight"); read(21);
  press("ArrowDown"); read(22);
  press("ArrowRight"); read(22);
  press("Home"); read(11);
  press("ArrowUp"); read(11);
  press("End"); read(22);
  expect(press("Escape")).toBe(false);
  expect(tip.hidden).toBe(true);
  expect(chart.querySelector(".is-picked")).toBeNull();
  expect(chart.hasAttribute("aria-describedby")).toBe(false);
  expect(document.activeElement).toBe(chart);
  press("ArrowUp"); read(21);
  expect(press("Tab")).toBe(true);
  chart.blur();
  expect(tip.hidden).toBe(true);
});

test("a refreshed chart keeps its focused date and uses the same reading for pointer and keyboard", async () => {
  const el = await opened();
  const chart = el.querySelector<SVGSVGElement>(".heat")!;
  chart.focus();
  chart.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
  setLocale("en");
  const refreshed = el.querySelector<SVGSVGElement>(".heat")!;
  expect(document.activeElement).toBe(refreshed);
  const day = refreshed.querySelector<SVGRectElement>('[data-date="2026-10-20"]')!;
  expect(day.classList.contains("is-picked")).toBe(true);
  const tip = el.querySelector<HTMLElement>(".heat-tip")!;
  expect(tip.textContent).toContain("1,200 words");
  day.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  expect(tip.textContent).toBe(day.dataset.tip);
  expect(tip.getAttribute("aria-live")).toBe("off");
  refreshed.blur();
  expect(tip.hidden).toBe(true);
});

test("pointer readings never choose the keyboard day on entry, movement or redraw", async () => {
  const el = await opened();
  const chart = () => el.querySelector<SVGSVGElement>(".heat")!;
  const hover = (day: number) => chart().querySelector(`[data-date="2026-10-${day}"]`)!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  const picked = () => chart().querySelector<SVGRectElement>(".is-picked")?.dataset.date;
  hover(20);
  chart().querySelector(".is-picked")!.dispatchEvent(new PointerEvent("pointerout", { bubbles: true }));
  chart().focus();
  expect(picked()).toBe("2026-10-21");
  chart().dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
  hover(21);
  expect(picked()).toBe("2026-10-21");
  setLocale("en");
  expect(document.activeElement).toBe(chart());
  expect(picked()).toBe("2026-10-20");
  chart().blur();
  chart().focus();
  expect(picked()).toBe("2026-10-21");
});
