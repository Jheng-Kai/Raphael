// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { setLocale, t } from "./i18n";
import { ico } from "./ui";

const api = vi.hoisted(() => ({ updateControl: vi.fn() }));
vi.mock("./api", () => api);
const { mountUpdateNotice, updateNoticeHTML } = await import("./update-notice");

const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
const icon = (name: "download" | "x"): string => {
  const template = document.createElement("template");
  template.innerHTML = ico(name);
  return template.innerHTML;
};
afterEach(() => { setLocale("zh-TW"); document.body.innerHTML = ""; api.updateControl.mockReset(); });

test("a ready update shows only the restart action and names the version to screen readers", () => {
  setLocale("zh-TW");
  for (const state of ["ready"] as const) {
    document.body.innerHTML = updateNoticeHTML({ state, version: "1.1.0", notes: "", error: "", installed: "" });
    const button = document.querySelector<HTMLButtonElement>("[data-update-now]")!;
    expect(button.innerHTML).toBe(`${icon("download")}<span class="nav-t">重新啟動以更新</span>`);
    expect(button.textContent).toBe("重新啟動以更新");
    expect(button.hasAttribute("title")).toBe(false);
    expect(button.getAttribute("aria-label")).toBe("新版本 1.1.0 重新啟動以更新");
  }
});

test("the restart action reads in every language, and there is no row when there is no version", () => {
  expect(updateNoticeHTML(null)).toBe("");
  expect(updateNoticeHTML({ state: "idle", version: "", notes: "", error: "", installed: "" })).toBe("");
  for (const locale of ["en", "ja", "de", "zh-CN"] as const) {
    setLocale(locale);
    document.body.innerHTML = updateNoticeHTML({ state: "ready", version: "1.3.0", notes: "", error: "", installed: "" });
    const button = document.querySelector<HTMLButtonElement>("[data-update-now]")!;
    const action = locale === "en" ? "Restart to update" : t("update.restart");
    expect(button.textContent).toBe(action);
    expect(button.getAttribute("aria-label")).toBe(`${t("update.found", { p0: "1.3.0" })} ${action}`);
  }
});

test.each(["idle", "checking", "downloading"] as const)("a background %s state with a version has no row", (state) => {
  expect(updateNoticeHTML({ state, version: "1.3.0", notes: "", error: "", installed: "" })).toBe("");
});

test("the row is one compact line of small words, cut with … and whole in its tooltip, on a hairline on a dense screen", () => {
  const css = readFileSync(join(__dirname, "sidebar.css"), "utf8");
  expect(css).toContain(":root:not([data-sidebar-collapsed]) .side .side-foot .sidebar-update-btn { gap: 6px; min-height: 0; height: var(--h-field); padding-block: 0; font-size: var(--fs-xs); line-height: 1.2; }");
  expect(css).toContain(".side .side-foot .sidebar-update-btn .nav-t { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }");
  expect(css).toContain("@media (min-resolution: 2dppx), (-webkit-min-device-pixel-ratio: 2) { .side .side-foot .sidebar-update-btn { border-width: 0.5px; } }");
  expect(css).not.toMatch(/sidebar-update-btn[^{}]*\{[^}]*(?:font-size: var\(--fs-(?:sm|md)\)|white-space: normal)/);
  document.body.innerHTML = updateNoticeHTML({ state: "error", version: "1.1.0", notes: "", error: "feed", installed: "" });
  expect(document.querySelector("[data-update-now]")!.getAttribute("title")).toBe(t("update.feedError"));
});

test("on the rail the update button is the same 28 px circle as the plus and the Connections icon", () => {
  const css = readFileSync(join(__dirname, "sidebar.css"), "utf8");
  const rail = ':root[data-sidebar-collapsed] .side .side-foot :is(.btn.icon[data-col="add"], .sidebar-apps, .sidebar-update-btn)';
  expect(css).toContain(`${rail} { width: 28px; min-height: 28px; height: 28px; padding: 0; border-radius: var(--r-pill); background: transparent; box-shadow: none;`);
  expect(css).toContain(`${rail}:is(:hover, :active):not(:disabled) { background: var(--wash-soft); color: var(--icon-ink); }`);
  expect(css).toContain(`${rail} .i { width: 16px; height: 16px; }`);
});

test("an update error shows only its full message and names the version to screen readers", () => {
  setLocale("en");
  document.body.innerHTML = updateNoticeHTML({ state: "error", version: "1.3.0", notes: "", error: "verification" });
  const button = document.querySelector<HTMLButtonElement>("[data-update-now]")!;
  expect(button.textContent).toBe(t("update.signatureError"));
  expect(button.title).toBe(t("update.signatureError"));
  expect(button.getAttribute("aria-label")).toContain("1.3.0");
});

test("the waiting row keeps its cancel action and names the version to screen readers", async () => {
  setLocale("en");
  api.updateControl.mockResolvedValueOnce({ state: "waiting", version: "1.3.0", notes: "", error: "" });
  api.updateControl.mockResolvedValueOnce({ state: "ready", version: "1.3.0", notes: "", error: "" });
  const slot = document.body.appendChild(document.createElement("div"));
  const stop = mountUpdateNotice(slot);
  try {
    await flush();
    const button = slot.querySelector<HTMLButtonElement>("[data-update-now]")!;
    expect(button.innerHTML).toBe(`${icon("x")}<span class="nav-t" data-update-waiting="">${t("update.waiting")}</span>` +
      `<span class="sidebar-update-act">${t("update.cancel")}</span>`);
    expect(button.title).toBe(t("update.waiting"));
    expect(button.textContent).not.toContain("1.3.0");
    expect(button.getAttribute("aria-label")).toContain("1.3.0");
    button.click();
    await flush();
    expect(api.updateControl).toHaveBeenLastCalledWith("cancel");
    expect(slot.textContent).toBe(t("update.restart"));
  } finally { stop(); }
});

test("the row reads the updater, and a press installs now", async () => {
  api.updateControl.mockResolvedValueOnce({ state: "ready", version: "1.3.0", notes: "", error: "", installed: "" });
  api.updateControl.mockResolvedValueOnce({ state: "installing", version: "1.3.0", notes: "", error: "", installed: "" });
  const slot = document.createElement("div");
  slot.hidden = true;
  document.body.append(slot);
  const stop = mountUpdateNotice(slot);
  try {
    await flush();
    expect(api.updateControl).toHaveBeenCalledWith("status");
    expect(slot.hidden).toBe(false);
    slot.querySelector<HTMLButtonElement>("[data-update-now]")!.click();
    const button = slot.querySelector<HTMLButtonElement>("[data-update-now]")!;
    expect(button.disabled).toBe(true);
    expect(button.innerHTML).toBe(`${icon("download")}<span class="nav-t">更新中</span>`);
    expect(button.getAttribute("aria-label")).toContain("1.3.0");
    await flush();
    expect(api.updateControl).toHaveBeenLastCalledWith("install");
    expect(slot.hidden).toBe(false);
    expect(slot.querySelector<HTMLButtonElement>("[data-update-updating]")?.disabled).toBe(true);
  } finally { stop(); }
});

test("the mounted row stays hidden through a background download and appears when ready", async () => {
  api.updateControl.mockResolvedValueOnce({ state: "downloading", version: "1.3.0", notes: "", error: "" });
  api.updateControl.mockResolvedValueOnce({ state: "ready", version: "1.3.0", notes: "", error: "" });
  const slot = document.body.appendChild(document.createElement("div"));
  slot.hidden = true;
  const stop = mountUpdateNotice(slot);
  try {
    await flush();
    expect(slot.hidden).toBe(true);
    expect(slot.childElementCount).toBe(0);
    window.dispatchEvent(new Event("focus"));
    await flush();
    expect(slot.hidden).toBe(false);
    expect(slot.textContent).toBe(t("update.restart"));
    expect(api.updateControl.mock.calls).toEqual([["status"], ["status"]]);
  } finally { stop(); }
});

test("an automatic installation shows its progress and cannot be requested again", async () => {
  api.updateControl.mockResolvedValue({ state: "installing", version: "1.3.0", notes: "", error: "" });
  const slot = document.body.appendChild(document.createElement("div"));
  const stop = mountUpdateNotice(slot);
  try {
    await flush();
    const button = slot.querySelector<HTMLButtonElement>("[data-update-updating]");
    expect(button?.disabled).toBe(true);
    expect(button?.textContent).toBe(t("update.updating"));
    button!.click();
    expect(api.updateControl.mock.calls).toEqual([["status"]]);
  } finally { stop(); }
});

test("a status reply slower than two polls still reaches the sidebar", async () => {
  vi.useFakeTimers();
  let finish!: (view: { state: string; version: string; notes: string; error: string }) => void;
  api.updateControl.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const slot = document.body.appendChild(document.createElement("div"));
  const stop = mountUpdateNotice(slot);
  try {
    await vi.advanceTimersByTimeAsync(4500);
    expect(api.updateControl.mock.calls).toEqual([["status"]]);
    finish({ state: "ready", version: "1.3.0", notes: "", error: "" });
    await flush();
    expect(slot.textContent).toBe(t("update.restart"));
  } finally { stop(); vi.useRealTimers(); }
});
