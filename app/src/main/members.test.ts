import { afterEach, describe, expect, test } from "vitest";
import { setLocale } from "./i18n";
import {
  cleanName,
  faceHTML,
  initialOf,
  isMemberNameTaken,
  isPictureUrl,
  memberMatches,
  memberRole,
  memberPlaceholder,
  memberSections,
  orderedMembers,
  chiefFirst,
  primaryIdOf,
  parseSource,
  previewOf,
  routineText,
  raphaelOf,
  sourceLabel,
  plainLine,
  stableMember,
} from "./members";
import { raphaelName } from "./raphael";
import { memberColor } from "./owner-bubble";
import type { Member, MembersList } from "./types";

afterEach(() => setLocale("zh-TW"));

test.each([["zh-TW", "幕僚長"], ["en", "Chief of staff"], ["ja", "参謀長"]] as const)("the chief's role uses one localized label in %s, and Raphael has none", (locale, expected) => {
  setLocale(locale);
  expect(memberRole({ id: 1, role: "Research" })).toBe("Research");
  expect(memberRole({ id: 1, role: "Research", chief: true })).toBe(expected);
  expect(memberMatches(member(1, { role: "Legacy assistant", chief: true }), expected)).toBe(true);
  expect(memberRole({ id: 0, role: "" })).toBe("");
  expect(memberRole({ id: 1, role: "Core assistant", chief: false })).toBe("Core assistant");
});

const PNG = "data:image/png;base64,iVBORw0KGgo=";

function member(id: number, more: Partial<Member> = {}): Member {
  return { id, name: `成員${id}`, role: "", instructions: "", avatar: "", group_id: null, model: "", tools: null, position: id, created: 0, unread: false, waiting: false, preview: "", last_at: null, ...more };
}

const LIST: MembersList = {
  members: [
    member(0, { name: "拉斐爾", raphael: true }),
    member(1, { name: "進度官", role: "Raphael 專案", group_id: 10 }),
    member(2, { name: "文書", role: "資料整理", group_id: 10, waiting: true, preview: "移動 12 個檔案" }),
    member(3, { name: "日文老師", role: "N2 嚴格版", group_id: 20 }),
    member(4, { name: "行程管家", role: "信箱與行事曆", group_id: null, unread: true }),
    member(5, { name: "孤兒", group_id: 99 }),
  ],
  groups: [
    { id: 20, name: "學習", position: 1, sources: [] },
    { id: 10, name: "專案", position: 0, sources: [{ kind: "github", ref: "example/app" }] },
    { id: 30, name: "空的", position: 2, sources: [] },
  ],
};

describe("the column's sections", () => {
  test("the groups in their order, an empty one too, then 未分組 with the members whose group is gone; never Raphael", () => {
    const sections = memberSections(LIST);
    expect(sections.map((s) => s.group?.name ?? null)).toEqual(["專案", "學習", "空的", null]);
    expect(sections.map((s) => s.members.map((m) => m.id))).toEqual([[1, 2], [3], [], [4, 5]]);
  });

  test("a search keeps the members whose name or role holds the words, and only the sections that keep one", () => {
    expect(memberSections(LIST, "專案").map((s) => [s.group?.name ?? null, s.members.map((m) => m.id)])).toEqual([["專案", [1]]]);
    expect(memberSections(LIST, "老師").map((s) => s.members.map((m) => m.id))).toEqual([[3]]);
    expect(memberSections(LIST, "ｎ２").map((s) => s.members.map((m) => m.id))).toEqual([[3]]);
    expect(memberSections(LIST, "沒有這個人")).toEqual([]);
    expect(memberMatches(member(9, { name: "A" }), "  ")).toBe(true);
  });

  test("未分組 is left out when nobody is in it", () => {
    const list = { ...LIST, members: LIST.members.filter((m) => m.group_id !== null && m.group_id !== 99) };
    expect(memberSections(list).map((s) => s.group?.name ?? null)).toEqual(["專案", "學習", "空的"]);
  });

  test("Raphael is the list's member 0, or its name before there is a list", () => {
    expect(raphaelOf(LIST).name).toBe("拉斐爾");
    expect(raphaelOf(null)).toMatchObject({ id: 0, name: "拉斐爾", raphael: true });
  });

  test("collapses inner whitespace in names and reserves Raphael's name in every language", () => {
    expect(cleanName("  日文   老師  ")).toBe("日文 老師");
    expect(isMemberNameTaken("日文   老師", ["日文 老師"])).toBe(true);
    expect(isMemberNameTaken("拉斐爾", [])).toBe(true);
    expect(isMemberNameTaken("raphael", [])).toBe(true);
    expect(isMemberNameTaken("ラファエル", [])).toBe(true);
    expect(isMemberNameTaken("進度官", ["日文 老師"])).toBe(false);
  });
});

describe("primary display order", () => {
  test("a preview says what a message says, without its Markdown", () => {
    expect(plainLine("### 結論\n先完成 **測試**，再看 [上線清單](https://example.test) 與 `npm run look`。\n\n### 下一步\n- 小晴：檢查")).toBe("結論 先完成 測試，再看 上線清單 與 npm run look。 下一步 小晴：檢查");
    expect(plainLine("C# 與 issue #5 不變")).toBe("C# 與 issue #5 不變");
    expect(plainLine("1. [Unfinished [Vendor](https://example.test/)\n2. Still readable.")).toBe("Unfinished Vendor Still readable.");
    expect(plainLine("[Unfinished label (https://example.test/)")).toBe("Unfinished label (https://example.test/)");
    expect(plainLine("Use a literal [bracket.")).toBe("Use a literal [bracket.");
    expect(plainLine("比較如下\n| 方案 | 費用 |\n|---|:--:|\n| A | 10 |\n```mermaid\nflowchart TD\n A-->B\n```\n結束")).toBe("比較如下 方案 費用 A 10 結束");
  });

  test("the chief leads the pickers and the rest follow in their groups, without mutating the source and without Raphael", () => {
    const list = { ...LIST, members: LIST.members.map(m => m.id === 3 ? { ...m, pinned: true } : m), team_context: { primary_id: 3 } } as MembersList;
    const before = JSON.stringify(list);
    expect(orderedMembers(list).map(m => m.id)).toEqual([3, 1, 2, 4, 5]);
    expect(JSON.stringify(list)).toBe(before);
  });
  test("absent, invalid and Raphael's primaries mean no chief, and the groups then keep their own order", () => {
    for (const primary_id of [undefined, null, 0, 999]) {
      const list = { ...LIST, team_context: { primary_id } } as MembersList;
      expect(primaryIdOf(list)).toBeNull();
      expect(orderedMembers(list).map(m => m.id)).toEqual([1, 2, 3, 4, 5]);
    }
    expect(orderedMembers(null).map(m => m.id)).toEqual([]);
    expect(chiefFirst([{ id: 2 }, { id: 1 }, { id: 0 }], 1).map(m => m.id)).toEqual([1, 2]);
    expect(chiefFirst([{ id: 2 }, { id: 1 }], null).map(m => m.id)).toEqual([2, 1]);
  });
});

describe("a row's preview", () => {
  test("a question that waits is 「等你處理：…」 in gold, with the last line of the thread (what is asked)", () => {
    expect(previewOf(LIST.members[2], LIST.members[2].preview)).toEqual({ text: "等你處理：移動 12 個檔案", waiting: true, question: "移動 12 個檔案" });
    expect(previewOf(member(7, { waiting: true }), " ")).toEqual({ text: "等你處理", waiting: true, question: "" });
  });

  test("otherwise the last message, on one line", () => {
    expect(previewOf(member(1), "明天\n10:00 有會議")).toEqual({ text: "明天 10:00 有會議", waiting: false });
    expect(previewOf(member(1), undefined)).toEqual({ text: "", waiting: false });
  });

  test.each([
    ["Decision: **Keep testing\u2026", "Decision: Keep testing\u2026"],
    ["Start with __bold__, ~~old~~, *italic*, then _check\u2026", "Start with bold, old, italic, then check\u2026"],
    ["Open [the guide](https://example.com/long-p\u2026", "Open the guide\u2026"],
    ["Read [the guide](https://example.com/p(v2)) now.", "Read the guide now."],
    ["See ![release chart](https://example.com/char", "See release chart"],
    ["Run `npm test\u2026", "Run npm test\u2026"],
    ["See `the command` `", "See the command"],
    ['<p>Read <strong title="x > y">this</strong><br>next</p>', "Read this next"],
    ['Read <b>this</b> <span title="half\u2026', "Read this\u2026"],
    ["<i>Write &lt;b&gt; here</i>", "Write &lt;b&gt; here"],
    ["## Plan\n> 1. First\n- [ ] Second", "Plan First Second"],
    ["Use snake_case, prod*test, 2*3 or 2 * 3.", "Use snake_case, prod*test, 2*3 or 2 * 3."],
  ])("reads %j as plain preview text", (preview, expected) => {
    expect(previewOf(member(1), preview)).toEqual({ text: expected, waiting: false });
  });
});

describe("the faces", () => {
  test("Raphael's is the first blue slime, never its emblem, a circle or a placeholder", () => {
    const html = faceHTML(raphaelOf(LIST), 64);
    expect(html).toContain('class="av mb-av mb-av-slime"');
    expect(html).toContain("<svg");
    expect(html).toContain("#3DB5FF");
    expect(html).not.toMatch(/app-emblem|letter|拉/);
  });

  test("it is that slime whatever the roster says of its look, its colour and its name too", () => {
    const dressed = { ...LIST, members: LIST.members.map((m) => (m.id === 0 ? { ...m, name: "小藍", avatar: "slime:horns-red" } : m)) };
    expect(faceHTML(raphaelOf(dressed), 64)).toContain("#3DB5FF");
    expect(faceHTML(raphaelOf(dressed), 64)).not.toContain("#FF4342");
    expect(memberColor(raphaelOf(dressed))).toBe(memberColor({ id: 0, avatar: "" }));
    expect(faceHTML({ id: 0, name: "" }, 22)).toContain("#3DB5FF");
    expect(raphaelName()).toBe("拉斐爾");
    expect(raphaelOf(null).name).toBe("拉斐爾");
  });

  test("a member is a slime, whatever picture an older build stored for it", () => {
    for (const url of [undefined, PNG, "file:///C:/x.png", "https://x/y.png", "data:text/html;base64,AAAA"]) {
      const html = faceHTML(member(1, { name: "進度官", avatar_url: url }), 34);
      expect(html).toContain('class="av mb-av mb-av-slime"');
      expect(html).toContain("<svg");
      expect(html).not.toContain("進");
      expect(html).not.toContain("<img");
    }
    expect(isPictureUrl(PNG)).toBe(true);
    expect(initialOf("  ")).toBe("");
    expect(initialOf("😀 Bot")).toBe("😀");
  });

  test("a name cannot introduce markup into a placeholder", () => {
    expect(faceHTML(member(1, { name: "<b>x" }), 34)).not.toContain("<b>");
  });
});

describe("the composer of a member's thread", () => {
  test("speaks the window's language, as the rest of the page does", () => {
    const said = { "zh-TW": "傳訊息給進度官", en: "Message 進度官", ja: "進度官にメッセージ" } as const;
    for (const locale of ["zh-TW", "en", "ja"] as const) {
      setLocale(locale);
      expect(memberPlaceholder("進度官")).toBe(said[locale]);
    }
  });
});

describe("a routine's schedule", () => {
  test("is said as a day, the days of a week or an interval", () => {
    expect(routineText({ schedule: { kind: "daily", time: "09:00" } })).toBe("每天 09:00");
    expect(routineText({ schedule: { kind: "weekly", days: [0], time: "20:00" } })).toBe("每週日 20:00");
    expect(routineText({ schedule: { kind: "weekly", days: [3, 1, 1], time: "08:30" } })).toBe("每週一、週三 08:30");
    expect(routineText({ schedule: { kind: "every", hours: 3 } })).toBe("每隔 3 小時");
    expect(routineText({ schedule: { kind: "every", hours: 1 } })).toBe("每小時");
    expect(routineText({ schedule: { kind: "every", hours: 3, days: [1, 2, 3, 4, 5], from: "09:00", to: "18:00" } })).toBe("每隔 3 小時 · 每個工作日 · 09:00–18:00");
    expect(routineText({ schedule: { kind: "every", minutes: 30, days: [1, 3], from: "09:00", to: "18:00" } })).toBe("每隔 30 分鐘 · 週一、週三 · 09:00–18:00");
    setLocale("en");
    expect(routineText({ schedule: { kind: "every", hours: 3, days: [0, 6], from: "09:00", to: "18:00" } })).toBe("Every 3 hours · Sunday, Saturday · 09:00–18:00");
    expect(routineText({ schedule: { kind: "weekly", days: [0], time: "20:00" } })).toBe("Every Sunday at 20:00");
  });
});

describe("a group's places", () => {
  test("a GitHub repo by owner/repo or its address, a Notion page by its address or id; nothing else", () => {
    expect(parseSource("example/app")).toEqual({ kind: "github", ref: "example/app" });
    expect(parseSource("https://github.com/example/app.git")).toEqual({ kind: "github", ref: "example/app" });
    expect(parseSource("github.com/example/app/pulls")).toEqual({ kind: "github", ref: "example/app" });
    const page = "https://www.notion.so/Roadmap-0123456789abcdef0123456789abcdef";
    expect(parseSource(page)).toEqual({ kind: "notion", ref: page });
    expect(parseSource("0123456789abcdef0123456789abcdef")).toEqual({ kind: "notion", ref: "0123456789abcdef0123456789abcdef" });
    for (const text of ["", "  ", "hello", "a b/c", "../etc", "https://example.com/x"]) expect(parseSource(text), text).toBeNull();
  });

  test("are shown by their repo or the words of the page's address", () => {
    expect(sourceLabel({ kind: "github", ref: "example/app" })).toBe("example/app");
    expect(sourceLabel({ kind: "notion", ref: "https://www.notion.so/My-Roadmap-0123456789abcdef0123456789abcdef" })).toBe("My Roadmap");
    expect(sourceLabel({ kind: "notion", ref: "0123456789abcdef0123456789abcdef" })).toBe("Notion");
  });
});

test("a page about a member does not compare what changes with each word it says", () => {
  const base = { id: 4, name: "Ada", role: "QA", avatar: "slime:horn-lavender", preview: "one", last_at: 1, unread: false, waiting: false, activity: "idle", activity_label: "" };
  const spoke = { ...base, preview: "two", last_at: 2, unread: true, waiting: true, activity: "working", activity_label: "Reading" };
  expect(JSON.stringify(stableMember(spoke))).toBe(JSON.stringify(stableMember(base)));
  expect(JSON.stringify(stableMember({ ...base, name: "Bea" }))).not.toBe(JSON.stringify(stableMember(base)));
});
