// @vitest-environment happy-dom
import { recording } from "../test-support/voice";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AgentTurn, AppContext, MainEvent } from "../types";

const voice = recording();
const api = vi.hoisted(() => ({
  agentHistoryList: vi.fn(),
  membersGreet: vi.fn(async () => ({ turn_id: 1 })),
  agentHistoryClear: vi.fn(),
  agentHistorySearch: vi.fn(),
  agentAskText: vi.fn(),
  agentQuestionOpen: vi.fn(),
  agentQuestionAnswer: vi.fn(),
  ownerQuestionAnswer: vi.fn(),
  composerVoice: vi.fn(),
  workerCancel: vi.fn(),
  workerRerun: vi.fn(),
  openLink: vi.fn(),
  openExternalUrl: vi.fn(),
  pagesOpen: vi.fn(),
  pagesViewing: vi.fn(async () => ({ viewing: null })),
  usageContext: vi.fn(),
  membersSkillReport: vi.fn(),
  core: vi.fn(),
}));
vi.mock("../api", () => api);

import { writeDraftWords } from "../composer-drafts";
import { Cleared } from "../cleared";
import { installLinkOpener } from "../link-opener";
import { createAgent } from "./agent";
import { emblemTextureArrived, setAvatar } from "../avatar";
import { getLocale, setLocale, t } from "../i18n";
import { setSlimeState } from "../slime";
import * as ui from "../ui";

function turn(id: number, more: Partial<AgentTurn> = {}): AgentTurn {
  return {
    id,
    created_at_ms: Date.parse("2026-10-20T10:00:00+08:00") + id * 1000,
    question: `問題 ${id}`,
    route: "chat",
    prefix: "答",
    text: `回答 ${id}`,
    detail: null,
    status: "done",
    session_id: `press-${id}`,
    source: "voice",
    ...more,
  };
}

const page = (top: number, count: number): AgentTurn[] => Array.from({ length: count }, (_, i) => turn(top - i));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

let send: (event: MainEvent) => void = () => {};
let listeners: ((event: MainEvent) => void)[] = [];
let lastApp: AppContext;

function mount() {
  listeners = [];
  const app = lastApp = {
    go: vi.fn(),
    device: () => ({ dictation_mode: "hold" }),
    onEvent(handler: (event: MainEvent) => void) {
      send = handler;
      listeners.push(handler);
      return () => {};
    },
    undo: { begin: vi.fn() },
    cleared: new Cleared(),
  } as unknown as AppContext;
  const agent = createAgent(app);
  document.body.append(agent.el);
  agent.el.hidden = false;
  agent.show();
  return agent;
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

beforeEach(() => {
  installLinkOpener();
  document.body.innerHTML = "";
  for (const fn of Object.values(api)) fn.mockReset();
  api.core.mockResolvedValue(null);
  api.agentQuestionOpen.mockResolvedValue(null);
  api.composerVoice.mockImplementation(voice.open);
});

test("a draft change redraws Raphael's entry once through the member column", async () => {
  api.agentHistoryList.mockResolvedValue({ turns: [] });
  const agent = mount();
  await flush();
  const entry = agent.el.querySelector<HTMLElement>(".mb-col .rz-entry")!;
  const updates = vi.spyOn(entry, "setAttribute");
  const changes = () => updates.mock.calls.filter(([key]) => key === "aria-current");
  try {
    writeDraftWords("member:0:main", { text: "Unsent plan" });
    expect(changes()).toHaveLength(1);
    updates.mockClear();
    writeDraftWords("member:0:main");
    expect(changes()).toHaveLength(1);
  } finally {
    updates.mockRestore();
    writeDraftWords("member:0:main");
  }
});

function nextStep(seq: number, question: string, ...options: string[]) {
  return { kind: "event" as const, seq, at_ms: seq, text: JSON.stringify({ type: "next_step", question, options }) };
}

test("the latest finished turn shows only its last next step below the reply and sends the clicked label once", async () => {
  api.agentHistoryList.mockResolvedValue({ turns: [
    turn(2, { text: "The draft is ready.", messages: [
      nextStep(1, "An earlier question?", "Earlier answer"),
      nextStep(2, "Review <the draft>?", "Review & approve", "Revise <draft>"),
    ], steps: [{ kind: "tool", tool: "next_step", server: "Raphael", outcome: "ok", ms: 0, reason: null, at_ms: 2 }] }),
    turn(1, { messages: [nextStep(1, "An older question?", "Older answer")] }),
  ] });
  api.agentAskText.mockResolvedValue(undefined);
  const agent = mount(); await flush();
  const input = agent.el.querySelector<HTMLTextAreaElement>(".cmp-input")!;
  input.value = "My unsent draft"; input.dispatchEvent(new Event("input", { bubbles: true }));
  const [card] = agent.el.querySelectorAll<HTMLElement>(".next-step");
  expect(agent.el.querySelectorAll(".next-step")).toHaveLength(1);
  expect(card.previousElementSibling?.textContent).toContain("The draft is ready.");
  expect(card.querySelector("p")?.textContent).toBe("Review <the draft>?");
  const [primary, plain] = card.querySelectorAll("button");
  expect(primary.textContent).toBe("Review & approve");
  expect(primary.classList.contains("pri")).toBe(true);
  expect(plain.textContent).toBe("Revise <draft>");
  expect(plain.classList.contains("pri")).toBe(false);
  expect(agent.el.querySelector(".timeline-event, .work-sentences")).toBeNull();
  plain.click(); primary.click(); await flush();
  expect(api.agentAskText).toHaveBeenCalledExactlyOnceWith("Revise <draft>", [], 0, expect.any(Object));
  expect(agent.el.querySelector(".next-step")).toBeNull();
  expect(input.value).toBe("My unsent draft");
  agent.hide();
});

test("a task's result that arrives by itself leaves the next step where it was asked", async () => {
  const asked = turn(1, { text: "The task has started.", steps: [], messages: [
    { seq: 1, kind: "reply", text: "The task has started.", at_ms: 1 },
    nextStep(2, "Delete the older task?", "Delete it", "Keep it"),
  ] });
  api.agentHistoryList.mockResolvedValue({ turns: [turn(2, { question: "", source: "proactive", route: "proactive", text: "The sample list is ready." }), asked] });
  const agent = mount(); await flush();
  const card = agent.el.querySelector<HTMLElement>(".next-step")!;
  expect(card.closest("[data-id]")?.getAttribute("data-id")).toBe("1");
  expect(card.querySelector("p")?.textContent).toBe("Delete the older task?");
  expect(card.previousElementSibling?.textContent).toContain("The task has started.");
  expect(agent.el.querySelector(".timeline-event, .work-sentences")).toBeNull();
  agent.hide();
});

test.each([
  ["running", [turn(1, { status: "running", messages: [nextStep(1, "Ready?", "Continue")] })]],
  ["a newer queued message", [turn(2, { status: "queued" }), turn(1, { messages: [nextStep(1, "Ready?", "Continue")] })]],
  ["a newer steered message", [turn(2, { route: "owner_input" }), turn(1, { messages: [nextStep(1, "Ready?", "Continue")] })]],
  ["no saved offer", [turn(1)]],
])("no next step appears with %s", async (_reason, turns) => {
  api.agentHistoryList.mockResolvedValue({ turns });
  const agent = mount(); await flush();
  expect(agent.el.querySelector(".next-step, .timeline-event")).toBeNull();
  agent.hide();
});

test.each(["closed", "connection", "service"] as const)("only the latest unfinished turn shows the %s card and continues once", async cause => {
  setLocale("en");
  const old = turn(1, { text: "Failure detail", status: "error", unfinished_cause: cause });
  const latest = turn(2, { text: "Failure detail", status: "error", unfinished_cause: cause, messages: [
    { seq: 1, kind: "reply", text: "I checked the depot.", at_ms: 1 },
    { seq: 2, kind: "reply", text: "Failure detail", at_ms: 2 },
  ] });
  api.agentHistoryList.mockResolvedValue({ turns: [latest, old] });
  const pending = deferred<void>();
  api.agentAskText.mockReturnValue(pending.promise);
  const agent = mount(); await flush();
  const cards = agent.el.querySelectorAll<HTMLElement>(".tn .conversation-card");
  expect(cards).toHaveLength(1);
  expect(cards[0].closest("[data-id]")?.getAttribute("data-id")).toBe("2");
  expect(cards[0].textContent).toContain({ closed: "Raphael closed", connection: "connection", service: "service returned an error" }[cause]);
  const buttons = cards[0].querySelectorAll("button");
  expect(buttons).toHaveLength(1);
  expect(buttons[0].textContent).toBe("Try again");
  expect(buttons[0].matches("[title], [data-tooltip]")).toBe(false);
  expect(agent.el.querySelector('[data-id="2"]')?.textContent).toContain("I checked the depot.");
  expect(agent.el.querySelector('[data-id="2"]')?.textContent).not.toContain("Failure detail");
  buttons[0].click(); buttons[0].click(); await flush();
  expect(api.agentAskText).toHaveBeenCalledExactlyOnceWith("", [], 0, expect.objectContaining({ resumeTurnId: 2 }));
  expect(agent.el.querySelector(".tn .conversation-card")).toBeNull();
  api.agentHistoryList.mockResolvedValue({ turns: [turn(3), latest, old] });
  pending.resolve(); await flush();
  expect(agent.el.querySelector(".tn .conversation-card")).toBeNull();
  agent.hide(); setLocale("zh-TW");
});

test("a message read during the failed turn keeps its card, and one still waiting does not", async () => {
  setLocale("en");
  const failed = turn(1, { question: "Check the parcel", text: "Failure detail", status: "error", unfinished_cause: "connection", messages: [
    { seq: 1, kind: "reply", text: "I checked the depot.", at_ms: Date.parse("2026-10-20T10:01:00Z"), after_turn_id: 1 },
    { seq: 2, kind: "reply", text: "Failure detail", at_ms: Date.parse("2026-10-20T10:03:00Z"), after_turn_id: 3 },
  ] });
  const read = turn(2, { question: "Only the first one", text: "", route: "owner_input", read_id: 3 });
  api.agentHistoryList.mockResolvedValue({ turns: [read, failed] });
  api.agentAskText.mockResolvedValue(undefined);
  const agent = mount(); await flush();
  const cards = agent.el.querySelectorAll<HTMLElement>(".tn .conversation-card");
  expect(cards).toHaveLength(1);
  expect(cards[0].closest("[data-id]")?.getAttribute("data-id")).toBe("1");
  expect(cards[0].textContent).toContain("connection");
  expect(agent.el.textContent).toContain("Only the first one");
  expect([...agent.el.querySelectorAll(".tn")].pop()?.contains(cards[0])).toBe(true);
  cards[0].querySelector("button")!.click(); await flush();
  expect(api.agentAskText).toHaveBeenCalledExactlyOnceWith("", [], 0, expect.objectContaining({ resumeTurnId: 1 }));
  api.agentHistoryList.mockResolvedValue({ turns: [{ ...read, route: "answer", status: "queued", read_id: undefined, queue_seq: 2 }, failed] });
  agent.hide(); agent.show(); await flush();
  expect(agent.el.querySelector('[data-act="continue-turn"]')).toBeNull();
  agent.hide(); setLocale("zh-TW");
});

test("the request read last owns the unfinished card, whichever was typed first", async () => {
  const first = (more: Partial<AgentTurn> = {}) => turn(1, { question: "Read the report", read_id: 4, ...more });
  const second = (more: Partial<AgentTurn> = {}) => turn(2, { question: "Book the room", read_id: 3, ...more });
  const broke = { text: "", status: "error", unfinished_cause: "connection" } as const;
  api.agentHistoryList.mockResolvedValue({ turns: [first(broke), second()] });
  const agent = mount(); await flush();
  expect(agent.el.querySelector('[data-act="continue-turn"]')?.closest("[data-id]")?.getAttribute("data-id")).toBe("1");
  api.agentHistoryList.mockResolvedValue({ turns: [first(), second(broke)] });
  agent.hide(); agent.show(); await flush();
  expect(agent.el.querySelector('[data-act="continue-turn"]')).toBeNull();
  agent.hide();
});

test("sending another message immediately removes the unfinished card", async () => {
  const old = turn(1, { text: "", status: "expired", unfinished_cause: "closed" });
  api.agentHistoryList.mockResolvedValue({ turns: [old] });
  const pending = deferred<void>();
  api.agentAskText.mockReturnValue(pending.promise);
  const agent = mount(); await flush();
  expect(agent.el.querySelector('[data-act="continue-turn"]')).toBeTruthy();
  const input = agent.el.querySelector<HTMLTextAreaElement>(".cmp-input")!;
  input.value = "A different question"; input.dispatchEvent(new Event("input", { bubbles: true }));
  agent.el.querySelector<HTMLFormElement>("form.composer")!.requestSubmit(); await flush();
  expect(agent.el.querySelector('[data-act="continue-turn"]')).toBeNull();
  expect(api.agentAskText.mock.calls[0]?.[0]).toBe("A different question");
  api.agentHistoryList.mockResolvedValue({ turns: [turn(2), old] });
  pending.resolve(); await flush(); agent.hide();
});

test("a continuation with an expired sign-in keeps its sign-in action without another owner bubble", async () => {
  const original = turn(1, { status: "error", unfinished_cause: "service" });
  const again = turn(2, { source: "continuation", question: "", text: "Sign in again.", status: "error",
    failure: { kind: "auth_expired", cause: "expired", provider: "cli:claude", resets_at: null } });
  api.agentHistoryList.mockResolvedValue({ turns: [again, original] });
  const agent = mount(); await flush();
  expect(agent.el.querySelectorAll(".tn .owner-message")).toHaveLength(1);
  expect(agent.el.querySelector('[data-id="2"] [data-act="cli-signin"]')).toBeTruthy();
  expect(agent.el.querySelector('[data-act="continue-turn"]')).toBeNull();
  agent.hide();
});

test("a page answer stays in the open composer through failure and clears only after retry succeeds", async () => {
  const page = { id: "plan", title: "Plan", rev: 1, height: 320, fallback: "", server: "", source: "html" } as const;
  api.pagesOpen.mockResolvedValue({ ...page, url: "http://127.0.0.1:9/plan" });
  api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { pages: [page], owner_questions: [{
    id: "choose", kind: "show_page", state: "asked", question: "Which plan?", options: [], free_text: true,
    task_id: 1, turn_id: 1, member_id: 0, card_id: "plan", result: null,
  }] })] });
  let reject!: (error: Error) => void;
  api.ownerQuestionAnswer.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; })).mockResolvedValue({ status: "answered", accepted: true });
  const agent = mount(); await flush();
  agent.el.querySelector(".pg-frame")!.dispatchEvent(new Event("load"));
  agent.el.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  const form = agent.el.querySelector<HTMLFormElement>(".ra-stage.is-page > .ra-dock .composer")!;
  const input = form.querySelector<HTMLTextAreaElement>(".cmp-input")!;
  input.value = "The second plan";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  form.requestSubmit(); form.requestSubmit(); await flush();
  expect(input.value).toBe("The second plan");
  expect(api.ownerQuestionAnswer).toHaveBeenCalledExactlyOnceWith("choose", "The second plan");
  reject(new Error("core is not running")); await flush();
  expect(input.value).toBe("The second plan");
  expect(agent.el.querySelector(".thread [data-card-retry]")).toBeNull();
  form.querySelector<HTMLButtonElement>(".composer-failure [data-card-retry]")!.click();
  await flush();
  expect(api.ownerQuestionAnswer).toHaveBeenCalledTimes(2);
  expect(api.agentAskText).not.toHaveBeenCalled();
  expect(form.querySelector(".composer-failure")).toBeNull();
  expect(input.value).toBe("");
  agent.hide();
});

test("a sure page gesture appends a draft and sends nothing until the owner submits", async () => {
  const page = { id: "page-draft", title: "Sample page", rev: 0, height: 320, source: "html", server: null, fallback: "Sample fallback" } as const;
  api.pagesOpen.mockResolvedValue({ ...page, url: "http://127.0.0.1:9/page-draft" });
  api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { pages: [page] })] });
  api.agentAskText.mockResolvedValue(undefined);
  const agent = mount(); await flush();
  const input = agent.el.querySelector<HTMLTextAreaElement>(".cmp-input")!;
  input.value = "My existing draft"; input.dispatchEvent(new Event("input", { bubbles: true }));
  const frame = agent.el.querySelector<HTMLIFrameElement>(".pg-frame")!;
  frame.dispatchEvent(new Event("load"));
  agent.el.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  Object.defineProperty(navigator, "userActivation", { value: { isActive: true }, configurable: true });
  Object.defineProperty(frame, "contentWindow", { value: { postMessage: vi.fn() }, configurable: true });
  const focus = vi.spyOn(document, "activeElement", "get").mockReturnValue(frame);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
  const event = new MessageEvent("message", { data: { raphaelPage: 1, type: "send", text: "Page-provided words" } });
  Object.defineProperty(event, "source", { value: frame.contentWindow });
  window.dispatchEvent(event); focus.mockRestore(); await flush();
  expect(api.agentAskText).not.toHaveBeenCalled();
  expect(input.value).toBe("My existing draft\nPage-provided words");
  expect(document.activeElement).toBe(input);
  const note = agent.el.querySelector<HTMLElement>(".cmp-page-note")!;
  expect(note.hidden).toBe(false);
  expect(note.textContent).toBe("這段文字來自頁面，確認後再送出");
  agent.el.querySelector<HTMLFormElement>("form.composer")!.requestSubmit(); await flush();
  expect(api.agentAskText).toHaveBeenCalledExactlyOnceWith("My existing draft\nPage-provided words", [], 0, expect.any(Object));
  expect(note.hidden).toBe(true);
  agent.hide(); Reflect.deleteProperty(navigator, "userActivation");
});

test("an opened page takes the whole area at once: the details panel folds in the same moment, with no fade first (R-PAGE-08)", async () => {
  const page = { id: "page-whole", title: "Sample page", rev: 0, height: 320, source: "html", server: null, fallback: "Sample fallback" } as const;
  api.pagesOpen.mockResolvedValue({ ...page, url: "http://127.0.0.1:9/page-whole" });
  api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { pages: [page] })] });
  const agent = mount(); await flush();
  const panel = agent.el.querySelector<HTMLElement>(".mb-det")!;
  if (panel.hidden) agent.el.querySelector<HTMLElement>(".conversation-trigger")!.click();
  await flush();
  expect(panel.hidden).toBe(false);
  agent.el.querySelector<HTMLIFrameElement>(".pg-frame")!.dispatchEvent(new Event("load"));
  agent.el.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  expect(panel.hidden).toBe(true);
  expect(panel.parentElement!.hasAttribute("data-det")).toBe(false);
  agent.hide();
});

test("/usage typed whole is the app's own command: it opens Settings › 用量 and sends nothing", async () => {
  api.agentHistoryList.mockResolvedValue({ turns: [] });
  api.agentAskText.mockResolvedValue(undefined);
  const agent = mount(); await flush();
  const input = agent.el.querySelector<HTMLTextAreaElement>(".cmp-input")!;
  const form = agent.el.querySelector<HTMLFormElement>("form.composer")!;
  input.value = " /Usage "; input.dispatchEvent(new Event("input", { bubbles: true }));
  form.requestSubmit(); await flush();
  expect(lastApp.go).toHaveBeenCalledExactlyOnceWith("settings", "usage");
  expect(api.agentAskText).not.toHaveBeenCalled();
  expect(input.value).toBe("");
  input.value = "/usage please"; input.dispatchEvent(new Event("input", { bubbles: true }));
  form.requestSubmit(); await flush();
  expect(api.agentAskText).toHaveBeenCalledExactlyOnceWith("/usage please", [], 0, expect.any(Object));
  agent.hide();
});

test("/compact typed whole goes to the member as the message /compact and opens nothing", async () => {
  api.agentHistoryList.mockResolvedValue({ turns: [] });
  api.agentAskText.mockResolvedValue(undefined);
  const agent = mount(); await flush();
  const input = agent.el.querySelector<HTMLTextAreaElement>(".cmp-input")!;
  const form = agent.el.querySelector<HTMLFormElement>("form.composer")!;
  input.value = "/compact"; input.dispatchEvent(new Event("input", { bubbles: true }));
  form.requestSubmit(); await flush();
  expect(api.agentAskText).toHaveBeenCalledExactlyOnceWith("/compact", [], 0, expect.any(Object));
  expect(lastApp.go).not.toHaveBeenCalled();
  expect(input.value).toBe("");
  agent.hide();
});

test("/skill-doctor shows the skill report under the conversation, sends nothing, and the next message takes it away", async () => {
  api.agentHistoryList.mockResolvedValue({ turns: [turn(1)] });
  api.agentAskText.mockResolvedValue(undefined);
  api.membersSkillReport.mockResolvedValue({ report: { budget: 2000, tokens: 300, skills: [{ name: "code-review", tokens: 300, described: true, uses: 0 }] } });
  const agent = mount(); await flush();
  const input = agent.el.querySelector<HTMLTextAreaElement>(".cmp-input")!;
  const form = agent.el.querySelector<HTMLFormElement>("form.composer")!;
  input.value = "/skill-doctor"; input.dispatchEvent(new Event("input", { bubbles: true }));
  form.requestSubmit(); await flush();
  expect(api.membersSkillReport).toHaveBeenCalledExactlyOnceWith(0);
  expect([api.agentAskText.mock.calls, input.value]).toEqual([[], ""]);
  expect(agent.el.querySelector(".ra-col > .sr-slot .sr-card")!.textContent).toContain("/code-review");
  expect(agent.el.querySelector(".thread .sr-card")).toBeNull();
  input.value = "Next"; input.dispatchEvent(new Event("input", { bubbles: true }));
  form.requestSubmit(); await flush();
  expect(api.agentAskText).toHaveBeenCalledOnce();
  expect(agent.el.querySelector(".sr-card")).toBeNull();
  agent.hide();
});

test("a quota line in the composer closes with its ×, stays closed when read again and comes back for another reset", async () => {
  api.agentHistoryList.mockResolvedValue({ turns: [turn(1)] });
  let reset = Date.now() + 3_600_000;
  api.core.mockImplementation(async (method: string) => method === "quota.list" ? { quotas: [{ provider: "antigravity", reset_at_ms: reset }] } : null);
  const agent = mount(); await flush();
  send({ type: "QuotaChanged" }); await flush();
  const composer = agent.el.querySelector("form.composer")!;
  expect(composer.firstElementChild?.matches(".quota-chips")).toBe(true);
  expect(composer.querySelector(".quota-chip")!.textContent).toMatch(/額度已滿/);
  composer.querySelector<HTMLElement>('.quota-chip [data-act="quota-close"]')!.click();
  expect(agent.el.querySelector(".quota-chip")).toBeNull();
  send({ type: "QuotaChanged" }); await flush();
  expect(agent.el.querySelector(".quota-chip")).toBeNull();
  reset += 3_600_000;
  send({ type: "QuotaChanged" }); await flush();
  expect(composer.querySelector(".quota-chip")!.textContent).toMatch(/額度已滿/);
  agent.hide();
});

test.each([
  ["extra_usage_disabled", "快速模式要先在 Claude 帳號開啟 usage credits，現在照一般速度", true],
  ["unavailable", "這個帳號現在不能用快速模式，照一般速度", false],
])("a member with fast mode on whose Claude account says it cannot run fast (%s) is told in the composer's top row, with Manage usage when usage credits are off, until its × closes it or the reason changes", async (reason, words, manage) => {
  api.agentHistoryList.mockResolvedValue({ turns: [turn(1)] });
  api.openExternalUrl.mockResolvedValue(undefined);
  const model = { id: "cli:claude:claude-opus-5-5", name: "Claude Opus 5.5", is_default: true, reasoning_efforts: ["low", "high"], default_effort: "high", fast: true };
  const claude = { id: "claude", name: "Claude Code", installed: true, logged_in: true, disconnected: false, available: true, login_command: [], models: [model], fast_off: reason };
  api.core.mockImplementation(async (method: string) => method === "brains.cli" ? { clis: [claude] }
    : method === "models.catalog" ? { llm: [], stt: [], replaced: [] }
    : method === "settings.get" ? { settings: { agent_model: "cli:claude:claude-opus-5-5?effort=high", fast_members: [0] } } : null);
  const agent = mount(); await flush(); await flush();
  const composer = agent.el.querySelector("form.composer")!;
  const chip = composer.querySelector<HTMLElement>(".quota-chips .fast-chip")!;
  expect(composer.firstElementChild?.matches(".quota-chips")).toBe(true);
  expect(chip.textContent).toContain(words);
  expect(chip.querySelector('[data-act="claude-usage"]')?.textContent ?? null).toBe(manage ? "管理用量" : null);
  chip.querySelector<HTMLElement>('[data-act="claude-usage"]')?.click();
  expect(api.openExternalUrl.mock.calls).toEqual(manage ? [["https://claude.ai/settings/usage"]] : []);
  chip.querySelector<HTMLElement>('[data-act="quota-close"]')!.click();
  expect(agent.el.querySelector(".fast-chip")).toBeNull();
  claude.fast_off = reason === "unavailable" ? "extra_usage_disabled" : "unavailable";
  for (const listener of listeners) listener({ type: "BrainsChanged" } as MainEvent);
  await flush(); await flush();
  expect(agent.el.querySelector(".fast-chip")).not.toBeNull();
  claude.fast_off = reason;
  for (const listener of listeners) listener({ type: "BrainsChanged" } as MainEvent);
  await flush(); await flush();
  expect(agent.el.querySelector(".fast-chip")!.textContent).toContain(words);
  agent.hide();
});

test("a subscription window nine-tenths used is said in the composer's top row for as long as a notice reads, counted once the owner looks, then goes", async () => {
  vi.useFakeTimers();
  api.agentHistoryList.mockResolvedValue({ turns: [turn(1)] });
  const looking = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const agent = mount(); await flush();
  const resets_at = Math.floor(Date.now() / 1000) + 3600;
  const warnings = () => [...agent.el.querySelectorAll(".quota-chips:not([hidden]) .quota-warning")].map(chip => chip.textContent!);
  send({ type: "QuotaWarning", provider: "codex", period: "fiveHour", remaining_percent: 8, resets_at });
  expect(warnings()).toEqual([expect.stringMatching(/^Codex（5 小時）額度只剩 8%，.+ 重設$/)]);
  expect(agent.el.querySelector(".quota-warning")!.getAttribute("role")).toBe("status");
  expect(agent.el.querySelector("form.composer")!.firstElementChild).toBe(agent.el.querySelector(".quota-chips"));
  expect(document.querySelector(".toast")).toBeNull();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(warnings()).toHaveLength(1);
  looking.mockReturnValue(true); window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(ui.infoMs(warnings()[0]) - 100);
  expect(warnings()).toHaveLength(1);
  send({ type: "QuotaWarning", provider: "codex", period: "fiveHour", remaining_percent: 4, resets_at });
  await vi.advanceTimersByTimeAsync(200);
  expect(warnings()).toEqual([expect.stringMatching(/^Codex（5 小時）額度只剩 4%/)]);
  await vi.advanceTimersByTimeAsync(ui.infoMs(warnings()[0]));
  expect(warnings()).toEqual([]);
  expect(agent.el.querySelector(".quota-chips")).toBeNull();
  api.core.mockImplementation(async (method: string) => method === "quota.list" ? { quotas: [{ provider: "codex", reset_at_ms: resets_at * 1000 }] } : null);
  send({ type: "QuotaChanged" }); await flush();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(agent.el.querySelector(".quota-chip")!.textContent).toMatch(/^Codex 額度已滿/);
  agent.hide();
  looking.mockRestore();
});

test("a dictated correction is learned as the message goes, not when its answer ends, and once", async () => {
  api.agentHistoryList.mockResolvedValue({ turns: [] });
  let answered!: () => void, failed!: (error: Error) => void;
  api.agentAskText.mockImplementationOnce(() => new Promise<void>(resolve => { answered = resolve; }));
  const agent = mount(); await flush();
  const input = agent.el.querySelector<HTMLTextAreaElement>(".cmp-input")!;
  const dictated = "幫我用 Herder 開兩個分頁";
  input.value = dictated; input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new CustomEvent("dictation-pasted", { detail: dictated }));
  input.value = "幫我用 herdr 開兩個分頁"; input.dispatchEvent(new Event("input", { bubbles: true }));
  agent.el.querySelector<HTMLFormElement>("form.composer")!.requestSubmit(); await flush();
  const learned = () => api.core.mock.calls.filter(([method]) => method === "dictionary.correct");
  expect(learned()).toEqual([["dictionary.correct", { edits: [{ before: dictated, after: "幫我用 herdr 開兩個分頁" }] }]]);
  answered(); await flush();
  expect(learned()).toHaveLength(1);
  api.agentAskText.mockImplementationOnce(() => new Promise<void>((_, reject) => { failed = reject; }));
  input.value = dictated; input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new CustomEvent("dictation-pasted", { detail: dictated }));
  input.value = "幫我用 herdr 開兩個分頁"; input.dispatchEvent(new Event("input", { bubbles: true }));
  agent.el.querySelector<HTMLFormElement>("form.composer")!.requestSubmit(); await flush();
  failed(new Error("busy")); await flush();
  expect(learned()).toHaveLength(2);
  expect(input.value).toBe("幫我用 herdr 開兩個分頁");
  api.agentAskText.mockResolvedValue(undefined);
  agent.el.querySelector<HTMLFormElement>("form.composer")!.requestSubmit(); await flush();
  expect(api.agentAskText).toHaveBeenCalledTimes(3);
  expect(learned()).toHaveLength(2);
  agent.hide();
});

test("the header has no computer button, and an idle computer adds nothing to the name", async () => {
  const previous = getLocale();
  setLocale("zh-TW");
  api.agentHistoryList.mockResolvedValue({ turns: [] });
  const agent = mount();
  try {
    await flush();
    expect(agent.el.querySelector('.mb-head [data-act="computer"], .mb-head .btn.ra-tool:not([hidden]):not([data-act="status"])')).toBeNull();
    const title = agent.el.querySelector<HTMLElement>(".conversation-trigger")!;
    expect(title.classList.contains("is-computer-active")).toBe(false);
    expect(title.getAttribute("aria-label")).not.toContain("正在使用電腦");
  } finally {
    agent.hide();
    setLocale(previous);
  }
});

test("the name says the computer is in use only while this member's own slime is at it, not while the shared computer runs", async () => {
  const previous = getLocale();
  setLocale("zh-TW");
  api.agentHistoryList.mockResolvedValue({ turns: [] });
  const agent = mount();
  try {
    await flush();
    const title = agent.el.querySelector<HTMLElement>(".conversation-trigger")!;
    expect(title.getAttribute("aria-label")).not.toContain("正在使用電腦");
    setSlimeState(0, "computer");
    expect(title.getAttribute("aria-label")).toContain("正在使用電腦");
    expect(title.title).toContain("正在使用電腦");
    setSlimeState(0, "idle");
    expect(title.getAttribute("aria-label")).not.toContain("正在使用電腦");
  } finally {
    setSlimeState(0, "idle");
    agent.hide();
    setLocale(previous);
  }
});

test("message link chips use the safe opener with the full target, and no row of cards repeats them", async () => {
  const url = "https://www.cwa.gov.tw/V8/C/P/Typhoon/TY_WARN.html?lang=zh-TW&full=1";
  api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { question: `看 ${url}（颱風）`, messages: [
    { seq: 1, kind: "progress", text: `檢查 ${url}。`, at_ms: 1 },
    { seq: 2, kind: "reply", text: `《答。${url}（颱風警報）》`, at_ms: 2 },
  ] })] });
  api.core.mockResolvedValue(null); api.openExternalUrl.mockResolvedValue(undefined);
  const agent = mount(); await flush();
  expect(document.querySelectorAll(".message-link.link-chip")).toHaveLength(2);
  expect(document.querySelector(".owner-message a.message-link:not(.link-chip)")?.textContent).toBe(url);
  expect(document.querySelectorAll(".preview-card, .preview-cards")).toHaveLength(0);
  document.querySelector<HTMLAnchorElement>(".bubble a")!.click();
  expect(api.openExternalUrl).toHaveBeenLastCalledWith(url);
  document.querySelector<HTMLAnchorElement>(".ra .chat-message[data-reply] a.link-chip")!.click();
  expect(api.openExternalUrl).toHaveBeenLastCalledWith(url);
  const middle = new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true });
  document.querySelector(".bubble a")!.dispatchEvent(middle);
  expect(middle.defaultPrevented).toBe(true);
  expect(api.openExternalUrl).toHaveBeenCalledTimes(3);
  expect(api.openExternalUrl).toHaveBeenLastCalledWith(url);
  agent.hide();
});

test("a reply offers no way to view its work: no control and no 查看過程 in its menu", async () => {
  api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { messages: [
    { seq: 1, kind: "progress", text: "Checking the sample.", at_ms: 1 },
    { seq: 2, kind: "reply", text: "First sample reply.", at_ms: 2 },
    { seq: 3, kind: "reply", text: "Second sample reply.", at_ms: 3 },
  ] })] });
  const agent = mount(); await flush();
  expect(document.querySelectorAll('.tn[data-id="1"] .message-work, .tn[data-id="1"] [data-act="thinking"]')).toHaveLength(0);
  expect(document.querySelector<HTMLElement>('.tn[data-id="1"] .think-body')!.hidden).toBe(true);
  document.querySelector<HTMLElement>('.tn[data-id="1"] [data-act="more-message"]')!.click();
  expect(document.querySelector("#app-popover")?.textContent ?? "").not.toContain("查看過程");
  agent.hide();
});

test("messages copy plain text, a reply copies as formatted text too, code copies exactly, only the latest reply regenerates, and long replies stay full", async () => {
  const body = "**bold**\n\n```js\na < b\n```\n" + Array.from({ length: 35 }, (_, i) => `line ${i}`).join("\n");
  api.agentHistoryList.mockResolvedValue({ turns: [turn(2, { text: body }), turn(1)] });
  api.agentAskText.mockResolvedValue(undefined);
  const copy = vi.spyOn(ui, "copyButton").mockResolvedValue(true);
  const agent = mount(); await flush();
  const latest = document.querySelector<HTMLElement>('.tn[data-id="2"]')!;
  document.querySelector<HTMLButtonElement>('.tn[data-id="1"] .ra [data-act="more-message"]')!.click();
  await flush(); expect(document.querySelector('[data-pick="regenerate"]')).toBeNull();
  document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}));
  const copyFrom = async (scope: string, pick = "copy"): Promise<void> => {
    latest.querySelector<HTMLButtonElement>(`${scope} [data-act="more-message"]`)!.click(); await flush();
    document.querySelector<HTMLButtonElement>(`#app-popover [data-pick="${pick}"]`)!.click(); await flush();
  };
  await copyFrom('.owner-message'); expect(copy).toHaveBeenLastCalledWith(expect.any(HTMLElement), "問題 2");
  const rich = vi.spyOn(ui, "copyRich").mockResolvedValue(undefined);
  await copyFrom('.ra'); await (copy.mock.lastCall?.[1] as () => Promise<void>)();
  const [plain, html] = rich.mock.lastCall!;
  expect(plain).toContain("bold\na < b\n");
  expect(plain).not.toContain("**");
  expect(html).toContain("<strong>bold</strong>");
  expect(html).toContain("<pre><code>a &lt; b</code></pre>");
  expect(html).not.toMatch(/<button|class=|data-/);
  rich.mockRestore();
  latest.querySelector<HTMLButtonElement>('[data-act="copy-code"]')!.click();
  await flush(); expect(copy).toHaveBeenLastCalledWith(expect.any(HTMLElement), "a < b");
  expect(latest.querySelector('.ra [data-act="expand-message"]')).toBeNull();
  expect([...latest.querySelectorAll('.ra .message-text')].map(node => node.textContent).join("\n")).toContain("line 34");
  expect(latest.querySelectorAll('.ans > .message-text > .message-code')).toHaveLength(1);
  latest.querySelector<HTMLButtonElement>('.ra [data-act="more-message"]')!.click();
  await flush(); document.querySelector<HTMLButtonElement>('[data-pick="regenerate"]')!.click();
  await flush(); expect(api.agentAskText).toHaveBeenCalledExactlyOnceWith("問題 2", [], 0, expect.objectContaining({ requestId: expect.any(String), replaceTurnId: 2 }));
  copy.mockRestore(); agent.hide();
});

afterEach(() => { voice.close();
  vi.useRealTimers();
});

describe("the context of the open conversation", () => {
  const open = async (): Promise<void> => {
    api.core.mockImplementation(async (method: string) => method === "conversations.list"
      ? { conversations: [{ id: 7, member_id: 0, title: "", created_at_ms: 0, updated_at_ms: 0, is_default: 1 }] } : null);
    api.usageContext.mockResolvedValue({ conversation_id: 7, request: {
      at_ms: 1, model: "m", turn_id: 1, prompt: 60000, used: 62000, window: 200000, input: 5000, cache_read: 54000,
      cache_write: 1000, cache_write_long: 0, output: 2000, reasoning: 0, makeup: null } });
    api.agentHistoryList.mockResolvedValue({ turns: [turn(1)] });
    mount();
    await flush();
  };

  test("reads the last request of the open conversation for the member panel's 分析 and draws nothing above the composer", async () => {
    await open();
    expect(api.usageContext).toHaveBeenCalledWith(7);
    expect(document.querySelector(".context-meter")).toBeNull();
    expect(document.querySelector(".ra-dock")!.textContent).not.toContain("上下文");
  });
});

test("a disabled microphone cannot start a recording before the conversation is known", async () => {
  const agent = mount();
  await flush();
  const button = document.querySelector<HTMLButtonElement>(".cmp-voice")!;
  expect(button.disabled).toBe(true);
  button.click();
  button.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  document.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter" }));
  expect(api.composerVoice).not.toHaveBeenCalled();
  agent.hide();
});

describe("the voice button held down with a key", () => {
  beforeEach(() => {
    api.core.mockImplementation(async (method: string) => method === "conversations.list"
      ? { conversations: [{ id: 7, member_id: 0, is_default: 1, kind: "main" }] } : null);
    api.usageContext.mockResolvedValue({ conversation_id: 7, request: null });
  });

  test("letting the key go ends the recording even when the focus has left the button meanwhile", async () => {
    api.agentHistoryList.mockResolvedValue({ turns: [] });
    mount();
    await flush();
    const button = document.querySelector<HTMLButtonElement>(".cmp-voice")!;
    button.focus();
    button.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(api.composerVoice).toHaveBeenCalledWith(expect.any(Function), { memberId: 0, conversationId: 7 });
    button.blur();
    document.body.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    expect(voice.edge.mock.calls.flat()).toEqual(["start", "up"]);
    document.body.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    expect(voice.edge).toHaveBeenCalledTimes(2);
  });

  test("a release on the button itself is sent once", async () => {
    api.agentHistoryList.mockResolvedValue({ turns: [] });
    mount();
    await flush();
    const button = document.querySelector<HTMLButtonElement>(".cmp-voice")!;
    button.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    button.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true }));
    expect(voice.edge.mock.calls.flat()).toEqual(["start", "up"]);
  });
});

describe("loading the earlier turns", () => {
  test("an earlier page that fails after a newer refresh began does not keep paging up blocked", async () => {
    vi.useFakeTimers();
    const earlier = deferred<{ turns: AgentTurn[] }>();
    const newest = deferred<{ turns: AgentTurn[] }>();
    api.agentHistoryList
      .mockResolvedValueOnce({ turns: page(200, 50) })
      .mockReturnValueOnce(earlier.promise)
      .mockReturnValueOnce(newest.promise)
      .mockResolvedValue({ turns: page(150, 50) });
    mount();
    await flush();
    expect(shownIds()).toHaveLength(25);
    await scrollEarlier();
    expect(shownIds()).toHaveLength(45);
    await scrollEarlier();
    expect(api.agentHistoryList).toHaveBeenCalledTimes(2);
    expect(api.agentHistoryList.mock.calls[1][0]).toEqual({ limit: 50, before_id: 151 });
    send({ type: "AgentTurn", turn_id: 201 });
    await vi.advanceTimersByTimeAsync(200);
    expect(api.agentHistoryList).toHaveBeenCalledTimes(3);
    earlier.reject(new Error("the core went away"));
    await flush();
    newest.resolve({ turns: page(201, 50) });
    await flush();
    await scrollEarlier();
    expect(api.agentHistoryList.mock.calls.some((call, i) => i > 2 && call[0]?.before_id !== undefined)).toBe(true);
  });

  test("an earlier page whose conversation read outlasts a newer refresh does not keep its spinner or block paging up", async () => {
    vi.useFakeTimers();
    api.agentHistoryList.mockImplementation(async (q: { before_id?: number }) => ({ turns: q.before_id ? page(q.before_id - 1, 50) : page(200, 50) }));
    mount();
    await flush();
    await scrollEarlier();
    const slow = deferred<null>();
    api.core.mockReturnValueOnce(slow.promise);
    await scrollEarlier();
    expect(api.agentHistoryList).toHaveBeenCalledTimes(1);
    send({ type: "AgentTurn", turn_id: 201 });
    await vi.advanceTimersByTimeAsync(200);
    await flush();
    slow.resolve(null);
    await flush();
    await vi.advanceTimersByTimeAsync(200);
    await flush();
    const reads = api.agentHistoryList.mock.calls.length;
    await scrollEarlier();
    await scrollEarlier();
    expect(api.agentHistoryList.mock.calls.slice(reads).some(([query]) => query?.before_id !== undefined)).toBe(true);
    expect(document.querySelector<HTMLElement>(".ra-older")?.hidden ?? true).toBe(true);
  });
});

const shownIds = (): number[] => [...document.querySelectorAll<HTMLElement>(".tn[data-id]")].map((line) => Number(line.dataset.id));

async function scrollEarlier(): Promise<void> {
  const scroller = document.querySelector<HTMLElement>(".ra-scroll")!;
  vi.advanceTimersToNextFrame();
  scroller.scrollTop = 0;
  scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
  vi.advanceTimersToNextFrame();
  await flush();
}

describe("coming back to the page", () => {
  test("turns written while it was away are paged back to without leaving a gap", async () => {
    vi.useFakeTimers();
    let size = 50;
    api.agentHistoryList.mockImplementation(async (q: { limit: number; before_id?: number }) => {
      const top = Math.min(size, (q.before_id ?? Infinity) - 1);
      return { turns: page(top, Math.max(0, Math.min(q.limit, top))) };
    });
    const agent = mount();
    for (let i = 0; i < 5; i++) await flush();
    expect(shownIds()).toEqual(Array.from({ length: 25 }, (_, i) => i + 26));
    expect(document.querySelector<HTMLElement>(".ra-scroll")!.dataset.windowTotal).toBe("50");
    agent.hide();
    size = 150;
    agent.show();
    for (let i = 0; i < 10; i++) await flush();
    expect(shownIds()).toEqual(Array.from({ length: 25 }, (_, i) => i + 126));
    const seen = new Set(shownIds());
    for (let i = 0; i < 8; i++) {
      await scrollEarlier();
      const ids = shownIds();
      expect(ids.length).toBeLessThanOrEqual(100);
      expect(ids).toEqual(Array.from({ length: ids.length }, (_, at) => ids[0] + at));
      ids.forEach(id => seen.add(id));
    }
    expect([...seen].sort((a, b) => a - b)).toEqual(Array.from({ length: 150 }, (_, i) => i + 1));
    expect(api.agentHistoryList).toHaveBeenCalledWith({ limit: 50, before_id: 101 });
    expect(api.agentHistoryList).toHaveBeenCalledWith({ limit: 50, before_id: 51 });
  }, 20_000);
});

describe("the search", () => {
  test("paged Find counts only displayed table cells, owner words and literal code", async () => {
    vi.useFakeTimers();
    const table = "| Part | Cost |\n| --- | --- |\n| Frame | 120 |\n| Wheel | 80 |";
    api.agentHistoryList.mockResolvedValue({ turns: [
      turn(52, { question: "**Frame**", text: table }), ...page(51, 49),
      turn(2, { question: "Frame", source: "routine", text: "Result" }),
      turn(1, { text: "```text\n---\n```" }),
    ] });
    mount(); await flush();
    window.dispatchEvent(new CustomEvent("raphael:conversation-shortcut", { detail: "find" }));
    const field = document.querySelector<HTMLInputElement>(".ra-find-input")!;
    const search = async (words: string) => {
      field.value = words; field.dispatchEvent(new Event("input"));
      await vi.advanceTimersByTimeAsync(250);
      return document.querySelector(".ra-find-count")!.textContent;
    };
    expect(await search("---")).toBe("1/1");
    expect(document.querySelector('.tn[data-id="1"] code mark.is-current')?.textContent).toBe("---");
    expect(await search("**")).not.toContain("/");
    expect(document.querySelector('button[data-find="next"]')!.hasAttribute("disabled")).toBe(true);
    expect(await search("Frame")).toBe("2/2");
    expect(document.querySelector("td mark.is-current")?.textContent).toBe("Frame");
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(document.querySelector(".owner-message strong mark.is-current")?.textContent).toBe("Frame");
    expect(shownIds()).toHaveLength(25);
  });
  test("the owner can navigate occurrences with a position and total", async () => {
    vi.useFakeTimers();
    api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { question: "needle and needle", text: "needle" })] });
    mount(); await flush();
    window.dispatchEvent(new CustomEvent("raphael:conversation-shortcut", { detail: "find" }));
    const field = document.querySelector<HTMLInputElement>(".ra-find-input")!;
    field.value = "needle"; field.dispatchEvent(new Event("input"));
    await vi.advanceTimersByTimeAsync(250);
    expect(document.querySelector('.ra-find-count')?.textContent).toBe('3/3');
    field.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter'}));
    expect(document.querySelector('.ra-find-count')?.textContent).toBe('1/3');
  });
  test("search loads older pages and keeps their words in the complete conversation", async () => {
    vi.useFakeTimers();
    const newest = (count: number) => [turn(250, { question: "needle" }), ...page(249, count - 1)];
    api.agentHistoryList.mockImplementation(async (params: {limit:number;before_id?:number}) => params.limit===200 ? {turns:params.before_id ? [turn(3,{question:"needle"})] : newest(200)} : {turns:params.before_id ? [] : newest(50)});
    mount(); await flush();
    window.dispatchEvent(new CustomEvent("raphael:conversation-shortcut", { detail: "find" }));
    const field=document.querySelector<HTMLInputElement>('.ra-find-input')!;
    field.value='needle';field.dispatchEvent(new Event('input'));
    await vi.advanceTimersByTimeAsync(250);
    expect(api.agentHistoryList).toHaveBeenCalledWith(expect.objectContaining({before_id:51,limit:200}));
    expect(document.querySelector('.ra-find-count')?.textContent).toBe('2/2');
    document.querySelector<HTMLButtonElement>('[data-find="previous"]')!.click();
    expect(document.querySelector('.tn[data-id="3"] mark.is-current')?.textContent).toBe('needle');
    expect(shownIds()).toHaveLength(25);
    expect(document.querySelector<HTMLElement>(".ra-scroll")!.dataset.windowTotal).toBe("201");
    expect(document.querySelector('.tn[data-id="250"]')).toBeNull();
    expect(document.querySelector('.ra-find-count')?.textContent).toBe('1/2');
    document.querySelector<HTMLButtonElement>('[data-find="next"]')!.click();
    expect(document.querySelector('.tn[data-id="250"] mark.is-current')?.textContent).toBe('needle');
    expect(shownIds()).toHaveLength(25);
    expect(document.querySelector('.ra-find-count')?.textContent).toBe('2/2');
  });

});

describe("a question said aloud", () => {
  test("its 「正在辨識」 line goes after the longest wait even when nothing more comes from the core", async () => {
    vi.useFakeTimers();
    api.agentHistoryList.mockResolvedValue({ turns: page(10, 3) });
    mount();
    await flush();
    send({ type: "Dictation", phase: "processing", agent: true });
    expect(document.querySelector('[data-key="hearing"]')).not.toBeNull();
    await vi.advanceTimersByTimeAsync(120_000 + 10);
    expect(document.querySelector('[data-key="hearing"]')).toBeNull();
  });
});

describe("a question of the background", () => {
  test("its gold card is in the slot above the composer, and is answered from here", async () => {
    api.agentHistoryList.mockResolvedValue({ turns: page(10, 2) });
    const question = { id: "q-1", task_id: 4, member_id: 0, prefix: "問", text: "是否讓「Notes」執行「note」？", tier: "T2", created_at_ms: 1, expires_at_ms: 2 };
    let waiting = [question];
    api.core.mockImplementation(async (method: string) => {
      if (method === "background.questions.list") return { questions: waiting };
      if (method === "background.answer") {
        waiting = [];
        return { status: "approved" };
      }
      return {};
    });
    mount();
    await flush();
    expect(api.core).toHaveBeenCalledWith("background.questions.list", { member_id: 0 });
    const card = document.querySelector<HTMLElement>('[data-mount="background-questions"] .bgq-card')!;
    expect(card).not.toBeNull();
    expect(card.textContent).toContain("是否讓「Notes」執行「note」？");
    expect(card.textContent).not.toContain("《");
    card.querySelector<HTMLButtonElement>(".bgq-yes")!.click();
    await flush();
    expect(api.core).toHaveBeenCalledWith("background.answer", { task_id: 4, question_id: "q-1", approved: true });
    expect(document.querySelector<HTMLElement>(".bgq-list")!.hidden).toBe(true);
  });
});

describe("a continuous typed turn", () => {
  test("new progress updates the live avatar hover and the final reply removes it", async () => {
    vi.useFakeTimers();
    let live = turn(1, { source: "app", status: "running", text: "", messages: [] });
    api.agentHistoryList.mockImplementation(async () => ({ turns: [live] }));
    mount();
    await flush();
    expect(document.querySelectorAll('.tn[data-id="1"] .live-presence')).toHaveLength(1);
    live = { ...live, messages: [{ seq: 1, kind: "progress", text: "《告。先確認今天的日期。》", at_ms: 1 }] };
    send({ type: "AgentTurn", turn_id: 1 });
    await vi.advanceTimersByTimeAsync(200);
    expect(document.querySelector<HTMLElement>('.tn[data-id="1"] .live-presence')?.dataset.tooltip).toBe("先確認今天的日期。");
    expect(document.querySelector('.tn[data-id="1"] .work-latest, .tn[data-id="1"] .think')).toBeNull();
    live = { ...live, status: "done", text: "今天星期五。", messages: [...live.messages!, { seq: 2, kind: "reply", text: "《答。今天星期五。》", at_ms: 2 }] };
    send({ type: "AgentTurn", turn_id: 1 });
    await vi.advanceTimersByTimeAsync(300);
    expect(document.querySelectorAll('.tn[data-id="1"] .ans')).toHaveLength(1);
    expect(document.querySelector('.tn[data-id="1"] .work-body')?.hasAttribute('hidden')).toBe(true);
    expect(document.querySelector('.tn[data-id="1"] .think')).toBeNull();
  });

  test("the permission card stays inline after another history refresh and remains answerable", async () => {
    vi.useFakeTimers();
    api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { source: "app", status: "confirm", messages: [{ seq: 1, kind: "progress", text: "《告。先存下你的範例。》", at_ms: 1 }] })] });
    api.agentQuestionAnswer.mockResolvedValue(undefined);
    mount();
    await flush();
    send({ type: "AgentQuestion", id: "inline-q", prefix: "問", text: "儲存嗎？", tier: "T2", timeout_ms: 30000 });
    await flush();
    const card = document.querySelector('.turn-question .ask-card');
    expect(card).not.toBeNull();
    send({ type: "AgentTurn", turn_id: 1 });
    await vi.advanceTimersByTimeAsync(200);
    expect(document.querySelector('.turn-question .ask-card')).toBe(card);
    card!.querySelector<HTMLButtonElement>(".ask-yes")!.click();
    await flush();
    expect(api.agentQuestionAnswer).toHaveBeenCalledWith("inline-q", true);
  });

  test("clicking the thinking header expands and collapses the thinking block, and media actions open lightbox, expand PDF, and use the safe external opener", async () => {
    api.openExternalUrl.mockResolvedValue(undefined);
    api.agentHistoryList.mockResolvedValue({
      turns: [
        turn(1, {
          source: "app",
          status: "done",
          text: "完成",
          messages: [
            { seq: 1, kind: "thinking", text: "先分析使用者的問題。", at_ms: 1000 },
            {
              seq: 2,
              kind: "media",
              text: JSON.stringify({
                type: "image",
                url: "https://example.com/photo.png",
                title: "範例展館",
                site: "Example News",
              }),
              at_ms: 2000,
            },
            {
              seq: 3,
              kind: "media",
              text: JSON.stringify({
                type: "pdf",
                url: "https://example.com/doc.pdf",
                title: "報告.pdf",
                site: "Example News",
              }),
              at_ms: 3000,
            },
            { seq: 4, kind: "reply", text: "這是你要的圖片與報告。", at_ms: 4000 },
          ],
        }),
      ],
    });
    mount();
    await flush();

    expect(document.querySelector('[data-act="thinking"]')).toBeNull();
    expect(document.querySelector<HTMLElement>(".think-body")!.hidden).toBe(true);

    document.querySelector<HTMLButtonElement>('[data-act="lightbox"]')!.click();
    expect(document.querySelector(".media-lightbox")).not.toBeNull();
    expect(document.querySelector<HTMLImageElement>(".media-lightbox .lb-img")!.src).toBe("https://example.com/photo.png");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.querySelector(".media-lightbox")).toBeNull();

    document.querySelector<HTMLButtonElement>('[data-act="lightbox"]')!.click();
    const press = (start: Element, end = start) => {
      start.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerId: 1, isPrimary: true }));
      end.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 1, isPrimary: true }));
      end.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    };
    press(document.querySelector(".lb-img")!, document.body);
    expect(document.querySelector(".media-lightbox")).not.toBeNull();
    press(document.body);
    expect(document.querySelector(".media-lightbox")).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('[data-act="lightbox"]'));

    const pdfBtn = document.querySelector<HTMLButtonElement>('[data-act="pdf-expand"]')!;
    pdfBtn.click();
    expect(document.querySelector(".media-pdf")?.classList.contains("is-expanded")).toBe(true);
    expect(pdfBtn.getAttribute("aria-expanded")).toBe("true");

    document.querySelector<HTMLButtonElement>('[data-act="open-url"]')!.click();
    expect(api.openExternalUrl).toHaveBeenCalledWith("https://example.com/photo.png");
  });
});

test("pictures arriving after the first draw leave the drawn lines in place when the next turn comes", async () => {
  vi.useFakeTimers();
  let turns = [turn(2), turn(1)];
  api.agentHistoryList.mockImplementation(async () => ({ turns }));
  mount();
  await flush();
  const drawn = [...document.querySelectorAll<HTMLElement>(".tn[data-id]")];
  expect(drawn).toHaveLength(2);
  emblemTextureArrived();
  setAvatar(null);
  await flush();
  turns = [turn(3), ...turns];
  send({ type: "AgentTurn", turn_id: 3 });
  await vi.advanceTimersByTimeAsync(300);
  expect(document.querySelectorAll(".tn[data-id]")).toHaveLength(3);
  for (const line of drawn) expect(line.isConnected, `line ${line.dataset.id} was replaced`).toBe(true);
});

test("Retry after closing a page answers its original question with the current words", async () => {
  const page = { id: "plan", title: "Plan", rev: 1, height: 320, fallback: "", server: "", source: "html" } as const;
  api.pagesOpen.mockResolvedValue({ ...page, url: "http://127.0.0.1:9/plan" });
  api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { pages: [page], owner_questions: [{
    id: "choose", kind: "show_page", state: "asked", question: "Which plan?", options: [], free_text: true,
    task_id: 1, turn_id: 1, member_id: 0, card_id: "plan", result: null,
  }] })] });
  api.ownerQuestionAnswer.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ status: "answered", accepted: true });
  const agent = mount(); await flush();
  agent.el.querySelector(".pg-frame")!.dispatchEvent(new Event("load"));
  agent.el.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  const form = agent.el.querySelector<HTMLFormElement>(".ra-stage.is-page .composer")!;
  const input = form.querySelector<HTMLTextAreaElement>(".cmp-input")!;
  input.value = "First";
  input.dispatchEvent(new Event("input"));
  form.requestSubmit(); await flush();
  agent.el.querySelector<HTMLButtonElement>("[data-page-back]")!.click();
  input.value = "Revised";
  input.dispatchEvent(new Event("input"));
  form.querySelector<HTMLButtonElement>("[data-card-retry]")!.click();
  await flush();
  expect(api.ownerQuestionAnswer.mock.calls).toEqual([["choose", "First"], ["choose", "Revised"]]);
  expect(api.agentAskText).not.toHaveBeenCalled();
  expect(input.value).toBe("");
  agent.hide();
});

test("a page opened and closed during a file read cancels Send in a conversation", async () => {
  const page = { id: "page", title: "Report", rev: 1, height: 320, fallback: "", server: "", source: "html" } as const;
  api.pagesOpen.mockResolvedValue({ ...page, url: "http://127.0.0.1:9/page" });
  api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { pages: [page] })] });
  const agent = mount(); await flush();
  const form = agent.el.querySelector<HTMLFormElement>(".composer")!;
  const picker = form.querySelector<HTMLInputElement>(".cmp-picker")!;
  let finish!: () => void;
  const file = new File(["notes"], "read.txt");
  Object.defineProperty(file, "arrayBuffer", { value: () => new Promise<ArrayBuffer>(resolve => {
    finish = () => resolve(new TextEncoder().encode("notes").buffer);
  }) });
  Object.defineProperty(picker, "files", { value: [file] });
  picker.dispatchEvent(new Event("change")); await flush();
  form.requestSubmit();
  expect(form.querySelector(".cmp-send[aria-busy]")).not.toBeNull();
  agent.el.querySelector(".pg-frame")!.dispatchEvent(new Event("load"));
  agent.el.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  agent.el.querySelector<HTMLButtonElement>("[data-page-back]")!.click();
  expect(form.querySelector(".cmp-send[aria-busy]")).toBeNull();
  finish(); await flush();
  expect(api.agentAskText).not.toHaveBeenCalled();
  expect(form.querySelector(".cmp-chip")?.textContent).toContain("read.txt");
  agent.hide();
});

test("an answer that comes too late goes back to the message box without a Retry", async () => {
  api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { owner_questions: [{
    id: "late", kind: "ask_owner", state: "asked", question: "Which day?", options: [], free_text: true,
    task_id: 1, turn_id: 1, member_id: 0, card_id: "", result: null,
  }] })] });
  api.ownerQuestionAnswer.mockResolvedValueOnce({ status: "answered", accepted: false });
  const said = vi.spyOn(ui.toaster, "info");
  const agent = mount(); await flush();
  const field = agent.el.querySelector<HTMLTextAreaElement>("[data-owner-answer-input]")!;
  field.value = "Next Tuesday";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  agent.el.querySelector<HTMLButtonElement>('[data-owner-answer="text"]')!.click();
  await flush();
  const form = agent.el.querySelector<HTMLFormElement>(".ra-stage > .ra-dock .composer")!;
  expect(form.querySelector<HTMLTextAreaElement>(".cmp-input")!.value).toBe("Next Tuesday");
  expect(form.querySelector(".composer-failure")).toBeNull();
  expect(said).toHaveBeenCalledWith(t("backend.questionGone"), form);
  said.mockRestore();
  agent.hide();
});
