import { afterEach, describe, expect, test } from "vitest";
import { setLocale, t } from "./i18n";
import type { PanelWork } from "./member-panel-work";
import { entryState, paneHTML, tabsHTML, taskPillHTML, type PaneData } from "./proactive-panes";
import { raphaelName } from "./raphael";
import type { ProactiveOverview, ProactiveProposal, ProactiveTask, ProactiveTaskState } from "./types";

afterEach(() => setLocale("zh-TW"));

const HOUR = 3_600_000;
const NOW = 10 * HOUR;
const task = (id: number, state: ProactiveTaskState, over: Partial<ProactiveTask> = {}): ProactiveTask => ({
  id, title: `任務 ${id}`, goal: `目標 ${id}`, state, conversation_id: 100 + id, plan_turn_id: null, run_turn_id: null, page_id: null,
  created_at_ms: 0, started_at_ms: null, finished_at_ms: null, done: 1, total: 3, members: [{ id: 3, name: "小晴" }], ...over,
});
const idea = (id: number, over: Partial<ProactiveProposal> = {}): ProactiveProposal => ({
  id, kind: "task", title: `提議 ${id}`, reason: `原因 ${id}`, source: "patrol", created_at_ms: 0, steps: [], ...over,
});
const overview = (over: Partial<ProactiveOverview> = {}): ProactiveOverview => ({
  proposals: [], active: [], ended: [], pages: [], counts: { proposals: 0, active: 0, waiting: 0 }, builtin: [], limits: {}, ...over,
});
const data = (over: Partial<PaneData> = {}): PaneData => ({
  overview: overview(), work: null, workFailed: false, busy: () => false, leaving: () => false,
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
      ["false", "tasks", "wait", t("proactive.tasks"), "2"], ["false", "library", undefined, t("proactive.library"), ""],
    ]);
    expect(tabsHTML("feed", overview(), true)).not.toContain("data-dot");
    expect(tabsHTML("feed", null, false)).toContain('aria-selected="true" data-rz="view" data-view="feed"');
  });

  test("a task's pill says its title and how far it is", () => {
    expect(taskPillHTML(task(1, "running"))).toContain('<span class="rz-task-t">任務 1</span><small>1/3</small>');
    expect(taskPillHTML(task(2, "needs"))).toContain(`<small data-tone="wait">${t("proactive.needs")}</small>`);
  });
});

describe("the proposals", () => {
  test("each says who would do it: its slimes without Raphael, a routine, or a slime still to be made", () => {
    const proposals = [
      idea(1, { steps: [work(3, "小晴"), work(4, "小森"), work(0, "拉斐爾")] }),
      idea(2, { kind: "routine", steps: undefined, routine: { member_id: 4, member_name: "小森", title: "每週五進度回顧", prompt: "整理本週進度", schedule: { kind: "weekly", days: [5], time: "17:00" } } }),
      idea(3, { steps: [{ goal: "建立市場觀察員", note: "", kind: "create_member", member_id: null, member_name: "市場觀察員" }, { goal: "追蹤定價", note: "", kind: "work", member_id: null, member_name: "市場觀察員" }] }),
    ];
    const html = paneHTML("ideas", data({ overview: overview({ proposals }), busy: key => key === "idea:2" }));
    expect([...html.matchAll(/<span class="rz-row-by">([^<]*)<\/span>/g)].map(match => match[1]))
      .toEqual([t("proactive.members", { p0: 2 }), t("proactive.routine"), t("proactive.newMember")]);
    expect([...html.matchAll(/data-face="(\d+)" data-size="20"/g)].map(match => match[1])).toEqual(["3", "4", "0"]);
    expect(html).toContain('data-rz="idea" data-idea="2" aria-busy="true"');
    expect(html.match(/aria-busy/g)).toHaveLength(1);
    expect([...html.matchAll(/data-rz="dismiss" data-idea="(\d)"/g)].map(match => match[1])).toEqual(["1", "2", "3"]);
    expect(html).toContain("<b>提議 1</b><span>原因 1</span>");
  });

  test("with none it says so, and before the first read it says it is loading", () => {
    expect(words(paneHTML("ideas", data()))).toBe(`${t("proactive.ideasCap", { p0: raphaelName() })} ${t("proactive.ideasEmpty")}`);
    expect(words(paneHTML("ideas", data({ overview: null })))).toContain(t("common.loading"));
  });
});

describe("the tasks", () => {
  test("are grouped with what waits for the owner first, and each row says how far it is", () => {
    const active = [task(1, "running"), task(2, "needs"), task(3, "planned")];
    const ended = [task(4, "done", { finished_at_ms: NOW - 2 * HOUR }), task(5, "stopped", { finished_at_ms: NOW - 5 * 60_000 })];
    const html = paneHTML("tasks", data({ overview: overview({ active, ended }) }));
    expect([...html.matchAll(/data-group="(\w+)"/g)].map(match => match[1])).toEqual(["needs", "running", "planned", "ended"]);
    expect([...html.matchAll(/<div class="rz-h">([^<]+)<\/div>/g)].map(match => match[1]))
      .toEqual([t("proactive.needs"), t("proactive.busy"), t("proactive.planned"), t("proactive.done")]);
    expect([...html.matchAll(/data-rz="task" data-task="(\d)"/g)].map(match => match[1])).toEqual(["2", "1", "3", "4", "5"]);
    expect(html).toContain('<span class="rz-row-by">1/3</span>');
    expect(html).toContain(`<span class="rz-row-by" data-tone="wait">${t("proactive.needs")}</span>`);
    expect(html).toContain(`<span class="rz-row-by">${t("conversations.hours", { p0: 2 })}</span>`);
    expect(html).toContain(`<b>任務 5</b><span>${t("proactive.stopped")}</span>`);
    expect(html).not.toContain("目標 5");
  });

  test("a task that just finished stays among the running ones while it cheers", () => {
    const html = paneHTML("tasks", data({ overview: overview({ ended: [task(4, "done")] }), leaving: id => id === 4 }));
    expect(html).toContain('data-group="running"');
    expect(html).toContain('class="rz-row is-leaving"');
    expect(html).not.toContain('data-group="ended"');
  });

  test("with none it says so, and before the first read it says it is loading", () => {
    expect(words(paneHTML("tasks", data()))).toBe(`${t("proactive.tasksCap", { p0: raphaelName() })} ${t("proactive.tasksEmpty")}`);
    expect(words(paneHTML("tasks", data({ overview: null })))).toContain(t("common.loading"));
  });
});

describe("the library", () => {
  test("lists pages and files newest first and leaves links out", () => {
    const files: PanelWork["files"] = [
      { id: "page:p1", title: "訪談重點", name: "結果頁", kind: "page", at_ms: NOW - HOUR, day: "" },
      { id: "f2", title: "報價單", name: "報價單.pdf", kind: "document", at_ms: NOW - 5 * 60_000, day: "" },
      { id: "l3", title: "參考連結", kind: "link", at_ms: NOW, day: "" },
    ];
    const html = paneHTML("library", data({ work: { files, has_more: false } }));
    expect([...html.matchAll(/data-rz="file" data-file="([^"]+)"/g)].map(match => match[1])).toEqual(["f2", "page:p1"]);
    expect(html).toContain('<b class="owner-data">報價單</b><span class="owner-data">報價單.pdf</span>');
    expect(html).not.toContain("參考連結");
  });

  test("says when it is empty, still loading or could not be read", () => {
    expect(words(paneHTML("library", data({ work: { files: [], has_more: false } })))).toContain(t("proactive.libraryEmpty"));
    expect(words(paneHTML("library", data()))).toContain(t("common.loading"));
    expect(words(paneHTML("library", data({ workFailed: true })))).toContain(t("members.panelReadFailed"));
  });
});

describe("Raphael's entry in the sidebar", () => {
  test("lights for a task that waits wherever the owner is, and for proposals or an unread feed only while they are elsewhere", () => {
    const name = raphaelName();
    const ideas = overview({ counts: { proposals: 2, active: 0, waiting: 0 } });
    expect(entryState(null, false, false)).toEqual({ light: "", words: name });
    expect(entryState(ideas, false, false)).toEqual({ light: "unread", words: t("proactive.entryIdeas", { p0: name, p1: 2 }) });
    expect(entryState(ideas, true, false)).toEqual({ light: "", words: name });
    expect(entryState(overview(), false, true)).toEqual({ light: "unread", words: name });
    expect(entryState(overview({ counts: { proposals: 2, active: 1, waiting: 1 } }), true, true))
      .toEqual({ light: "wait", words: t("proactive.entryNeeds", { p0: name, p1: 1 }) });
  });
});
