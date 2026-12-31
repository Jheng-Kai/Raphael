import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { setLocale, t } from "./i18n";
import { cardTurns, feedCardHTML, feedCardsHTML, feedEvent, stepsHTML, taskCountText, taskStandsText, waitingHTML, type PlanLook, type ProposalOf, type ProposalStands } from "./proactive-cards";
import type { AgentTurn, ProactiveStep, ProactiveTask, ProactiveTaskState } from "./types";

afterEach(() => setLocale("zh-TW"));

const LOOK: PlanLook = { face: (id, size) => `<i data-face="${id}" data-size="${size}"></i>` };
const step = (id: number, over: Partial<ProactiveStep> = {}): ProactiveStep => ({
  id, position: id, goal: `第 ${id} 步`, note: `做法 ${id}`, kind: "work", state: "todo", result: "", member_id: 3, member_name: "小晴", attempts: 0, ...over,
});
const task = (over: Partial<ProactiveTask> = {}): ProactiveTask => ({
  id: 5, title: "整理訪談重點", goal: "準備週三的檢查", state: "running", conversation_id: 40, proposal_id: null, plan_turn_id: 1, run_turn_id: 2,
  created_at_ms: 0, started_at_ms: 1, finished_at_ms: null, done: 1, total: 3, members: [{ id: 3, name: "小晴" }],
  steps: [step(11, { state: "done", result: "找到 12 則" }), step(12, { state: "running" }), step(13)], ...over,
});
const states = (html: string): string[] => [...html.matchAll(/<li class="message-task" data-state="(\w+)"/g)].map(match => match[1]!);

describe("a task's checklist", () => {
  test("ticks what is done and says what each step is doing", () => {
    const run = stepsHTML(task(), LOOK);
    expect(states(run)).toEqual(["done", "running", "todo"]);
    expect(run.match(/ checked/g)).toHaveLength(1);
    expect(run).toContain("<small>找到 12 則</small>");
    expect(run).toContain(`<small>${t("proactive.stepRunning")}</small>`);
    expect(run).toContain("<small>做法 13</small>");
    expect(run).toContain('<i data-face="3" data-size="20"></i><span>小晴</span>');
    expect(run).toContain('data-rz-steps="5" data-rz-state="running"');
    expect(stepsHTML(task({ steps: [] }), LOOK)).toBe("");
  });

  test("a step done is ticked, one at work or waiting has three dots, and one still to come a dashed ring of eight", () => {
    const css = readFileSync(join(__dirname, "proactive.css"), "utf8");
    const rule = (selector: string): string => css.slice(css.indexOf(`${selector} {`)).split("}")[0]!;
    expect(rule(".message-tasks.rz-steps .message-task > input:checked")).toContain("background: var(--text-3)");
    expect(rule('.rz-steps li:is([data-state="running"], [data-state="wait"]) > input::after')).toMatch(/width: 11\.1px;[^}]*radial-gradient[^}]*\/ 3\.7px 100% round;/);
    expect(rule('.rz-steps li[data-state="todo"] > input')).toMatch(/repeating-conic-gradient\([^}]*45deg\)/);
    expect(css).not.toMatch(/\.rz-steps[^{}]*\{[^{}]*animation/);
    expect(rule(".message-tasks.rz-steps .message-task")).toContain("box-shadow: none");
    expect(rule(".message-tasks.rz-steps .message-task")).toContain("padding-block: var(--sp-2)");
    expect(rule(".tn-plan .rz-steps-host > .rz-steps")).toContain("padding-block: var(--sp-2)");
    expect(rule(".rz-plan-pop .rz-steps")).toContain("padding: var(--sp-1) var(--sp-3)");
    expect(rule(".rz-step-who .av")).toContain("--av: 20px");
    expect(rule(".rz-step-who")).toContain("align-items: center");
    expect(rule(".rz-step b")).toContain("white-space: nowrap; overflow: hidden; text-overflow: ellipsis");
    expect(rule(".rz-step small")).toContain("-webkit-line-clamp: 2");
  });

  test("a step's result is one plain line, whatever its report was written in", () => {
    const html = stepsHTML(task({ steps: [step(11, { state: "done", result: "## 結果\n\n- **找到** 12 則\n- 見 [清單](https://example.com)" })] }), LOOK);
    expect(html).toMatch(/<small>結果 找到 12 則 見 清單<\/small>/);
  });

  test("a step for a slime not yet made wears a plus instead of a face, and its own face once it is made", () => {
    const html = stepsHTML(task({ steps: [step(11, { kind: "create_member", member_id: null, member_name: "市場觀察員" })] }), LOOK);
    expect(html).toContain('<span class="rz-new">');
    expect(html).toContain("<span>市場觀察員</span>");
    expect(html).not.toContain("data-face");
    const made = stepsHTML(task({ steps: [step(11, { kind: "create_member", state: "done", member_id: 4, member_name: "市場觀察員" })] }), LOOK);
    expect(made).toContain("data-face");
    expect(made).not.toContain("rz-new");
  });

  test("only a running task with several steps has a count", () => {
    expect(taskCountText({ state: "running", done: 0, total: 1 })).toBe("");
    expect(taskStandsText({ state: "running", done: 0, total: 1 })).toBe(t("proactive.busy"));
    expect(taskCountText({ state: "running", done: 1, total: 3 })).toBe("1/3");
    expect(taskCountText({ state: "needs", done: 1, total: 3 })).toBe(t("proactive.needs"));
    expect(taskCountText({ state: "done", done: 3, total: 3 })).toBe(t("proactive.done"));
    expect(taskCountText({ state: "review", done: 3, total: 3 })).toBe(t("proactive.review"));
    expect((["running", "needs", "review", "done"] as const).map(state => taskStandsText({ state, done: 1, total: 3 })))
      .toEqual([`${t("proactive.busy")} 1/3`, t("proactive.needs"), t("proactive.review"), t("proactive.done")]);
  });
});

describe("what a task waits for", () => {
  test("asking to make a slime shows the draft's fields in order, and its two buttons name the task and the step", () => {
    const waiting = { kind: "create_member" as const, step_id: 12, text: "要建立「市場觀察員」嗎", fields: { name: "市場觀察員", role: "追蹤競品", tools: ["web_search", "web_read"], limits: "只讀取" } };
    const html = waitingHTML(task({ state: "needs", waiting }), LOOK);
    expect(html).toContain('data-rz-waiting="create_member" data-rz-key="5:12"');
    expect([...html.matchAll(/<div class="card-field"><span>([^<]+)<\/span><span>([^<]+)<\/span>/g)].map(match => [match[1], match[2]])).toEqual([
      [t("proactive.field.name"), "市場觀察員"], [t("proactive.field.role"), "追蹤競品"],
      [t("proactive.field.tools"), "web_search 和 web_read"], [t("proactive.field.limits"), "只讀取"],
    ]);
    expect(html).toContain('data-rz="approve" data-task="5" data-step="12"');
    expect(html).toContain('data-rz="decline" data-task="5" data-step="12"');
    expect(html).toContain(`aria-label="${t("proactive.decline")}"`);
    const busy = waitingHTML(task({ state: "needs", waiting }), { ...LOOK, answering: key => key === "5:12" });
    expect(busy.match(/data-step="12" disabled/g)).toHaveLength(2);
  });

  test("the fields' values begin on one line beside one label column", () => {
    const css = readFileSync(join(import.meta.dirname, "proactive.css"), "utf8").replace(/\r\n/g, "\n");
    expect(css).toContain(".rz-ask .card-well { display: grid; grid-template-columns: max-content minmax(0, 1fr); column-gap: 12px; }");
    expect(css).toContain(".rz-ask .card-well .card-field { display: grid; grid-template-columns: subgrid; grid-column: 1 / -1; padding: 8px 12px; }");
    expect(css).toContain(".rz-ask .card-well .card-field > span:first-child { color: var(--text-3); white-space: nowrap; }");
  });

  test("a stuck step with nobody to pick has no state word and nothing to press", () => {
    const stuck = (candidates: { id: number; name: string; tried: boolean }[]): string =>
      waitingHTML(task({ state: "needs", waiting: { kind: "stuck", step_id: 12, step_kind: "create_member", text: "沒有建立", candidates } }), LOOK);
    const nobody = stuck([]);
    expect(nobody).not.toContain("card-status");
    expect(nobody).not.toContain("<button");
    expect(nobody).toContain("沒有建立");
    expect(stuck([{ id: 4, name: "小森", tried: false }])).toMatch(new RegExp(`card-status is-waiting[\\s\\S]*${t("cards.needsYou")}`));
  });

  test("a slime's tools are said in the language's own list", () => {
    const waiting = { kind: "create_member" as const, step_id: 12, text: "?", fields: { tools: ["search", "read", "write"] } };
    for (const [locale, said] of [["en", "search, read, and write"], ["zh-TW", "search、read 和 write"], ["de", "search, read und write"]] as const) {
      setLocale(locale);
      expect(waitingHTML(task({ state: "needs", waiting }), LOOK)).toContain(`<span>${said}</span>`);
    }
    setLocale("zh-TW");
  });

  test("a stuck step offers each candidate and marks who has tried, with no button to end the task", () => {
    const waiting = { kind: "stuck" as const, step_id: 12, step_kind: "work" as const, text: "小森試了兩次都沒有完成", candidates: [{ id: 4, name: "小森", tried: true }, { id: 6, name: "小葵", tried: false }] };
    const html = waitingHTML(task({ state: "needs", waiting }), LOOK);
    expect(html).toContain(t("proactive.stuckTitle"));
    expect(html).toContain("小森試了兩次都沒有完成");
    expect([...html.matchAll(/data-rz="assign" data-member="(\d+)" data-task="5" data-step="12"/g)].map(match => match[1])).toEqual(["4", "6"]);
    expect(html).toContain(`${t("proactive.assign", { p0: "小森" })}<small>${t("proactive.tried")}</small>`);
    expect(html).toContain(`>${t("proactive.assign", { p0: "小葵" })}</button>`);
    expect(html).not.toMatch(/data-rz="(cancel|delete)"/);
    expect(html).toMatch(/<\/b><\/div><span class="card-status is-waiting"/);
    expect(html).not.toContain("card-close");
    const busy = waitingHTML(task({ state: "needs", waiting }), { ...LOOK, answering: key => key === "task:5" });
    expect(busy.match(/data-step="12" disabled/g)).toHaveLength(2);
  });

  test("a member waiting in its own conversation gets one button that opens it", () => {
    const html = waitingHTML(task({ state: "needs", waiting: { kind: "elsewhere", step_id: 12, member_id: 4, member_name: "小森" } }), LOOK);
    expect(html).toContain(t("proactive.elsewhere", { p0: "小森" }));
    expect(html).toContain('data-rz="open-member" data-member="4"');
    expect(html.match(/<button /g)).toHaveLength(1);
  });

  test("a step that waits on its own card in the task's conversation adds no second card", () => {
    expect(waitingHTML(task({ state: "needs", waiting: { kind: "card", step_id: 12, member_id: 4, member_name: "小森" } }), LOOK)).toBe("");
  });

  test("a member's question is answered in the task, under that member's name", () => {
    const question = { id: "q1", task_id: 930, member_id: 4, prefix: "", text: "要寄出這封信嗎", tier: null, created_at_ms: 0, expires_at_ms: 0 };
    const face = vi.fn(LOOK.face);
    const html = waitingHTML(task({ state: "needs", waiting: { kind: "question", step_id: 12, member_id: 4, member_name: "小森", question } }), { face });
    expect(face).not.toHaveBeenCalled();
    expect(html.startsWith('<div class="rz-question" data-rz-waiting="question" data-rz-key="5:12">')).toBe(true);
    expect(html).toContain(t("approval.wants", { p0: "小森", p1: t("approval.changeSettings") }));
    expect(html).toContain("要寄出這封信嗎");
    expect(html).toContain('data-bgq="yes" data-task="930" data-id="q1"');
    expect(html).toContain('data-bgq="no" data-task="930" data-id="q1"');
  });
});

describe("a card in Raphael's feed", () => {
  test("opens its task or the proposals, and anything that is neither is no card", () => {
    expect(feedEvent("not json")).toBeNull();
    expect(feedEvent(JSON.stringify({ type: "action", action: "open" }))).toBeNull();
    expect(feedEvent(JSON.stringify({ type: "task_card", task_id: 5, title: "整理訪談重點" }))).toBeNull();
    const made = feedCardHTML(feedEvent(JSON.stringify({ type: "task_card", task_id: 5, conversation_id: 40, title: "整理訪談重點", state: "needs" }))!);
    expect(made).toContain('data-rz="open-task" data-task="5" data-conversation="40" data-rz-state="needs"');
    const words = (html: string): string[] => [...html.matchAll(/<(?:span class="me-file-t"|small[^>]*)>([^<]*)</g)].map(found => found[1]!);
    expect(words(made)).toEqual(["整理訪談重點", t("proactive.needs")]);
    expect(feedCardHTML({ type: "task_card", task_id: 5, conversation_id: 40, title: "整理訪談重點", state: "odd" })).toContain('data-rz-state="running"');
    const idea = feedCardHTML(feedEvent(JSON.stringify({ type: "proposal_card", proposal_id: 2, title: "每週五整理進度", reason: "已**連續三週**手動整理" }))!);
    expect(idea).toContain('data-rz="open-ideas" data-proposal="2"');
    expect(words(idea)).toEqual(["每週五整理進度", "任務提議", "已連續三週手動整理"]);
    expect(words(feedCardHTML({ type: "proposal_card", proposal_id: 2, title: "每週五整理進度" }))).toEqual(["每週五整理進度", "任務提議"]);
    const turn = { id: 1, messages: [
      { kind: "reply", text: "好" },
      { kind: "event", text: JSON.stringify({ type: "task_card", task_id: 5, conversation_id: 40, title: "整理訪談重點" }) },
      { kind: "event", text: JSON.stringify({ type: "action", action: "open" }) },
    ] } as unknown as AgentTurn;
    expect(feedCardsHTML(turn).match(/data-rz="open-task"/g)).toHaveLength(1);
  });

  test("every task keeps the idea frame with its words and a bare state mark at the end", () => {
    const event = { type: "task_card", task_id: 5, conversation_id: 40, title: "Sample", reason: "Original reason" };
    for (const state of ["running", "needs", "review", "done"] as const) {
      const item = task({ state, goal: "Compare the lists", status: "Latest summary" });
      const html = feedCardHTML(event, () => item);
      expect(html).toContain('class="rz-offer"');
      expect(html).toContain('data-rz="open-task"');
      expect(html).not.toContain("start-idea");
      expect(html).toContain(`data-rz-state="${state}"`);
      expect(html).toContain(`<small class="rz-link-kind">${taskStandsText(item)}</small>`);
      expect(html).toContain(`<small>${state === "running" ? item.goal : item.status}</small>`);
      if (state === "running" || state === "needs") expect(html).toContain('<span class="think"><i></i><i></i><i></i></span>');
      else expect(html).toContain('class="rz-tick"');
      expect(html).toMatch(/<\/span><span class="rz-mark" aria-hidden="true">.*<\/span><\/button><\/div>$/);
      expect(html).not.toContain("attachment-icon");
    }
    expect(feedCardHTML(event)).toContain("Original reason");
    expect(feedCardHTML({ ...event, state: "review" })).toContain("Original reason");
    expect(feedCardHTML(event, () => task({ state: "review", status: "" }))).not.toContain("Original reason");
    expect(feedCardHTML(event, () => task({ total: 1, done: 0 }))).not.toContain("0/1");
    const css = readFileSync(join(__dirname, "proactive.css"), "utf8");
    expect(css).toMatch(/\.rz-link\[data-rz-state="needs"\] \.think i \{[^}]*animation: none;[^}]*var\(--wait\)/);
    expect(css).toContain(".rz-link .rz-tick.is-pop");
    expect(css).toMatch(/\.rz-offer \.attachment-name small:not\(\.rz-link-kind\) \{ min-height: 2lh; \}/);
    expect(css).toContain(".rz-offer .rz-mark { display: flex; flex: none; }");
    expect(css).not.toContain(".rz-offer .attachment-icon");
  });

  test("says where its task is now, and what it was told only while the task is not known", () => {
    const card = { type: "task_card", task_id: 5, conversation_id: 40, title: "整理訪談重點", state: "review" };
    expect(feedCardHTML(card)).toContain(`data-rz-state="review"><`.slice(0, -1));
    expect(feedCardHTML({ ...card, state: "running" }, () => task({ state: "needs" }))).toContain(`<small class="rz-link-kind">${t("proactive.needs")}</small>`);
    expect(feedCardHTML(card, id => id === 5 ? task({ state: "done" }) : undefined)).toContain(`<small class="rz-link-kind">${t("proactive.done")}</small>`);
    expect(feedCardHTML(card, () => undefined)).toContain(`<small class="rz-link-kind">${t("proactive.review")}</small>`);
    expect(feedCardHTML({ ...card, state: "stopped" })).toContain(`<small class="rz-link-kind">${t("proactive.busy")}</small>`);
  });

  test("a proposal's card has its own Start beside it while it is open, and once started it is its task's card", () => {
    const card = { type: "proposal_card", proposal_id: 5, title: "整理訪談重點", reason: "三份都還沒讀" };
    const drawn = (stands: ProposalStands): string[] => [...feedCardHTML(card, undefined, () => stands).matchAll(/data-rz="([\w-]+)"[^>]*data-(?:task|proposal)="(\d+)"/g)].map(found => `${found[1]} ${found[2]}`);
    expect(drawn({ start: "開始" })).toEqual(["open-ideas 5", "start-idea 5"]);
    expect(feedCardHTML(card, undefined, () => ({ start: "<開始>" }))).toContain("&lt;開始&gt;");
    const kind = (stands: ProposalStands): string | undefined => /rz-link-kind">([^<]*)</.exec(feedCardHTML(card, undefined, () => stands))?.[1];
    expect([kind({ start: "開始" }), kind({ start: "開始", makes: "會新建史萊姆：<小記>" })]).toEqual([t("proactive.idea"), `${t("proactive.idea")} · 會新建史萊姆：&lt;小記&gt;`]);
    expect([drawn({}), drawn({ start: "開始", away: "asked" }), drawn({ away: "gone" })]).toEqual([["open-ideas 5"], ["open-ideas 5"], []]);
    expect(drawn({ task: task({ id: 8, conversation_id: 80 }) })).toEqual(["open-task 8"]);
    const started = feedCardHTML(card, id => id === 8 ? task({ id, conversation_id: 80, state: "review" }) : undefined, () => ({ task: task({ id: 8, conversation_id: 80 }) }));
    expect(started).toBe(feedCardHTML({ type: "task_card", task_id: 8, conversation_id: 80, title: "整理訪談重點", state: "review" }, () => task({ id: 8, conversation_id: 80, state: "review" })));
  });

  test("a task with several messages shows one card and leaves other tasks and ideas alone", () => {
    const told = (id: number, task: number): AgentTurn => ({ id, messages: [{ kind: "event", text: JSON.stringify({ type: "task_card", task_id: task, conversation_id: 40 + task, title: `任務 ${task}` }) }] }) as unknown as AgentTurn;
    const idea = { id: 4, messages: [{ kind: "event", text: JSON.stringify({ type: "proposal_card", proposal_id: 9, title: "提議" }) }] } as unknown as AgentTurn;
    const turns = [told(1, 5), told(2, 6), told(3, 5), idea];
    const drawn = (shown: AgentTurn[]): string[] => shown.map(turn => [...feedCardsHTML(turn, undefined, undefined, cardTurns(shown)).matchAll(/data-(task|proposal)="(\d+)"/g)].map(found => found[2]).join());
    expect(drawn(turns)).toEqual(["", "6", "5", "9"]);
    expect(drawn(turns.slice(0, 2))).toEqual(["5", "6"]);
    const started: ProposalOf = id => id === 9 ? { task: task({ id: 7, conversation_id: 47 }) } : {};
    const told7 = [idea, told(6, 7)];
    const cards = (shown: AgentTurn[]): number[] => shown.map(turn => feedCardsHTML(turn, undefined, started, cardTurns(shown, started)).split('data-task="7"').length - 1);
    expect(cards([{ ...idea, messages: [...idea.messages!, ...idea.messages!] }])).toEqual([1]);
    expect([cards([idea]), cards(told7)]).toEqual([[1], [0, 1]]);
  });

  test("a proposal put away slides out of the feed and then has no card, and the others stay", () => {
    const turn = { id: 1, messages: [2, 3].map(id => ({ kind: "event", text: JSON.stringify({ type: "proposal_card", proposal_id: id, title: `提議 ${id}` }) })) } as unknown as AgentTurn;
    const drawn = (away: "asked" | "leaving" | "gone"): string[] => [...feedCardsHTML(turn, undefined, id => id === 2 ? { away } : {})
      .matchAll(/rz-offer( is-away)?"><[^>]*data-proposal="(\d)"/g)].map(found => `${found[2]}${found[1] ?? ""}`);
    expect([drawn("asked"), drawn("leaving"), drawn("gone")]).toEqual([["2", "3"], ["2 is-away", "3"], ["3"]]);
  });

  test("every state of a task has its word in another language too", () => {
    setLocale("en");
    const every: ProactiveTaskState[] = ["running", "needs", "review", "done"];
    expect(every.map(state => taskCountText({ state, done: 0, total: 2 })))
      .toEqual(["0/2", t("proactive.needs"), t("proactive.review"), t("proactive.done")]);
    expect(t("proactive.needs")).toBe("Needs you");
  });
});
