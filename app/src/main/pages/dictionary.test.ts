// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import type { AppContext, DictionaryEntry } from "../types";
import { createDictionary, heardAs, isAuto, matches } from "./dictionary";

const entry = (word: string, source: DictionaryEntry["source"], misheard: string[] = []): DictionaryEntry => ({ id: 1, word, misheard, source });

describe("the dictionary filter", () => {
  test("the Dictionary toolbar has filters and search with no term count (R-UI-188)", () => {
    const page = createDictionary({ onEvent: () => () => {} } as unknown as AppContext);
    const toolbar = page.el.querySelector(".tools")!;
    expect([...toolbar.children]).toEqual([
      toolbar.querySelector('[role="group"]'), toolbar.querySelector("#dict-q")?.closest(".dsearch"),
    ]);
  });

  test("a learned word counts as automatic; the other sources are typed", () => {
    expect(isAuto(entry("MCP", "learned"))).toBe(true);
    expect(isAuto(entry("Tauri", "manual"))).toBe(false);
    expect(isAuto(entry("Codex", "suggested"))).toBe(false);
  });

  test("the tabs and the search", () => {
    const auto = entry("Kokoro", "learned");
    const typed = entry("拉斐爾", "manual", ["拉菲爾"]);
    expect(matches(auto, "auto", "")).toBe(true);
    expect(matches(typed, "auto", "")).toBe(false);
    expect(matches(typed, "manual", "")).toBe(true);
    expect(matches(auto, "manual", "")).toBe(false);
    expect(matches(auto, "all", "koko")).toBe(true);
    expect(matches(typed, "all", "菲")).toBe(true);
    expect(matches(typed, "all", "xyz")).toBe(false);
  });

  test("what a correction saved shows with the word and finds it", () => {
    // The owner corrected Pinebox to their 「pinebot」: the form is a hint until it is seen again.
    const corrected: DictionaryEntry = { ...entry("pinebot", "manual"), heard: ["Pinebox"] };
    expect(heardAs(corrected)).toEqual(["Pinebox"]);
    expect(matches(corrected, "all", "pinebox")).toBe(true);
    expect(heardAs({ ...entry("Raphael", "manual", ["Rafael"]), heard: ["Rafael", "Rafel"] })).toEqual(["Rafael", "Rafel"]);
    expect(heardAs(entry("Tauri", "manual"))).toEqual([]);
  });
});
