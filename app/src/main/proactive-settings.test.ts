// @vitest-environment happy-dom
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { ProactiveBuiltin } from "./types";

const api = vi.hoisted(() => ({ core: vi.fn() }));
vi.mock("./api", () => api);

import { setLocale, t } from "./i18n";
import { createProactiveSettings } from "./proactive-settings";

const builtin = (): ProactiveBuiltin[] => [
  { key: "brief", title: "晨間簡報", schedule: { kind: "daily", time: "08:30" }, enabled: true, routine_id: 41 },
  { key: "patrol", title: "巡查", schedule: { kind: "every", hours: 3, from: "09:00", to: "22:00" }, enabled: true, routine_id: 42 },
  { key: "checkin", title: "回來時的問候", schedule: null, enabled: true, routine_id: null },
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
  test("nothing is drawn before the first read, then both routines and the check-in are listed switched on, with no number to tune", async () => {
    const early = createProactiveSettings({ redraw: vi.fn(), changed: vi.fn() });
    expect(early.html()).toBe("");
    const { settings, host } = await mount();
    expect(host.redraw).toHaveBeenCalledTimes(1);
    expect(switches()).toEqual([["brief", "true"], ["patrol", "true"], ["checkin", "true"]]);
    expect(document.querySelector('[data-k="rz-builtin:checkin"] .mb-rt-main')?.textContent).toBe("回來時的問候");
    expect(document.querySelector("input, .rz-limit")).toBeNull();
    expect([...document.querySelectorAll(".mb-dh")].map(head => head.textContent)).toEqual([t("proactive.builtin")]);
    expect(document.querySelector(".rz-builtin > p")).toBeNull();
    expect(settings.routineIds()).toEqual([41, 42]);
  });

  test("switching one off asks the core for that one alone, once however often it is pressed meanwhile", async () => {
    const { settings, host } = await mount();
    api.core.mockImplementation(async () => ({ builtin: [{ ...builtin()[0]!, enabled: false }, ...builtin().slice(1)] }));
    const toggle = document.querySelector<HTMLElement>('[data-rz-builtin="brief"]')!;
    expect(settings.click(toggle)).toBe(true);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(settings.click(toggle)).toBe(true);
    await flush();
    expect(api.core.mock.calls.filter(call => call[0] === "proactive.builtin_set")).toEqual([["proactive.builtin_set", { key: "brief", enabled: false }]]);
    expect(host.changed).toHaveBeenCalledTimes(1);
    expect(switches()).toEqual([["brief", "false"], ["patrol", "true"], ["checkin", "true"]]);
    expect(settings.routineIds()).toEqual([41, 42]);
    expect(settings.click(document.body)).toBe(false);
  });

  test("a switch the core refuses goes back on", async () => {
    const { settings, host } = await mount();
    api.core.mockRejectedValue(new Error("offline"));
    settings.click(document.querySelector('[data-rz-builtin="patrol"]')!);
    await flush();
    expect(switches()).toEqual([["brief", "true"], ["patrol", "true"], ["checkin", "true"]]);
    expect(host.changed).not.toHaveBeenCalled();
  });
});

test("the built-in routines are read again when the language changes, so their names follow it", async () => {
  await mount();
  api.core.mockImplementation(async () => ({ builtin: builtin().map(row => ({ ...row, title: row.key === "brief" ? "Morning brief" : row.key === "patrol" ? "Patrol" : "Welcome back" })) }));
  setLocale("en");
  await flush();
  expect([...document.querySelectorAll(".rz-builtin b")].map(name => name.textContent)).toEqual(["Morning brief", "Patrol", "Welcome back"]);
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
