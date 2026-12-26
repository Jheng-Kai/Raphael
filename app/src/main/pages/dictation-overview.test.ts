import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, test } from "vitest";
import { setLocale } from "../i18n";
import type { StatsSummary } from "../types";
import type { DeviceSettings } from "../types";
import { keysCardHTML, overviewHTML, usageHTML } from "./dictation-overview";

afterEach(() => setLocale("zh-TW"));

const period = { dictations: 4, words: 1200, audio_seconds: 300, cost_usd: 0.1 };
const stats: StatsSummary = {
  today: period,
  week: period,
  month: period,
  all: period,
  streak_days: 2,
  by_day: [{ date: "2026-10-20", dictations: 4, words: 1200 }],
  active_days: 3,
  longest_streak_days: 5,
  speed_wpm: 80,
  time_saved_seconds: 1800,
};

const page = (s: StatsSummary = stats): string => overviewHTML().replace('<div class="usage"></div>', `<div class="usage">${usageHTML(s)}</div>`);

const device = {
  dictation_keys: ["AltRight"],
  paste_last_keys: ["AltRight+V"],
  agent_keys: ["AltRight+Space"],
  tidy_keys: ["AltRight+T"],
} as DeviceSettings;
const names = (html: string): string[] => [...html.matchAll(/<div class="kc-name">(.*?)<\/div>/g)].map((m) => m[1]!);

describe("the shortcuts card", () => {
  test("lists the shortcuts in the order of use, then Esc, read-only with one 編輯 at its top right", () => {
    const html = keysCardHTML(device);
    expect(names(html)).toEqual(["聽寫", "問拉斐爾", "整理選取文字", "貼上上一次", "取消"]);
    expect(html).toContain('<div class="card-head"><h2>快捷鍵</h2><button type="button" class="btn sm" data-act="keys-edit">編輯</button></div>');
    expect(html.match(/<button\b/g)).toHaveLength(1);
    expect(html).not.toContain('data-go="settings"');
    const tidy = html.slice(html.indexOf("整理選取文字"));
    expect(tidy).toContain("<kbd>T</kbd>");
    setLocale("en");
    expect(names(keysCardHTML(device))).toContain("Tidy selected text");
  });

  test("leaves out a tidy key that is empty, or that an older app does not have", () => {
    expect(names(keysCardHTML({ ...device, tidy_keys: [] }))).not.toContain("整理選取文字");
    const { tidy_keys: _gone, ...older } = device;
    expect(names(keysCardHTML(older as DeviceSettings))).toEqual(["聽寫", "問拉斐爾", "貼上上一次", "取消"]);
    expect(names(keysCardHTML({ ...device, agent_keys: [] }))).toEqual(["聽寫", "整理選取文字", "貼上上一次", "取消"]);
  });
});

describe("the dictation overview", () => {
  test.each(["zh-TW", "en", "ja"] as const)("estimated totals have a quiet localized tooltip in %s", (locale) => {
    setLocale(locale);
    const html = usageHTML({ ...stats, estimated_words: 5000, estimated_dictations: 50 });
    const tip = html.match(/class="icards" title="([^"]*)"/)?.[1];
    expect(tip).toContain("5,000");
    expect(tip).toContain({ "zh-TW": "估算", en: "estimated", ja: "推定" }[locale]);
    expect(usageHTML(stats)).toContain('<div class="icards">');
  });

  test("is the four numbers, then the activity grid", () => {
    const html = page();
    const numbers = html.indexOf('class="icards"');
    const activity = html.indexOf('class="card activity"');
    expect(numbers).toBeGreaterThan(-1);
    expect(activity).toBeGreaterThan(numbers);
    expect(html.indexOf('class="home-side"')).toBeGreaterThan(activity);
  });

  test("the first number names what the core counts: a CJK character or a Latin word is one", () => {
    const first = (): string => usageHTML(stats).match(/<div class="icard">.*?<\/div><\/div>/)![0];
    expect(first()).toBe('<div class="icard"><div class="v">1,200<small>字</small></div><div class="k">聽寫字數</div></div>');
    setLocale("en");
    expect(first()).toBe('<div class="icard"><div class="v">1,200<small>words</small></div><div class="k">Words dictated</div></div>');
    setLocale("ja");
    expect(first()).toBe('<div class="icard"><div class="v">1,200<small>語</small></div><div class="k">音声入力した語数</div></div>');
  });

  test("the numbers are four cards and the activity has its grid and its paging", () => {
    const html = usageHTML(stats);
    expect(html.match(/class="icard"/g)).toHaveLength(4);
    expect(html).toContain('class="heat-box"');
    expect(html).toContain('data-act="older"');
    expect(html).toContain('data-act="newer"');
  });

  test("has no personalization card", () => {
    const html = page();
    for (const gone of ["persona", "rose", "personaChart", "個人化", "App 類型"]) expect(html).not.toContain(gone);
  });

  test("keeps shortcuts without the old status strip or recent conversation card", () => {
    const html = overviewHTML();
    expect(html).toContain('class="card keys-card"');
    expect(html).not.toContain("home-stage");
    expect(html).not.toContain("turns-card");
  });
});

it("the four figures stand two by two with the shortcuts beside them, and the activity runs under both", () => {
  const css = readFileSync("src/main/dictation-overview.css", "utf8").replace(/\r\n/g, "\n");
  expect(css.match(/\.icards \{[^}]*grid-template-columns: [^;]+;/g)).toEqual([expect.stringContaining("grid-template-columns: repeat(2, minmax(0, 1fr));")]);
  const wide = /@container dictation \(min-width: 700px\) \{\n([\s\S]*?)\n\}/.exec(css)![1];
  expect(wide).toContain(".page-overview .home-side { display: flex; grid-column: 2; grid-row: 1; align-self: stretch; }");
  expect(wide).toContain(".page-overview .activity { grid-column: 1 / -1; grid-row: 2; }");
});

it("pads every card of the overview alike", () => {
  const css = readFileSync("src/main/dictation-overview.css", "utf8");
  const padding = (selector: string): string | undefined => css.split("\n").find(line => line.startsWith(`${selector} {`))?.match(/padding: ([^;]+);/)?.[1];
  expect([padding(".page-overview .card"), padding(".page-overview .icard")]).toEqual(["var(--sp-5)", "var(--sp-5)"]);
});

it("ends the page with its version at the right, scrolled with the page at every width, with nothing fixed to the window", () => {
  expect(overviewHTML()).toMatch(/<\/div><p class="ver num home-version" hidden><\/p>$/);
  const css = readFileSync("src/main/dictation-overview.css", "utf8").replace(/\r\n/g, "\n");
  expect(css).toMatch(/^\.home-version \{ margin: var\(--sp-3\) 0 0; text-align: right;[^}]*\}$/m);
  expect(css).not.toMatch(/position: fixed|home-version \{ display: none/);
  expect(readFileSync("src/main/main.ts", "utf8")).not.toContain("home-version");
});
