import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { setLocale, t } from "./i18n";
import { loadingHTML } from "./loading";
import { entryLight, paneHTML, tabsHTML, taskPillHTML, type PaneData } from "./proactive-panes";
import type { Member, ProactiveOverview, ProactiveProposal, ProactiveTask, ProactiveTaskState } from "./types";

afterEach(() => setLocale("zh-TW"));

const HOUR = 3_600_000;
const NOW = 10 * HOUR;
const task = (id: number, state: ProactiveTaskState, over: Partial<ProactiveTask> = {}): ProactiveTask => ({
  id, title: `任務 ${id}`, goal: `目標 ${id}`, state, conversation_id: 100 + id, proposal_id: null, plan_turn_id: null, run_turn_id: null,
  created_at_ms: 0, started_at_ms: null, finished_at_ms: null, done: 1, total: 3, members: [{ id: 3, name: "小晴" }], ...over,
});
const idea = (id: number, over: Partial<ProactiveProposal> = {}): ProactiveProposal => ({
  id, kind: "task", title: `提議 ${id}`, reason: `原因 ${id}`, source: "patrol", created_at_ms: 0, liked: false, steps: [], ...over,
});
const overview = (over: Partial<ProactiveOverview> = {}): ProactiveOverview => ({
  proposals: [], active: [], ended: [], counts: { proposals: 0, active: 0, waiting: 0 }, builtin: [], ...over,
});
const data = (over: Partial<PaneData> = {}): PaneData => ({
  overview: overview(), endedOpen: false, leaving: () => false, away: () => false,
  face: (id, size) => `<i data-face="${id}" data-size="${size}"></i>`, now: NOW, ...over,
});
const words = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const work = (id: number, name: string): NonNullable<ProactiveProposal["steps"]>[number] => ({ goal: `步驟 ${id}`, note: "", kind: "work", member_id: id, member_name: name });

describe("Raphael's tabs", () => {
  test("count the proposals and the tasks in hand, and mark a task that waits and a feed not yet read", () => {
    const html = tabsHTML("ideas", overview({ counts: { proposals: 3, active: 2, waiting: 1 } }), true);
    const tabs = [...html.matchAll(/aria-selected="(true|false)" data-rz="view" data-view="(\w+)"(?: data-dot="(\w+)")?>([^<]+)<small>(\d*)<\/small>/g)].map(match => match.slice(1));
    expect(tabs).toEqual([
      ["false", "feed", "new", t("proactive.feed"), ""], ["true", "ideas", undefined, t("proactive.ideas"), "3"],
      ["false", "tasks", "wait", t("proactive.tasks"), "2"],
    ]);
    expect(tabsHTML("feed", overview(), true)).not.toContain("data-dot");
    expect(tabsHTML("feed", null, false)).toContain('aria-selected="true" data-rz="view" data-view="feed"');
  });

  test("a task's row in the header says its title and where it is", () => {
    expect(taskPillHTML(task(1, "running"))).toContain(`<span class="rz-task-t">任務 1</span><small>${t("proactive.busy")} 1/3</small>`);
    expect(taskPillHTML(task(2, "needs"))).toContain(`<small data-tone="wait">${t("proactive.needs")}</small>`);
    expect(taskPillHTML(task(3, "review"))).toContain(`<small data-tone="look">${t("proactive.review")}</small>`);
  });
});

describe("the proposals", () => {
  test("a row shows one face without a count, counts a team and names a routine or a new slime", () => {
    const proposals = [
      idea(1, { steps: [work(3, "小晴"), work(4, "小森"), work(0, "拉斐爾")] }),
      idea(2, { kind: "routine", steps: undefined, routine: { member_id: 4, member_name: "小森", title: "每週五進度回顧", prompt: "整理本週進度", schedule: { kind: "weekly", days: [5], time: "17:00" } } }),
      idea(3, { steps: [{ goal: "建立市場觀察員", note: "", kind: "create_member", member_id: null, member_name: "市場觀察員" }, { goal: "追蹤定價", note: "", kind: "work", member_id: null, member_name: "市場觀察員" }] }),
    ];
    const html = paneHTML("ideas", data({ overview: overview({ proposals }) }));
    expect([...html.matchAll(/<span class="rz-row-by">([^<]*)<\/span>/g)].map(match => match[1]))
      .toEqual([t("proactive.members", { p0: 3 }), t("proactive.routine"), t("proactive.newMember")]);
    const said = (...ids: number[]): string => paneHTML("ideas", data({ overview: overview({ proposals: [idea(4, { steps: ids.map(id => work(id, `成員 ${id}`)) })] }) }));
    for (const [ids, words] of [[[3, 0], t("proactive.members", { p0: 2 })], [[1, 2, 3, 4, 0], t("proactive.members", { p0: 5 })]] as const) {
      expect(said(...ids)).toContain(`<span class="rz-row-by">${words}</span>`);
    }
    expect(said(3, 3)).not.toContain("rz-row-by");
    expect(said(0)).not.toContain("rz-row-by");
    expect(said(0)).toContain('data-face="0"');
    expect(said(1, 2, 3, 4, 0).match(/data-face=/g)).toHaveLength(4);
    expect([...html.matchAll(/data-face="(\d+)" data-size="32"/g)].map(match => match[1])).toEqual(["3", "4", "0"]);
    expect([...html.matchAll(/data-idea="\d"><span class="(room-avatar|rz-tag|rz-new)"/g)].map(match => match[1])).toEqual(["room-avatar", "rz-tag", "rz-new"]);
    expect([...html.matchAll(/role="button" tabindex="0" data-rz="idea" data-idea="(\d)"/g)].map(match => match[1])).toEqual(["1", "2", "3"]);
    expect([...html.matchAll(/<button[^>]*data-rz="([^"]+)" data-idea="(\d)"/g)].map(match => `${match[1]}:${match[2]}`)).toEqual(["idea-start:1", "idea-more:1", "idea-start:2", "idea-more:2", "idea-start:3", "idea-more:3"]);
    expect([...html.matchAll(/data-k="idea-start:\d"[^>]*>([^<]*)</g)].map(match => match[1])).toEqual([t("proactive.start"), t("members.offerYes"), t("proactive.start")]);
    expect(html).toContain(t("proactive.willCreate", { p0: proposals[2]!.steps![0]!.member_name }));
    expect(html).not.toMatch(/data-rz="dismiss"/);
    expect(html).toContain("<b>提議 1</b><span>原因 1</span>");
  });

  test("with none it says so, and before the first read it says it is loading", () => {
    expect(words(paneHTML("ideas", data()))).toBe(t("proactive.ideasEmpty"));
    expect(paneHTML("ideas", data({ overview: null }))).toBe(loadingHTML());
  });
});

describe("the tasks", () => {
  test("are grouped with what waits for the owner first, then the results to look at, and each row says where it is", () => {
    const active = [task(1, "running", { status: "小晴 · 讀三份摘要" }), task(2, "needs"), task(3, "review")];
    const ended = [task(4, "done", { finished_at_ms: NOW - 2 * HOUR }), task(5, "done", { finished_at_ms: NOW - 5 * 60_000 })];
    const html = paneHTML("tasks", data({ overview: overview({ active, ended }), endedOpen: true }));
    expect([...html.matchAll(/data-group="(\w+)"/g)].map(match => match[1])).toEqual(["needs", "review", "running", "ended"]);
    expect([...html.matchAll(/<div class="rz-h">([^<]+)<\/div>/g)].map(match => match[1]))
      .toEqual([t("proactive.needs"), t("proactive.review"), t("proactive.busy")]);
    expect([...html.matchAll(/data-rz="task" data-task="(\d)"/g)].map(match => match[1])).toEqual(["2", "3", "1", "4", "5"]);
    expect(html).toContain('<span class="rz-row-by">1/3</span>');
    expect(html).toContain(`<span class="rz-row-by" data-tone="wait">${t("proactive.needs")}</span>`);
    expect(html).toContain(`<span class="rz-row-by">${t("conversations.hours", { p0: 2 })}</span>`);
    expect(html).toContain("<b>任務 1</b><span>小晴 · 讀三份摘要</span>");
    expect(html).toContain("<b>任務 5</b><span>目標 5</span>");
  });

  test("one step needs no count in the header or task row and keeps its waiting word", () => {
    const single = task(1, "running", { done: 0, total: 1 });
    expect(taskPillHTML(single)).toContain(`<small>${t("proactive.busy")}</small>`);
    const html = paneHTML("tasks", data({ overview: overview({ active: [single, task(2, "needs", { done: 0, total: 1 })] }) }));
    expect(html).toContain('<span class="rz-row-by"></span>');
    expect(html).toContain(`<span class="rz-row-by" data-tone="wait">${t("proactive.needs")}</span>`);
  });

  test("a result to look at has its Done in the row, where the others say how far they are, and every row has its own Delete after it", () => {
    const html = paneHTML("tasks", data({ overview: overview({ active: [task(1, "running"), task(2, "needs"), task(3, "review")], ended: [task(4, "done")] }), endedOpen: true }));
    expect([...html.matchAll(/data-rz="task-finish" data-task="(\d)"[^>]*>([^<]+)</g)].map(match => match.slice(1))).toEqual([["3", t("proactive.finish")]]);
    expect([...html.matchAll(/data-rz="task-delete" data-task="(\d)"/g)].map(match => match[1])).toEqual(["2", "3", "1", "4"]);
    for (const row of html.split('data-rz="task" ').slice(1)) {
      const end = row.search(/data-rz="task-finish"|class="rz-row-by"/);
      expect([row.indexOf("room-avatar") < row.indexOf("rz-row-main"), row.indexOf("rz-row-main") < end, end < row.indexOf('data-rz="task-delete"')]).toEqual([true, true, true]);
    }
  });

  test("a crowd of slimes takes no more of a row than one: they share one mark of the same size, four faces at most, and Raphael's stands for nobody yet", () => {
    const people = (size: number) => Array.from({ length: size }, (_, index) => ({ id: index + 1, name: `${index}` }));
    const marks = [0, 1, 4, 12].map(size => paneHTML("tasks", data({ overview: overview({ active: [task(3, "review", { members: people(size) })] }) }))
      .match(/<span class="room-avatar" data-faces="(\d)" style="--av:32px" aria-hidden="true">(.*?)<\/span>/)!);
    expect(marks.map(([, count, faces]) => [count, [...faces!.matchAll(/data-face="(\d+)"/g)].map(match => match[1]).join()])).toEqual([["1", "0"], ["1", "1"], ["4", "1,2,3,4"], ["4", "1,2,3,4"]]);
    const crowd = (size: number): string => paneHTML("ideas", data({ overview: overview({ proposals: [idea(1, { steps: people(size).map(person => work(person.id, person.name)) })] }) }));
    expect([1, 4, 5, 12].map(size => crowd(size).split("data-face=").length - 1)).toEqual([1, 4, 4, 4]);
  });

  test("what a report or a reason was written in never shows in its row: only its words do", () => {
    const written = "[三家報價](file:///C:/quotes.md)裡 **丙** 最便宜，見 `報價單`", plain = "<span>三家報價裡 丙 最便宜，見 報價單</span>";
    const rows = overview({ ended: [task(1, "done", { status: written })], proposals: [idea(2, { reason: written })] });
    expect(paneHTML("tasks", data({ overview: rows, endedOpen: true }))).toContain(plain);
    expect(paneHTML("ideas", data({ overview: rows }))).toContain(plain);
  });

  test("the ended ones are folded to a line that counts them until the owner opens it", () => {
    const list = overview({ active: [task(1, "running")], ended: [task(4, "done"), task(5, "done")] });
    const folded = paneHTML("tasks", data({ overview: list }));
    expect(folded).toMatch(/<button type="button" class="btn rz-h rz-fold" data-rz="fold" aria-expanded="false">/);
    expect(folded).toContain(`${t("proactive.done")}<small>2</small>`);
    expect([...folded.matchAll(/data-rz="task" data-task="(\d)"/g)].map(match => match[1])).toEqual(["1"]);
    const opened = paneHTML("tasks", data({ overview: list, endedOpen: true }));
    expect(opened).toContain('data-rz="fold" aria-expanded="true"');
    expect([...opened.matchAll(/data-rz="task" data-task="(\d)"/g)].map(match => match[1])).toEqual(["1", "4", "5"]);
    expect(paneHTML("tasks", data({ overview: overview({ active: [task(1, "running")] }) }))).not.toContain("rz-fold");
  });

  test("a task the owner just marked done leaves from where it waited for them", () => {
    const html = paneHTML("tasks", data({ overview: overview({ ended: [task(4, "done")] }), leaving: id => id === 4 }));
    expect(html).toContain('data-group="review"');
    expect(html).toContain('class="rz-row is-leaving"');
    expect(html).toContain('<span class="rz-row-by"><span class="rz-tick"></span></span>');
    expect(html).not.toContain('data-group="ended"');
    const review = (id: number) => task(id, "review", { started_at_ms: id * HOUR });
    const among = paneHTML("tasks", data({
      overview: overview({ active: [review(6), review(5), task(3, "review", { created_at_ms: 3 * HOUR })], ended: [task(4, "done", { started_at_ms: 4 * HOUR, finished_at_ms: NOW })] }), leaving: id => id === 4,
    }));
    expect([...among.matchAll(/data-rz="task" data-task="(\d)"/g)].map(match => match[1])).toEqual(["6", "5", "4", "3"]);
  });

  test("a row that leaves closes up in one movement, however tall it is", () => {
    const css = readFileSync(join(__dirname, "proactive.css"), "utf8");
    const closing = [...css.matchAll(/^[^@\s][^{]*\{[^}]*\brz-leave\b[^}]*\}/gm)].map(found => found[0]);
    expect(closing).toHaveLength(2);
    for (const rule of closing) expect(rule).toContain("interpolate-size: allow-keywords");
  });

  test("with none it says so, and before the first read it says it is loading", () => {
    expect(words(paneHTML("tasks", data()))).toBe(t("proactive.tasksEmpty"));
    expect(paneHTML("tasks", data({ overview: null }))).toBe(loadingHTML());
  });
});

describe("Raphael's entry in the sidebar", () => {
  const raphael = (over: Partial<Member> = {}): Member => ({ id: 0, unread: false, waiting: false, activity: "idle", ...over }) as Member;

  test("lights as any slime's row does: for what waits wherever the owner is, and for a failure, a finished task or a message only while they are elsewhere", () => {
    const lights = (over: Partial<Member>, feedUnread = false): (string | null)[] => [false, true].map(open => entryLight(overview(), raphael(over), open, feedUnread));
    expect(lights({})).toEqual([null, null]);
    expect(lights({ activity: "working" })).toEqual([null, null]);
    expect(lights({ waiting: true })).toEqual(["waiting", "waiting"]);
    expect(lights({ activity: "error" })).toEqual(["failed", null]);
    expect(lights({ unread: true, unread_kind: "done" }, true)).toEqual(["done", null]);
    expect(lights({ unread: true, unread_kind: "message" }, true)).toEqual(["message", null]);
    expect(lights({ unread: true, unread_kind: "done" })).toEqual([null, null]);
    expect(entryLight(null, undefined, false, false)).toBeNull();
  });

  test("lights for a task that waits, and for an idea not yet seen", () => {
    const ideas = overview({ proposals: [idea(1, { created_at_ms: 100 }), idea(2, { created_at_ms: 200 })], counts: { proposals: 2, active: 0, waiting: 0 } });
    expect([0, 100, 200].map(seen => entryLight(ideas, raphael(), false, false, seen))).toEqual(["message", "message", null]);
    expect(entryLight(ideas, raphael(), true, false)).toBeNull();
    expect(entryLight(overview({ counts: { proposals: 0, active: 1, waiting: 1 } }), raphael(), true, false)).toBe("waiting");
  });
});

test("Start and More stay in the same columns as Done and Delete while long text shrinks", () => {
  const css = readFileSync("src/main/proactive.css", "utf8");
  expect(css).toContain(".rz-row :is(.rz-del, .rz-more) { flex: none; }");
  expect(css).toContain(".rz-row > :is(.rz-row-by, .btn.sm) { flex: none; min-width: 56px; text-align: right; white-space: nowrap; }");
  expect(css).toMatch(/\.rz-row-main \{[^}]*min-width: 0; flex: 1;/);
  for (const selector of [".rz-row-main b", ".rz-row-main span", ".rz-row-who"]) {
    const rule = css.split(selector + " {")[1]!.split("}")[0]!;
    expect(rule).toContain("white-space: nowrap");
    expect(rule).toContain("overflow: hidden; text-overflow: ellipsis");
  }
  expect(css).not.toMatch(/(?:rz-more|rz-row-who)[^{]*\{[^}]*(?:visibility: hidden|opacity: 0|position: absolute)/);
});

test("the done fold reads as the headings above it, on their line", () => {
  const css = readFileSync("src/main/proactive.css", "utf8");
  expect(css).toMatch(/\.btn\.rz-fold \{[^}]*margin: var\(--sp-1\) var\(--sp-4\) 0 calc\(var\(--sp-4\) \+ var\(--hair\)\); padding: 0;[^}]*font-size: var\(--fs-xs\); font-weight: var\(--weight-regular\); color: var\(--text-2\); \}/);
});

test("a preview's step names read over their quiet notes", () => {
  const css = readFileSync("src/main/proactive.css", "utf8");
  expect(css).toMatch(/\.rz-preview-goal b \{[^}]*color: var\(--text\);/);
  expect(css).toMatch(/\.rz-preview-goal small \{[^}]*color: var\(--text-3\);/);
});
