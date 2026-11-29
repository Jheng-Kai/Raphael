// @vitest-environment happy-dom
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi, type Mock } from "vitest";
import { learnedPill, type LearnedActions } from "./learned";

let root: HTMLElement, actions: { finish: Mock<LearnedActions["finish"]>; layout: Mock<LearnedActions["layout"]>; painted: Mock<LearnedActions["painted"]> };
let frames: (() => void)[], visibility: "visible" | "hidden";
/** Draw one animation frame: the callbacks asked for so far run once. */
const drawFrame = () => { const due = frames.splice(0); for (const run of due) run(); };
beforeEach(() => {
  vi.useFakeTimers();
  frames = [];
  visibility = "visible";
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run));
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  document.body.innerHTML = '<div id="pill" hidden><img alt=""><span class="learned-text"></span><button class="learned-undo"></button></div>';
  root = document.querySelector("#pill")!;
  actions = { finish: vi.fn().mockResolvedValue(undefined), layout: vi.fn().mockResolvedValue(undefined), painted: vi.fn().mockResolvedValue(undefined) };
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); delete (document as { visibilityState?: unknown }).visibilityState; document.body.innerHTML = ""; });

test.each([
  ["zh-TW", "已將「Composio、HiKari」加入字典。", "撤銷"],
  ["en", "Added Composio, HiKari to the dictionary.", "Undo"],
  ["ja", "「Composio、HiKari」を辞書に追加しました。", "取り消す"],
])("the %s pill names one batch and Undo removes that batch once without taking focus", async (language, text, label) => {
  const input = document.createElement("input"); document.body.append(input); input.focus();
  const pill = learnedPill(root, actions);
  pill.show({ revision: 1, words: ["Composio", "HiKari"], can_undo: true, language });
  expect(document.activeElement).toBe(input);
  expect(root.querySelector(".learned-text")!.textContent).toBe(text);
  const undo = root.querySelector<HTMLButtonElement>("button")!;
  expect(undo.textContent).toBe(label);
  undo.click(); undo.click(); await Promise.resolve();
  expect(actions.finish).toHaveBeenCalledExactlyOnceWith(1);
  expect(root.hidden).toBe(false);
  pill.dismiss(1);
  vi.advanceTimersByTime(180);
  expect(root.hidden).toBe(true);
});

test("the page keeps no time of its own: the pill stays until the shell dismisses it, then fades", async () => {
  const pill = learnedPill(root, actions);
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 48));
  pill.show({ revision: 1, words: ["Composio"], can_undo: true, language: "en" });
  await vi.waitFor(() => expect(actions.layout).toHaveBeenCalledExactlyOnceWith(1, 300, 48));

  // The shell times the pill from its reveal (below); nothing on the page ends or extends it.
  vi.advanceTimersByTime(30_000);
  expect(root.hidden).toBe(false);
  expect(root.classList.contains("is-leaving")).toBe(false);
  expect(root.querySelector("button")!.disabled).toBe(false);
  expect(actions.finish).not.toHaveBeenCalled();

  pill.dismiss(1);
  vi.advanceTimersByTime(179);
  expect(root.hidden).toBe(false);
  expect(root.classList.contains("is-leaving")).toBe(true);
  vi.advanceTimersByTime(1);
  expect(root.hidden).toBe(true);
});

test("the shell shows the pill five seconds from when it is painted, and the pointer never holds it", () => {
  // R-UI-51: the pill and its Undo were up far too long. The shell gave it ten seconds and two more for each further
  // word, and paused for as long as the pointer rested over it, where it appears: just above the taskbar. Only an
  // Undo already pressed is finished before it goes. The five seconds start on the page's painted report.
  const production = readFileSync("src-tauri/src/learned.rs", "utf8").split("#[cfg(test)]")[0];
  expect(production).toMatch(/const DISPLAY_TIME: Duration = Duration::from_secs\(5\);/);
  expect(production).not.toMatch(/cursor_position|over_pill|hover_bounds|word_count/);
  expect(production).toMatch(/pub fn learned_painted\(/);
});

/** Let the promises of one step of the page settle, then draw `count` animation frames. */
async function settleThenDraw(count: number) {
  for (let i = 0; i < count; i++) { await vi.waitFor(() => expect(frames.length).toBeGreaterThan(0)); drawFrame(); }
}

test("the page reports the pill painted once, only after the window is visible and two frames are drawn", async () => {
  // The shell times the notice from this report: a hidden window does not render, so a count from the moment it is
  // shown would run out before anything is seen.
  visibility = "hidden";
  const pill = learnedPill(root, actions);
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 48));
  pill.show({ revision: 1, words: ["Composio"], can_undo: true, language: "en" });
  await vi.waitFor(() => expect(actions.layout).toHaveBeenCalledExactlyOnceWith(1, 300, 48));
  await Promise.resolve();
  expect(frames.length, "no frame is asked for while the window is hidden").toBe(0);
  expect(actions.painted).not.toHaveBeenCalled();

  visibility = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  await settleThenDraw(1);
  expect(actions.painted, "one frame is not a paint").not.toHaveBeenCalled();
  await settleThenDraw(1);
  await vi.waitFor(() => expect(actions.painted).toHaveBeenCalledExactlyOnceWith(1));
  document.dispatchEvent(new Event("visibilitychange"));
  drawFrame();
  vi.advanceTimersByTime(30_000);
  expect(actions.painted).toHaveBeenCalledTimes(1);
});

test("a visible page reports painted after two frames without waiting for a visibility change", async () => {
  const pill = learnedPill(root, actions);
  pill.show({ revision: 4, words: ["Composio"], can_undo: false, language: "en" });
  await settleThenDraw(2);
  await vi.waitFor(() => expect(actions.painted).toHaveBeenCalledExactlyOnceWith(4));
});

test("a notice dismissed or replaced before it is painted never reports painted", async () => {
  const pill = learnedPill(root, actions);
  pill.show({ revision: 1, words: ["Composio"], can_undo: true, language: "en" });
  await vi.waitFor(() => expect(actions.layout).toHaveBeenCalledTimes(1));
  await vi.waitFor(() => expect(frames.length).toBe(1));
  pill.dismiss(1);
  drawFrame();
  await Promise.resolve();
  drawFrame();
  vi.advanceTimersByTime(1_000);
  expect(actions.painted).not.toHaveBeenCalled();

  pill.show({ revision: 2, words: ["HiKari"], can_undo: true, language: "en" });
  await vi.waitFor(() => expect(actions.layout).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(frames.length).toBeGreaterThan(0));
  pill.show({ revision: 3, words: ["Claude"], can_undo: true, language: "en" });
  await vi.waitFor(() => { drawFrame(); expect(actions.painted).toHaveBeenCalledExactlyOnceWith(3); });
});

test("a notice dismissed while the window is still hidden stops waiting for it", async () => {
  visibility = "hidden";
  const pill = learnedPill(root, actions);
  pill.show({ revision: 1, words: ["Composio"], can_undo: true, language: "en" });
  await vi.waitFor(() => expect(actions.layout).toHaveBeenCalledTimes(1));
  await Promise.resolve();
  pill.dismiss(1);
  visibility = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  await Promise.resolve();
  drawFrame();
  await Promise.resolve();
  drawFrame();
  expect(actions.painted).not.toHaveBeenCalled();
});

test("a replay or late dismissal cannot repaint or close the next learned batch", async () => {
  const pill = learnedPill(root, actions);
  const first = { revision: 1, words: ["Composio"], can_undo: true, language: "en" };
  expect(pill.show(first)).toBe(true);
  expect(pill.show(first)).toBe(false);
  pill.dismiss(1);
  pill.show({ revision: 3, words: ["HiKari"], can_undo: true, language: "en" });
  expect(pill.show(first)).toBe(false);
  pill.dismiss(1);
  await Promise.resolve();
  vi.advanceTimersByTime(200);
  expect(root.hidden).toBe(false);
  expect(root.textContent).toContain("HiKari");
});

test("an unsupported language still shows the saved words", () => {
  const pill = learnedPill(root, actions);
  pill.show({ revision: 1, words: ["Composio"], can_undo: true, language: "unsupported" });
  expect(root.hidden).toBe(false);
  expect(root.textContent).toContain("Composio");
});

test("the learned page names no phrase of any language as its title", () => {
  // R-LEARN-WIN-02: the native window's title is empty, and nothing the page names itself shows a phrase of one
  // language under an interface in another.
  const title = /<title>([^<]*)<\/title>/.exec(readFileSync("learned.html", "utf8"))?.[1] ?? "";
  expect(title).toBe("Raphael");
  expect(readFileSync("src-tauri/src/learned.rs", "utf8").split("#[cfg(test)]")[0]).not.toMatch(/Raphael learned word/i);
});
