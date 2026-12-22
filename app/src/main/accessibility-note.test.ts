// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("../shared/platform", async original => ({ ...(await original<typeof import("../shared/platform")>()), IS_MAC: true, PLATFORM: "macos" }));

import * as api from "./api";
import { LOCALES, setLocale } from "./i18n";
import { accessibilityNote, accessibilityTeller, bindMissing } from "./missing";

const RENAMED: api.AccessNeeded = { list: "Device Control and Data Access", full: null, asks: false };
const SPLIT: api.AccessNeeded = { list: "System & App Protection Override", full: "Override System Protections", asks: false };
const toast = (): HTMLElement | null => document.querySelector(".toast .missing-note");
let focused = true;

beforeEach(() => {
  focused = true;
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
});
afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = ""; setLocale("zh-TW"); });

test.each(LOCALES.map(({ id }) => id))("the %s note names the list as System Settings does, and the full choice where macOS also offers a partial one", locale => {
  setLocale(locale);
  document.body.innerHTML = accessibilityNote(RENAMED);
  expect(document.body.textContent).toContain(RENAMED.list);
  expect(document.querySelector("[data-missing-pane]")).not.toBeNull();
  document.body.innerHTML = accessibilityNote(SPLIT);
  const words = document.querySelector(".missing-note > span")!.textContent!;
  expect(words.split(SPLIT.list)).toHaveLength(3);
  expect(words).toContain(SPLIT.full!);
  expect(words).toMatch(/[+＋]/);
  expect(words).toContain("−");
});

test("where macOS asks no question the window says once what the keys need, when the owner is there, and its button opens the list with the card", async () => {
  const read = vi.spyOn(api, "accessibilityAccess").mockResolvedValue(SPLIT);
  const guide = vi.spyOn(api, "permissionGuideOpen").mockResolvedValue(true);
  let ready = false;
  const tell = accessibilityTeller(() => ready);
  tell();
  ready = true;
  focused = false;
  tell();
  expect(read).not.toHaveBeenCalled();
  focused = true;
  tell();
  await vi.waitFor(() => expect(toast()?.textContent).toContain(SPLIT.full!));
  tell();
  expect(read).toHaveBeenCalledOnce();
  const stop = bindMissing(document, vi.fn());
  toast()!.querySelector("button")!.click();
  expect(guide).toHaveBeenCalledExactlyOnceWith("accessibility", "zh-TW");
  expect(toast()).toBeNull();
  stop();
});

test.each([["macOS asks itself", { ...RENAMED, asks: true }], ["the permission is on", null]])("the window adds nothing where %s", async (_, needed) => {
  const read = vi.spyOn(api, "accessibilityAccess").mockResolvedValue(needed);
  accessibilityTeller(() => true)();
  await read.mock.results[0].value;
  await Promise.resolve();
  expect(toast()).toBeNull();
});
