// @vitest-environment happy-dom
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { ProactiveBuiltin } from "./types";

const api = vi.hoisted(() => ({ core: vi.fn(), settingsSet: vi.fn() }));
vi.mock("./api", () => api);

import { setLocale, t } from "./i18n";
import { PROACTIVE_LIMITS, createProactiveSettings } from "./proactive-settings";

const LIMITS: Record<string, number> = { proactive_open_proposals: 12, proactive_hourly_proposals: 3, proactive_step_attempts: 2, connector_suggestion_quiet_days: 30 };
const builtin = (): ProactiveBuiltin[] => [
  { key: "brief", title: "晨間簡報", schedule: { kind: "daily", time: "08:30" }, enabled: false, routine_id: null },
  { key: "patrol", title: "巡查", schedule: { kind: "every", hours: 3, from: "09:00", to: "22:00" }, enabled: false, routine_id: null },
];
const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const switches = (): string[][] => [...document.querySelectorAll("[data-rz-builtin]")].map(toggle => [toggle.getAttribute("data-rz-builtin")!, toggle.getAttribute("aria-checked")!]);

async function mount() {
  const host = { redraw: vi.fn(() => { document.body.innerHTML = settings.html() + settings.limitsHTML(); }), changed: vi.fn() };
  const settings = createProactiveSettings(host);
  await settings.load();
  return { settings, host };
}

beforeEach(() => {
  setLocale("zh-TW");
  document.body.innerHTML = "";
  for (const fn of Object.values(api)) fn.mockReset();
  api.core.mockImplementation(async () => ({ builtin: builtin(), limits: { ...LIMITS } }));
  api.settingsSet.mockResolvedValue(undefined);
});

describe("Raphael's own routines and limits", () => {
  test("nothing is drawn before the first read, then both routines are listed switched off beside the four limits", async () => {
    const early = createProactiveSettings({ redraw: vi.fn(), changed: vi.fn() });
    expect(early.html() + early.limitsHTML()).toBe("");
    const { settings, host } = await mount();
    expect(host.redraw).toHaveBeenCalledTimes(1);
    expect(switches()).toEqual([["brief", "false"], ["patrol", "false"]]);
    expect([...document.querySelectorAll<HTMLInputElement>(".rz-limit input")].map(input => [input.id, input.value]))
      .toEqual(PROACTIVE_LIMITS.map(([key]) => [`rz-limit-${key}`, String(LIMITS[key])]));
    expect([...document.querySelectorAll(".mb-dh")].map(head => head.textContent)).toEqual([t("proactive.builtin"), t("proactive.limits")]);
    expect(document.querySelector(".rz-builtin > .rz-note")?.textContent).toBe(t("proactive.builtinNote"));
    expect(settings.routineIds()).toEqual([]);
  });

  test("switching one on asks the core for that one alone, and its routine is then known as Raphael's own", async () => {
    const { settings, host } = await mount();
    api.core.mockImplementation(async () => ({ builtin: [{ ...builtin()[0]!, enabled: true, routine_id: 41 }, builtin()[1]!] }));
    const toggle = document.querySelector<HTMLElement>('[data-rz-builtin="brief"]')!;
    expect(settings.click(toggle)).toBe(true);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(settings.click(toggle)).toBe(true);
    await flush();
    expect(api.core.mock.calls.filter(call => call[0] === "proactive.builtin_set")).toEqual([["proactive.builtin_set", { key: "brief", enabled: true }]]);
    expect(host.changed).toHaveBeenCalledTimes(1);
    expect(switches()).toEqual([["brief", "true"], ["patrol", "false"]]);
    expect(settings.routineIds()).toEqual([41]);
    expect(settings.click(document.body)).toBe(false);
  });

  test("a switch the core refuses goes back off", async () => {
    const { settings, host } = await mount();
    api.core.mockRejectedValue(new Error("offline"));
    settings.click(document.querySelector('[data-rz-builtin="patrol"]')!);
    await flush();
    expect(switches()).toEqual([["brief", "false"], ["patrol", "false"]]);
    expect(host.changed).not.toHaveBeenCalled();
  });

  test("a limit is a whole number kept within its range, and is saved only when it changed", async () => {
    const { settings } = await mount();
    const field = (key: string): HTMLInputElement => document.querySelector<HTMLInputElement>(`#rz-limit-${key}`)!;
    const type = (key: string, value: string): string => { const input = field(key); input.value = value; expect(settings.change(input)).toBe(true); return input.value; };
    expect(type("proactive_open_proposals", "99")).toBe("50");
    expect(type("proactive_open_proposals", "abc")).toBe("50");
    expect(type("proactive_open_proposals", "2.5")).toBe("50");
    expect(type("proactive_open_proposals", "")).toBe("50");
    expect(type("proactive_open_proposals", "50")).toBe("50");
    expect(type("proactive_hourly_proposals", "0")).toBe("0");
    expect(type("proactive_step_attempts", "0")).toBe("1");
    expect(type("connector_suggestion_quiet_days", "30")).toBe("30");
    expect(api.settingsSet.mock.calls).toEqual([["proactive_open_proposals", 50], ["proactive_hourly_proposals", 0], ["proactive_step_attempts", 1]]);
    expect(settings.change(document.createElement("input"))).toBe(false);
  });

  test("a limit that could not be saved shows what is still in force", async () => {
    const { settings } = await mount();
    api.settingsSet.mockRejectedValue(new Error("offline"));
    const input = document.querySelector<HTMLInputElement>("#rz-limit-proactive_step_attempts")!;
    input.value = "4";
    settings.change(input);
    await flush();
    expect(document.querySelector<HTMLInputElement>("#rz-limit-proactive_step_attempts")!.value).toBe("2");
  });
});

test("the built-in routines are read again when the language changes, so their names follow it", async () => {
  await mount();
  api.core.mockImplementation(async () => ({ builtin: builtin().map(row => ({ ...row, title: row.key === "brief" ? "Morning brief" : "Patrol" })), limits: { ...LIMITS } }));
  setLocale("en");
  await flush();
  expect([...document.querySelectorAll(".rz-builtin b")].map(name => name.textContent)).toEqual(["Morning brief", "Patrol"]);
  setLocale("zh-TW");
  await flush();
});
