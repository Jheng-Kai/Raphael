// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { accessibilityNote, missingHTML, bindMissing, clearCoreDown, showCoreDown, type Missing } from "./missing";
import { LOCALES, setLocale, t } from "./i18n";

const missing: Missing = { resource: "searxng", requirement: "url", state: "missing", repair: "search" };
test("a core that stopped is said once at the top of the main area until it is ready again, never as a toast (R-TOAST-01)", () => {
  setLocale("zh-TW");
  document.body.innerHTML = '<div class="wbody"><nav class="side" id="nav"></nav><main class="main" id="main"></main></div>';
  const down: Missing = { resource: "app", requirement: "startup", state: "broken", repair: null };
  showCoreDown(down);
  showCoreDown(down);
  const notes = document.querySelectorAll(".wbody > .core-down");
  expect(notes).toHaveLength(1);
  expect(notes[0].nextElementSibling?.id).toBe("main");
  expect(notes[0].textContent).toContain(t("missing.startup"));
  expect(document.querySelector(".toast")).toBeNull();
  const css = readFileSync("src/main/styles.css", "utf8");
  expect(css).toContain(".wbody:has(> .core-down) { grid-template-rows: auto minmax(0, 1fr); }");
  expect(css).toContain(".wbody > .side { grid-row: 1 / -1; }");
  expect(css).toMatch(/\.wbody > \.core-down \{ grid-column: 2;/);
  clearCoreDown();
  expect(document.querySelector(".core-down")).toBeNull();
  document.body.innerHTML = "";
});
test("the restart action stays visible through guide redraws and moves to the main area after the guide", async () => {
  const down: Missing = { resource: "app", requirement: "startup", state: "broken", repair: null };
  document.body.innerHTML = '<div class="wbody" hidden><main id="main"></main></div><div id="ob"><div class="ob-body"><div class="ob-col"></div></div></div>';
  try {
    setLocale("en");
    showCoreDown(down);
    expect(document.querySelector("#ob [data-restart-app]")?.textContent).toBe("Restart Raphael");
    const guide = document.getElementById("ob")!;
    guide.innerHTML = '<div class="ob-body"><div class="ob-col"></div></div>';
    setLocale("ja");
    await Promise.resolve();
    expect(guide.querySelector("[data-restart-app]")?.textContent).toBe("Raphael を再起動");
    guide.querySelector(".ob-col")!.replaceChildren();
    expect(guide.querySelectorAll("[data-restart-app]")).toHaveLength(1);
    guide.hidden = true;
    document.querySelector<HTMLElement>(".wbody")!.hidden = false;
    await Promise.resolve();
    expect(document.querySelectorAll(".core-down")).toHaveLength(1);
    expect(document.querySelector(".wbody > .core-down")?.textContent).toContain(t("missing.startup"));
  } finally {
    clearCoreDown();
    document.body.innerHTML = "";
    setLocale("zh-TW");
  }
});

test("moved recovery copy names Tools, Safety and the Computer tab in every language", () => {
  for (const [locale, panel] of [["zh-TW", "電腦分頁"], ["en", "Computer tab"], ["ja", "「コンピューター」タブ"]] as const) {
    setLocale(locale);
    for (const key of ["missing.url", "missing.search", "missing.read", "missing.vision", "missing.pdf", "missing.no_text"] as const) {
      expect(t(key)).toContain(t("settings.paneTools"));
      expect(t(key)).not.toMatch(/設定 › 拉斐爾|Settings > Raphael|設定 › ラファエル/);
    }
    expect(t("mcp.localDisabled")).not.toContain(t("settings.paneSafety"));
    expect(t("missing.docker")).toContain(panel);
  }
  setLocale("zh-TW");
});
test.each([['image_generation', '畫圖'], ['video_generation', '影片']])("media prerequisite %s names the missing capability and opens Models", (requirement, word) => {
  setLocale("zh-TW");
  const root = document.createElement("div");
  root.innerHTML = missingHTML({resource:"media",requirement,state:"missing",repair:"models"});
  expect(root.textContent).toContain(word);
  expect(root.textContent).toContain("供應商");
  expect(root.textContent).toContain("尚未選擇可用");
  expect(root.textContent).toContain("API 費用");
  expect(root.textContent).not.toContain("成員");
  const go = vi.fn(); bindMissing(root, go); root.querySelector("button")!.click();
  expect(go).toHaveBeenCalledWith("settings", `repair:models:${requirement === "image_generation" ? "image" : "video"}`);
});
test("teaching names the independent member computer and opens its shared repair", () => {
  setLocale("zh-TW");
  const root = document.createElement("div");
  root.innerHTML = missingHTML({resource:"computer",requirement:"member_computer",state:"missing",repair:"computer"});
  expect(root.textContent).toContain("示範需要各自的電腦");
  const go = vi.fn(); bindMissing(root, go);
  root.querySelector("button")!.click();
  expect(go).toHaveBeenCalledWith("settings", "repair:computer:computer");
});
test("a missing address is visible beside its one real repair button, never a hover reason", () => {
  setLocale("zh-TW");
  const root = document.createElement("div"); root.innerHTML = missingHTML(missing);
  expect(root.textContent).toContain("尚未設定 SearXNG 網址");
  expect(root.textContent).toContain("設定 › 工具 › 服務 › 搜尋網路 › SearXNG");
  expect(root.querySelectorAll("button")).toHaveLength(1);
  expect(root.querySelector("[title]")).toBeNull();
  const go = vi.fn(); bindMissing(root, go);
  root.querySelector("button")!.click();
  expect(go).toHaveBeenCalledWith("settings", "repair:search:searxng");
});
test("an installation dependency has no invented settings button, in every language", () => {
  for (const language of ["zh-TW", "en", "ja"]) {
    setLocale(language);
    const root = document.createElement("div");
    root.innerHTML = missingHTML({resource: "computer", requirement: "installation", state: "missing", repair: null});
    expect(root.textContent!.length).toBeGreaterThan(20);
    expect(root.querySelector("button")).toBeNull();
  }
  setLocale("zh-TW");
});


test("known provider authentication and unknown failures keep different visible recovery", () => {
  for (const language of ["zh-TW", "en", "ja"]) {
    setLocale(language);
    const root = document.createElement("div");
    root.innerHTML = missingHTML({resource: "chatgpt", requirement: "provider", state: "broken", repair: "models"});
    expect(root.textContent).toContain("ChatGPT");
    expect(root.querySelectorAll("button")).toHaveLength(1);
    const known = root.textContent;
    root.innerHTML = missingHTML({resource: "chatgpt", requirement: "provider", state: "unknown", repair: null});
    expect(root.textContent).not.toBe(known);
    expect(root.querySelector("button")).toBeNull();
  }
  setLocale("zh-TW");
});

test("following a toast repair clears the notice before opening the existing form", () => {
  const root = document.createElement("div");
  root.innerHTML = `<div class="toast">${missingHTML(missing)}</div>`;
  const go = vi.fn(() => expect(root.querySelector(".toast")).toBeNull());
  const stop = bindMissing(root, go);
  root.querySelector("button")!.click();
  expect(go).toHaveBeenCalledOnce();
  stop();
});


test("a failed start offers one restart in every language and lets a failed request be retried", async () => {
  const api = await import("./api");
  const restart = vi.spyOn(api, "updateControl").mockRejectedValueOnce(new Error("unavailable"))
    .mockImplementation(() => new Promise(() => {}));
  const root = document.createElement("div");
  const go = vi.fn();
  const stop = bindMissing(root, go);
  try {
    for (const { id } of LOCALES) {
      setLocale(id);
      root.innerHTML = missingHTML({ resource: "app", requirement: "startup", state: "broken", repair: null });
      expect(root.querySelector("span")?.textContent).toBe(t("missing.startup"));
      expect(root.querySelectorAll("button")).toHaveLength(1);
      const label = root.querySelector("button")!.textContent;
      expect(label?.trim()).toBeTruthy();
      if (id === "en") {
        expect(label).toBe("Restart Raphael");
        expect(root.textContent).toContain("settings are unavailable");
        expect(root.textContent).not.toContain("Close the window");
      }
    }
    const button = root.querySelector("button")!;
    button.click();
    expect(button.disabled).toBe(true);
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    button.click();
    button.click();
    expect(restart.mock.calls).toEqual([["restart"], ["restart"]]);
    expect(go).not.toHaveBeenCalled();
  } finally {
    stop();
    restart.mockRestore();
    setLocale("zh-TW");
  }
});

test("a dictionary notice that could not be delivered names the dictionary and offers no repair", () => {
  setLocale("en");
  const root = document.createElement("div");
  root.innerHTML = missingHTML({ resource: "dictionary", requirement: "learned", state: "broken", repair: null });
  expect(root.querySelector(".missing-note")?.textContent).toContain(t("missing.learned"));
  expect(root.querySelector("[data-missing-repair]")).toBeNull();
});

test("the Accessibility note opens its pane with the card that drags the app into its list, says how to add the app there with +, and never clears the app's entry", async () => {
  const api = await import("./api");
  expect("repairAccessibility" in api).toBe(false);
  const open = vi.spyOn(api, "openLink").mockResolvedValue(undefined);
  const guide = vi.spyOn(api, "permissionGuideOpen").mockResolvedValue(true);
  document.body.innerHTML = accessibilityNote({ list: "輔助使用", full: null, asks: true });
  expect(document.body.textContent).toContain(t("missing.accessibility", { p0: "輔助使用" }));
  const go = vi.fn();
  const stop = bindMissing(document, go);
  setLocale("en");
  document.querySelector<HTMLButtonElement>("[data-missing-pane]")!.click();
  await Promise.resolve();
  expect(guide).toHaveBeenCalledExactlyOnceWith("accessibility", "en");
  expect(open).not.toHaveBeenCalled();
  guide.mockRejectedValueOnce(new Error("no card"));
  document.querySelector<HTMLButtonElement>("[data-missing-pane]")!.click();
  await vi.waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"));
  expect(go).not.toHaveBeenCalled();
  for (const locale of ["zh-TW", "en"] as const) {
    setLocale(locale);
    expect(t("missing.accessibility", { p0: "Accessibility" })).toMatch(/[+＋]/);
  }
  setLocale("zh-TW");
  stop(); open.mockRestore(); guide.mockRestore();
});

test("the start-up notice stands clear of the sidebar, and a recovery screen's long lines are kept short and even", () => {
  const css = readFileSync(join(__dirname, "missing.css"), "utf8");
  expect(css).toMatch(/^\.main > \.missing-note \{ margin: var\(--window-controls-height\) var\(--sp-5\) 0; \}/m);
  expect(css).toMatch(/^\.startup-update :is\(\.missing-note, \.startup-update-result\) \{ max-width: 60ch; overflow-wrap: anywhere; text-wrap: balance; \}/m);
});
