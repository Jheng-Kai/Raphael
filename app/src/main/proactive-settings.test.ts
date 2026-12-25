// @vitest-environment happy-dom
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { ProactiveBuiltin } from "./types";

const api = vi.hoisted(() => ({ core: vi.fn() }));
vi.mock("./api", () => api);

import { setLocale, t } from "./i18n";
import { createProactiveSettings } from "./proactive-settings";

const builtin = (): ProactiveBuiltin[] => [
  { key: "brief", title: "今天的重點", schedule: { kind: "daily", time: "08:30" }, prompt: "告訴我今天的重點。", enabled: false, routine_id: 41 },
  { key: "patrol", title: "定時巡查", schedule: { kind: "every", hours: 3, from: "09:00", to: "22:00" }, prompt: "有新的事才說。", enabled: true, routine_id: 42 },
];
const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const switches = (): string[][] => [...document.querySelectorAll("[data-rz-builtin]")].map(toggle => [toggle.getAttribute("data-rz-builtin")!, toggle.getAttribute("aria-checked")!]);

async function mount() {
  const host = { redraw: vi.fn(() => { document.body.innerHTML = settings.html(); }), changed: vi.fn() };
  const settings = createProactiveSettings(host);
  await settings.load();
  return { settings, host };
}

beforeEach(() => {
  setLocale("zh-TW");
  document.body.innerHTML = "";
  api.core.mockReset();
  api.core.mockImplementation(async () => ({ builtin: builtin() }));
});

describe("Raphael's own routines", () => {
  test("nothing is drawn before the first read, then both routines are listed, each with its own switch and no number to tune", async () => {
    const early = createProactiveSettings({ redraw: vi.fn(), changed: vi.fn() });
    expect(early.html()).toBe("");
    const { settings, host } = await mount();
    expect(host.redraw).toHaveBeenCalledTimes(1);
    expect(switches()).toEqual([["brief", "false"], ["patrol", "true"]]);
    expect(document.querySelector("input, .rz-limit")).toBeNull();
    expect([...document.querySelectorAll(".mb-dh")].map(head => head.textContent)).toEqual([t("proactive.builtin")]);
    expect(document.querySelector(".rz-builtin > p")).toBeNull();
    expect(settings.routineIds()).toEqual([41, 42]);
  });

  test("each opens to when it runs and what it is told to do", async () => {
    const { settings } = await mount();
    for (const row of builtin()) {
      expect(settings.click(document.querySelector(`[data-rz-routine="${row.key}"] b`)!)).toBe(true);
      const dialog = document.querySelector(".rv-dialog")!;
      expect(dialog.querySelector(".mb-dialog-head, h2")?.textContent).toContain(row.title);
      expect(dialog.querySelector(".rv-prompt")?.textContent).toBe(row.prompt);
      expect(dialog.querySelector(".rv-when .routine-sentence")?.textContent).toContain(row.key === "brief" ? "08:30" : "22:00");
      dialog.remove();
    }
    expect(api.core.mock.calls.map(call => call[0])).toEqual(["proactive.overview"]);
  });

  test("switching one asks the core for that one alone, once however often it is pressed meanwhile", async () => {
    const { settings, host } = await mount();
    api.core.mockImplementation(async () => ({ builtin: [{ ...builtin()[0]!, enabled: true }, ...builtin().slice(1)] }));
    const toggle = document.querySelector<HTMLElement>('[data-rz-builtin="brief"]')!;
    expect(settings.click(toggle)).toBe(true);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(settings.click(toggle)).toBe(true);
    await flush();
    expect(api.core.mock.calls.filter(call => call[0] === "proactive.builtin_set")).toEqual([["proactive.builtin_set", { key: "brief", enabled: true }]]);
    expect(host.changed).toHaveBeenCalledTimes(1);
    expect(switches()).toEqual([["brief", "true"], ["patrol", "true"]]);
    expect(settings.routineIds()).toEqual([41, 42]);
    expect(settings.click(document.body)).toBe(false);
  });

  test("a switch the core refuses goes back on", async () => {
    const { settings, host } = await mount();
    api.core.mockRejectedValue(new Error("offline"));
    settings.click(document.querySelector('[data-rz-builtin="patrol"]')!);
    await flush();
    expect(switches()).toEqual([["brief", "false"], ["patrol", "true"]]);
    expect(host.changed).not.toHaveBeenCalled();
  });
});

test("the built-in routines are read again when the language changes, so their names follow it", async () => {
  await mount();
  api.core.mockImplementation(async () => ({ builtin: builtin().map(row => ({ ...row, title: row.key === "brief" ? "Today's highlights" : "Patrol" })) }));
  setLocale("en");
  await flush();
  expect([...document.querySelectorAll(".rz-builtin b")].map(name => name.textContent)).toEqual(["Today's highlights", "Patrol"]);
  setLocale("zh-TW");
  await flush();
});

test("a language chosen before the panel was ever opened reaches the built-in routines too", async () => {
  const redraw = vi.fn();
  const settings = createProactiveSettings({ redraw, changed: vi.fn() });
  setLocale("en");
  await flush();
  expect(redraw).toHaveBeenCalledTimes(1);
  expect(settings.routineIds()).toEqual([41, 42]);
  setLocale("zh-TW");
  await flush();
});
