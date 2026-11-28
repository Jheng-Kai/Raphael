// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { setLocale, t } from "./i18n";

const api = vi.hoisted(() => ({ updateControl: vi.fn() }));
vi.mock("./api", () => api);
const { mountUpdateNotice, updateNoticeHTML } = await import("./update-notice");

const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
afterEach(() => { setLocale("zh-TW"); document.body.innerHTML = ""; api.updateControl.mockReset(); });

test("a found or ready update shows only the restart action and names the version to screen readers", () => {
  setLocale("zh-TW");
  for (const state of ["found", "ready"] as const) {
    document.body.innerHTML = updateNoticeHTML({ state, version: "1.1.0", notes: "", error: "", installed: "" });
    const button = document.querySelector<HTMLButtonElement>("[data-update-now]")!;
    expect(button.textContent).toBe("重新啟動以更新");
    expect(button.hasAttribute("title")).toBe(false);
    expect(button.getAttribute("aria-label")).toBe("新版本 1.1.0 重新啟動以更新");
  }
});

test("the restart action reads in every language, and there is no row when there is no version", () => {
  expect(updateNoticeHTML(null)).toBe("");
  expect(updateNoticeHTML({ state: "idle", version: "", notes: "", error: "", installed: "" })).toBe("");
  expect(updateNoticeHTML({ state: "installing", version: "1.3.0", notes: "", error: "", installed: "" })).toBe("");
  for (const locale of ["en", "ja", "de", "zh-CN"] as const) {
    setLocale(locale);
    document.body.innerHTML = updateNoticeHTML({ state: "ready", version: "1.3.0", notes: "", error: "", installed: "" });
    const button = document.querySelector<HTMLButtonElement>("[data-update-now]")!;
    const action = locale === "en" ? "Restart to update" : t("update.restart");
    expect(button.textContent).toBe(action);
    expect(button.getAttribute("aria-label")).toBe(`${t("update.found", { p0: "1.3.0" })} ${action}`);
  }
});

test("the row reads the updater, and a press installs now", async () => {
  api.updateControl.mockResolvedValueOnce({ state: "ready", version: "1.3.0", notes: "", error: "", installed: "" });
  api.updateControl.mockResolvedValueOnce({ state: "installing", version: "1.3.0", notes: "", error: "", installed: "" });
  const slot = document.createElement("div");
  slot.hidden = true;
  document.body.append(slot);
  const stop = mountUpdateNotice(slot);
  await flush();
  expect(api.updateControl).toHaveBeenCalledWith("status");
  expect(slot.hidden).toBe(false);
  slot.querySelector<HTMLButtonElement>("[data-update-now]")!.click();
  await flush();
  expect(api.updateControl).toHaveBeenLastCalledWith("install");
  stop();
});
