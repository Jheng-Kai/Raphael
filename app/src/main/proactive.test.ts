// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ProactiveOverview, ProactiveProposal, ProactiveTask, ProactiveTaskState } from "./types";

const api = vi.hoisted(() => ({ core: vi.fn(), routinesCreate: vi.fn(), openAttachment: vi.fn(), openLibraryFile: vi.fn() }));
vi.mock("./api", () => api);
const offerRoutine = vi.hoisted(() => vi.fn());
vi.mock("./member-dialogs", async original => ({ ...(await original<typeof import("./member-dialogs")>()), offerRoutine }));

import { setLocale, t } from "./i18n";
import { createProactive, type ProactiveHost } from "./proactive";
import { feedCardHTML, waitingHTML, type PlanLook } from "./proactive-cards";
import { raphaelName } from "./raphael";

const MAIN = 10;
const LOOK: PlanLook = { face: (id, size) => `<i data-face="${id}" data-size="${size}"></i>` };
const task = (id: number, state: ProactiveTaskState, over: Partial<ProactiveTask> = {}): ProactiveTask => ({
  id, title: `任務 ${id}`, goal: `目標 ${id}`, state, conversation_id: id * 10, plan_turn_id: null, run_turn_id: null, page_id: null,
  created_at_ms: 0, started_at_ms: null, finished_at_ms: null, done: 1, total: 3, members: [{ id: 3, name: "小晴" }], ...over,
});
const idea = (id: number, over: Partial<ProactiveProposal> = {}): ProactiveProposal => ({
  id, kind: "task", title: `提議 ${id}`, reason: `原因 ${id}`, source: "patrol", created_at_ms: 0, steps: [], ...over,
});
const overview = (over: Partial<ProactiveOverview> = {}): ProactiveOverview => ({
  proposals: [], active: [], ended: [], pages: [], counts: { proposals: 0, active: 0, waiting: 0 }, builtin: [], limits: {}, ...over,
});
const flush = async (): Promise<void> => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
const $ = <T extends HTMLElement = HTMLElement>(selector: string): T => document.querySelector<T>(selector)!;
const sent = (method: string): unknown[] => api.core.mock.calls.filter(call => call[0] === method).map(call => call[1]);

let answers: Record<string, (params: Record<string, unknown>) => unknown>;

function mount(options: { raphael?: boolean; conversation?: number; ready?: boolean } = {}) {
  document.body.innerHTML = '<div id="page"><header id="head"><button id="trigger"></button><span id="left"></span></header>' +
    '<div id="scroll"><div id="column"></div></div><nav id="side"></nav></div>';
  const state = { raphael: options.raphael ?? true, conversation: options.conversation ?? MAIN, ready: options.ready ?? true, unread: false };
  const host = {
    el: $("#page"), head: $("#head"), trigger: $("#trigger"), headLeft: $("#left"), column: $("#column"), scroller: $("#scroll"), sidebarTop: $("#side"),
    ready: () => state.ready, inRaphael: () => state.raphael, shown: () => true,
    conversation: () => state.conversation, mainConversation: () => MAIN, feedUnread: () => state.unread,
    face: LOOK.face,
    openConversation: vi.fn((id: number) => { state.conversation = id; }),
    openRaphael: vi.fn(), openMember: vi.fn(), openPage: vi.fn(), redraw: vi.fn(), refresh: vi.fn(),
  } satisfies ProactiveHost;
  const proactive = createProactive(host);
  const press = (selector: string): boolean => proactive.click({ target: $(selector) } as unknown as MouseEvent);
  return { proactive, host, state, press };
}

beforeEach(() => {
  setLocale("zh-TW");
  for (const fn of Object.values(api)) fn.mockReset();
  offerRoutine.mockReset();
  answers = { "proactive.overview": () => overview() };
  api.core.mockImplementation(async (method: string, params: Record<string, unknown> = {}) => answers[method]?.(params) ?? {});
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("Raphael's entry at the top of the sidebar", () => {
  test("stays hidden until the roster is read, then says what waits and opens Raphael", async () => {
    answers["proactive.overview"] = () => overview({ active: [task(1, "needs")], counts: { proposals: 2, active: 1, waiting: 1 } });
    const { proactive, host, state } = mount({ raphael: false, ready: false });
    proactive.draw();
    const entry = $<HTMLButtonElement>("#side > .rz-entry");
    expect(entry.hidden).toBe(true);
    expect(entry.querySelector(".mb-dot")).toBeNull();
    state.ready = true;
    await proactive.load();
    expect(entry.hidden).toBe(false);
    expect(entry.dataset.light).toBe("wait");
    expect(entry.getAttribute("aria-label")).toBe(t("proactive.entryNeeds", { p0: raphaelName(), p1: 1 }));
    expect(entry.querySelector<HTMLElement>(".mb-dot.is-wait")?.dataset.light).toBe("waiting");
    expect($(".rz-nav").hidden).toBe(true);
    expect($("#head").dataset.rz).toBeUndefined();
    entry.click();
    expect(host.openRaphael).toHaveBeenCalledTimes(1);
    state.raphael = true;
    proactive.draw();
    expect(entry.getAttribute("aria-current")).toBe("true");
  });
});

describe("Raphael's conversation", () => {
  test("holds the four tabs in its header: a tab shows its pane over the conversation, and the feed is the conversation itself", async () => {
    answers["proactive.overview"] = () => overview({ proposals: [idea(1)], counts: { proposals: 1, active: 0, waiting: 0 } });
    const { proactive, press } = mount();
    await proactive.load();
    const nav = $(".rz-nav");
    expect(nav.hidden).toBe(false);
    expect(nav.contains($("#trigger"))).toBe(true);
    expect($("#head").dataset.rz).toBe("nav");
    expect([...nav.querySelectorAll(".rz-tab")].map(tab => tab.getAttribute("data-view"))).toEqual(["feed", "ideas", "tasks", "library"]);
    expect(press('[data-rz="view"][data-view="ideas"]')).toBe(true);
    const pane = $('.rz-pane[data-view="ideas"]');
    expect([proactive.view(), $("#page").dataset.rzView, pane.hidden]).toEqual(["ideas", "ideas", false]);
    expect(pane.querySelectorAll('[data-rz="idea"]')).toHaveLength(1);
    press('[data-rz="view"][data-view="feed"]');
    expect([proactive.view(), $("#page").dataset.rzView, pane.hidden]).toEqual(["feed", undefined, true]);
    press('[data-rz="view"][data-view="tasks"]');
    proactive.leavePane();
    expect(proactive.view()).toBe("feed");
    expect(press("#column")).toBe(false);
  });

  test("opening a proposal makes its task, shows that conversation with the task's pill, and Back returns to the proposals", async () => {
    const made = task(7, "planned");
    let opened = false;
    answers["proactive.overview"] = () => opened ? overview({ active: [made], counts: { proposals: 0, active: 1, waiting: 0 } })
      : overview({ proposals: [idea(1)], counts: { proposals: 1, active: 0, waiting: 0 } });
    answers["proactive.proposal_open"] = () => { opened = true; return { task: made }; };
    const { proactive, host, press } = mount();
    await proactive.load();
    press('[data-rz="view"][data-view="ideas"]');
    press('[data-rz="idea"][data-idea="1"]');
    await flush();
    expect(sent("proactive.proposal_open")).toEqual([{ id: 1 }]);
    expect(host.openConversation).toHaveBeenLastCalledWith(70);
    expect($("#head").dataset.rz).toBe("task");
    expect([$(".rz-nav").hidden, $(".rz-task-pill").hidden, $('[data-rz="back"]').hidden]).toEqual([true, false, false]);
    expect($(".rz-task-pill").textContent).toContain("任務 7");
    expect($("#head").firstElementChild).toBe($("#trigger"));
    expect(host.refresh).toHaveBeenCalled();
    expect(proactive.taskOf(70)?.id).toBe(7);
    press('[data-rz="back"]');
    expect(host.openConversation).toHaveBeenLastCalledWith(MAIN);
    expect([proactive.view(), $(".rz-nav").hidden, $(".rz-task-pill").hidden]).toEqual(["ideas", false, true]);
  });

  test("a routine proposal opens the add-routine dialog: declining adds nothing, agreeing adds it to its member and settles the proposal", async () => {
    const routine = { member_id: 4, member_name: "小森", title: "每週五進度回顧", prompt: "整理本週進度", schedule: { kind: "weekly" as const, days: [5], time: "17:00" } };
    answers["proactive.overview"] = () => overview({ proposals: [idea(2, { kind: "routine", routine })], counts: { proposals: 1, active: 0, waiting: 0 } });
    answers["proactive.proposal_open"] = () => ({ routine });
    api.routinesCreate.mockResolvedValue({});
    const { proactive, host, press } = mount();
    await proactive.load();
    press('[data-rz="view"][data-view="ideas"]');
    offerRoutine.mockResolvedValueOnce(false);
    press('[data-rz="idea"][data-idea="2"]');
    await flush();
    expect(offerRoutine).toHaveBeenLastCalledWith({ title: routine.title, prompt: routine.prompt, schedule: routine.schedule });
    expect(api.routinesCreate).not.toHaveBeenCalled();
    expect(sent("proactive.proposal_settle")).toEqual([]);
    expect(host.openConversation).not.toHaveBeenCalled();
    offerRoutine.mockResolvedValueOnce(true);
    press('[data-rz="idea"][data-idea="2"]');
    await flush();
    expect(api.routinesCreate).toHaveBeenCalledWith({ member_id: 4, title: routine.title, prompt: routine.prompt, schedule: routine.schedule, when: null });
    expect(sent("proactive.proposal_settle")).toEqual([{ id: 2 }]);
  });

  test("dismissing a proposal asks the core once, however often it is pressed meanwhile", async () => {
    let release!: (value: object) => void;
    answers["proactive.overview"] = () => overview({ proposals: [idea(1)], counts: { proposals: 1, active: 0, waiting: 0 } });
    answers["proactive.proposal_dismiss"] = () => new Promise<object>(resolve => { release = resolve; });
    const { proactive, press } = mount();
    await proactive.load();
    press('[data-rz="view"][data-view="ideas"]');
    press('[data-rz="dismiss"]');
    await flush();
    expect($('[data-rz="idea"]').getAttribute("aria-busy")).toBe("true");
    press('[data-rz="dismiss"]');
    press('[data-rz="idea"]');
    await flush();
    expect(sent("proactive.proposal_dismiss")).toEqual([{ id: 1 }]);
    expect(sent("proactive.proposal_open")).toEqual([]);
    release({});
    await flush();
    expect($('[data-rz="idea"]').hasAttribute("aria-busy")).toBe(false);
  });

  test("the library is read when its tab opens, a page there opens as a page and a file as its attachment", async () => {
    const attachment = "a".repeat(32) + ".pdf";
    answers["members.library"] = () => ({ has_more: false, files: [
      { id: "page:p1", title: "訪談重點", kind: "page", at_ms: 5, day: "", turn_id: 9, conversation_id: 70 },
      { id: "f2", title: "報價單", name: "報價單.pdf", kind: "document", at_ms: 4, day: "", attachment_id: attachment },
    ] });
    api.openAttachment.mockResolvedValue(undefined);
    const { proactive, host, press } = mount();
    await proactive.load();
    expect(sent("members.library")).toEqual([]);
    press('[data-rz="view"][data-view="library"]');
    await flush();
    expect(sent("members.library")).toEqual([{ member_id: 0, limit: 100 }]);
    press('[data-rz="file"][data-file="page:p1"]');
    expect(host.openPage).toHaveBeenCalledWith({ id: "p1", title: "訪談重點", conversation: 70, turn: 9 });
    press('[data-rz="file"][data-file="f2"]');
    expect(api.openAttachment).toHaveBeenCalledWith(attachment);
  });

  test("Enter or Space on a row presses it, as a click does", async () => {
    answers["proactive.overview"] = () => overview({ active: [task(7, "running")], counts: { proposals: 0, active: 1, waiting: 0 } });
    const { proactive, host, press } = mount();
    await proactive.load();
    press('[data-rz="view"][data-view="tasks"]');
    const row = $('.rz-row[data-rz="task"]');
    const pressed = vi.fn();
    row.addEventListener("click", pressed);
    row.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    row.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    row.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    expect(pressed).toHaveBeenCalledTimes(2);
    press('.rz-row[data-rz="task"]');
    expect(host.openConversation).toHaveBeenLastCalledWith(70);
  });

  test("a card in the feed opens its task, even one the overview has not read yet, or the proposals", async () => {
    const { proactive, host, press } = mount();
    await proactive.load();
    $("#column").insertAdjacentHTML("beforeend",
      feedCardHTML({ type: "task_card", task_id: 9, conversation_id: 90, title: "新任務", state: "planned" }) + feedCardHTML({ type: "proposal_card", proposal_id: 2, title: "新提議" }));
    press('[data-rz="open-task"]');
    expect(host.openConversation).toHaveBeenLastCalledWith(90);
    press('[data-rz="open-ideas"]');
    expect(proactive.view()).toBe("ideas");
  });
});

describe("a task's conversation", () => {
  test("the plan's own buttons start a planned task or shelve it, and do nothing once it has started", async () => {
    let state: ProactiveTaskState = "planned";
    answers["proactive.overview"] = () => overview({ active: [task(7, state)], counts: { proposals: 0, active: 1, waiting: 0 } });
    const { proactive } = mount({ conversation: 70 });
    await proactive.load();
    await proactive.nextStep(70, 0);
    await proactive.nextStep(70, 1);
    expect(sent("proactive.task_start")).toEqual([{ task_id: 7 }]);
    expect(sent("proactive.task_stop")).toEqual([{ task_id: 7 }]);
    expect(proactive.nextStep(MAIN, 0)).toBeNull();
    state = "running";
    await proactive.load();
    expect(proactive.nextStep(70, 0)).toBeNull();
  });

  test("the cards of a waiting step answer with their task and step: hand on, stop, create and decline", async () => {
    const { proactive, press } = mount({ conversation: 50 });
    await proactive.load();
    $("#column").insertAdjacentHTML("beforeend",
      waitingHTML(task(5, "needs", { waiting: { kind: "stuck", step_id: 12, step_kind: "work", text: "卡住了", candidates: [{ id: 6, name: "小葵", tried: false }] } }), LOOK) +
      waitingHTML(task(5, "needs", { waiting: { kind: "create_member", step_id: 13, text: "要建立嗎", fields: { name: "市場觀察員", role: "追蹤競品" } } }), LOOK) +
      waitingHTML(task(5, "needs", { waiting: { kind: "elsewhere", step_id: 14, member_id: 4, member_name: "小森" } }), LOOK));
    for (const control of ["assign", "stop", "approve", "decline"]) { press(`[data-rz="${control}"]`); await flush(); }
    expect(sent("proactive.step_assign")).toEqual([{ task_id: 5, step_id: 12, member_id: 6 }]);
    expect(sent("proactive.task_stop")).toEqual([{ task_id: 5 }]);
    expect(sent("proactive.step_answer")).toEqual([{ task_id: 5, step_id: 13, approved: true }, { task_id: 5, step_id: 13, approved: false }]);
    const { host, press: pressAgain } = mount({ conversation: 50 });
    $("#column").insertAdjacentHTML("beforeend", waitingHTML(task(5, "needs", { waiting: { kind: "elsewhere", step_id: 14, member_id: 4, member_name: "小森" } }), LOOK));
    pressAgain('[data-rz="open-member"]');
    expect(host.openMember).toHaveBeenCalledWith(4);
  });

  test("an answer the core refuses stays on its card with a way to try again", async () => {
    answers["proactive.step_answer"] = () => { throw new Error("offline"); };
    const { proactive, press } = mount({ conversation: 50 });
    await proactive.load();
    $("#column").insertAdjacentHTML("beforeend",
      waitingHTML(task(5, "needs", { waiting: { kind: "create_member", step_id: 13, text: "要建立嗎", fields: { name: "市場觀察員", role: "追蹤競品" } } }), LOOK));
    press('[data-rz="approve"]');
    await flush();
    expect($(".rz-ask > .card-failure [data-card-retry]")).not.toBeNull();
    answers["proactive.step_answer"] = () => ({});
    $(".rz-ask > .card-failure [data-card-retry]").click();
    await flush();
    expect(sent("proactive.step_answer")).toHaveLength(2);
  });

  test("a member's question is answered through the background answer of that member's own task", async () => {
    answers["background.answer"] = params => ({ status: params.approved ? "approved" : "denied" });
    const question = { id: "q1", task_id: 930, member_id: 4, prefix: "", text: "要寄出這封信嗎", tier: null, created_at_ms: 0, expires_at_ms: 0 };
    const html = waitingHTML(task(5, "needs", { waiting: { kind: "question", step_id: 12, member_id: 4, member_name: "小森", question } }), LOOK);
    const { proactive, press } = mount({ conversation: 50 });
    await proactive.load();
    $("#column").insertAdjacentHTML("beforeend", html);
    expect(press('[data-bgq="yes"]')).toBe(true);
    await flush();
    press('[data-bgq="no"]');
    await flush();
    expect(sent("background.answer")).toEqual([{ task_id: 930, question_id: "q1", approved: true }, { task_id: 930, question_id: "q1", approved: false }]);
  });

  test("a task that finishes while the owner watches cheers once, for a moment", async () => {
    vi.useFakeTimers();
    let state: ProactiveTaskState = "running";
    answers["proactive.overview"] = () => state === "done" ? overview({ ended: [task(7, "done", { done: 3 })] })
      : overview({ active: [task(7, state)], counts: { proposals: 0, active: 1, waiting: 0 } });
    const { proactive } = mount({ conversation: 70 });
    await proactive.load();
    expect(proactive.cheering(7)).toBe(false);
    state = "done";
    proactive.follow({ type: "ProactiveChanged", task_id: 7, conversation_id: 70 });
    await flush();
    expect(proactive.cheering(7)).toBe(true);
    expect(document.querySelectorAll("body > .rz-burst")).toHaveLength(1);
    expect($(".rz-task-pill").classList.contains("is-cheer")).toBe(true);
    await proactive.load();
    expect(document.querySelectorAll("body > .rz-burst")).toHaveLength(1);
    vi.advanceTimersByTime(2000);
    expect(proactive.cheering(7)).toBe(false);
    expect(document.querySelector(".rz-burst")).toBeNull();
    expect($(".rz-task-pill").classList.contains("is-cheer")).toBe(false);
  });

  test("with reduced motion, or for a task already finished when first read, nothing cheers", async () => {
    let state: ProactiveTaskState = "done";
    answers["proactive.overview"] = () => state === "done" ? overview({ ended: [task(7, "done"), task(8, "done")] })
      : overview({ active: [task(7, state)], ended: [task(8, "done")], counts: { proposals: 0, active: 1, waiting: 0 } });
    const { proactive } = mount({ conversation: 70 });
    await proactive.load();
    expect([proactive.cheering(7), proactive.cheering(8)]).toEqual([false, false]);
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    state = "running";
    await proactive.load();
    state = "done";
    await proactive.load();
    expect(proactive.cheering(7)).toBe(false);
    expect(document.querySelector(".rz-burst")).toBeNull();
  });
});
