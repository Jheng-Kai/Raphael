// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { setLocale, t } from "./i18n";
import { setReplySpeechEnabled } from "./reply-speech";
import { sourceOf, threadItems } from "./conversation";
import type { MentionTarget } from "./mention-text";
import { ico } from "./ui";
import { genericGlyph } from "./service-mark";
import {
  type SigninPhase,
  type TurnLook,
  dayHTML,
  forgetReruns,
  formatDuration,
  markSeen,
  noteTaskEnds,
  pendingTurnHTML,
  stepToolTip,
  stepPlace,
  stepHTML,
  shownSteps,
  toolAccess,
  reasonText,
  requestStop,
  stepTitle,
  stepsHTML,
  stepsOpen,
  summaryText,
  turnHTML,
  wantsRefresh,
  workMs,
  emptyTimelineState,
  updateLiveTimes,
} from "./timeline";
import type { AgentStep, AgentTask, AgentTurn, PermissionCard, TurnMessage } from "./types";

afterEach(() => setLocale("zh-TW"));

test.each([
  ["approval_required", "Waiting for your approval in the app"],
  ["memory_refused", "This memory edit was refused by the memory rules"],
  ["secret_store", "Reading credential stores is refused"],
  ["url_not_seen", "This URL was not supplied or found in a tool result"],
])("blocked steps explain %s", (reason, explanation) => {
  setLocale("en");
  expect(reasonText(step({ outcome: "blocked", reason }))).toBe(explanation);
});

test("a computer step that broke in the core says it was Raphael's own tool, not an unknown cause", () => {
  setLocale("en");
  const said = reasonText(step({ kind: "computer", outcome: "error", reason: "computer_fault" }));
  expect(said).toContain("Raphael's own computer tool failed");
  expect(said).not.toBe(reasonText(step({ kind: "computer", outcome: "error", reason: "error" })));
  setLocale("zh-TW");
  expect(reasonText(step({ kind: "computer", outcome: "error", reason: "computer_fault" }))).toContain("Raphael 自己的電腦工具出錯");
});

test("a connected tool its service will refuse for a while says why and when it is tried again", () => {
  setLocale("en");
  const unknown = reasonText(step({ server: "Notes", outcome: "error", reason: "error" }));
  const plan = reasonText(step({ server: "Notes", outcome: "error", reason: "plan_excluded" }));
  const spent = reasonText(step({ server: "Notes", outcome: "blocked", reason: "allowance_spent" }));
  expect(plan).toContain("Not included in your plan");
  expect(spent).toContain("allowance for this tool is used up");
  expect([plan, spent]).not.toContain(unknown);
  setLocale("zh-TW");
  expect(reasonText(step({ server: "Notes", outcome: "error", reason: "plan_excluded" }))).toContain("方案不包含");
});

test("a quiet feed turn has just its task card and a result message keeps its words", () => {
  const event = { seq: 1, kind: "event" as const, at_ms: T0,
    text: JSON.stringify({ type: "task_card", task_id: 5, conversation_id: 40, title: "Sample", state: "review" }) };
  const quiet = turn(92, { source: "proactive", route: "proactive", question: "", prefix: "", text: "", messages: [event] });
  document.body.innerHTML = turnHTML(quiet, emptyTimelineState(), false, LOOK);
  expect(document.querySelectorAll(".rz-offer .rz-link .rz-tick")).toHaveLength(1);
  expect(document.querySelector(".owner-message, .message-quote, .ans, .routine-origin")).toBeNull();
  const result = "The sample is ready.";
  document.body.innerHTML = turnHTML({ ...quiet, text: result, messages: [
    { seq: 1, kind: "reply", text: result, at_ms: T0 }, { ...event, seq: 2 },
  ] }, emptyTimelineState(), false, LOOK);
  expect(document.body.textContent).toContain(result);
  expect(document.querySelectorAll(".rz-offer")).toHaveLength(1);
});

test("a picked quote jumps to its source and a saved task quote stays still without a resend action", () => {
  const quote = { author: "Sample idea", text: "Why it helps" };
  for (const [source, tag, again] of [["app", "BUTTON", "true"], ["proactive", "SPAN", "false"]] as const) {
    document.body.innerHTML = turnHTML(turn(93, { source, question: "Start", quote }), emptyTimelineState(), false, { ...LOOK, regenerateTurnId: 93 });
    expect([document.querySelector(".owner-message > .bubble > .message-quote")?.tagName, document.querySelector<HTMLElement>(".ra [data-regenerate]")?.dataset.regenerate]).toEqual([tag, again]);
  }
});

test("queued owner bubbles contain withdraw and send now, with no queued words or live presence", () => {
  setLocale("en");
  document.body.innerHTML = turnHTML(turn(91, { status: "queued", text: "", messages: [], model: null }), emptyTimelineState(), false, LOOK);
  expect([...document.querySelectorAll<HTMLButtonElement>(".bubble + .queued-actions button")].map(button => button.dataset.act)).toEqual(["cancel-message", "send-now"]);
  expect(document.body.textContent).not.toContain("Queued");
  expect(document.querySelector('button[data-act="more-message"][data-owner-act="cancel"]')).toBeNull();
  expect(document.querySelector('[data-owner-act="edit"],.live-presence,.work-section')).toBeNull();
  document.body.innerHTML = turnHTML(turn(92, { status: "running", text: "", messages: [], model: null }), emptyTimelineState(), false, LOOK);
  expect(document.querySelector('button[data-act="more-message"][data-owner-act="cancel"]')).not.toBeNull();
  expect(document.querySelector('.queued-actions')).toBeNull();
});

test("a message handed to running work keeps withdraw and send now until its model reads it, then stands as said", () => {
  setLocale("en");
  const handed = turn(93, { route: "owner_input", status: "done", text: "", messages: [], model: null });
  document.body.innerHTML = turnHTML({ ...handed, steering: true }, emptyTimelineState(), false, LOOK);
  expect([...document.querySelectorAll<HTMLButtonElement>(".bubble + .queued-actions button")].map(button => button.dataset.act)).toEqual(["cancel-message", "send-now"]);
  expect(document.querySelector('[data-owner-act="edit"],[data-owner-act="cancel"]')).toBeNull();
  document.body.innerHTML = turnHTML(handed, emptyTimelineState(), false, LOOK);
  expect(document.querySelector(".queued-actions")).toBeNull();
});

test("a pending permission card replaces duplicate running and waiting task controls", () => {
  for (const state of ["running","waiting"] as const) {
    const item=turn(71,{status:state === "running" ? "running" : "done",task:{id:71,state,waiting_owner:1} as AgentTask,
      permissions:[{id:"permission",source:"ask",kind:"tool",service:"Sample",tool:"send",summary:"Send a review",reason:null,digest:"digest",always:false,state:"pending",expires_at_ms:0}]});
    document.body.innerHTML=turnHTML(item,emptyTimelineState(),false,LOOK);
    expect(document.querySelector(".conversation-card")).not.toBeNull();
    expect(document.querySelector(".task-actions")).toBeNull();
    expect(document.querySelector(".work-section.is-live")).toBeNull();
  }
});

test("Read aloud follows Copy on finished bubbles only, including earlier versions, words after a card and a bubble that holds a table alone", () => {
  const table = "| Name |\n| --- |\n| Field |", picture = "![Sample](https://images.example/a.png)", text = `Before\n\n${picture}\n\nAfter`;
  const draw = (changes: Partial<AgentTurn>) => {
    document.body.innerHTML = turnHTML(turn(74, { text, ...changes }), emptyTimelineState(), false, LOOK);
    return [...document.querySelectorAll('[data-act="read-aloud"]')].map(button =>
      button.matches('.ans-line > .message-actions > [data-act="copy-message"] + button') ? button.closest(".ans-line")?.querySelector(".ans")?.textContent : "detached");
  };
  try {
    expect(draw({})).toEqual(["Before", "After"]);
    expect(draw({ version: 1, versions: 2 })).toEqual(["Before", "After"]);
    expect(draw({ text: `Before\n\n${table}\n\nAfter` })).toEqual(["BeforeNameFieldAfter"]);
    expect(draw({ text: table })).toEqual(["NameField"]);
    expect(draw({ text: picture })).toEqual([]);
    expect(draw({ text: " " })).toEqual([]);
    expect(draw({ status: "running", messages: [{ seq: 1, kind: "reply", at_ms: 1, text }] })).toEqual([]);
    expect(document.querySelector(".ans-line")).not.toBeNull();
    setReplySpeechEnabled(false);
    expect(draw({})).toEqual([]);
    expect(document.querySelectorAll('.ans-line [data-act="copy-message"]')).toHaveLength(2);
  } finally { setReplySpeechEnabled(true); }
});

test("a whole reply is drawn the same while the member's work goes on as after it: a table at its end, an open fence, an open toggle, a link at its end", () => {
  const table = "| Name | Value |\n| --- | --- |\n| Field | One |";
  const cases = [table, `${table}\n`, "Before\n\n| Name | Value |\n| --- | --- |", "Run\n\n```sh\necho one", "```board\n{\"columns\":[", "```board\n{\"columns\":[{\"title\":\"Ready\",\"cards\":[{\"title\":\"Review\"}]}]}", "```mermaid\nflowchart LR\n  A --> B", "```mermaid\nflowchart LR\n  A -->", "<details>\n<summary>Plan</summary>\n\nstep one", "See [the notes](https://example.com/notes", "See https://example.com/notes"];
  const bubbles = (status: AgentTurn["status"], text: string): string => {
    document.body.innerHTML = turnHTML(turn(75, { status, text: status === "running" ? "" : text, messages: [{ seq: 1, kind: "reply", at_ms: 1, text }] }), emptyTimelineState(), false, LOOK);
    return [...document.querySelectorAll(".chat-message .ans, .chat-message > .rich-block")].map(node => node.outerHTML).join("");
  };
  for (const text of cases) {
    expect(bubbles("running", text), text).not.toBe("");
    expect(bubbles("running", text), text).toBe(bubbles("done", text));
  }
  bubbles("running", cases[5]!);
  expect(document.querySelector(".rich-block.message-board")).not.toBeNull();
  bubbles("running", cases[4]!);
  expect(document.querySelector(".message-code pre")?.textContent).toContain("columns");
  bubbles("running", cases[6]!);
  expect(document.querySelector(".message-diagram .rich-note")?.textContent).toBe(t("chat.diagramFallback"));
  bubbles("running", table);
  expect(document.querySelector(".ans .message-table td")?.textContent).toBe("Field");
  expect(document.body.textContent).not.toContain("| --- |");
});

test("terminal tasks add no centred status row, and failed replies own their rerun", () => {
  const draw = (over: Partial<AgentTurn>) => { document.body.innerHTML = turnHTML(turn(74, over), emptyTimelineState(), false, LOOK); return document.querySelector(".task-actions"); };
  expect(draw({ text: "The sample report is ready.", task: { id: 74, state: "done" } as AgentTask })).toBeNull();
  expect(draw({ text: "", messages: [{ seq: 1, kind: "reply", text: "The sample report is ready.", at_ms: 1 }], task: { id: 74, state: "done" } as AgentTask })).toBeNull();
  expect(draw({ text: "", messages: [], task: { id: 74, state: "done" } as AgentTask })).toBeNull();
  expect(draw({ text: "The sample report is ready.", task: { id: 74, state: "failed" } as AgentTask })).toBeNull();
  expect(document.querySelector('.chat-message .message-actions [data-act="rerun"]')).not.toBeNull();
});

test("a failed step of a task has no retry of its own: its task asks who goes on", () => {
  const step = turn(76, { text: "The source was unreachable.", status: "error", route: "routine", source: "routine", task: { id: 76, state: "failed" } as AgentTask });
  const retry = (over: Partial<AgentTurn> = {}): Element | null => { document.body.innerHTML = turnHTML({ ...step, ...over }, emptyTimelineState(), false, LOOK); return document.querySelector(".rerun"); };
  expect(retry()).not.toBeNull();
  expect(retry({ task_step: { task_id: 5, conversation_id: 40 } })).toBeNull();
});

test("a finished turn of a member whose computer changed files shows its reply and no file card (R-CARD-15)", () => {
  document.body.innerHTML = turnHTML(turn(75, { text: "The sample report is ready.", task: { id: 75, state: "done" } as AgentTask }), emptyTimelineState(), false, LOOK);
  expect(document.body.textContent).toContain("The sample report is ready.");
  expect(document.querySelector(".task-result, [data-task-result-slot], [data-task-result]")).toBeNull();
  expect(document.body.textContent).not.toMatch(/開啟檔案變更|復原這些變更/);
});

test("a permission card is drawn only while it waits: once answered, run out or closed it leaves the conversation", () => {
  const card = (state: PermissionCard["state"]): PermissionCard => ({id:state,source:"ask",kind:"tool",service:"Sample",tool:"send",summary:"Send a review",reason:null,digest:"digest",always:false,state,expires_at_ms:0});
  for (const state of ["allowed","always","denied","expired","cancelled"] as const) {
    for (const status of ["done","cancelled","superseded"] as const) {
      document.body.innerHTML=turnHTML(turn(72,{status,task:{id:72,state:"done"} as AgentTask,permissions:[card(state)]}),emptyTimelineState(),false,LOOK);
      expect(document.querySelector("[data-permission-card]"), `${state} in a ${status} turn`).toBeNull();
      expect(document.body.textContent).not.toContain("Send a review");
      expect(document.querySelector(".task-actions")).toBeNull();
    }
  }
  document.body.innerHTML=turnHTML(turn(72,{status:"confirm",permissions:[card("pending")]}),emptyTimelineState(),false,LOOK);
  expect(document.querySelector('[data-permission-card="pending"]')).not.toBeNull();
});

test("an answered or expired permission leaves one shut line at its place in the conversation, a cancelled one nothing", () => {
  setLocale("zh-TW");
  const card = (state: PermissionCard["state"], n: number): PermissionCard => ({ id: `${state}-${n}`, source: "ask", kind: "local_command", service: "Alex",
    tool: "local_exec", summary: "git status", reason: "/example", digest: "digest", always: false, state, expires_at_ms: 0, after_seq: 1,
    facts: { area: "computer", action: "command", machine: "local", place: "/example", description: "查看變更", command: "git status" } });
  for (const [state, word] of [["allowed", "已允許一次"], ["always", "已一律允許"], ["denied", "已拒絕"], ["expired", "已逾時"], ["cancelled", ""]] as const) {
    document.body.innerHTML = turnHTML(turn(74, { status: "done", permissions: [card(state, 1)], text: "看完了。", messages: [
      { seq: 1, kind: "reply", text: "我先看一下。", at_ms: 100 }, { seq: 2, kind: "reply", text: "看完了。", at_ms: 200 }] }), emptyTimelineState(), false, LOOK);
    const line = document.querySelector<HTMLElement>("[data-permission-card]");
    if (state === "cancelled") { expect(line).toBeNull(); continue; }
    expect(line!.querySelector("button.approval-head")!.textContent).toBe(`電腦 ${word} · 查看變更`);
    expect(line!.querySelector<HTMLElement>(".card-detail")!.hidden).toBe(true);
    expect(line!.querySelector("[data-act]")).toBeNull();
    const [first, last] = [...document.querySelectorAll("[data-seq]")];
    expect(first.compareDocumentPosition(line!) & 4).toBe(4);
    expect(line!.compareDocumentPosition(last) & 4).toBe(4);
  }
});

test("an archived spoken turn keeps the saved desktop step and approval without reopening the handback", () => {
  setLocale("en");
  const saved = turn(75, { route: "operate", question: "Open the report", text: "The report is open.",
    steps: [step({ kind: "computer", tool: "click", server: "Browser" })],
    permissions: [{ id: "saved", source: "run", kind: "step", service: "Browser", tool: "click",
      summary: "Open the report in the active tab", state: "allowed", digest: "saved", reason: null, always: false, expires_at_ms: 0, after_seq: 0 }],
    computers: [{ id: "earlier", seq: 1, state: "done", reason: "sign_in", app: "Browser", note: null, error: null, expires_at_ms: 0 }],
    messages: [{ seq: 1, kind: "reply", text: "The report is open.", at_ms: T0 + 2000 }] });
  document.body.innerHTML = turnHTML(saved, emptyTimelineState(), false, LOOK);
  expect(document.body.textContent).toContain(saved.text);
  expect(document.body.textContent).toContain(t("work.computer"));
  const receipt = document.querySelector('[data-permission-card="saved"]');
  expect(receipt?.textContent).toContain("Open the report in the active tab");
  expect(receipt?.querySelector("[data-act]")).toBeNull();
  expect(document.querySelector("[data-computer-card]")).toBeNull();
});

test("desktop owner handoff keeps the current line and never restores a ticking clock", () => {
  for (const messages of [[], [{ seq: 1, kind: "thinking", text: "Reviewing the sample plan", at_ms: 200 }]] as AgentTurn["messages"][]) {
    const item = turn(73, { status: "running", text: "", messages, steps: [], task: { id: 73, state: "running" } as AgentTask });
    const state = emptyTimelineState();
    state.workStartedAt.set(73, 100);
    document.body.innerHTML = turnHTML(item, state, false, { ...LOOK, waitingForOwner: () => true } as TurnLook);
    expect(document.querySelector(".work-section.is-live,[data-work-start],.task-actions")).toBeNull();
    expect(document.querySelector("[data-live]")).toBeNull();
    document.body.innerHTML = turnHTML(item, state, false, { ...LOOK, waitingForOwner: () => false } as TurnLook);
    expect(document.querySelector(".live-action")).not.toBeNull();
    expect(document.querySelector("[data-work-start],.work-time")).toBeNull();
    expect(state.workStartedAt.get(73)).toBe(100);
  }
});

test("a paid media step shows its model and exact reported cost without a JSON envelope", () => {
  setLocale("zh-TW");
  const paid = step({ server: "media", tool: "image_generate", detail: JSON.stringify({model: "test/image-only", cost_usd: .042}) });
  const html = stepHTML(paid, false);
  expect(html).toContain("模型：test/image-only · API 費用：US$0.042");
  expect(html).not.toContain('cost_usd');
  expect(html).toContain('class="step-detail"');
  expect(html).not.toContain('class="step-why"');
  expect(stepTitle(paid)).toBe("畫圖");
  expect(stepTitle({ ...paid, tool: "video_generate" })).toBe("做影片");
  expect(stepHTML({...paid, detail: JSON.stringify({model: "test/image-only", cost_usd: null})}, false)).toContain("費用未回報");
});

test("stored CLI envelopes never render as JSON in a conversation reply", () => {
  const envelope = JSON.stringify({ text: "Gmail needs a connection.", messages: ["Gmail needs a connection."], say_ja: "接続が必要です。" });
  for (const messages of [[], [{ seq: 1, kind: "reply" as const, text: envelope, at_ms: T0 }]]) {
    const html = turnHTML(turn(20, { text: envelope, messages }), emptyTimelineState(), false, LOOK);
    expect(visible(html)).toContain("Gmail needs a connection.");
    expect(visible(html)).not.toContain('"messages"');
    expect(visible(html)).not.toContain('"say_ja"');
  }
});

test("a learned skill renders one localized event without exposing its internal payload", () => {
  const html = turnHTML(turn(20, { messages: [{ seq: 1, kind: "event", text: JSON.stringify({ type: "skill_learned", name: "research-summary" }), at_ms: T0 }] }), emptyTimelineState(), false, LOOK);
  const lines = html.match(/<div class="conversation-event-line timeline-event"[^>]*>.*?<\/div>/g)!;
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain('class="sys event-line"');
  expect(lines[0]).not.toContain("<svg");
  expect(visible(lines[0]).replace(/\s/g, "")).toContain("學會了技能research-summary");
  expect(html).not.toContain("skill_learned");
  expect(html.indexOf('class="conversation-event-line timeline-event"')).toBeGreaterThan(html.indexOf('class="ra"'));
});

test("a skill changed more than once in one turn is one line, where it first changed, and another skill keeps its own", () => {
  setLocale("zh-TW");
  const skill = (seq: number, name: string, action?: string): TurnMessage => ({ seq, kind: "event", text: JSON.stringify({ type: "skill_learned", name, ...(action ? { action } : {}) }), at_ms: T0 });
  const reply = (seq: number): TurnMessage => ({ seq, kind: "reply", text: `Reply ${seq}`, at_ms: T0 });
  const lines = (messages: TurnMessage[]) => {
    const root = document.createElement("div"); root.innerHTML = turnHTML(turn(20, { messages }), emptyTimelineState(), false, LOOK);
    return [...root.querySelectorAll<HTMLElement>(".conversation-event-line")].map(line => [line.dataset.timelineEvent, line.textContent!.replace(/\s/g, "")]);
  };
  expect(lines([skill(1, "lookbook", "updated"), reply(2), skill(3, "lookbook", "updated"), reply(4)])).toEqual([["20:1", "更新了技能lookbook"]]);
  expect(lines([skill(1, "lookbook"), reply(2), skill(3, "lookbook", "updated")])).toEqual([["20:1", "學會了技能lookbook"]]);
  expect(lines([skill(1, "lookbook", "updated"), reply(2), skill(3, "start-task", "updated")])).toEqual([["20:1", "更新了技能lookbook"], ["20:3", "更新了技能start-task"]]);
});

test("two or three skill names share a line and five or mixed changes open by kind", () => {
  const draw = (updated: string[], learned: string[] = []) => {
    const messages = [...updated, ...learned].map((name, i) => ({ seq: i + 1, kind: "event" as const, at_ms: T0,
      text: JSON.stringify({ type: "skill_learned", name, action: i < updated.length ? "updated" : "created" }) }));
    const root = document.createElement("div");
    root.innerHTML = turnHTML(turn(20, { messages }), emptyTimelineState(), false, LOOK);
    return root;
  };
  setLocale("zh-TW");
  expect(draw(["A", "A", "B"]).querySelector(".event-line")?.textContent).toBe("更新了技能 A、B");
  expect(draw([], ["A", "B", "C"]).querySelector(".event-line")?.textContent).toBe("學會了技能 A、B、C");
  const mixed = draw(["A", "B", "C"], ["D", "E"]).querySelector<HTMLDetailsElement>("details.event-group")!;
  expect(mixed.open).toBe(false);
  expect(mixed.querySelector("summary")?.textContent).toBe("更新了 3 個技能，學會了 2 個");
  mixed.querySelector("summary")!.click();
  expect(mixed.open).toBe(true);
  expect([...mixed.querySelectorAll(".handoff-detail .event-line")].map(row => row.textContent)).toEqual(["更新了 A、B、C", "學會了 D、E"]);
  expect(mixed.querySelector("svg")).toBeNull();
  setLocale("en");
  expect(draw(["A", "B"]).querySelector(".event-line")?.textContent).toBe("Updated the skills A and B");
  expect(draw(["A"], ["B"]).querySelector("summary")?.textContent).toBe("Updated 1 skill, learned 1");
  const long = "<tag>" + "x".repeat(160);
  const five = draw(["A", "B", "C", "D", long]);
  expect(five.querySelector("summary")?.textContent).toBe("Updated 5 skills");
  expect(five.querySelector(".handoff-detail")?.textContent).toContain(long);
  expect(five.querySelector("tag")).toBeNull();
  expect(five.querySelectorAll(".handoff-detail .event-line")).toHaveLength(1);
  setLocale("zh-TW");
});

test("neighbouring notices share a line until the next bubble and keep each meeting target", () => {
  setLocale("en");
  const event = (seq: number, data: object): TurnMessage => ({ seq, kind: "event", at_ms: T0, text: JSON.stringify(data) });
  const messages: TurnMessage[] = [event(1, { type: "job_set", name: "Editor" }), event(2, { type: "action" }),
    event(3, { type: "renamed", name: "Review" }), event(4, { type: "meeting", name: "Draft", room_id: 4 }),
    { seq: 5, kind: "reply", text: "First draft", at_ms: T0 }, event(6, { type: "meeting", name: "Copy", room_id: 6 })];
  const root = document.createElement("div");
  root.innerHTML = turnHTML(turn(20, { messages }), emptyTimelineState(), false, LOOK);
  const rows = root.querySelectorAll(".timeline-event");
  expect([...rows].map(row => row.textContent)).toEqual(["Role set to Editor · Renamed to Review · Opened the meeting Draft", "Opened the meeting Copy"]);
  expect(rows[0].querySelector('button[data-meeting-room="4"]')?.textContent).toBe("Draft");
  expect(rows[1].querySelector('button[data-meeting-room="6"]')?.textContent).toBe("Copy");
  expect(root.querySelector(".timeline-event svg")).toBeNull();
  setLocale("zh-TW");
});

const at = (iso: string): number => Date.parse(iso);
const T0 = at("2026-10-20T09:00:00+08:00");

const step = (over: Partial<AgentStep> = {}): AgentStep => ({
  kind: "tool", tool: "weather", server: "Raphael", outcome: "ok", ms: 400, reason: null, at_ms: T0 + 1_000, ...over,
});

function turn(id: number, more: Partial<AgentTurn> = {}): AgentTurn {
  return {
    id, created_at_ms: T0, question: "台北天氣如何，順便記到行事曆", route: "answer", prefix: "答", text: "台北現在 24 度。",
    detail: null, status: "done", session_id: `press-${id}`, source: "voice", cost_usd: 0.0012, model: "openai/gpt-6-luna",
    steps: [], task: null, ...more,
  };
}

const THREE = [
  step({ tool: "weather", ms: 420, at_ms: T0 + 900 }),
  step({ tool: "web_search", ms: 1_800, at_ms: T0 + 2_300 }),
  step({ tool: "create-event", server: "Google Calendar", outcome: "error", reason: "auth", ms: 600, at_ms: T0 + 2_900 }),
];

test.each(["zh-TW", "en", "ja"] as const)("a completed turn keeps the exact missing-service repair in sight in %s", locale => {
  setLocale(locale);
  for (const missing of [
    { resource: "searxng", requirement: "url", state: "missing", repair: "search" },
    { resource: "pdf", requirement: "no_text", state: "broken", repair: "vision" },
  ] as const) {
    for (const [withActions, words] of [[false, ""], [true, ""], [false, "台北現在 24 度。"], [true, "台北現在 24 度。"]] as const) {
      const item = turn(1, {
        status: "error", text: words, steps: [step({ tool: "web_search", outcome: "error", reason: "not_configured", missing })],
        messages: withActions ? [{ seq: 1, kind: "event", text: JSON.stringify({ type: "action", id: "search", state: "done", present: "Search", past: "Searched", outcome: "error", reason: "not_configured" }), at_ms: T0 }] : [],
      });
      const root = document.createElement("div"); root.innerHTML = turnHTML(item, emptyTimelineState(), false, LOOK);
      const notes = root.querySelector(".turn-prerequisites")!;
      expect(notes.closest("[hidden], .work-body")).toBeNull();
      expect(root.querySelectorAll("[data-missing-repair]")).toHaveLength(1);
      expect(notes.querySelector(`[data-missing-resource="${missing.resource}"]`)?.getAttribute("data-missing-repair")).toBe(missing.repair);
      expect(notes.closest(".ra-body")).not.toBeNull();
      expect(root.querySelector(".sys [data-missing-repair],.task-actions [data-missing-repair]")).toBeNull();
      if (words) expect(notes.textContent?.trim()).toBe(t("missing.open"));
      else if (missing.repair === "search") expect(notes.textContent).toContain(t("missing.url"));
    }
  }
});

test("a meeting opened and a skill learned stay one line each in the conversation while routine events fold into the work", () => {
  setLocale("zh-TW");
  const item = turn(1, {
    messages: [
      { seq: 1, kind: "event", text: JSON.stringify({ type: "meeting", room_id: 4, name: "Sample room" }), at_ms: T0 },
      { seq: 2, kind: "event", text: JSON.stringify({ type: "routine", action: "created", id: 7, name: "Sample routine" }), at_ms: T0 },
      { seq: 3, kind: "event", text: JSON.stringify({ type: "skill_learned", name: "sample-skill" }), at_ms: T0 },
      { seq: 4, kind: "reply", text: "Done.", at_ms: T0 },
    ],
  });
  const root = document.createElement("div"); root.innerHTML = turnHTML(item, emptyTimelineState(), false, LOOK);
  const meeting = root.querySelector('[data-meeting-room="4"]')!;
  expect(meeting.closest(".work-section")).toBeNull();
  expect(meeting.textContent).toContain("Sample room");
  const learned = [...root.querySelectorAll(".conversation-event-line")].find(line => line.textContent?.includes("sample-skill"));
  expect(learned?.closest(".work-section")).toBeFalsy();
  expect(root.querySelector('[data-routine="7"]')?.closest(".work-body")).not.toBeNull();
});

test("only existing routines open from grouped receipts", () => {
  const messages = [7, 8].map(id => ({
    seq: id, kind: "event" as const, text: JSON.stringify({ type: "routine", action: "updated", id, name: "Review " + id }), at_ms: T0,
  }));
  const state = { ...emptyTimelineState(), hasRoutine: (id: number) => id === 8 };
  const root = document.createElement("div");
  root.innerHTML = turnHTML(turn(1, { messages }), state, false, LOOK);
  expect(root.querySelector(".work-body .timeline-event")?.textContent).toContain("Review 7");
  expect(root.querySelector('[data-routine="7"]')).toBeNull();
  expect(root.querySelector('button[data-routine="8"]')?.textContent).toContain("Review 8");
});

test("a prerequisite the reply already states is said once", () => {
  setLocale("zh-TW");
  const missing = { resource: "searxng", requirement: "url", state: "missing", repair: "search" } as const;
  const item = turn(1, {
    status: "error", text: "請先設定搜尋服務。",
    steps: [step({ tool: "web_search", server: "Raphael", outcome: "error", reason: "not_configured", missing })],
    messages: [{ seq: 1, kind: "media", text: JSON.stringify({ missing }), at_ms: T0 }],
  });
  const root = document.createElement("div"); root.innerHTML = turnHTML(item, emptyTimelineState(), false, LOOK);
  expect(root.querySelectorAll('[data-missing-repair="search"]')).toHaveLength(1);
  expect(root.textContent).not.toContain(t("missing.search"));
  const reply = root.querySelector(".chat-message[data-reply]")!, repair = root.querySelector('.turn-prerequisites [data-missing-repair="search"]')!;
  expect(reply.compareDocumentPosition(repair) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("a reply that failed on ChatGPT's usage limit leads with Manage usage under its words, and nothing else does", () => {
  setLocale("zh-TW");
  const html = (more: Partial<AgentTurn>): HTMLElement => {
    const root = document.createElement("div"); root.innerHTML = turnHTML(turn(1, more), emptyTimelineState(), false, LOOK); return root;
  };
  const limited = (provider: string): Partial<AgentTurn> => ({ status: "error", text: "ChatGPT 的用量已達上限。", failure: { kind: "usage_limit", provider, resets_at: null } });
  for (const provider of ["chatgpt", "cli:codex"]) {
    const button = html(limited(provider)).querySelector<HTMLButtonElement>('.chat-message[data-reply] > .turn-usage > button[data-act="manage-usage"]')!;
    expect([button.textContent, button.dataset.provider]).toEqual([t("brains.manageUsage"), provider]);
  }
  expect(html(limited("openrouter")).querySelector(".turn-usage")).toBeNull();
  expect(html({ status: "error", failure: { kind: "network", provider: "chatgpt", resets_at: null } }).querySelector(".turn-usage")).toBeNull();
  expect(html({ status: "done", failure: null }).querySelector(".turn-usage")).toBeNull();
});

describe("a reply that failed for want of its subscription CLI's sign-in (R-CLI-SIGNIN-02)", () => {
  const failed = (cause: "expired" | "signed_out" | "not_installed", more: Partial<AgentTurn> = {}): Partial<AgentTurn> =>
    ({ status: "error", text: "Claude Code 的登入已過期。", failure: { kind: "auth_expired", provider: "cli:claude", resets_at: null, cause }, ...more });
  const html = (more: Partial<AgentTurn>, phase?: SigninPhase, latest = true): HTMLElement => {
    const state = emptyTimelineState();
    if (phase) state.signin.set(1, phase);
    const root = document.createElement("div");
    root.innerHTML = turnHTML(turn(1, more), state, false, { ...LOOK, signinTurnId: latest ? 1 : 2 });
    return root;
  };
  const button = (root: HTMLElement): HTMLButtonElement[] => [...root.querySelectorAll<HTMLButtonElement>(".chat-message[data-reply] > .turn-signin button")];

  test("the sentence is the core's and exactly one button follows it: 重新登入 for a session that ran out, 登入 for none", () => {
    setLocale("zh-TW");
    const expired = html(failed("expired"));
    expect(expired.querySelector(".chat-message[data-reply] .message-text")?.textContent).toBe("Claude Code 的登入已過期。");
    expect(button(expired).map(b => [b.textContent, b.dataset.act, b.dataset.cli, b.dataset.cause])).toEqual([["重新登入", "cli-signin", "claude", "expired"]]);
    expect(button(html(failed("signed_out"))).map(b => [b.textContent, b.dataset.act])).toEqual([["登入", "cli-signin"]]);
    expect(expired.textContent).not.toContain("還沒登入或缺少金鑰");
    expect(expired.querySelector(".turn-signin .signin-note")).toBeNull();
  });

  test("a CLI that is not installed offers its install guide, for whichever CLI it is", () => {
    setLocale("zh-TW");
    for (const cli of ["claude", "codex", "gemini", "cursor", "copilot"]) {
      const root = html({ ...failed("not_installed"), failure: { kind: "unknown", provider: `cli:${cli}`, resets_at: null, cause: "not_installed" } });
      expect(button(root).map(b => [b.textContent, b.dataset.act, b.dataset.cli])).toEqual([[t("brains.install"), "cli-install", cli]]);
    }
  });

  test("the window waiting for the sign-in says to finish there and offers 取消, a closed one says so and leaves the button", () => {
    setLocale("zh-TW");
    const waiting = html(failed("expired"), "waiting");
    expect(waiting.querySelector(".turn-signin .signin-note")?.textContent).toBe(t("brains.signinWaiting"));
    expect(button(waiting).map(b => [b.textContent, b.dataset.act])).toEqual([[t("common.cancel"), "cli-signin-cancel"]]);
    const stopped = html(failed("expired"), "stopped");
    expect(stopped.querySelector(".turn-signin .signin-note")?.textContent).toBe(t("brains.signinFailed"));
    expect(button(stopped).map(b => [b.textContent, b.dataset.act])).toEqual([["重新登入", "cli-signin"]]);
    const done = html(failed("expired"), "done");
    expect(done.querySelector(".turn-signin .signin-note")?.textContent).toBe(t("brains.signinDone"));
    expect(button(done)).toHaveLength(0);
  });

  test("only the newest answered reply carries it, and only a subscription CLI's own failure", () => {
    setLocale("zh-TW");
    expect(html(failed("expired"), undefined, false).querySelector(".turn-signin")).toBeNull();
    expect(html(failed("expired"), "waiting", false).querySelector(".turn-signin")).not.toBeNull();
    expect(html({ status: "done", failure: null }).querySelector(".turn-signin")).toBeNull();
    expect(html({ ...failed("expired"), status: "done" }).querySelector(".turn-signin")).toBeNull();
    expect(html({ status: "error", failure: { kind: "auth_expired", provider: "openrouter", resets_at: null } }).querySelector(".turn-signin")).toBeNull();
    expect(html({ status: "error", failure: { kind: "auth_expired", provider: "chatgpt", resets_at: null, cause: "expired" } }).querySelector(".turn-signin")).toBeNull();
    expect(html({ status: "error", failure: { kind: "auth_expired", provider: "cli:claude", resets_at: null } }).querySelector(".turn-signin")).toBeNull();
  });

  test("every language has the words of the waiting line and of the first sign-in", () => {
    for (const locale of ["zh-TW", "en", "ja", "de", "tr"]) {
      setLocale(locale);
      for (const key of ["brains.signinWaiting", "brains.signinDone", "brains.signinFailed", "brains.signinFirst"] as const) expect(t(key).trim()).not.toBe("");
    }
  });
});

const visible = (html: string): string =>
  html.replace(/<span class="sr">.*?<\/span>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

const running = (over: Partial<AgentTask> = {}): AgentTask => ({ id: 41, state: "running", started_at_ms: T0, finished_at_ms: null, ...over });

test("a spoken answer with public progress shows its answer after the work line", () => {
  const spoken = turn(7, { text: "下午兩點有專案會議。", messages: [{ seq: 1, kind: "progress", text: "《告。正在查看今天下午的行程。》", at_ms: T0 + 500 }] });
  const html = turnHTML(spoken, emptyTimelineState(), false, { face: () => "" });
  expect(visible(html)).toContain("下午兩點有專案會議。");
  expect(html.indexOf("work-section")).toBeGreaterThan(html.indexOf("下午兩點有專案會議。"));
  const stopped = turnHTML({ ...spoken, status: "running", text: "" }, emptyTimelineState(), false, { face: () => "" });
  expect(stopped).not.toContain('class="ans"');
});

test("a live turn renders public replies while unfinished work receipts stay out of the thread", () => {
  const html = turnHTML(turn(1, { status: "running", text: "", steps: THREE, messages: [
    { seq: 1, kind: "progress", text: "I will check the examples.", at_ms: T0 },
    { seq: 2, kind: "event", text: "Example saved", at_ms: T0 },
    { seq: 3, kind: "reply", text: "Your turn?", at_ms: T0 },
  ] }), emptyTimelineState(), false, { face: () => "" });
  expect(html).toContain('data-tooltip="I will check the examples."');
  expect(html).not.toContain("Example saved");
  expect(html).not.toContain('class="sys event-line"');
  expect(html).not.toContain('class="work-sentences"');
  expect(html).not.toContain('class="work-time"');
  expect(html).toContain('class="live-presence"');
  expect(html).not.toContain("steps-line");
  expect(html).not.toContain("Google Calendar");
});

test("a live turn broken by a turn that came while it worked keeps its live line and later words in the stretch after it", () => {
  const work = turn(1, { status: "running", text: "", messages: [
    { seq: 1, kind: "reply", text: "Before the exchange", at_ms: T0 + 1_000 },
    { seq: 2, kind: "progress", text: "Running cd on the computer", at_ms: T0 - 4_000, after_turn_id: 2 },
    { seq: 3, kind: "reply", text: "After the exchange", at_ms: T0 - 5_000, after_turn_id: 2 },
  ] });
  const before = turnHTML(work, emptyTimelineState(), false, { ...LOOK, part: { until: 2 } });
  const after = turnHTML(work, emptyTimelineState(), false, { ...LOOK, part: { from: 2, after: 2 } });
  expect(visible(before)).toContain("Before the exchange");
  expect(visible(before)).not.toContain("After the exchange");
  expect(before).toContain("owner-message");
  expect(before).not.toContain('class="live-presence"');
  expect(visible(after)).toContain("After the exchange");
  expect(visible(after)).not.toContain("Before the exchange");
  expect(after).not.toContain("owner-message");
  expect(after).toContain('data-tooltip="Running cd on the computer"');
  expect(after).toContain('data-after="2"');
});

test("a turn whose answer draws nothing counts as the owner's words alone, so what the owner adds joins them", () => {
  const item = (messages: TurnMessage[], status: AgentTurn["status"] = "running") => {
    document.body.innerHTML = turnHTML(turn(94, { status, text: "", messages, model: null }), emptyTimelineState(), false, { face: () => "", deferPresence: true });
    return document.querySelector(".tn")!;
  };
  const quiet = item([{ seq: 1, kind: "progress", text: "Reading the reports", at_ms: T0 }]);
  expect(quiet.classList.contains("is-owner-only")).toBe(true);
  expect(quiet.querySelector("[data-desktop-slot]")).not.toBeNull();
  expect(item([{ seq: 1, kind: "reply", text: "Here they are", at_ms: T0 }]).classList.contains("is-owner-only")).toBe(false);
});

test("an old turn without messages still renders its answer once", () => {
  const html = turnHTML(turn(1), emptyTimelineState(), false, { face: () => "" });
  expect(html.match(/class="ans"/g)).toHaveLength(1);
  expect(visible(html)).toContain("台北現在 24 度。");
  expect(html).not.toContain("《");
});

describe("an owner message with its own answer during earlier work", () => {
  const say = (seq: number, text: string, seconds: number) => ({ seq, kind: "reply" as const, text, at_ms: T0 + seconds * 1000 });
  const work = turn(2072, { source: "app", question: "Test every page", status: "superseded", text: "", steps: [step()],
    messages: [say(1, "I opened the site.", 10), { ...say(2, "I will test the whole page.", 133), after_turn_id: 2073 }] });
  const answer = turn(2073, { source: "app", question: "Also test mobile", created_at_ms: T0 + 76_000, text: "",
    messages: [say(1, "The mobile checks passed.", 145)] });
  const render = (...turns: AgentTurn[]) => {
    const list = document.createElement("ul");
    list.innerHTML = threadItems(turns, T0).map(item => item.kind === "turn"
      ? turnHTML(item.turn, emptyTimelineState(), false, { ...LOOK, part: item.part }) : "").join("");
    return list;
  };
  const messages = (list: HTMLElement) => [...list.querySelectorAll(".owner-message, .chat-message[data-reply], .exchange-event")];
  const words = (list: HTMLElement) => messages(list).map(message => message.querySelector(".message-text")?.textContent?.trim() ?? message.textContent?.trim());

  test("send now keeps earlier replies above the owner bubble and shows the work once without a stopped appearance", () => {
    const permissions: AgentTurn["permissions"] = [{ id: "unapproved", source: "ask", kind: "tool", service: "Sample",
      tool: "send", summary: "Send a review", reason: null, digest: "digest", always: false, state: "cancelled", expires_at_ms: 0 }];
    const pending = render({ ...work, status: "confirm", permissions: [{ ...permissions[0]!, state: "pending" }] },
      { ...answer, status: "queued", messages: [] });
    expect(pending.querySelectorAll("[data-permission-card]")).toHaveLength(1);
    expect(pending.querySelector('[data-id="2072"]:not([data-after]) [data-permission-card="unapproved"]')).not.toBeNull();
    const list = render({ ...work, permissions }, { ...answer, read_id: 2074 });
    expect(words(list)).toEqual(["Test every page", "I opened the site.", "I will test the whole page.", "Also test mobile", "The mobile checks passed."]);
    expect(list.querySelectorAll('[data-id="2072"] .work-section')).toHaveLength(1);
    expect(list.querySelector('[data-id="2072"] .work-sentences li')?.textContent).toBeTruthy();
    expect(list.querySelector('[data-status="cancelled"], .is-latest-failure')).toBeNull();
    expect(list.querySelector(".permission-card")).toBeNull();
    expect(render({ ...work, status: "cancelled", permissions }, answer).querySelector(".permission-card")).toBeNull();
  });

  test("stored arrival places later replies below the owner bubble even when the clock says otherwise", () => {
    const list = render({ ...work, status: "done" }, { ...answer, created_at_ms: T0 + 140_000 });
    expect(words(list)).toEqual(["Test every page", "I opened the site.", "Also test mobile", "I will test the whole page.", "The mobile checks passed."]);
    expect(list.querySelectorAll('[data-id="2073"]')).toHaveLength(2);
    expect(list.querySelectorAll('[data-id="2073"] .owner-message')).toHaveLength(1);
    const ended = render({ ...work, status: "done", messages: [work.messages![0]!, say(2, "I will test the whole page.", 133)] }, { ...answer, created_at_ms: T0 + 140_000 });
    expect(words(ended)).toEqual(["Test every page", "I opened the site.", "I will test the whole page.", "Also test mobile", "The mobile checks passed."]);
    expect(ended.querySelectorAll('[data-id="2073"]')).toHaveLength(1);
    const waited = render({ ...work, status: "done", messages: work.messages?.slice(0, 1) }, answer);
    expect(words(waited)).toEqual(["Test every page", "I opened the site.", "Also test mobile", "The mobile checks passed."]);
    expect(waited.querySelectorAll('[data-id="2073"]')).toHaveLength(1);
  });

  test("a queued owner bubble keeps its actions below later replies and the live line", () => {
    const list = render({ ...work, status: "running" }, { ...answer, status: "queued", messages: [] });
    expect(words(list)).toEqual(["Test every page", "I opened the site.", "I will test the whole page.", "Also test mobile"]);
    expect(list.querySelector('[data-id="2073"] .bubble + .queued-actions .queued-send-now')).not.toBeNull();
    expect(list.querySelectorAll(".live-presence")).toHaveLength(1);
    expect(list.lastElementChild?.previousElementSibling?.querySelector(".live-presence")).not.toBeNull();
    expect(list.querySelectorAll('[data-id="2073"]')).toHaveLength(1);
  });

  test("owner input, a colleague exchange and an independent owner message each come before the later work", () => {
    const input = turn(2073, { created_at_ms: T0 + 30_000, question: "Keep the screenshots", route: "owner_input", text: "" });
    const exchange = turn(2074, { created_at_ms: T0 + 40_000, scope: "exchange", route: "exchange", source: "member", peer_id: 3 });
    const busy = { ...work, status: "running", messages: work.messages?.map(message => message.seq === 2 ? { ...message, after_turn_id: 2075 } : message) };
    const list = render(busy, input, exchange, { ...answer, id: 2075 });
    expect(messages(list).map(message => message.closest(".tn")?.getAttribute("data-id"))).toEqual(["2072", "2072", "2073", "2074", "2075", "2072", "2075"]);
    expect(list.querySelector('[data-id="2072"][data-after="2075"] .live-presence')).not.toBeNull();
    const onlyProgress = render({ ...work, status: "running",
      messages: [say(1, "I opened the site.", 10), { ...say(2, "Checking the whole page", 133), kind: "progress", after_turn_id: 2073 }] }, answer);
    const presence = onlyProgress.querySelector('[data-id="2072"][data-after="2073"] .live-presence');
    expect(presence?.textContent).toContain("Checking the whole page");
    expect(presence?.closest(".tn")?.nextElementSibling?.textContent).toContain("The mobile checks passed.");
  });
});

test("a reply carries no play control or transcript, even when stored data still has legacy voice memo fields", () => {
  const html = turnHTML(turn(1, { voice_memo: true, voice_memo_state: "playing" } as Partial<AgentTurn>), emptyTimelineState(), false, { face: () => "" });
  expect(html).toContain("台北現在 24 度。");
  expect(html).not.toMatch(/memo|data-act="play|aria-pressed/i);
});

test("Raphael's stored replies and progress read plainly in the window", () => {
  const html = turnHTML(turn(1, { status: "done", messages: [
    { seq: 1, kind: "progress", text: "《告。正在查看今天下午的行程。》", at_ms: T0 },
    { seq: 2, kind: "reply", text: "《答。下午兩點有專案會議，", at_ms: T0 + 1 },
    { seq: 3, kind: "reply", text: "記得帶《三體》。》", at_ms: T0 + 2 },
  ] }), emptyTimelineState(), false, { face: () => "" });
  const answers = [...html.matchAll(/<div class="ans"><div class="message-text">([\s\S]*?)<\/div>/g)].map(([, inner]) => visible(inner));
  expect(answers).toEqual(["下午兩點有專案會議，", "記得帶《三體》。"]);
  expect(visible(html)).toContain("正在查看今天下午的行程。");
  expect(visible(html)).not.toMatch(/《[答告]/);
});

test.each([false, true])("a durable receipt renders outside assistant bubbles with public messages=%s", (hasMessages) => {
  const messages = hasMessages ? [{ seq: 1, kind: "reply" as const, text: "已轉交。", at_ms: T0 }] : [];
  const html = turnHTML(turn(1, { messages, handoffs: [{ task_id: 42, source_turn_id: 1, work_turn_id: 2,
    member_id: 3, member_name: "小晴", from_member_id: 0, stage_id: "report", mode: "work", state: "queued",
    reason: null, created_at_ms: T0, ready_at_ms: T0, dispatch_policy: "immediate", result: "", evidence: [] }] }),
    emptyTimelineState(), false, { face: () => "" });
  expect(html.match(/data-handoff="42"/g)).toHaveLength(1);
  expect(html.indexOf('class="btn event-open handoff-event"')).toBeLessThan(html.indexOf('class="ra"'));
  expect(visible(html)).toContain("與 小晴 的 1 則訊息");
});

test("an unknown tool connection has the generic app mark with its accessible name, never an initial", () => {
  const html = stepHTML(step({ server: "Files", tool: "list" }), false);
  expect(html).toContain(`<span class="step-ic" role="img" aria-label="Files" title="Files">${genericGlyph()}</span>`);
  expect(html).not.toContain(">F<");
  expect(html).not.toContain('class="step-ic letter"');
});

describe("a step in words", () => {
  test("Raphael's own lookups and commands have words of their own, in the language of the window", () => {
    expect(stepTitle(step({ tool: "weather" }))).toBe("查天氣");
    expect(stepTitle(step({ tool: "web_search" }))).toBe("搜尋網路");
    expect(stepTitle(step({ kind: "command", tool: "volume_mute", server: null }))).toBe("靜音");
    expect(stepTitle(step({ tool: null, server: null, outcome: "blocked" }))).toBe("沒有提供的工具");
    expect(stepToolTip(step({ tool: "weather" }))).toBe("");
    expect(stepToolTip(step({ kind: "command", tool: "volume_mute", server: null }))).toBe("");
    setLocale("en");
    expect(stepTitle(step({ tool: "weather" }))).toBe("Weather");
    for (const [tool, title] of [["stock_quote", "Stock quotes"], ["finance_card", "Finances"], ["sports_scores", "Scores"],
      ["show_items", "Products, shipments and places"], ["show_trip", "Travel and events"]]) {
      expect(stepTitle(step({ tool })), tool).toBe(title);
      expect(stepToolTip(step({ tool })), tool).toBe("");
    }
  });

  test("a service's tool is the service and whether it read or changed, never its English name", () => {
    const tools: [string, string, string][] = [
      ["notion-create_page", "Notion", "Notion：修改"],
      ["notion-search", "Notion", "Notion：讀取"],
      ["list_issues", "GitHub", "GitHub：讀取"],
      ["createPages", "Notion", "Notion：修改"],
      ["getMe", "Telegram", "Telegram：讀取"],
      ["create-event", "Google Calendar", "Google Calendar：修改"],
      ["frobnicate", "Odd", "Odd：修改"],
    ];
    for (const [tool, server, title] of tools) {
      expect(stepTitle(step({ tool, server })), tool).toBe(title);
      expect(stepToolTip(step({ tool, server })), tool).toBe(tool);
    }
    expect(stepTitle(step({ kind: "command", tool: "something_new", server: null }))).toBe("操作這台電腦");
    expect(stepToolTip(step({ kind: "command", tool: "something_new", server: null }))).toBe("something_new");
    expect(stepTitle(step({ tool: "get_news" }))).toBe("讀取");
    setLocale("en");
    expect(stepTitle(step({ tool: "list_issues", server: "GitHub" }))).toBe("GitHub: read");
    expect(stepTitle(step({ tool: "create_issue", server: "GitHub" }))).toBe("GitHub: change");
    setLocale("ja");
    expect(stepTitle(step({ tool: "list_issues", server: "GitHub" }))).toBe("GitHub：読み取り");
  });

  test("a tool of the app's own names nobody: every member has them as much as Raphael, so a row never says Raphael did it", () => {
    const own: [string, string][] = [
      ["routine_update", "修改"], ["routine_create", "修改"], ["set_my_job", "修改"], ["member_create", "修改"],
      ["session_search", "讀取"], ["self_check", "讀取"], ["team_overview", "讀取"], ["raphael_help", "讀取"],
      ["memory_read", "讀取"], ["routine_list", "讀取"], ["read_attachment", "讀取"], ["web_read", "讀取"],
      ["ask_member", "詢問同事"],
    ];
    for (const [tool, title] of own) {
      const row = step({ tool });
      expect(stepTitle(row), tool).toBe(title);
      expect(stepTitle(row), tool).not.toContain("拉斐爾");
      const html = stepHTML(row, false);
      expect(html, tool).not.toContain("拉斐爾");
      expect(html, tool).toContain('<span class="step-ic" aria-hidden="true">');
    }
    expect(stepPlace(step({ tool: "routine_update" }))).toBe("");
    expect(stepHTML(step({ tool: "routine_update" }), false)).toContain(ico("pencil"));
    expect(stepHTML(step({ tool: "ask_member" }), false)).toContain(ico("chat"));
    expect(stepHTML(step({ tool: "session_search" }), false)).toContain(ico("search"));
    expect(stepTitle(step({ tool: "search", server: "Notion" }))).toBe("Notion：讀取");
    expect(stepHTML(step({ tool: "search", server: "Notion" }), false)).toContain('aria-label="Notion"');
    setLocale("en");
    expect(stepTitle(step({ tool: "routine_update" }))).toBe("Change");
    expect(stepTitle(step({ tool: "session_search" }))).toBe("Read");
    expect(stepTitle(step({ tool: "ask_member" }))).toBe("Ask a colleague");
    setLocale("ja");
    expect(stepTitle(step({ tool: "routine_update" }))).toBe("変更");
    expect(stepTitle(step({ tool: "session_search" }))).toBe("読み取り");
  });

  test("a step's line shows the words and keeps the tool's own name only in its tooltip", () => {
    const html = stepsHTML(turn(9, { steps: [step({ tool: "list_issues", server: "GitHub" })] }), emptyTimelineState());
    expect(html).toContain('<span class="step-t" title="list_issues">GitHub：讀取</span>');
    expect(visible(html)).not.toContain("list_issues");
    expect(visible(html)).not.toMatch(/List issues/i);
  });

  test("read or change is told by the name's first word, as the connections group them", () => {
    expect(toolAccess("search_issues")).toBe("read");
    expect(toolAccess("fetchPage")).toBe("read");
    expect(toolAccess("HTTPGet")).toBe("write");
    expect(toolAccess("update_page")).toBe("write");
    expect(toolAccess("github.list_repos", "GitHub")).toBe("read");
    expect(toolAccess("")).toBe("write");
  });

  test("a failure says why in a few words, from its kind; an unknown kind is a plain error", () => {
    expect(reasonText(step({ outcome: "error", reason: "auth" }))).toBe("登入或金鑰尚未就緒，請到側欄的「連結應用程式」開啟對應應用程式並完成登入設定。");
    expect(reasonText(step({ outcome: "error", reason: "bad_arguments" }))).toBe("參數錯誤");
    expect(reasonText(step({ outcome: "timeout", reason: null }))).toBe("服務無回應");
    expect(reasonText(step({ outcome: "error", reason: "something new" }))).toBe("目前無法確認失敗原因，請保留原對話並重新嘗試一次，若仍失敗請回報問題。");
    expect(reasonText(step())).toBe("");
  });

  test("a file that is there and cannot be read is told apart from one that is not there", () => {
    expect(reasonText(step({ outcome: "error", reason: "unreadable" }))).toBe("檔案在，但讀不了：可能是資料夾、受保護，或正被其他程式使用。");
    expect(reasonText(step({ outcome: "error", reason: "not_found" }))).not.toBe(reasonText(step({ outcome: "error", reason: "unreadable" })));
    setLocale("en");
    expect(reasonText(step({ outcome: "error", reason: "unreadable" }))).toBe("The file is there but cannot be read: it may be a folder, protected, or in use by another program.");
  });

  test("durations read as people say them", () => {
    expect(formatDuration(420)).toBe("0.4 秒");
    expect(formatDuration(2_340)).toBe("2.3 秒");
    expect(formatDuration(42_000)).toBe("42 秒");
    expect(formatDuration(72_000)).toBe("1 分 12 秒");
    expect(formatDuration(12)).toBe("<0.1 秒");
    expect(formatDuration(-5)).toBe("<0.1 秒");
    expect(formatDuration(60)).toBe("0.1 秒");
  });
});

describe("running a task that did not finish again", () => {
  const ended = (state: string): AgentTurn => turn(5, { task: running({ id: 52, state, finished_at_ms: T0 + 5_000 }), steps: [step()] });

  test("a real bordered button for a task that was interrupted, stopped, out of a limit or failed", () => {
    for (const state of ["interrupted", "cancelled", "limit", "failed"]) {
      const html = stepsHTML(ended(state), emptyTimelineState());
      expect(html, state).toContain('<button type="button" class="btn sm rerun" data-act="rerun" data-task="52">重新執行</button>');
    }
  });

  test("none for a task that is done, one that is under way, or a turn with no task", () => {
    for (const task of [running({ id: 52, state: "done", finished_at_ms: T0 + 5_000 }), running({ id: 52 }), running({ id: 52, state: "queued" }), null]) {
      expect(stepsHTML(turn(5, { task, steps: [step()] }), emptyTimelineState())).not.toContain("rerun");
    }
  });

  test("a mark is dropped when its task is no longer shown, so a reused id starts fresh", () => {
    const state = emptyTimelineState();
    state.rerunning.add(52);
    state.rerunning.add(7);
    forgetReruns(state, [ended("failed")]);
    expect([...state.rerunning]).toEqual([52]);
    forgetReruns(state, []);
    expect(state.rerunning.size).toBe(0);
  });

  test("in the language of the window", () => {
    setLocale("en");
    expect(stepsHTML(ended("limit"), emptyTimelineState())).toContain(">Run again</button>");
    setLocale("ja");
    expect(stepsHTML(ended("limit"), emptyTimelineState())).toContain(">もう一度実行</button>");
  });

  test("the button of a task being started again is off", () => {
    const state = emptyTimelineState();
    state.rerunning.add(52);
    expect(stepsHTML(ended("failed"), state)).toContain('data-task="52" disabled>');
  });
});

describe("what a turn did", () => {
  test("three steps, one failed: one closed line with the count, the time and the failure", () => {
    const t1 = turn(1, { steps: THREE });
    const state = emptyTimelineState();
    const html = stepsHTML(t1, state);
    expect(html).toContain('data-open="false"');
    expect(html).toContain('aria-expanded="false" aria-controls="steps-1"');
    expect(html).toContain('id="steps-1" inert');
    const summary = /<button[^>]*steps-sum[^>]*>.*?<\/button>/.exec(html)![0];
    expect(summary).toContain('<button type="button" class="btn steps-sum"');
    expect(visible(summary)).toBe("3 個動作 · 2.4 秒 · 1 件失敗");
    expect(summary).toContain('aria-label="3 個動作 · 2.4 秒 · 1 件失敗"');
    expect(summaryText(t1, T0).time).toBe("2.4 秒");
    expect(html.match(/class="step is-ok/g)).toHaveLength(2);
    expect(html).toContain("登入或金鑰尚未就緒，請到側欄的「連結應用程式」開啟對應應用程式並完成登入設定。");
    expect(html).toContain('role="img" aria-label="Google Calendar" title="Google Calendar"');
    expect(visible(html)).toContain("Google Calendar：修改");
    expect(visible(html)).not.toContain("create-event");
    expect(html).not.toContain('data-act="stop"');
    expect(html).not.toContain('class="steps task');
  });

  test("one thing done is one action, in each language", () => {
    expect(visible(stepsHTML(turn(1, { steps: [step()] }), emptyTimelineState()))).toMatch(/^1 個動作 · 0.4 秒/);
    setLocale("en");
    expect(visible(stepsHTML(turn(1, { steps: THREE }), emptyTimelineState()))).toMatch(/^3 actions · 2.4 ?s · 1 failed/);
    expect(visible(stepsHTML(turn(1, { steps: [step()] }), emptyTimelineState()))).toMatch(/^1 action · /);
  });

  test("a turn that did nothing has no line at all", () => {
    expect(stepsHTML(turn(1), emptyTimelineState())).toBe("");
  });

  test("the model calls that went well are the thinking between steps: not rows, not counted", () => {
    const t1 = turn(1, { steps: [step({ kind: "model", tool: null, server: null }), step(), step({ kind: "model", tool: null, server: null, outcome: "error", reason: "network" })] });
    const html = stepsHTML(t1, emptyTimelineState());
    expect(html).toContain("1 個動作");
    expect(html.match(/<li class="step/g)).toHaveLength(2);
    expect(html).toContain("連不上服務");
  });

  test("a task looking through its own tools calls no service: no row", () => {
    const t1 = turn(1, { task: running({ state: "done", finished_at_ms: T0 + 9_000 }), steps: [step({ tool: "find_tools", ms: 3 }), step({ tool: "search_issues", server: "GitHub" })] });
    const html = stepsHTML(t1, emptyTimelineState());
    expect(html.match(/<li class="step/g)).toHaveLength(1);
    expect(html).toContain("GitHub：讀取");
  });

  test("the reader's choice beats the default, which is open while a task runs and closed once done", () => {
    const state = emptyTimelineState();
    expect(stepsOpen(turn(1, { steps: THREE }), state)).toBe(false);
    expect(stepsOpen(turn(2, { task: running() }), state)).toBe(true);
    state.open.set(1, true);
    state.open.set(2, false);
    expect(stepsOpen(turn(1, { steps: THREE }), state)).toBe(true);
    expect(stepsOpen(turn(2, { task: running() }), state)).toBe(false);
    expect(stepsHTML(turn(1, { steps: THREE }), state)).toContain('data-open="true"');
    expect(stepsHTML(turn(1, { steps: THREE }), state)).not.toContain(" inert");
  });

  test("a task under way is a card: open, a turning ring, the time since it began, the step it is at and 停止", () => {
    const state = { ...emptyTimelineState(), nowMs: T0 + 42_000 };
    const html = stepsHTML(turn(3, { task: running(), steps: [step()] }), state);
    expect(html).toContain('<div class="steps task is-live" data-open="true">');
    expect(html).toContain('aria-label="進行中"');
    expect(html).toContain(`data-since="${T0}"`);
    expect(html).toContain('<span class="step-t shimmer">思考中…</span>');
    expect(html).toContain('class="spin"');
    expect(html).toContain(`<button type="button" class="btn sm stop" data-act="stop" data-task="41">${ico("stop")}停止</button>`);
    const host = document.createElement("div"); host.innerHTML = html;
    updateLiveTimes(host, state.nowMs);
    expect(visible(host.innerHTML)).toBe("進行中 42 秒 停止 查天氣 0.4 秒 思考中… 42 秒");
  });

  test("a task that waits is queued, and one that was stopped keeps what it did and says nothing of the stop (R-CHAT-STOP-02)", () => {
    expect(stepsHTML(turn(3, { task: running({ state: "queued", started_at_ms: null }) }), emptyTimelineState())).toContain("排隊中");
    const stopped = turn(3, { task: running({ state: "cancelled", finished_at_ms: T0 + 5_000 }), steps: [step()] });
    expect(summaryText(stopped, T0).lead).toBe("1 個動作");
    const html = stepsHTML(stopped, emptyTimelineState());
    expect(visible(html)).not.toMatch(/中止|停止了|已取消/);
    expect(html).not.toContain("task-mark");
    expect(html).not.toContain('data-act="stop"');
    expect(html).toContain('data-act="rerun"');
    expect(workMs(stopped, T0 + 99_000)).toBe(5_000);
    expect(summaryText(turn(3, { task: running({ state: "limit" }), steps: [step()] }), T0).lead).toBe("達到上限 · 1 個動作");
  });

  test("a call the owner's Stop cut off is not drawn as a step, and the calls that finished stay (R-CHAT-STOP-02)", () => {
    const cut = step({ tool: "web_search", outcome: "cancelled", reason: "cancelled" });
    const kept = turn(3, { steps: [step(), cut] });
    expect(shownSteps(kept)).toEqual([step()]);
    expect(stepsHTML(turn(3, { steps: [cut] }), emptyTimelineState())).toBe("");
  });

  test("a task that waits for the owner's yes says so, with a clock and 停止, and does not tick", () => {
    const html = stepsHTML(turn(3, { task: running({ state: "waiting" }), steps: [step()] }), { ...emptyTimelineState(), nowMs: T0 + 42_000 });
    expect(html).toContain('<div class="steps task" data-open="false">');
    expect(visible(html)).toMatch(/^等你處理 /);
    expect(html).toContain('<path d="' + "M");
    expect(html).not.toContain('class="spin"');
    expect(html).not.toContain("data-since");
    expect(html).toContain(`<button type="button" class="btn sm stop" data-act="stop" data-task="41">${ico("stop")}停止</button>`);
  });

  test("the visible task controls show how many owner answers are waiting", () => {
    const html = turnHTML(turn(3, { source: "app", route: "delegate", task: running({ state: "waiting", waiting_owner: 1 }) }), emptyTimelineState(), false, LOOK);
    expect(html).not.toContain('class="turn-event task-actions"');
    expect(html).not.toContain('data-act="stop"');
  });

  test("a background turn that waits for the owner does not keep thinking or ticking", () => {
    const html = turnHTML(turn(3, { source: "routine", route: "delegate", status: "running", text: "", task: running({ state: "waiting", waiting_owner: 1 }) }), emptyTimelineState(), false, LOOK);
    expect(html).not.toContain("work-time");
    expect(html).not.toContain('data-live="true"');
    expect(html).not.toContain("data-work-start");
    expect(html).not.toContain('class="think"');
  });

  test("a step that arrives is the only one that comes in moving", () => {
    const state = emptyTimelineState();
    const before = turn(3, { task: running(), steps: [step()] });
    markSeen([before], state);
    const after = turn(3, { task: running(), steps: [step(), step({ tool: "web_search" })] });
    const html = stepsHTML(after, state);
    expect(html.match(/is-new/g)).toHaveLength(1);
    expect(html).toMatch(/<li class="step is-ok is-new">.*搜尋網路/);
  });

  test("a task seen under way that is done now: its check pops in once", () => {
    const state = emptyTimelineState();
    const live = turn(3, { task: running(), steps: [step()] });
    const done = turn(3, { task: running({ state: "done", finished_at_ms: T0 + 9_000 }), steps: [step()] });
    noteTaskEnds([live], state);
    expect(stepsHTML(live, state)).not.toContain("task-check");
    noteTaskEnds([done], state);
    expect(stepsHTML(done, state)).toContain('<span class="task-check is-pop">');
    noteTaskEnds([done], state);
    expect(stepsHTML(done, state)).toContain('<span class="task-check">');
    const fresh = emptyTimelineState();
    noteTaskEnds([done], fresh);
    expect(stepsHTML(done, fresh)).not.toContain("is-pop");
  });
});

describe("停止", () => {
  test("the button says it is stopping at once, and the task's id goes to the core", async () => {
    const state = emptyTimelineState();
    let finish!: (value: { cancelled: boolean }) => void;
    const cancel = vi.fn(() => new Promise<{ cancelled: boolean }>((resolve) => (finish = resolve)));
    const asked = requestStop(state, 41, cancel);
    expect(cancel).toHaveBeenCalledWith(41);
    const html = stepsHTML(turn(3, { task: running() }), state);
    expect(html).toContain(`data-act="stop" data-task="41" disabled>${ico("stop")}正在停止…</button>`);
    finish({ cancelled: true });
    expect(await asked).toEqual({ cancelled: true });
    expect(state.stopping.has(41)).toBe(true);
  });

  test("a stop that fails, or finds nothing to stop, gives the button back", async () => {
    const state = emptyTimelineState();
    const failed = await requestStop(state, 41, () => Promise.reject(new Error("core down")));
    expect(failed.cancelled).toBe(false);
    expect(failed.error).toBeInstanceOf(Error);
    expect(state.stopping.has(41)).toBe(false);
    await requestStop(state, 41, () => Promise.resolve({ cancelled: false }));
    expect(state.stopping.has(41)).toBe(false);
  });

  test("the page follows a turn or a task, and nothing else of the app", () => {
    expect(wantsRefresh({ type: "AgentTurn", turn_id: 3 })).toBe(true);
    expect(wantsRefresh({ type: "WorkerChanged", task_id: 41, state: "running", running: true })).toBe(true);
    expect(wantsRefresh({ type: "Level", value: 0.4 })).toBe(false);
    expect(wantsRefresh({ type: "AgentQuestionClosed", id: "c-1" })).toBe(false);
  });
});

const LOOK: TurnLook = { face: (loop) => `<i class="face${loop ? " loop" : ""}"></i>` };

test("every message keeps the moment it was sent, and a reply without one says none", () => {
  const messages: TurnMessage[] = [
    { seq: 1, kind: "reply", text: "First part.", at_ms: T0 + 60_000 },
    { seq: 2, kind: "media", text: JSON.stringify({ type: "image", url: "https://pics.test/one.png" }), at_ms: T0 + 90_000 },
    { seq: 3, kind: "reply", text: "Second part.", at_ms: T0 + 120_000 },
  ];
  const times = (more: Partial<AgentTurn>): (string | undefined)[] => {
    document.body.innerHTML = turnHTML(turn(71, more), emptyTimelineState(), false, LOOK);
    return [...document.querySelectorAll<HTMLElement>(".chat-message")].map(message => message.dataset.at);
  };
  expect(times({ messages, text: "Second part." })).toEqual([0, 60_000, 120_000, 90_000].map(late => String(T0 + late)));
  expect(times({ messages: [] })).toEqual([String(T0), undefined]);
  document.body.innerHTML = pendingTurnHTML("Question", "text", LOOK, [], { id: "press-1", time: T0 });
  expect(document.querySelector<HTMLElement>(".owner-message")!.dataset.at).toBe(String(T0));
});

describe("a turn", () => {
  test("a question asked of a colleague is one 與 X 的 2 則訊息 line naming the colleague, keeping what was said for their conversation", () => {
    const asked = { task_id: null, source_turn_id: 5, work_turn_id: 9, member_id: 0, member_name: "", from_member_id: 4,
      stage_id: "", mode: "consult" as const, state: "done", reason: null, created_at_ms: T0, ready_at_ms: T0,
      dispatch_policy: "immediate" as const, result: "新品代號是 NX-1。", request: "新品代號是什麼？", evidence: [] };
    const look: TurnLook = { ...LOOK, memberName: (id) => (id === 4 ? "PM" : "拉斐爾"), memberFace: () => "<i></i>" };
    const html = turnHTML(turn(5, { handoffs: [asked] }), emptyTimelineState(), false, look);
    expect(html).toContain('data-handoff="x9"');
    expect(html).toContain('data-act="peer-chat"');
    expect(visible(html)).toContain("與 拉斐爾 的 2 則訊息");
    expect(visible(html)).not.toContain("新品代號是什麼？");
    expect(visible(html)).not.toContain("主人");
  });

  test("the person on the right without 「」 with where and when; Raphael on the left with its face and plain words", () => {
    const html = turnHTML(turn(5), emptyTimelineState(), false, LOOK);
    expect(html).not.toContain('class="me-src"');
    expect(html).toContain('data-owner-act="own"');
    expect(html).toContain('<div class="bubble"><div class="message-text"><p>台北天氣如何，順便記到行事曆</p></div><button');
    expect(html).not.toContain('class="ra-face"');
    expect(html).not.toContain("查看過程");
    expect(html).toContain('class="work-meta">GPT-6 Luna · US$0.0012');
    expect(html).toContain('<div class="ans"><div class="message-text"><p>台北現在 24 度。</p>');
    expect(html).not.toContain("tn-foot");
  });

  test("source data stays available but no source marks are drawn", () => {
    for (const source of ["voice", "telegram", "app"]) {
      const message = turn(5, { source });
      const html = turnHTML(message, emptyTimelineState(), false, LOOK);
      expect(sourceOf(message)).toBe(source);
      expect(html).not.toContain('class="me-src"');
      expect(pendingTurnHTML("Pending", source, LOOK)).not.toContain('class="me-src"');
    }
  });

  test("an address in the owner's words is a chip with its mark, in the sent and the pending bubble, and in the reply that names it", () => {
    const mentions: MentionTarget[] = [{ name: "Notion", kind: "app", mark: () => "<svg></svg>" }, { name: "小森", kind: "member", mark: () => "<i></i>" }];
    const look: TurnLook = { ...LOOK, mentions };
    const asked = turn(5, { question: "請 @Notion 整理，再問 @小森。 @Nobody 不算", text: "好的 @Notion 已整理" });
    const html = turnHTML(asked, emptyTimelineState(), false, look), bubble = html.slice(html.indexOf('<div class="bubble">'), html.indexOf('class="ra"'));
    expect(bubble.match(/class="mention-chip" data-mention="(app|member)"/g)).toEqual(['class="mention-chip" data-mention="app"', 'class="mention-chip" data-mention="member"']);
    expect(bubble.replace(/<[^>]+>/g, "")).toContain("請 @Notion 整理，再問 @小森。 @Nobody 不算");
    expect(html.slice(html.indexOf('class="ra"')).match(/class="mention-chip" data-mention="app"/g)).toHaveLength(1);
    expect(pendingTurnHTML("問 @小森", "app", look).match(/class="mention-chip"/g)).toHaveLength(1);
    expect(turnHTML(asked, emptyTimelineState(), false, LOOK)).not.toContain("mention-chip");
  });

  test("a member a reply writes with @ has its face and colour in a bold line and a list, and the same name written without @ stays plain words", () => {
    const mentions: MentionTarget[] = [{ name: "Notion管理員", kind: "member", accent: "#3a7", mark: () => "<i></i>" }, { name: "Notion", kind: "app", mark: () => "<svg></svg>" }];
    const said = turn(5, { question: "整理好了嗎", text: "**2. 會議紀錄已由 @Notion管理員 清理完成**\n\n- 問過 @Notion管理員\n- 研究員／Notion管理員 那句\n\n`@Notion管理員`" });
    const host = document.createElement("div");
    host.innerHTML = turnHTML(said, emptyTimelineState(), false, { ...LOOK, mentions });
    const reply = host.querySelector(".ra")!;
    expect([...reply.querySelectorAll(".mention-chip")].map(chip => [chip.closest("strong, li")?.tagName ?? "", chip.textContent])).toEqual([["STRONG", "@Notion管理員"], ["LI", "@Notion管理員"]]);
    expect(reply.querySelector<HTMLElement>(".mention-chip")!.style.getPropertyValue("--mention-accent")).toBe("#3a7");
    expect(reply.querySelector(".mention-name")).toBeNull();
    expect(reply.textContent).toContain("研究員／Notion管理員 那句");
    host.innerHTML = turnHTML(said, emptyTimelineState(), false, LOOK);
    expect(host.querySelector(".mention-chip")).toBeNull();
  });

  test("a teammate the reply marks with its member link has its face and colour in a bold line and a list, and a name without the link or with an unknown id stays plain words", () => {
    const mentions: MentionTarget[] = [{ id: 12, name: "工程師", kind: "member", accent: "#3a7", mark: () => "<i></i>" }, { id: 4, name: "Notion", kind: "app", mark: () => "<svg></svg>" }];
    const said = turn(5, { question: "誰要查證", text: "**要等 [工程師](member:12) 查證**\n\n- 研究員／工程師 那句\n- [蒼影](member:99) 不在名單上\n- [Notion](member:4)" });
    const host = document.createElement("div");
    host.innerHTML = turnHTML(said, emptyTimelineState(), false, { ...LOOK, mentions });
    const reply = host.querySelector(".ra")!;
    expect([...reply.querySelectorAll<HTMLElement>(".mention-name")].map(name => [name.closest("strong, li")?.tagName ?? "", name.textContent, name.style.getPropertyValue("--mention-accent")])).toEqual([["STRONG", "工程師", "#3a7"]]);
    expect(reply.querySelector(".mention-name > .mention-ico i")).not.toBeNull();
    expect(reply.querySelector("a")).toBeNull();
    expect(reply.textContent).toContain("研究員／工程師 那句");
    expect(reply.textContent).toContain("蒼影 不在名單上");
    expect(reply.textContent).not.toContain("member:");
    host.innerHTML = turnHTML(said, emptyTimelineState(), false, LOOK);
    expect(host.querySelector(".mention-name")).toBeNull();
    expect(host.querySelector(".ra")!.textContent).toContain("要等 工程師 查證");
  });

  test("while its task runs Raphael's face moves; a turn not asked aloud has no bubble", () => {
    expect(turnHTML(turn(5, { task: running() }), emptyTimelineState(), false, LOOK)).toContain('<i class="face loop">');
    expect(turnHTML(turn(5, { question: " " }), emptyTimelineState(), false, LOOK)).not.toContain("bubble");
  });

  test("a detail shares the reply's collapsed work action", () => {
    const closed = turnHTML(turn(5, { detail: "更多" }), emptyTimelineState(), false, LOOK);
    expect(closed).not.toContain('data-act="thinking"');
    expect(closed).toContain('id="work-5" hidden');
    expect(closed).toContain('<pre class="failure-detail">更多</pre>');
    const state = emptyTimelineState(); state.thinkingOpen.set(5, true);
    expect(turnHTML(turn(5, {detail:"更多"}), state, false, LOOK)).toContain('id="work-5"><');
  });

  test("the words looked for are marked in the question, the answer and the detail", () => {
    const html = turnHTML(turn(5, { detail: "台北晚上轉晴" }), emptyTimelineState(), true, { ...LOOK, query: "台北" });
    expect(html.match(/<mark>台北<\/mark>/g)).toHaveLength(3);
  });

  test("everything that came from outside is escaped, steps too", () => {
    const evil = '<img src=x onerror="alert(1)">';
    const html = turnHTML(turn(5, { question: evil, text: evil, detail: evil, model: evil, steps: [step({ tool: evil, server: evil, outcome: "error" })] }), emptyTimelineState(), true, { ...LOOK, query: "img" });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;");
  });

  test("a turn that is not in the history yet: the words typed, or a shimmer for words being heard, and Raphael thinking", () => {
    const typed = pendingTurnHTML("明天會下雨嗎？", "app", LOOK);
    expect(typed).toContain('<div class="bubble"><div class="message-text"><p>明天會下雨嗎？</p></div><button');
    expect(typed).toContain('<i class="face loop">');
    expect(typed).toContain('class="live-presence"');
    expect(pendingTurnHTML(null, "voice", LOOK)).toContain('<span class="shimmer">正在辨識…</span>');
    expect(pendingTurnHTML("<b>", "app", LOOK)).toContain("&lt;b&gt;");
  });

  test.each(["openai/gpt-6-luna", "cli:claude:sonnet", "cli:codex", "cli:gemini"])("a %s member turn with thinking, progress, media cards, event chip, and multiple replies renders in order without duplicating turn.text", (model) => {
    const messages = [
      { seq: 1, kind: "thinking" as const, text: "主人想看今天的 Example News 新聞與相關影片，先檢索重點報導。", at_ms: T0 + 1_000 },
      { seq: 2, kind: "progress" as const, text: "先幫你找今天的 Example News 重點新聞。", at_ms: T0 + 2_000 },
      { seq: 3, kind: "thinking" as const, text: "已找到新聞頁面與 YouTube 報導影片，整理成卡片附上。", at_ms: T0 + 4_000 },
      {
        seq: 4,
        kind: "media" as const,
        text: JSON.stringify({
          type: "link",
          url: "https://news.example.test/articles/sample-project.html",
          title: "範例團隊公布季度進度 下一階段測試即將展開",
          site: "Example News",
          description: "範例團隊今日公布專案進度，並安排下一階段的功能測試。",
          thumbnail: "https://news.example.test/articles/sample-thumb.jpg",
          embed: null,
        }),
        at_ms: T0 + 4_500,
      },
      {
        seq: 5,
        kind: "media" as const,
        text: JSON.stringify({
          type: "video",
          url: "https://www.youtube.com/watch?v=SampleVid01",
          title: "Example News サンプル解説：開発計画の進め方",
          site: "YouTube · Example News",
          description: "記者解説動画",
          thumbnail: null,
          embed: "https://www.youtube.com/embed/SampleVid01",
        }),
        at_ms: T0 + 5_000,
      },
      { seq: 6, kind: "event" as const, text: "已建立例行任務：每天 08:00 · 範例晨報", at_ms: T0 + 5_500 },
      { seq: 7, kind: "reply" as const, text: "以上是今天 Example News 的頭條新聞與解說影片。", at_ms: T0 + 6_000 },
      { seq: 8, kind: "reply" as const, text: "我也幫你設好每天早上 08:00 的範例晨報例行任務了，需要查看哪一項進度隨時跟我說！", at_ms: T0 + 6_500 },
    ];
    const runningHtml = turnHTML(
      turn(20, { model, status: "running", text: "不該重複出現的文字", detail: "不該出現的詳細", messages }),
      emptyTimelineState(),
      false,
      LOOK,
    );
    expect(runningHtml).not.toContain('class="work-section think-box');
    expect(runningHtml).not.toContain('data-act="thinking"');
    expect(runningHtml).not.toContain("work-toggle");
    expect(runningHtml).toContain('class="live-action shimmer"');
    expect(runningHtml).toContain("先幫你找今天的 Example News 重點新聞。");

    const doneHtml = turnHTML(
      turn(20, { model, status: "done", text: "不該重複出現的文字", detail: "不該出現的詳細", messages }),
      emptyTimelineState(),
      false,
      LOOK,
    );
    expect(doneHtml.match(/class="work-section think-box/g)).toHaveLength(1);
    expect(doneHtml).not.toContain('data-act="thinking"');
    expect(doneHtml).not.toContain("work-toggle");
    expect(doneHtml).toContain('class="work-body think-body" id="work-20" hidden');
    expect(doneHtml).toContain('data-media-type="link"');
    expect(doneHtml).toContain("範例團隊公布季度進度 下一階段測試即將展開");
    expect(doneHtml).toContain('data-media-type="video"');
    expect(doneHtml).toContain('src="https://www.youtube.com/embed/SampleVid01"');
    expect(doneHtml).toContain('data-act="open-url" data-url="https://news.example.test/articles/sample-project.html"');
    expect(doneHtml).toContain("在網站開啟");
    expect(doneHtml).toContain("已建立例行任務：每天 08:00 · 範例晨報");
    expect(doneHtml).toContain("以上是今天 Example News 的頭條新聞與解說影片。");
    expect(doneHtml).toContain("我也幫你設好每天早上 08:00 的範例晨報例行任務了");
    expect(doneHtml).not.toContain("不該重複出現的文字");
    expect(doneHtml).not.toContain("不該出現的詳細");
  });

  test("media cards support image lightbox buttons, direct video players, and inline PDF viewers while rejecting unsafe URLs", () => {
    const html = turnHTML(
      turn(21, {
        status: "done",
        messages: [
          {
            seq: 1,
            kind: "media",
            text: JSON.stringify({
              type: "image",
              url: "https://example.com/chart.png",
              title: "匯率走勢圖",
              site: "Example News",
            }),
            at_ms: T0 + 1_000,
          },
          {
            seq: 2,
            kind: "media",
            text: JSON.stringify({
              type: "video",
              url: "https://example.com/clip.mp4",
              title: "現場片段",
              site: "Example",
            }),
            at_ms: T0 + 2_000,
          },
          {
            seq: 3,
            kind: "media",
            text: JSON.stringify({
              type: "pdf",
              url: "https://example.com/report.pdf",
              title: "金融政策報告.pdf",
              site: "BOJ",
            }),
            at_ms: T0 + 3_000,
          },
          {
            seq: 4,
            kind: "media",
            text: JSON.stringify({
              type: "link",
              url: "javascript:alert(1)",
              title: "Unsafe link",
            }),
            at_ms: T0 + 4_000,
          },
        ],
      }),
      emptyTimelineState(),
      false,
      LOOK,
    );
    expect(html).toContain('data-act="lightbox" data-src="https://example.com/chart.png"');
    expect(html).toContain('<video class="media-video" preload="metadata" src="https://example.com/clip.mp4" playsinline disablepictureinpicture');
    expect(html).not.toMatch(/<video[^>]*\scontrols[\s>=]/);
    expect(html).toContain('<iframe class="media-pdf-frame" src="https://example.com/report.pdf"');
    expect(html).toContain('data-act="pdf-expand"');
    expect(html).not.toContain("javascript:alert");
  });

  test("a day heading", () => {
    expect(dayHTML("今天")).toBe('<li class="day"><span>今天</span></li>');
    expect(dayHTML("<x>")).toContain("&lt;x&gt;");
  });
});

describe("Raphael operating an app", () => {
  const computer = (tool: string | null, over: Partial<AgentStep> = {}): AgentStep =>
    step({ kind: "computer", tool, server: "Calculator", ...over });

  test("each action has its title, in each language", () => {
    const titles: Record<string, [string, string, string]> = {
      apps: ["電腦：查看視窗", "Computer: windows", "コンピューター：ウィンドウ一覧"],
      look: ["電腦：查看畫面", "Computer: look", "コンピューター：画面を確認"],
      open: ["電腦：開啟 App", "Computer: open app", "コンピューター：アプリを開く"],
      focus: ["電腦：切換視窗", "Computer: switch window", "コンピューター：ウィンドウ切替"],
      click: ["電腦：點擊", "Computer: click", "コンピューター：クリック"],
      type: ["電腦：輸入", "Computer: type", "コンピューター：入力"],
      keys: ["電腦：按鍵", "Computer: keys", "コンピューター：キー操作"],
      scroll: ["電腦：捲動", "Computer: scroll", "コンピューター：スクロール"],
      something_new: ["電腦：操作", "Computer: action", "コンピューター：操作"],
    };
    for (const [tool, [zh, en, ja]] of Object.entries(titles)) {
      setLocale("zh-TW");
      expect(stepTitle(computer(tool)), tool).toBe(zh);
      setLocale("en");
      expect(stepTitle(computer(tool)), tool).toBe(en);
      setLocale("ja");
      expect(stepTitle(computer(tool)), tool).toBe(ja);
    }
  });

  test("the tooltip is the app's name, or blank; the place is this PC; the picture is the monitor", () => {
    expect(stepToolTip(computer("click"))).toBe("Calculator");
    expect(stepToolTip(computer("click", { server: null }))).toBe("");
    expect(stepPlace(computer("click"))).toBe("這台電腦");
    const html = stepHTML(computer("click"), false);
    expect(html).toContain('aria-label="這台電腦"');
    expect(html).toContain('<span class="step-t" title="Calculator">電腦：點擊</span>');
    expect(html).toContain(ico("monitor"));
  });

  test("looking at the windows or the screen is bookkeeping when it went well, and shown when it failed", () => {
    const steps = [computer("apps"), computer("look"), computer("click"), computer("look", { outcome: "error", reason: "error" }), computer("apps", { outcome: "blocked", reason: "refused_app" })];
    const shown = shownSteps(turn(7, { steps }));
    expect(shown.map((s) => `${s.tool}:${s.outcome}`)).toEqual(["click:ok", "look:error", "apps:blocked"]);
    expect(shownSteps(turn(8, { steps: [step({ tool: "find_tools" }), step({ kind: "tool", tool: "look", server: "X" })] }))).toHaveLength(1);
  });

  test("the reasons of a refusal have words in each language", () => {
    const why = (reason: string): string => reasonText(computer("click", { outcome: "error", reason }));
    expect(["password", "handoff", "refused_app", "interrupted", "denied"].map(why)).toEqual(["密碼欄位", "這一步需要你親自完成登入、付款或系統管理員提示；完成後再回到原對話繼續。", "不允許的 App", "由你中斷", "未允許"]);
    setLocale("en");
    expect(["password", "handoff", "refused_app", "interrupted", "denied"].map(why)).toEqual(["Password field", "Complete this sign-in, payment or administrator prompt yourself, then return to the conversation.", "App not allowed", "Interrupted by you", "Not allowed"]);
    setLocale("ja");
    expect(["password", "handoff", "refused_app", "interrupted", "denied"].every((reason) => why(reason) !== "")).toBe(true);
    setLocale("zh-TW");
    expect(reasonText(step({ outcome: "error", reason: "denied" }))).toBe("這項操作未獲允許，請到側欄的「連結應用程式」確認讀寫工具與登入授權；你已拒絕的操作不會自動重試。");
  });
});


test("only owner messages have an expand action, placed inside their bubble", () => {
  const text = "A long message. ".repeat(100);
  const html = turnHTML(turn(20, { question: text, text }), emptyTimelineState(), false, LOOK);
  expect(html.match(/data-expandable="true"/g)).toHaveLength(1);
  expect(html.match(/data-act="expand-message"/g)).toHaveLength(1);
  expect(html).toMatch(/class="bubble"><div class="message-text">[\s\S]+?<\/div><button[^>]+data-act="expand-message"/);
  const reply = html.slice(html.indexOf('<div class="ra"'));
  expect(reply).not.toContain("data-expandable");
  expect(reply).not.toContain('data-act="expand-message"');
  expect(visible(reply)).toContain(text.trim());
});


test("live HTML is independent of the clock for turns, task details and pending lines", () => {
  const live = turn(71, { task: running(), messages: [{ seq: 1, kind: "reply", text: "Already replied", at_ms: T0 }] });
  const state = emptyTimelineState(); state.nowMs = T0 + 5000;
  const before = [turnHTML(live, state, false, LOOK), stepsHTML(live, state), pendingTurnHTML("Draft", "app", LOOK, [], { id: "pending", time: T0 }, state.nowMs)];
  state.nowMs += 10000;
  expect([turnHTML(live, state, false, LOOK), stepsHTML(live, state), pendingTurnHTML("Draft", "app", LOOK, [], { id: "pending", time: T0 }, state.nowMs)]).toEqual(before);
});


test("skill links and addresses stay literal and a skipped skill leaves no visible notice", () => {
  setLocale("en");
  const text = JSON.stringify({ type: "skill_unavailable", name: "code-review", reason: "archive" });
  document.body.innerHTML = turnHTML(turn(97, {
    question: "/code-review https://example.com/changes /unknown",
    text: "I reviewed what was available.",
    failure: null,
    messages: [{ kind: "event", seq: 1, text, at_ms: 1 }, { kind: "event", seq: 2, text, at_ms: 2 }],
  }), emptyTimelineState(), false, { ...LOOK, skills: new Map([["code-review", 71]]) });
  const bubble = document.querySelector(".owner-message .bubble")!;
  expect(bubble.querySelector("[data-skill='71']")?.textContent).toBe("/code-review");
  expect(bubble.querySelector("[data-act='open-url']")?.getAttribute("href")).toBe("https://example.com/changes");
  expect(bubble.querySelectorAll(".message-link")).toHaveLength(2);
  expect(bubble.textContent).toContain("/unknown");
  expect(document.querySelectorAll("[data-skill-notice], .owner-skill-notice")).toHaveLength(0);
  expect(document.body.textContent).not.toContain("Could not load");
});

describe("words first, then the cards that go with them", () => {
  const event = (seq: number, payload: object) => ({ seq, kind: "event" as const, at_ms: seq, text: JSON.stringify(payload) });
  const file = (seq: number) => ({ seq, kind: "media" as const, at_ms: seq, text: JSON.stringify({ attachment: { id: `${"b".repeat(32)}.txt`, name: "notes.txt", mime: "text/plain", size: 7 } }) });
  const reply = (seq: number, text: string) => ({ seq, kind: "reply" as const, at_ms: seq, text });
  const idea = event(1, { type: "proposal_card", proposal_id: 2, title: "Weekly summary" });
  const base: AgentTurn = { id: 61, created_at_ms: 0, question: "Look around", text: "", prefix: "", route: "answer", source: "app", session_id: "words-first", status: "running", detail: null, steps: [], task: null, messages: [] };
  const words = (turn: AgentTurn, state = emptyTimelineState()): string[] => {
    const root = document.createElement("div");
    root.innerHTML = turnHTML(turn, state, false, { face: () => "" });
    return [...root.querySelectorAll(".message-text, .me-file-t, .permission-card")].map(found => found.classList.contains("permission-card") ? "permission" : found.textContent!.trim()).slice(1);
  };

  test("a proposal made while the reply is being written waits for it, and stays once shown", () => {
    const state = emptyTimelineState();
    const done: AgentTurn = { ...base, status: "done", text: "One idea for you.", messages: [idea, reply(2, "One idea for you.")] };
    expect(words({ ...base, messages: [idea] }, state)).toEqual([]);
    expect(words(done, state)).toEqual(["One idea for you.", "Weekly summary"]);
    expect(words({ ...done, status: "running" }, state)).toEqual(["One idea for you.", "Weekly summary"]);
    expect(words({ ...done, session_id: "again", status: "running", text: "", messages: [idea] }, state)).toEqual([]);
  });

  test("a message that waited its turn holds its cards like any other once it runs", () => {
    const state = emptyTimelineState();
    words({ ...base, status: "queued" }, state);
    expect(words({ ...base, messages: [idea] }, state)).toEqual([]);
  });

  test("a file stands under the words said after it, one with none after it last, and a file alone is shown", () => {
    const said = [reply(1, "Looking."), file(2), reply(3, "Here are the notes."), reply(4, "Anything else?")];
    expect(words({ ...base, status: "done", text: "Anything else?", messages: said })).toEqual(["Looking.", "Here are the notes.", "notes.txt", "Anything else?"]);
    expect(words({ ...base, messages: said.slice(0, 2) })).toEqual(["Looking."]);
    expect(words({ ...base, status: "done", text: "Looking.", messages: said.slice(0, 2) })).toEqual(["Looking.", "notes.txt"]);
    expect(words({ ...base, status: "done", messages: [file(1)] })).toEqual(["notes.txt"]);
  });

  test("a card the work waits at shows at once, with what was held behind it", () => {
    const permission = { id: "p1", source: "ask", kind: "tool", service: "Sample", tool: "send", summary: "Send a review", reason: null, digest: "digest", always: false, state: "pending", expires_at_ms: 0 } as PermissionCard;
    expect(words({ ...base, permissions: [permission], messages: [idea] })).toEqual(["permission", "Weekly summary"]);
  });
});

test("a queued file stands directly above its actions without an empty bubble", () => {
  const attachments = [{ id: "a".repeat(32) + ".csv", name: "rows.csv", mime: "text/csv", size: 24 }];
  for (const question of ["", "  ", "Read this"]) {
    const queued = turn(92, { status: "queued", question, attachments, text: "", messages: [], model: null });
    document.body.innerHTML = turnHTML(queued, emptyTimelineState(), false, LOOK);
    const owner = document.querySelector(".owner-content")!;
    expect(owner.querySelectorAll(".bubble")).toHaveLength(question.trim() ? 1 : 0);
    expect(owner.querySelector(".me-files")?.textContent).toContain("rows.csv");
    expect(owner.querySelector(".queued-actions")?.previousElementSibling?.className).toBe(question.trim() ? "bubble" : "me-files");
    expect([...owner.querySelectorAll<HTMLButtonElement>(".queued-actions button")].map(button => button.dataset.act)).toEqual(["cancel-message", "send-now"]);
  }
});

test("connected apps and saved keys share a line with only known marks", () => {
  setLocale("en");
  const item = turn(1, { source: "connector", resumed_apps: ["sample-app"], resumed_app_names: ["Sample"], resumed_secrets: ["Other"] });
  const root = document.createElement("div");
  root.innerHTML = turnHTML(item, emptyTimelineState(), false, LOOK);
  const lines = root.querySelectorAll("[data-resumed]");
  expect(lines).toHaveLength(1);
  expect(lines[0].textContent).toBe("Connected Sample · Saved the key for Other");
  expect(lines[0].querySelector("svg, .logo-generic")).toBeNull();
  setLocale("zh-TW");
});

test("a reply that comes a quarter of an hour or more after the words before it has a line with its time above it", () => {
  const start = new Date(2026, 9, 20, 9, 0).getTime(), said = (seq: number, minutes: number) => ({ seq, kind: "reply" as const, text: `Reply ${seq}`, at_ms: start + minutes * 60_000 });
  document.body.innerHTML = turnHTML(turn(76, { created_at_ms: start, text: "", messages: [said(1, 1), said(2, 20), said(3, 21)] }), emptyTimelineState(), false, LOOK);
  const lines = [...document.querySelectorAll(".day, .ans")].map(line => line.matches(".day") ? line.tagName : line.textContent!.trim());
  expect(lines).toEqual(["Reply 1", "DIV", "Reply 2", "Reply 3"]);
  expect(document.querySelector(".day")!.textContent).toContain("9:20");
});
