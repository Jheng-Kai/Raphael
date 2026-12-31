// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AgentTurn, Member, ProactiveOverview, ProactiveProposal, ProactiveTask, ProactiveTaskState } from "./types";

const api = vi.hoisted(() => ({ core: vi.fn() }));
vi.mock("./api", () => api);

import { writeDraftWords } from "./composer-drafts";
import { setLocale, t } from "./i18n";
import { overflowAt } from "./context-menu";
import { dropEchoTitles } from "./message-tooltip";
import { createProactive, type ProactiveHost } from "./proactive";
import { feedCardHTML, stepsHTML, waitingHTML, type PlanLook } from "./proactive-cards";
import { railCard } from "./rail-card";
import { toaster } from "./ui";
import { raphaelName } from "./raphael";

const MAIN = 10;
const LOOK: PlanLook = { face: (id, size) => `<i data-face="${id}" data-size="${size}"></i>` };
const task = (id: number, state: ProactiveTaskState, over: Partial<ProactiveTask> = {}): ProactiveTask => ({
  id, title: `任務 ${id}`, goal: `目標 ${id}`, state, conversation_id: id * 10, proposal_id: null, plan_turn_id: null, run_turn_id: null,
  created_at_ms: 0, started_at_ms: null, finished_at_ms: null, done: 1, total: 3, members: [{ id: 3, name: "小晴" }], ...over,
});
const idea = (id: number, over: Partial<ProactiveProposal> = {}): ProactiveProposal => ({
  id, kind: "task", title: `提議 ${id}`, reason: `原因 ${id}`, source: "patrol", created_at_ms: 0, liked: false, steps: [], ...over,
});
const overview = (over: Partial<ProactiveOverview> = {}): ProactiveOverview => ({
  proposals: [], active: [], ended: [], counts: { proposals: 0, active: 0, waiting: 0 }, builtin: [], ...over,
});
const flush = async (): Promise<void> => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
const $ = <T extends HTMLElement = HTMLElement>(selector: string): T => document.querySelector<T>(selector)!;
const sent = (method: string): unknown[] => api.core.mock.calls.filter(call => call[0] === method).map(call => call[1]);
const menu = async (act: "like" | "skip" | "dismiss"): Promise<void> => {
  $('.rz-preview [data-dlg="more"]').click(); await flush();
  $(`.menu .menu-action[data-action="${["like", "skip", "dismiss"].indexOf(act)}"]`).click(); await flush();
};

let answers: Record<string, (params: Record<string, unknown>) => unknown>;

function mount(options: { raphael?: boolean; conversation?: number; ready?: boolean } = {}) {
  document.body.innerHTML = '<div id="page"><header id="head"><button id="trigger"></button><span id="left"></span><span id="right"></span></header>' +
    '<div id="scroll"><div id="column"></div></div><nav id="side"></nav></div>';
  const state = { raphael: options.raphael ?? true, conversation: options.conversation ?? MAIN, ready: options.ready ?? true, unread: false, shown: true, member: { id: 0, name: "Raphael", activity: "idle" } as Member };
  const host = {
    el: $("#page"), head: $("#head"), trigger: $("#trigger"), headLeft: $("#left"), headRight: $("#right"), column: $("#column"), scroller: $("#scroll"), sidebarTop: $("#side"),
    ready: () => state.ready, raphael: () => state.member, inRaphael: () => state.raphael, shown: () => state.shown,
    conversation: () => state.conversation, mainConversation: () => MAIN, feedUnread: () => state.unread,
    face: LOOK.face,
    openConversation: vi.fn((id: number) => { state.conversation = id; }),
    openRaphael: vi.fn(), openMember: vi.fn(), redraw: vi.fn(), refresh: vi.fn(), reread: vi.fn(),
  } satisfies ProactiveHost;
  const proactive = createProactive(host);
  host.column.addEventListener("click", proactive.click);
  const press = (selector: string): boolean => proactive.click({ target: $(selector) } as unknown as MouseEvent);
  return { proactive, host, state, press };
}

beforeEach(() => { localStorage.clear();
  setLocale("zh-TW");
  for (const fn of Object.values(api)) fn.mockReset();
  answers = { "proactive.overview": () => overview() };
  api.core.mockImplementation(async (method: string, params: Record<string, unknown> = {}) => answers[method]?.(params) ?? {});
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const light = (): string | undefined => $("#side > .rz-entry").querySelector<HTMLElement>(".mb-dot")?.dataset.light;

test("Raphael's tabs keep one tab stop and follow arrows and both ends across redraws", async () => {
  const { proactive } = mount();
  await proactive.load();
  const selected = () => $('.rz-tab[aria-selected="true"]');
  selected().focus();
  for (const [key, view] of [["ArrowLeft", "tasks"], ["ArrowRight", "feed"], ["ArrowRight", "ideas"], ["End", "tasks"], ["Home", "feed"]]) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    selected().dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(proactive.view()).toBe(view);
    expect([...document.querySelectorAll<HTMLElement>(".rz-tab")].filter(tab => tab.tabIndex === 0)).toEqual([selected()]);
    expect(document.activeElement).toBe(selected());
    proactive.follow({ type: "MembersChanged" });
    expect(document.activeElement).toBe(selected());
  }
});

describe("Raphael's entry at the top of the sidebar", () => {
  test("stays hidden until the roster is read, then holds Raphael's moving face and light under Raphael's name, no words or count, and opens Raphael", async () => {
    answers["proactive.overview"] = () => overview({ active: [task(1, "needs"), task(2, "review"), task(3, "running")], counts: { proposals: 2, active: 3, waiting: 1 } });
    const { proactive, host, state } = mount({ raphael: false, ready: false });
    proactive.draw();
    const entry = $<HTMLButtonElement>("#side > .rz-entry");
    expect(entry.hidden).toBe(true);
    expect(entry.querySelector(".mb-dot")).toBeNull();
    state.ready = true;
    await proactive.load();
    expect(entry.hidden).toBe(false);
    expect([entry.textContent, entry.querySelector("b")]).toEqual(["", null]);
    expect(entry.dataset.name).toBe(raphaelName());
    expect([entry.getAttribute("aria-label"), entry.title]).toEqual([`${raphaelName()} · ${t("members.waitingShort")}`, raphaelName()]);
    expect(entry.querySelector<HTMLElement>(".av")!.style.getPropertyValue("--av")).toBe("28px");
    expect(light()).toBe("waiting");
    expect(entry.querySelector<HTMLElement>('[data-presence-member="0"] .slime-surface[data-slime-reuse]')).not.toBeNull();
    expect($(".rz-tabs").hidden).toBe(true);
    expect($("#head").dataset.rzMode).toBeUndefined();
    entry.click();
    expect(host.openRaphael).toHaveBeenCalledTimes(1);
    state.raphael = true;
    proactive.draw();
    expect(entry.getAttribute("aria-current")).toBe("true");
  });

  test("the rail card leaves the waiting label to Raphael and still describes a full question", () => {
    const { proactive, state } = mount();
    const root = document.documentElement, hide = railCard($("#side"));
    root.setAttribute("data-sidebar-collapsed", "");
    root.setAttribute("data-keys", "");
    try {
      for (const preview of ["", "Which day?"]) {
        state.member = { ...state.member, waiting: true, preview };
        proactive.draw();
        const entry = $(".rz-entry");
        vi.spyOn(entry.querySelector(".av")!, "getBoundingClientRect").mockReturnValue(new DOMRect(30, 20, 28, 28));
        entry.focus();
        expect(entry.getAttribute("aria-label")).toContain(t("members.waitingShort"));
        const line = $(".rail-card > span");
        expect(line.textContent).toBe(preview ? t("members.waiting", { p0: preview }) : t("members.waitingShort"));
        expect(line.getAttribute("aria-hidden")).toBe("true");
        expect(entry.querySelector(".mb-dot")?.hasAttribute("aria-label")).toBe(false);
        expect($(".rail-card").getAttribute("aria-label")).toBe(preview || null);
        expect(entry.getAttribute("aria-describedby")).toBe(preview ? "rail-card" : null);
        entry.blur();
      }
    } finally {
      hide();
      root.removeAttribute("data-keys");
      root.removeAttribute("data-sidebar-collapsed");
    }
  });

  test("keeps the line a member's row would show, for the rail's card: the words not yet sent as they are typed, a question that waits, or the last line (R-SIDE-10)", () => {
    const { proactive, state } = mount();
    const line = (): string | undefined => $(".rz-entry").dataset.line;
    proactive.draw();
    expect(line()).toBe("");
    state.member = { ...state.member, preview: "今天有\n三件事" }; proactive.draw();
    expect(line()).toBe("今天有 三件事");
    writeDraftWords("member:0:main", { text: "好" });
    $("#side").dispatchEvent(new Event("sidebar-draw"));
    expect(line()).toBe(t("members.draft", { p0: "好" }));
    writeDraftWords("member:0:main");
    $("#side").dispatchEvent(new Event("sidebar-draw"));
    expect(line()).toBe("今天有 三件事");
    state.member = { ...state.member, waiting: true }; proactive.draw();
    expect(line()).toBe(t("members.waiting", { p0: "今天有 三件事" }));
    expect($(".rz-entry").hasAttribute("data-line-kind")).toBe(false);
  });
});

describe("Raphael's tip", () => {
  test("its name shows as a tip while the list is open, and not on the folded rail", async () => {
    const { proactive } = mount({ raphael: false });
    await proactive.load();
    const entry = $<HTMLButtonElement>("#side > .rz-entry");
    expect(entry.title).toBe(raphaelName());
    document.documentElement.setAttribute("data-sidebar-collapsed", "");
    await Promise.resolve();
    expect(entry.title).toBe("");
    document.documentElement.removeAttribute("data-sidebar-collapsed");
    await Promise.resolve();
    expect(entry.title).toBe(raphaelName());
  });
});

describe("Raphael's entry once the owner has been in", () => {
  test("its dot for proposals goes out once the owner has been in Raphael's conversation, after a restart too, and comes back only for a newer one", async () => {
    let proposals = [idea(1, { created_at_ms: 100 })];
    answers["proactive.overview"] = () => overview({ proposals, counts: { proposals: proposals.length, active: 0, waiting: 0 } });
    const { proactive, state } = mount({ raphael: false });
    await proactive.load();
    expect(light()).toBe("message");
    state.raphael = true; proactive.draw();
    state.raphael = false; proactive.draw();
    expect(light()).toBeUndefined();
    const again = mount({ raphael: false });
    await again.proactive.load();
    expect(light()).toBeUndefined();
    proposals = [...proposals, idea(2, { created_at_ms: 200 })];
    await again.proactive.load();
    expect(light()).toBe("message");
  });

  test("unseen results light the entry and Tasks independently across restarts and out of order", async () => {
    let active = [task(7, "review", { report_turn_id: 71 })], waiting = 0;
    answers["proactive.overview"] = () => overview({ active, counts: { proposals: 0, active: active.length, waiting } });
    const dot = () => $('.rz-tab[data-view="tasks"]').dataset.dot;
    const first = mount({ raphael: false });
    await first.proactive.load();
    expect(light()).toBe("done");
    const restart = mount({ raphael: false });
    await restart.proactive.load();
    expect(light()).toBe("done");
    restart.proactive.go("ideas");
    restart.state.raphael = true; restart.proactive.draw();
    expect([light(), dot()]).toEqual([undefined, "new"]);
    const { proactive, state } = mount({ raphael: false });
    await proactive.load();
    expect(light()).toBeUndefined();
    proactive.go("ideas");
    state.raphael = true; proactive.draw();
    expect(dot()).toBe("new");
    waiting = 1; await proactive.load();
    expect(dot()).toBe("wait");
    waiting = 0; await proactive.load();
    proactive.go("tasks");
    expect(dot()).toBeUndefined();
    state.conversation = 70;
    active = [...active, task(8, "review", { report_turn_id: 65 })];
    await proactive.load();
    expect(dot()).toBe("new");
    state.conversation = MAIN;
    proactive.go("ideas");
    expect(dot()).toBe("new");
    proactive.go("feed");
    expect(dot()).toBeUndefined();
    state.raphael = false;
    active = [task(7, "review", { report_turn_id: 73 }), active[1]!];
    await proactive.load();
    expect(light()).toBe("done");
  });

  test("an idea that comes while the window is hidden keeps its dot until the owner is back to see it", async () => {
    answers["proactive.overview"] = () => overview({ proposals: [idea(1, { created_at_ms: 100 })], counts: { proposals: 1, active: 0, waiting: 0 } });
    const { proactive, state } = mount();
    state.shown = false;
    await proactive.load();
    expect(light()).toBe("message");
    state.shown = true; proactive.draw();
    state.raphael = false; proactive.draw();
    expect(light()).toBeUndefined();
  });
});

describe("Raphael's conversation", () => {
  test("holds three tabs beneath the header's own pill: a tab shows its pane over the conversation, and the feed is the conversation itself", async () => {
    answers["proactive.overview"] = () => overview({ proposals: [idea(1)], counts: { proposals: 1, active: 0, waiting: 0 } });
    const { proactive, press } = mount();
    await proactive.load();
    const tabs = $(".rz-tabs");
    expect(tabs.hidden).toBe(false);
    expect([tabs.parentElement, $("#trigger").parentElement, $("#head").firstElementChild]).toEqual([$("#head"), $("#head"), $("#trigger")]);
    expect(tabs.getAttribute("role")).toBe("tablist");
    expect($("#head").dataset.rzMode).toBe("nav");
    expect([...tabs.querySelectorAll(".rz-tab")].map(tab => tab.getAttribute("data-view"))).toEqual(["feed", "ideas", "tasks"]);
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

  test("Start in the preview leaves Ideas and its scroll position in place and the task opens from Tasks", async () => {
    const made = task(7, "running", { proposal_id: 1 });
    let started = false;
    const steps = [{ goal: "整理訪談", note: "先看逐字稿", kind: "work" as const, member_id: 3, member_name: "小晴" },
      { goal: "追蹤定價", note: "", kind: "create_member" as const, member_id: null, member_name: "市場觀察員" }];
    answers["proactive.overview"] = () => started ? overview({ active: [made], counts: { proposals: 0, active: 1, waiting: 0 } })
      : overview({ proposals: [idea(1, { steps, reason: "**原因** 1" })], counts: { proposals: 1, active: 0, waiting: 0 } });
    answers["proactive.proposal_start"] = () => { started = true; return { task: made }; };
    const { proactive, host, press } = mount();
    await proactive.load();
    press('[data-rz="view"][data-view="ideas"]');
    press('[data-rz="idea"][data-idea="1"]');
    await flush();
    const preview = $(".mb-dialog.rz-preview");
    expect(preview.querySelector("h2")?.textContent).toBe("提議 1");
    expect(preview.querySelector(".rz-preview-why")?.textContent).toBe("原因 1");
    expect(preview.querySelector(".rz-preview-h")?.textContent).toBe(t("proactive.included"));
    expect([...preview.querySelectorAll(".rz-preview-goal b")].map(item => item.textContent)).toEqual(["整理訪談", "追蹤定價"]);
    expect([...preview.querySelectorAll(".rz-step-who")].map(item => item.textContent)).toEqual(["小晴", "市場觀察員"]);
    expect(preview.querySelector('.rz-step-who [data-face="3"]')?.getAttribute("data-size")).toBe("20");
    expect(preview.querySelector(".rz-preview-new")?.textContent).toBe(t("proactive.willCreate", { p0: "市場觀察員" }));
    expect(preview.querySelector('[data-dlg="start"]')?.textContent).toBe(t("proactive.start"));
    expect(api.core.mock.calls.map(call => call[0]).filter(method => method !== "proactive.overview")).toEqual([]);
    expect(host.openConversation).not.toHaveBeenCalled();
    host.scroller.scrollTop = 73;
    preview.querySelector<HTMLElement>('[data-dlg="start"]')!.click();
    await flush();
    expect(sent("proactive.proposal_start")).toEqual([{ id: 1 }]);
    expect(document.querySelector(".rz-preview")).toBeNull();
    expect([host.openConversation.mock.calls.length, proactive.view(), $("#head").dataset.rzMode, $(".rz-tabs").hidden]).toEqual([0, "ideas", "nav", false]);
    expect(host.scroller.scrollTop).toBe(73);
    expect(host.refresh).toHaveBeenCalled();
    expect(proactive.taskOf(70)?.id).toBe(7);
    press('[data-rz="view"][data-view="ideas"]');
    expect([...$('.rz-pane[data-view="ideas"]').querySelectorAll(".rz-row")]).toEqual([]);
    press('[data-rz="view"][data-view="tasks"]');
    expect($('.rz-pane[data-view="tasks"] [data-rz="task"][data-task="7"] .rz-row-by').textContent).toBe("1/3");
    press('[data-rz="task"][data-task="7"]');
    expect(host.openConversation).toHaveBeenLastCalledWith(70);
    expect([$("#head").dataset.rzMode, $(".rz-tabs").hidden, $(".rz-task-pill").hidden, $('[data-rz="back"]').hidden]).toEqual(["task", true, false, false]);
    expect($(".rz-task-pill").textContent).toContain("任務 7");
    expect($("#head").firstElementChild).toBe($("#trigger"));
    press('[data-rz="back"]');
    expect(host.openConversation).toHaveBeenLastCalledWith(MAIN);
    expect([proactive.view(), $(".rz-tabs").hidden, $(".rz-task-pill").hidden]).toEqual(["tasks", false, true]);
  });

  test.each(["the card's own Start", "the Start of its preview"])("%s starts a proposal where the owner is: in a slime's conversation its card is the task's from then on, and the owner stays", async from => {
    let release!: (value: object) => void, started = false;
    answers["proactive.overview"] = () => started ? overview({ active: [task(7, "running", { proposal_id: 1 })], counts: { proposals: 0, active: 1, waiting: 0 } })
      : overview({ proposals: [idea(1)], counts: { proposals: 1, active: 0, waiting: 0 } });
    answers["proactive.proposal_start"] = () => new Promise<object>(resolve => { release = value => { started = true; resolve(value); }; });
    const { proactive, host, press } = mount({ raphael: false, conversation: 99 });
    await proactive.load();
    const card = (): string => feedCardHTML({ type: "proposal_card", proposal_id: 1, title: "提議 1" }, proactive.taskById, proactive.proposalOf);
    $("#column").innerHTML = card();
    expect($('[data-rz="start-idea"]').textContent).toBe(t("proactive.start"));
    if (from === "the card's own Start") { press('[data-rz="start-idea"]'); press('[data-rz="start-idea"]'); }
    else { press('[data-rz="open-ideas"]'); $('.rz-preview [data-dlg="start"]').click(); }
    release({ task: task(7, "running", { proposal_id: 1 }) });
    await flush();
    expect(sent("proactive.proposal_start")).toEqual([{ id: 1 }]);
    expect([host.openConversation.mock.calls, document.querySelector(".rz-preview")]).toEqual([[], null]);
    $("#column").innerHTML = card();
    press('[data-rz="open-task"][data-task="7"]');
    expect(host.openConversation.mock.calls).toEqual([[70]]);
  });

  test("Start on a feed card keeps the current reading position", async () => {
    answers["proactive.overview"] = () => overview({ proposals: [idea(1)], counts: { proposals: 1, active: 0, waiting: 0 } });
    answers["proactive.proposal_start"] = () => ({ task: task(7, "running", { proposal_id: 1 }) });
    const { proactive, host, press } = mount();
    await proactive.load();
    const latest = vi.fn();
    host.scroller.addEventListener("conversation-latest", latest);
    host.scroller.scrollTop = 42;
    $("#column").innerHTML = feedCardHTML({ type: "proposal_card", proposal_id: 1, title: "提議 1" }, undefined, proactive.proposalOf);
    press('[data-rz="start-idea"]');
    await flush();
    expect([proactive.view(), latest.mock.calls.length, host.openConversation.mock.calls.length]).toEqual(["feed", 0, 0]);
    expect(host.scroller.scrollTop).toBe(42);
  });

  test("a proposal's card in the chat names the slime its Start creates, as its preview does", async () => {
    const steps = [{ goal: "建立小記", note: "", kind: "create_member" as const, member_id: null, member_name: "小記" }, { goal: "寫範本", note: "", kind: "work" as const, member_id: null, member_name: "小記" }];
    answers["proactive.overview"] = () => overview({ proposals: [idea(1), idea(2, { steps })], counts: { proposals: 2, active: 0, waiting: 0 } });
    const { proactive } = mount();
    await proactive.load();
    expect([1, 2].map(id => proactive.proposalOf(id).makes)).toEqual(["", t("proactive.willCreate", { p0: "小記" })]);
  });

  test("a routine proposal's preview says when it runs and for whom: closing adds nothing, and Add starts it without leaving the list", async () => {
    const routine = { member_id: 4, member_name: "小森", title: "每週五進度回顧", prompt: "整理本週進度", schedule: { kind: "weekly" as const, days: [5], time: "17:00" } };
    answers["proactive.overview"] = () => overview({ proposals: [idea(2, { kind: "routine", steps: undefined, routine })], counts: { proposals: 1, active: 0, waiting: 0 } });
    answers["proactive.proposal_start"] = () => ({ routine: { id: 9 } });
    const { proactive, host, press } = mount();
    await proactive.load();
    press('[data-rz="view"][data-view="ideas"]');
    press('[data-rz="idea"][data-idea="2"]');
    expect($(".rz-preview .rz-preview-routine .routine-sentence")).not.toBeNull();
    expect($(".rz-preview .rz-preview-routine .rz-step-who").textContent).toBe("小森");
    expect($('.rz-preview-routine .rz-step-who [data-face="4"]').dataset.size).toBe("20");
    expect($('.rz-preview [data-dlg="start"]').textContent).toBe(t("members.offerYes"));
    $('.rz-preview [data-dlg="close"]').click();
    await flush();
    expect(document.querySelector(".rz-preview")).toBeNull();
    expect(sent("proactive.proposal_start")).toEqual([]);
    press('[data-rz="idea"][data-idea="2"]');
    $('.rz-preview [data-dlg="start"]').click();
    await flush();
    expect(sent("proactive.proposal_start")).toEqual([{ id: 2 }]);
    expect(host.openConversation).not.toHaveBeenCalled();
    expect(proactive.view()).toBe("ideas");
    expect(document.querySelector(".rz-preview")).toBeNull();
  });

  test("More and a right-click on an idea offer only like, skip and not interested", async () => {
    answers["proactive.overview"] = () => overview({ proposals: [idea(1), idea(2)], counts: { proposals: 2, active: 0, waiting: 0 } });
    answers["proactive.proposal_like"] = params => ({ proposal: idea(1, { liked: !!params.liked }) });
    const { proactive, press } = mount();
    await proactive.load();
    proactive.go("ideas");
    expect(overflowAt($('[data-rz="idea"][data-idea="2"] .rz-row-main'))?.button.dataset.idea).toBe("2");
    press('[data-rz="idea-more"][data-idea="1"]'); await flush();
    expect(document.querySelector(".rz-preview")).toBeNull();
    expect([...document.querySelectorAll(".menu .menu-action")].map(item => item.textContent))
      .toEqual([t("proactive.like"), t("proactive.skip"), t("proactive.dismiss")]);
    $('.menu .menu-action[data-action="0"]').click(); await flush();
    expect(sent("proactive.proposal_like")).toEqual([{ id: 1, liked: true }]);
    expect(sent("proactive.proposal_start")).toEqual([]);
  });

  test("three ideas start once each without waiting or leaving Ideas and their cards open their own tasks", async () => {
    vi.useFakeTimers();
    const ids = [1, 2, 3], active: ProactiveTask[] = [];
    const release = new Map<number, () => void>();
    answers["proactive.overview"] = () => {
      const proposals = ids.filter(id => !active.some(item => item.proposal_id === id)).map(id => idea(id));
      return overview({ proposals, active: [...active], counts: { proposals: proposals.length, active: active.length, waiting: 0 } });
    };
    answers["proactive.proposal_start"] = ({ id }) => new Promise(resolve => {
      const made = task(Number(id) + 5, "running", { proposal_id: Number(id) });
      release.set(Number(id), () => { active.push(made); resolve({ task: made }); });
    });
    const { proactive, host, press } = mount();
    await proactive.load();
    proactive.go("ideas");
    const rows = () => [...document.querySelectorAll<HTMLElement>('[data-rz="idea"]')];
    host.scroller.scrollTop = 95;
    for (const id of ids) {
      const button = `[data-k="idea-start:${id}"]`;
      press(button); press(button);
      expect(rows()[id - 1]!.classList.contains("is-away")).toBe(true);
    }
    expect(sent("proactive.proposal_start")).toEqual(ids.map(id => ({ id })));
    expect(document.querySelector(".rz-preview")).toBeNull();
    release.get(2)!();
    await proactive.load();
    expect(rows().map(row => row.dataset.idea)).toEqual(["1", "2", "3"]);
    await vi.advanceTimersByTimeAsync(800);
    expect(rows().map(row => row.dataset.idea)).toEqual(["1", "3"]);
    expect($('.rz-tab[data-view="tasks"] small').textContent).toBe("1");
    release.get(3)!(); release.get(1)!(); await flush();
    expect(host.scroller.scrollTop).toBe(95);
    expect([proactive.view(), rows().length, host.openConversation.mock.calls]).toEqual(["ideas", 0, []]);
    expect($('.rz-tab[data-view="tasks"] small').textContent).toBe("3");
    for (const id of ids) {
      const card = feedCardHTML({ type: "proposal_card", proposal_id: id, title: idea(id).title }, proactive.taskById, proactive.proposalOf);
      expect(card).toContain(`data-rz="open-task" data-task="${id + 5}"`);
    }
  });

  test("a failed Start restores the row in place, says why and allows a retry without motion", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const notice = vi.spyOn(toaster, "info").mockImplementation(() => {});
    let open = [idea(1), idea(2), idea(3)];
    answers["proactive.overview"] = () => overview({ proposals: open });
    answers["proactive.proposal_start"] = () => { throw new Error("offline"); };
    const { proactive, host, press } = mount();
    await proactive.load();
    proactive.go("ideas");
    const rows = () => [...document.querySelectorAll<HTMLElement>('[data-rz="idea"]:not(.is-away)')].map(row => row.dataset.idea);
    press('[data-k="idea-start:2"]');
    expect(rows()).toEqual(["1", "3"]);
    host.redraw.mockClear();
    await flush();
    expect(rows()).toEqual(["1", "2", "3"]);
    expect(host.redraw).toHaveBeenCalled();
    expect(proactive.proposalOf(2).start).toBe(t("proactive.start"));
    expect(notice).toHaveBeenCalledTimes(1);
    answers["proactive.proposal_start"] = () => { open = [idea(1), idea(3)]; return { task: task(7, "running", { proposal_id: 2 }) }; };
    press('[data-k="idea-start:2"]'); await flush();
    expect(rows()).toEqual(["1", "3"]);
    expect(document.querySelector(".is-away")).toBeNull();
    expect(sent("proactive.proposal_start")).toEqual([{ id: 2 }, { id: 2 }]);
    expect(proactive.view()).toBe("ideas");
  });

  test("Enter opens an idea only on the row and leaves both buttons to the keyboard", async () => {
    answers["proactive.overview"] = () => overview({ proposals: [idea(1)] });
    const { proactive } = mount();
    await proactive.load();
    proactive.go("ideas");
    const row = $('[data-rz="idea"]');
    const enter = (target: HTMLElement) => target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    for (const key of ["idea-start:1", "idea-more:1"]) {
      const button = $<HTMLButtonElement>(`button[data-k="${key}"]`);
      expect(button.tabIndex).toBe(0);
      expect(enter(button)).toBe(true);
      expect(document.querySelector(".rz-preview")).toBeNull();
    }
    expect(enter(row)).toBe(false);
    expect(document.querySelector(".rz-preview")).not.toBeNull();
    $('.rz-preview [data-dlg="close"]').click();
    expect(sent("proactive.proposal_start")).toEqual([]);
  });

  test("a member working in several tasks opens one that is running", async () => {
    answers["proactive.overview"] = () => overview({ active: [task(1, "needs", { out: 3 }), task(2, "running", { out: 3 }), task(3, "running", { out: 3 })] });
    const { proactive } = mount();
    await proactive.load();
    expect(proactive.outIn(3)?.conversation_id).toBe(20);
  });

  test("the preview's ⋯ menu rates the kind of proposal, and Start is asked once however often it is pressed", async () => {
    let release!: (value: object) => void;
    answers["proactive.overview"] = () => overview({ proposals: [idea(1)], counts: { proposals: 1, active: 0, waiting: 0 } });
    answers["proactive.proposal_like"] = params => ({ proposal: idea(1, { liked: !!params.liked }) });
    answers["proactive.proposal_start"] = () => new Promise<object>(resolve => { release = resolve; });
    const { proactive, press } = mount();
    await proactive.load();
    press('[data-rz="view"][data-view="ideas"]');
    press('[data-rz="idea"][data-idea="1"]');
    expect(document.querySelector(".rz-preview-new")).toBeNull();
    expect([...document.querySelectorAll<HTMLElement>(".rz-preview .mb-dlg-head .btn")].map(item => item.dataset.dlg)).toEqual(["close"]);
    expect([...document.querySelectorAll(".rz-preview .mb-dlg-act .btn")].map(item => item.getAttribute("aria-label") ?? item.textContent)).toEqual([t("chat.more"), t("proactive.start")]);
    $('.rz-preview [data-dlg="more"]').click(); await flush();
    expect([...document.querySelectorAll(".menu .menu-action")].map(item => item.textContent)).toEqual([t("proactive.like"), t("proactive.skip"), t("proactive.dismiss")]);
    $('.menu .menu-action[data-action="0"]').click(); await flush();
    expect(document.querySelector(".menu")).toBeNull();
    await menu("like");
    expect(sent("proactive.proposal_like")).toEqual([{ id: 1, liked: true }, { id: 1, liked: false }]);
    expect(document.querySelector(".rz-preview")).not.toBeNull();
    const start = $<HTMLButtonElement>('.rz-preview [data-dlg="start"]');
    start.click();
    await flush();
    expect(start.disabled).toBe(true);
    start.click();
    release({ task: task(7, "running", { proposal_id: 1 }) });
    await flush();
    expect(sent("proactive.proposal_start")).toEqual([{ id: 1 }]);
  });

  test.each([["skip", "proactive.proposal_skip"], ["dismiss", "proactive.proposal_dismiss"]] as const)(
    "%s in the preview's ⋯ menu puts the proposal away at once: it slides out and then is gone from the list and the feed", async (act, method) => {
      vi.useFakeTimers();
      let open = [idea(1), idea(2)];
      answers["proactive.overview"] = () => overview({ proposals: open, counts: { proposals: open.length, active: 0, waiting: 0 } });
      answers[method] = () => { open = [idea(2)]; return { [act === "skip" ? "skipped" : "dismissed"]: true }; };
      const { proactive, host, press } = mount();
      const turn = { id: 9, messages: [{ kind: "event", text: JSON.stringify({ type: "proposal_card", proposal_id: 1, title: "提議 1" }) }] } as unknown as AgentTurn;
      const rows = (): string[] => [...document.querySelectorAll<HTMLElement>('[data-rz="idea"]')].map(row => `${row.dataset.idea}${row.classList.contains("is-away") ? " away" : ""}`);
      await proactive.load();
      press('[data-rz="view"][data-view="ideas"]');
      press('[data-rz="idea"][data-idea="1"]');
      const before = proactive.stamp(turn);
      await menu(act);
      expect([sent(method), document.querySelector(".mb-scrim"), document.querySelector(".mb-ask")]).toEqual([[{ id: 1 }], null, null]);
      await proactive.load();
      expect([rows(), proactive.proposalOf(1).away, proactive.stamp(turn) !== before]).toEqual([["1 away", "2"], "leaving", true]);
      expect(host.redraw).toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000); await flush();
      expect([rows(), proactive.proposalOf(1).away]).toEqual([["2"], "gone"]);
      expect(host.reread).toHaveBeenCalledTimes(1);
    });

  test("a proposal that was started meanwhile is not put away: its card stays and opens the task", async () => {
    let started = false;
    answers["proactive.overview"] = () => started ? overview({ active: [task(7, "running", { proposal_id: 1 })], counts: { proposals: 0, active: 1, waiting: 0 } })
      : overview({ proposals: [idea(1)], counts: { proposals: 1, active: 0, waiting: 0 } });
    answers["proactive.proposal_skip"] = () => { started = true; return { skipped: false }; };
    const { proactive, host, press } = mount();
    await proactive.load();
    press('[data-rz="view"][data-view="ideas"]');
    press('[data-rz="idea"][data-idea="1"]');
    await menu("skip");
    expect([proactive.proposalOf(1).away, host.reread.mock.calls.length, document.querySelector(".mb-scrim")]).toEqual([undefined, 0, null]);
    $("#column").innerHTML = feedCardHTML({ type: "proposal_card", proposal_id: 1, title: "提議 1" }, undefined, proactive.proposalOf);
    press('[data-rz="open-task"]');
    expect(host.openConversation).toHaveBeenLastCalledWith(70);
  });

  test("a checklist gives the full goal as a tip only when its line is cut", () => {
    const goal = 'Compare "A" & <B> with the sample lists';
    const host = document.createElement("div");
    host.innerHTML = stepsHTML(task(7, "running", { steps: [{ id: 1, position: 1, goal, note: "", kind: "work", state: "running",
      result: "", member_id: 3, member_name: "Sample", attempts: 1 }] }), LOOK);
    dropEchoTitles(host);
    const line = host.querySelector<HTMLElement>(".rz-step b")!;
    let width = 80;
    Object.defineProperties(line, { clientWidth: { get: () => width }, scrollWidth: { value: 200 } });
    line.dispatchEvent(new Event("pointerover", { bubbles: true }));
    expect([line.textContent, line.title]).toEqual([goal, goal]);
    line.dispatchEvent(new Event("pointerleave"));
    width = 200;
    line.dispatchEvent(new Event("pointerover", { bubbles: true }));
    expect(line.hasAttribute("title")).toBe(false);
  });

  test("a task's checklist opens from its pill at any time, centred beneath it, keeps up with the work while it is open, and at the end the one in the conversation folds into the pill, every step ticked", async () => {
    const steps = (state: "done" | "running") => [{ id: 1, position: 1, goal: "Step 1", note: "", kind: "work", state: "done", result: "", member_id: 3, member_name: "小晴", attempts: 1 },
      { id: 2, position: 2, goal: "Step 2", note: "", kind: "work", state, result: "", member_id: 3, member_name: "小晴", attempts: 1 }] as ProactiveTask["steps"];
    answers["proactive.overview"] = () => overview({ active: [task(7, "running", { conversation_id: 70 })], counts: { proposals: 0, active: 1, waiting: 0 } });
    const { proactive, press } = mount({ conversation: 70 });
    await proactive.load();
    proactive.keepPlan(70, task(7, "running", { conversation_id: 70, steps: steps("running") }));
    proactive.draw();
    $("#column").insertAdjacentHTML("beforeend", '<ul class="thread"><li class="tn tn-plan"><section data-rz-steps="7" class="rz-steps"></section></li></ul>');
    const pill = $<HTMLButtonElement>(".rz-task-pill");
    expect([pill.hidden, pill.dataset.rz, pill.getAttribute("aria-expanded")]).toEqual([false, "plan", "false"]);
    pill.getBoundingClientRect = () => ({ left: 500, right: 700, width: 200, top: 12, bottom: 48, height: 36 }) as DOMRect;
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(560);
    press(".rz-task-pill");
    const pop = $(".rz-plan-pop"), shown = (): (string | undefined)[] => [...pop.querySelectorAll<HTMLElement>(".message-task")].map(row => row.dataset.state);
    expect([pill.getAttribute("aria-expanded"), pop.getAttribute("role"), pop.style.left]).toEqual(["true", "dialog", "320px"]);
    expect(shown()).toEqual(["done", "running"]);
    expect($(".rz-plan-pop .rz-step b").title).toBe("Step 1");
    expect([pill.classList.contains("is-took"), document.querySelector(".rz-plan-ghost")]).toEqual([false, null]);
    proactive.keepPlan(70, task(7, "review", { conversation_id: 70, steps: steps("done") }));
    expect([$(".rz-plan-pop") === pop, shown()]).toEqual([true, ["done", "done"]]);
    expect([...document.querySelectorAll("body > .rz-plan-ghost.rz-steps[aria-hidden]")].map(list => [...list.querySelectorAll("input")].map(box => box.checked))).toEqual([[true, true]]);
    expect(pill.classList.contains("is-took")).toBe(true);
    pill.dispatchEvent(new Event("animationend"));
    expect(pill.classList.contains("is-took")).toBe(false);
    press('[data-rz="back"]');
    expect(document.querySelector(".rz-plan-pop")).toBeNull();
  });

  test("one step opens from the header without a fold at the end", async () => {
    const { proactive, press } = mount({ conversation: 70 });
    const one = task(7, "running", { total: 1, done: 0, steps: [{ id: 1, position: 1, goal: "Sample", note: "",
      kind: "work", state: "running", result: "", member_id: 3, member_name: "Sample", attempts: 1 }] });
    proactive.keepPlan(70, one);
    proactive.draw();
    press(".rz-task-pill");
    expect($(".rz-plan-pop .rz-step b").textContent).toBe("Sample");
    proactive.keepPlan(70, { ...one, state: "review", done: 1 });
    expect(document.querySelector(".rz-task-pill.is-took, .rz-plan-ghost")).toBeNull();
    press(".rz-task-pill");
  });

  test("a task the overview no longer lists is known from its own conversation", async () => {
    const { proactive } = mount({ conversation: 70 });
    await proactive.load();
    proactive.keepPlan(70, task(7, "review"));
    proactive.draw();
    expect([proactive.taskOf(70)?.id, proactive.taskById(7)?.state, $("#head").dataset.rzMode]).toEqual([7, "review", "task"]);
  });

  test("a proposal that could not be put away stays, and says why", async () => {
    answers["proactive.overview"] = () => overview({ proposals: [idea(1)], counts: { proposals: 1, active: 0, waiting: 0 } });
    answers["proactive.proposal_skip"] = () => { throw new Error("offline"); };
    const { proactive, press } = mount();
    await proactive.load();
    press('[data-rz="view"][data-view="ideas"]');
    press('[data-rz="idea"][data-idea="1"]');
    await menu("skip");
    expect([document.querySelectorAll('[data-rz="idea"]:not(.is-away)').length, proactive.proposalOf(1).away]).toEqual([1, undefined]);
    expect(document.querySelector(".rz-preview")).not.toBeNull();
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

  test("a card in the feed opens its task, even one the overview has not read yet, and a proposal's card opens its preview, its task once started, or else the proposals", async () => {
    answers["proactive.overview"] = () => overview({ proposals: [idea(2)], active: [task(8, "running", { proposal_id: 3 })], counts: { proposals: 1, active: 1, waiting: 0 } });
    const { proactive, host, press } = mount();
    await proactive.load();
    $("#column").insertAdjacentHTML("beforeend",
      feedCardHTML({ type: "task_card", task_id: 9, conversation_id: 90, title: "新任務", state: "running" }) +
      [2, 3, 4].map(id => feedCardHTML({ type: "proposal_card", proposal_id: id, title: `提議 ${id}` }, undefined, proactive.proposalOf)).join(""));
    press('[data-rz="open-task"][data-task="9"]');
    expect(host.openConversation).toHaveBeenLastCalledWith(90);
    press('[data-rz="open-ideas"][data-proposal="2"]');
    expect($(".rz-preview h2").textContent).toBe("提議 2");
    $('.rz-preview [data-dlg="close"]').click();
    press('[data-rz="open-task"][data-task="8"]');
    expect(host.openConversation).toHaveBeenLastCalledWith(80);
    press('[data-rz="back"]');
    expect(proactive.view()).toBe("feed");
    press('[data-rz="open-ideas"][data-proposal="4"]');
    expect(proactive.view()).toBe("ideas");
    expect(api.core.mock.calls.map(call => call[0]).filter(method => method !== "proactive.overview")).toEqual([]);
  });
});

describe("a task's conversation", () => {
  test("a task row is finished by the Done in it once there is a result, deleted by its Delete, which asks first, and the header has no buttons", async () => {
    let state: ProactiveTaskState = "review", gone = false;
    answers["proactive.overview"] = () => overview({ active: [...(state === "done" ? [] : [task(7, state)]), ...(gone ? [] : [task(8, "running")])],
      ended: state === "done" ? [task(7, state)] : [] });
    answers["proactive.task_finish"] = () => { state = "done"; return {}; };
    answers["proactive.task_delete"] = () => { gone = true; return { deleted: true }; };
    const { proactive, host, press } = mount();
    await proactive.load();
    press('[data-rz="view"][data-view="tasks"]');
    press('[data-rz="task-delete"][data-task="8"]'); await flush();
    expect(document.querySelector(".mb-delete")!.textContent).toContain(t("members.deleteConfirm", { p0: "任務 8" }));
    document.querySelector<HTMLElement>('.mb-delete [data-dlg="cancel"]')!.click(); await flush();
    expect(sent("proactive.task_delete")).toEqual([]);
    press('[data-rz="task-delete"][data-task="8"]'); await flush();
    document.querySelector<HTMLElement>('.mb-delete [data-dlg="delete"]')!.click(); await flush();
    expect(sent("proactive.task_delete")).toEqual([{ task_id: 8 }]);
    expect([document.querySelector('[data-rz="task"][data-task="8"]'), proactive.taskById(8)?.state]).toEqual([null, undefined]);
    expect(host.reread).toHaveBeenCalledTimes(1);
    press('[data-rz="task-finish"][data-task="7"]'); press('[data-rz="task-finish"][data-task="7"]'); await flush();
    expect([sent("proactive.task_finish"), proactive.taskById(7)?.state, host.openConversation.mock.calls]).toEqual([[{ task_id: 7 }], "done", []]);
    const shown = mount({ conversation: 70 });
    state = "review";
    await shown.proactive.load();
    expect([$("#head").dataset.rzMode, $("#right").querySelector(".rz-acts, .btn")]).toEqual(["task", null]);
  });

  test("its back button is the app's own, so the owner's back gesture knows it", async () => {
    answers["proactive.overview"] = () => overview({ active: [task(7, "running")] });
    const { proactive } = mount({ conversation: 70 });
    await proactive.load();
    expect($("#left").firstElementChild?.matches(".back-button.rz-back[data-nav-back]")).toBe(true);
  });

  test("a feed card updates its state, count and summary in place", async () => {
    let current = task(7, "running");
    answers["proactive.overview"] = () => overview({ active: [current] });
    const { proactive } = mount();
    await proactive.load();
    const turn = { id: 1, source: "proactive", messages: [{ kind: "event", text: JSON.stringify({ type: "task_card", task_id: 7, conversation_id: 70, title: "Sample" }) }] } as unknown as AgentTurn;
    expect(proactive.stamp(turn)).toContain("1/3");
    current = { ...current, done: 2 }; await proactive.load();
    expect(proactive.stamp(turn)).toContain("2/3");
    current = { ...current, state: "review", status: "Checked." }; await proactive.load();
    expect(proactive.stamp(turn)).toContain("Checked.");
  });

  test("a visible task tick pops only on arrival and respects reduced motion", async () => {
    let current = task(7, "review");
    answers["proactive.overview"] = () => overview({ active: [current] });
    const { proactive, host } = mount();
    const render = () => { host.column.innerHTML = feedCardHTML({ type: "task_card", task_id: 7, conversation_id: 70, title: "Sample" }, () => current); };
    host.redraw.mockImplementation(render);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 60));
    const popped = () => !!host.column.querySelector(".rz-link .is-pop");
    await proactive.load();
    expect(popped()).toBe(false);
    for (const reduced of [false, true]) {
      vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
      current = task(7, "running"); await proactive.load();
      current = task(7, "review"); await proactive.load();
      expect(popped()).toBe(!reduced);
      host.column.querySelector(".rz-tick")!.dispatchEvent(new Event("animationend"));
      expect(popped()).toBe(false);
      await proactive.load();
      expect(popped()).toBe(false);
    }
  });

  test("the cards of a waiting step answer with their task and step: hand on, create and decline", async () => {
    const { proactive, press } = mount({ conversation: 50 });
    await proactive.load();
    $("#column").insertAdjacentHTML("beforeend",
      waitingHTML(task(5, "needs", { waiting: { kind: "stuck", step_id: 12, step_kind: "work", text: "卡住了", candidates: [{ id: 6, name: "小葵", tried: false }] } }), LOOK) +
      waitingHTML(task(5, "needs", { waiting: { kind: "create_member", step_id: 13, text: "要建立嗎", fields: { name: "市場觀察員", role: "追蹤競品" } } }), LOOK) +
      waitingHTML(task(5, "needs", { waiting: { kind: "elsewhere", step_id: 14, member_id: 4, member_name: "小森" } }), LOOK));
    for (const control of ["assign", "approve", "decline"]) { press(`[data-rz="${control}"]`); await flush(); }
    expect(sent("proactive.step_assign")).toEqual([{ task_id: 5, step_id: 12, member_id: 6 }]);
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

  test("an approval that could not be remembered says it applied once", async () => {
    const notice = vi.spyOn(toaster, "info").mockImplementation(() => {});
    answers["background.answer"] = () => ({ status: "approved_not_saved" });
    const question = { id: "q1", task_id: 930, member_id: 4, prefix: "", text: "Save a note", tier: null, created_at_ms: 0, expires_at_ms: 0,
      permission: { id: "q1", source: "background", kind: "tool", service: "Notes", tool: "write", summary: "Save a note", reason: null, digest: "sample", always: true, state: "pending", expires_at_ms: 0 } as const };
    const { proactive, press } = mount({ conversation: 50 });
    await proactive.load();
    $("#column").insertAdjacentHTML("beforeend", waitingHTML(task(5, "needs", { waiting: { kind: "question", step_id: 12, member_id: 4, member_name: "Alex", question } }), LOOK));
    press('[data-act="perm-always"]');
    await flush();
    expect(sent("background.answer")).toEqual([{ task_id: 930, question_id: "q1", approved: true, digest: "sample", always: true, never: false }]);
    expect(notice).toHaveBeenCalledExactlyOnceWith(t("perm.notSaved"));
    notice.mockRestore();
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

  test("a task the owner marks done cheers once, for a moment, from the tick in the place of its Done", async () => {
    vi.useFakeTimers();
    let state: ProactiveTaskState = "review";
    answers["proactive.overview"] = () => state === "done" ? overview({ ended: [task(7, "done", { done: 3 })] })
      : overview({ active: [task(7, state)], counts: { proposals: 0, active: 1, waiting: 0 } });
    const { proactive, press } = mount();
    await proactive.load();
    press('[data-rz="view"][data-view="tasks"]');
    const cheers = (): [number, boolean | undefined] =>
      [document.querySelectorAll("body > .rz-burst").length, document.querySelector('.rz-row[data-task="7"]')?.classList.contains("is-leaving")];
    expect(cheers()).toEqual([0, false]);
    state = "done";
    proactive.follow({ type: "ProactiveChanged", task_id: 7, conversation_id: 70 });
    await flush();
    expect(cheers()).toEqual([1, true]);
    await proactive.load();
    expect(cheers()).toEqual([1, true]);
    vi.advanceTimersByTime(2000);
    expect(cheers()).toEqual([0, undefined]);
  });

  test("with reduced motion, away from the list, or for a task already finished when first read, nothing cheers", async () => {
    let state: ProactiveTaskState = "done";
    answers["proactive.overview"] = () => state === "done" ? overview({ ended: [task(7, "done"), task(8, "done")] })
      : overview({ active: [task(7, state)], ended: [task(8, "done")], counts: { proposals: 0, active: 1, waiting: 0 } });
    const again = async (proactive: ReturnType<typeof mount>["proactive"]): Promise<void> => {
      for (const next of ["running", "done"] as const) { state = next; await proactive.load(); }
    };
    const { proactive, press } = mount();
    await proactive.load();
    press('[data-rz="view"][data-view="tasks"]');
    expect(document.querySelector(".rz-burst, .is-leaving")).toBeNull();
    press('[data-rz="view"][data-view="feed"]');
    await again(proactive);
    expect(document.querySelector(".rz-burst")).toBeNull();
    const still = mount();
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    await still.proactive.load();
    still.press('[data-rz="view"][data-view="tasks"]');
    await again(still.proactive);
    expect(document.querySelector(".rz-burst, .is-leaving")).toBeNull();
  });
});

test("a failed step keeps the chosen member through busy and later redraws", async () => {
  const { proactive, host } = mount({ conversation: 50 });
  const drawn = new WeakMap<Element, string>(), thread = document.createElement("ol");
  thread.className = "thread";
  host.column.append(thread);
  const { patchThread } = await import("./thread-diff");
  const people = [{ id: 1, name: "Sam", tried: false }, { id: 2, name: "Pat", tried: false }];
  let count = 0;
  host.redraw.mockImplementation(() => {
    const html = waitingHTML(task(5, "needs", { waiting: { kind: "stuck", step_id: 12, step_kind: "work", text: "Choose", candidates: people } }), { ...LOOK, answering: proactive.answering });
    patchThread(thread, [{ key: "plan", html: `<li>${++count}${html}</li>` }], drawn);
  });
  answers["proactive.step_assign"] = () => { throw new Error("offline"); };
  await proactive.load();
  $('[data-rz="assign"][data-member="2"]').click();
  await flush();
  people.reverse();
  host.redraw();
  expect(thread.querySelectorAll("[data-card-retry]")).toHaveLength(1);
  answers["proactive.step_assign"] = () => ({});
  $("[data-card-retry]").click();
  await flush();
  expect(sent("proactive.step_assign")).toEqual(Array(2).fill({ task_id: 5, step_id: 12, member_id: 2 }));
  expect(thread.querySelector("[data-card-retry]")).toBeNull();
});
