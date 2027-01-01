// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import * as api from "./api";
import { updateErrorText } from "./updates";
import { mountUpdateNotice } from "./update-notice";
import { databaseRecovery, mountDatabaseRecovery, mountNewerDataUpdate } from "./missing";
import { toaster } from "./ui";
import { LOCALES, setLocale, t } from "./i18n";

vi.mock("./api", () => ({ updateControl: vi.fn(), openExternalUrl: vi.fn(() => Promise.resolve()) }));
vi.mock("./ui", async original => ({ ...await original<typeof import("./ui")>(), toaster: { info: vi.fn(), hush: vi.fn(() => () => {}) } }));
afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); vi.clearAllMocks(); vi.restoreAllMocks(); setLocale("zh-TW"); });

it("has no toast for an update that finished installing (R-TOAST-01)", async () => {
  const updates = await import("./updates");
  expect(Object.keys(updates)).not.toContain("installedUpdateNotice");
  expect(api.updateControl).not.toHaveBeenCalled();
  expect(toaster.info).not.toHaveBeenCalled();
});

const state = (value: api.UpdateView["state"], version = "", error = ""): api.UpdateView =>
  ({ state: value, version, notes: "", error });

it("offers an update in the sidebar and cancels the owner's queued request", async () => {
  const slot = document.createElement("div");
  document.body.append(slot);
  vi.mocked(api.updateControl).mockResolvedValueOnce(state("ready", "1.2.0"))
    .mockResolvedValueOnce(state("waiting", "1.2.0"))
    .mockResolvedValueOnce(state("ready", "1.2.0"));
  const stop = mountUpdateNotice(slot);
  const button = () => slot.querySelector<HTMLButtonElement>("[data-update-now]")!;
  try {
    await vi.waitFor(() => expect(button()?.textContent).toContain(t("update.restart")));
    button().click();
    await vi.waitFor(() => expect(button().textContent).toContain(t("update.waiting")));
    expect(button().textContent).toContain(t("update.cancel"));
    button().click();
    await vi.waitFor(() => expect(button().textContent).toContain(t("update.restart")));
    expect(vi.mocked(api.updateControl).mock.calls).toEqual([["status"], ["install"], ["cancel"]]);
    expect(toaster.info).not.toHaveBeenCalled();
  } finally { stop(); }
});

it.each(LOCALES.map(locale => locale.id))("an older Raphael opening newer data updates itself at once in %s: a hopping slime and one line, no notice and no button", async locale => {
  setLocale(locale);
  const panel = document.createElement("main");
  document.body.append(panel);
  let finish!: (view: api.UpdateView) => void;
  vi.mocked(api.updateControl).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const stop = mountNewerDataUpdate(panel);
  try {
    expect(vi.mocked(api.updateControl).mock.calls).toEqual([["install"]]);
    expect(panel.querySelector('.startup-slime .slime[data-state="done"]')).not.toBeNull();
    expect(panel.querySelector(".startup-update-result")?.textContent).toBe(t("update.toLatest"));
    expect(panel.textContent).not.toContain(t("missing.newerDatabase"));
    expect(panel.querySelector("button")).toBeNull();
    finish(state("installing", "1.2.0"));
    await vi.waitFor(() => expect(vi.mocked(api.updateControl)).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(panel.querySelector(".startup-update-result")?.textContent).toBe(t("update.toLatest"));
    expect(panel.querySelector('.startup-slime .slime[data-state="done"]')).not.toBeNull();
    expect(panel.querySelector("button")).toBeNull();
    expect(toaster.info).not.toHaveBeenCalled();
  } finally { stop(); }
});

it("the newer-data startup screen offers a retry if a waiting installation fails", async () => {
  vi.useFakeTimers();
  const panel = document.createElement("main");
  vi.mocked(api.updateControl).mockResolvedValueOnce(state("waiting", "1.2.0"))
    .mockResolvedValueOnce(state("error", "1.2.0", "feed"));
  const stop = mountNewerDataUpdate(panel);
  try {
    await vi.advanceTimersByTimeAsync(2000);
    expect(panel.querySelector(".startup-update-result.is-failed")?.textContent).toBe(t("update.feedError"));
    expect(panel.querySelector("[data-startup-update]")?.textContent).toBe(t("update.now"));
    expect(api.updateControl).toHaveBeenCalledTimes(2);
  } finally { stop(); }
});

it("an update that failed on the database recovery screen is marked as failed", async () => {
  vi.mocked(api.updateControl).mockResolvedValueOnce(state("error", "1.2.0", "feed"));
  const panel = document.createElement("main");
  const stop = mountDatabaseRecovery(panel, { database: null, backup: null });
  try {
    panel.querySelector<HTMLElement>("[data-startup-update]")!.click();
    await vi.waitFor(() => expect(panel.querySelector(".startup-update-result.is-failed")?.textContent).toBe(t("update.feedError")));
  } finally { stop(); }
});

it("the newer-data startup screen can install a verified download after cancellation", async () => {
  vi.mocked(api.updateControl).mockResolvedValueOnce(state("ready", "1.2.3"));
  const panel = document.createElement("main");
  const stop = mountNewerDataUpdate(panel);
  try {
    await vi.waitFor(() => expect(panel.querySelector("[data-startup-update]")?.textContent).toBe(t("update.now")));
    expect(panel.textContent).toContain("1.2.3");
    expect(panel.querySelector("[data-startup-releases]")).toBeNull();
  } finally { stop(); }
});

it.each([
  ["idle", "", "update.current", "releases"],
  ["error", "not_configured", "update.unavailable", "releases"],
  ["error", "feed", "update.feedError", "retry"],
] as const)("when the update cannot run (%s %s) the slime rests and one line says why, with one way on", async (result, error, line, way) => {
  setLocale("en");
  const panel = document.createElement("main");
  document.body.append(panel);
  vi.mocked(api.updateControl).mockResolvedValueOnce(state(result, "", error));
  const stop = mountNewerDataUpdate(panel);
  try {
    await vi.waitFor(() => expect(panel.querySelector(".startup-update-result")?.textContent).toBe(t(line)));
    expect(panel.querySelector('.startup-slime .slime[data-state="idle"]')).not.toBeNull();
    expect(panel.querySelectorAll("button")).toHaveLength(1);
    if (way === "releases") {
      panel.querySelector<HTMLButtonElement>("[data-startup-releases]")!.click();
      expect(api.openExternalUrl).toHaveBeenCalledWith("https://github.com/Jheng-Kai/Raphael/releases");
    } else {
      const retry = panel.querySelector<HTMLButtonElement>("[data-startup-update]")!;
      expect(retry.textContent).toBe(t("update.now"));
      vi.mocked(api.updateControl).mockImplementationOnce(() => new Promise(() => {}));
      retry.click();
      expect(vi.mocked(api.updateControl).mock.calls).toEqual([["install"], ["install"]]);
      expect(panel.querySelector(".startup-update-result")?.textContent).toBe(t("update.toLatest"));
      expect(panel.querySelector("button")).toBeNull();
    }
  } finally { stop(); }
});

it("shows localized database recovery instructions and escapes both paths", () => {
  const panel = document.createElement("main");
  const database = "example.sqlite3";
  const backup = "<img src=x>.sqlite3";
  const data = { database, backup };
  setLocale("en");
  const stop = mountDatabaseRecovery(panel, data);
  try {
    expect(panel.querySelector("img")).toBeNull();
    expect(panel.textContent).toContain("Close Raphael");
    for (const { id } of LOCALES) {
      setLocale(id);
      expect(panel.textContent).toContain(t("missing.databaseRecovery"));
      expect(panel.querySelector("[data-startup-update]")?.textContent).toBe(t("update.now"));
      expect(panel.textContent).toContain(database);
      expect(panel.textContent).toContain(backup);
    }
    setLocale("ja");
    expect(panel.textContent).toContain("Raphael を終了");
  } finally { stop(); }
  const stopWithoutBackup = mountDatabaseRecovery(panel, { database, backup: null });
  try {
    expect(panel.textContent).toContain(database);
    expect(panel.textContent).not.toContain(backup);
    expect(panel.textContent).toContain(t("missing.databaseRecoveryNoBackup"));
  } finally { stopWithoutBackup(); }
  expect(databaseRecovery(new Error(`[1008] database_recovery ${JSON.stringify(data)}`))).toEqual(data);
  expect(databaseRecovery("[1007] newer_database")).toBeNull();
});

it("says the recovery copy could not be written when a backup fails", () => {
  const panel = document.createElement("main");
  const data = { database: "example.sqlite3", backup: null, reason: "backup" };
  expect(databaseRecovery(new Error(`[1008] database_recovery ${JSON.stringify(data)}`))).toEqual(data);
  const stop = mountDatabaseRecovery(panel, { database: data.database, backup: null, reason: "backup" });
  try {
    for (const { id } of LOCALES) {
      setLocale(id);
      expect(panel.textContent).toContain(t("missing.databaseBackupFailed"));
      expect(panel.textContent).not.toContain(t("missing.databaseRecovery"));
      expect(panel.textContent).not.toContain(t("missing.databaseRecoveryNoBackup"));
      expect(panel.textContent).toContain(data.database);
      expect(panel.querySelector("[data-startup-update]")?.textContent).toBe(t("update.now"));
    }
  } finally { stop(); }
});

it("lets the owner install an update while recovery instructions remain visible", async () => {
  const panel = document.createElement("main");
  setLocale("en");
  const stop = mountDatabaseRecovery(panel, { database: "example.sqlite3", backup: null });
  vi.mocked(api.updateControl).mockResolvedValueOnce(state("installing", "1.2.0"));
  try {
    const button = panel.querySelector<HTMLButtonElement>("[data-startup-update]");
    expect(button?.textContent).toBe(t("update.now"));
    button!.click();
    await Promise.resolve();
    expect(vi.mocked(api.updateControl)).toHaveBeenCalledWith("install");
    expect(panel.textContent).toContain(t("missing.databaseRecovery"));
    expect(panel.textContent).toContain(t("update.restart"));
  } finally { stop(); }
});

it("separates installation and receipt failures from feed errors in every language", () => {
  for (const { id } of LOCALES) {
    setLocale(id);
    expect(updateErrorText("install")).not.toBe(t("update.feedError"));
    expect(updateErrorText("storage")).toBe(updateErrorText("install"));
    expect(updateErrorText("version")).toBe(t("update.versionError"));
    expect(updateErrorText("verification")).toBe(t("update.signatureError"));
  }
});
