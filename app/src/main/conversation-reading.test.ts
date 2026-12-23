// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentTurn, AppContext, MainEvent, Member, MembersList } from "./types";

const api = vi.hoisted(() => Object.fromEntries([
  "statusGet", "agentHistoryList", "agentSent", "agentHistoryClear", "agentAskText", "agentRetract", "agentStop", "agentSendNow",
  "agentQuestionOpen", "agentQuestionAnswer", "agentVoice", "agentVoiceComposed", "cancelSession", "workerCancel", "workerRerun",
  "membersList", "membersRead", "membersViewing", "membersToolChoices", "membersSkillsList", "membersCommandsList", "membersUpdate",
  "membersGreet", "settingsGet", "toolsetsList", "routinesList", "modelsCatalog", "providersList", "brainsCli", "core", "roomsList",
  "roomMessages", "pagesOpen", "pagesViewing", "pagesVideoBase", "openExternalUrl",
].map(name => [name, vi.fn()])));
vi.mock("./api", () => api);

import { Cleared } from "./cleared";
import { createAgent } from "./pages/agent";
import { closeMenu } from "./ui";

const member = (id: number, name: string): Member => ({
  id, name, role: "", instructions: "", avatar: "", group_id: null, model: "", tools: null, position: id, created: 0,
  unread: false, waiting: false, preview: "", last_at: null,
});
const LIST: MembersList = { members: [member(0, "Raphael"), member(3, "Teacher"), member(4, "Planner")], groups: [] };
const NOW = Date.parse("2026-12-20T10:00:00+08:00");
const turn = (id: number, of: number, more: Partial<AgentTurn> = {}): AgentTurn => ({
  id, created_at_ms: NOW - (1000 - id) * 60_000, question: `question ${id}`, route: "chat", prefix: "", text: `answer ${id}`, detail: null,
  status: "done", source: "app", session_id: `s-${id}`, member_id: of, conversation_id: of * 10 + 1, scope: "private", ...more,
});

let stored: AgentTurn[] = [];

function historyList(q: { limit?: number; member_id?: number; before_id?: number; around_id?: number; after_id?: number; turn_ids?: number[] }) {
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 200);
  const mine = stored.filter(item => (item.member_id ?? 0) === (q.member_id ?? 0));
  const newestFirst = (items: AgentTurn[]): AgentTurn[] => [...items].sort((a, b) => b.id - a.id);
  const copy = (items: AgentTurn[]): AgentTurn[] => structuredClone(items);
  if (q.after_id !== undefined) {
    const fresh = mine.filter(item => item.id > q.after_id!).sort((a, b) => a.id - b.id);
    const most = Math.min(limit, 50), first = fresh.slice(0, most);
    const changed = mine.filter(item => q.turn_ids?.includes(item.id));
    const rows = new Map([...first, ...changed].map(item => [item.id, item]));
    return { turns: copy(newestFirst([...rows.values()])), delta: true, has_more: fresh.length > most,
      removed_ids: (q.turn_ids ?? []).filter(id => !changed.some(item => item.id === id)),
      next_after_id: first.length ? first[first.length - 1]!.id : q.after_id, pending_questions: [] };
  }
  const listed = (before?: number): AgentTurn[] => newestFirst(mine.filter(item => before === undefined || item.id < before)).slice(0, limit);
  if (q.around_id !== undefined) {
    const after = mine.filter(item => item.id > q.around_id!).sort((a, b) => a.id - b.id).slice(0, limit);
    return { turns: copy(newestFirst([...listed(q.around_id + 1), ...after])), pending_questions: [] };
  }
  return { turns: copy(listed(q.before_id)), pending_questions: [] };
}

let agent: ReturnType<typeof createAgent>;
let emit: (event: MainEvent) => void;
const flush = async (): Promise<void> => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
const $ = <T extends HTMLElement>(query: string): T => document.querySelector<T>(query)!;
const shownIds = (): number[] => [...document.querySelectorAll<HTMLElement>(".page-agent .tn[data-id]")].map(line => Number(line.dataset.id));
const editable = (): number[] => [...document.querySelectorAll<HTMLElement>('.page-agent .owner-message [data-act="edit-message"]:not([hidden])')]
  .map(button => Number(button.closest<HTMLElement>(".tn")!.dataset.id));
const windowTotal = (): number => Number($(".page-agent .ra-scroll").dataset.windowTotal);

function mount(): void {
  const app = {
    go: vi.fn(), device: () => ({ dictation_mode: "hold" }),
    onEvent(handler: (event: MainEvent) => void) { emit = handler; return () => {}; },
    undo: { begin: vi.fn() }, cleared: new Cleared(),
  } as unknown as AppContext;
  agent = createAgent(app);
  document.body.append(agent.el);
  agent.el.hidden = false;
  agent.show();
}

async function scrollEarlier(): Promise<void> {
  const scroller = $(".page-agent .ra-scroll");
  vi.advanceTimersToNextFrame();
  scroller.scrollTop = 0;
  scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
  vi.advanceTimersToNextFrame();
  await flush();
}

async function pick(id: number): Promise<void> {
  $(`.mb-col [data-member="${id}"]`).click();
  await flush(); await vi.advanceTimersByTimeAsync(50); await flush();
}

async function openFoundMessage(id: number): Promise<void> {
  $('[data-col="search"]').click();
  const field = $<HTMLInputElement>(".side-search-input");
  field.value = `question ${id}`;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.advanceTimersByTimeAsync(250); await flush();
  $(`[data-message-result="${id}"]`).click();
  await flush(); await vi.advanceTimersByTimeAsync(50); await flush();
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  localStorage.clear();
  document.body.innerHTML = "";
  for (const fn of Object.values(api)) fn.mockReset();
  stored = [turn(1, 0)];
  api.agentHistoryList.mockImplementation(async (q: Parameters<typeof historyList>[0]) => historyList(q));
  api.agentQuestionOpen.mockResolvedValue(null);
  api.membersList.mockImplementation(async () => structuredClone(LIST));
  api.membersRead.mockResolvedValue({}); api.membersViewing.mockResolvedValue({});
  api.membersGreet.mockResolvedValue({ turn_id: 1 });
  api.membersToolChoices.mockResolvedValue({ tools: [], connections: [] });
  api.membersSkillsList.mockResolvedValue({ skills: [] }); api.membersCommandsList.mockResolvedValue({ commands: [] });
  api.settingsGet.mockResolvedValue({ settings: {} });
  api.toolsetsList.mockResolvedValue({ groups: [] }); api.routinesList.mockResolvedValue({ routines: [] });
  api.modelsCatalog.mockResolvedValue(null); api.providersList.mockResolvedValue({ providers: [] }); api.brainsCli.mockResolvedValue({ clis: [] });
  api.statusGet.mockResolvedValue({ openrouter: { state: "ok" }, spend: { month_usd: 0, limit_usd: 10 } });
  api.roomsList.mockResolvedValue({ rooms: [] });
  api.pagesViewing.mockResolvedValue({ viewing: null });
  api.core.mockImplementation(async (method: string, params: Record<string, unknown> = {}) => {
    if (method === "conversations.list") return { conversations: [{ id: Number(params.member_id) * 10 + 1, member_id: params.member_id, is_default: 1, kind: "main", title: "", created_at_ms: 1, updated_at_ms: 1 }] };
    if (method === "settings.get") return { settings: {} };
    if (method === "messages.search") {
      const found = stored.filter(item => item.question === params.query);
      return { turns: found.map(item => ({ ...item, conversation_title: "" })) };
    }
    return { questions: [] };
  });
});
afterEach(() => { closeMenu(); agent.hide(); vi.useRealTimers(); document.body.innerHTML = ""; });

const thread = (count: number): AgentTurn[] => Array.from({ length: count }, (_, i) => turn(i + 1, 3));

test("a conversation opened as usual ends with its newest message and scrolls up to its first", async () => {
  stored = thread(200);
  mount(); await flush(); await pick(3);
  expect(shownIds()[shownIds().length - 1]).toBe(200);
  const seen = new Set(shownIds());
  for (let i = 0; i < 14; i++) { await scrollEarlier(); shownIds().forEach(id => seen.add(id)); }
  expect([...seen].sort((a, b) => a - b)).toEqual(Array.from({ length: 200 }, (_, i) => i + 1));
});

test("a message found near the end of a short conversation opens with the whole conversation around it", async () => {
  stored = thread(40);
  mount(); await flush(); await pick(4); await openFoundMessage(20);
  expect(shownIds()).toContain(20);
  expect(windowTotal()).toBe(40);
  expect(editable()).toEqual([40]);
});

test("a message found in the search opens a conversation that still reaches its newest message", async () => {
  stored = thread(200);
  mount(); await flush(); await pick(4); await openFoundMessage(100);
  expect(shownIds()).toContain(100);
  await vi.advanceTimersByTimeAsync(60_000); await flush();
  $(".page-agent .ra-scroll").dispatchEvent(new CustomEvent("conversation-latest")); await flush();
  expect(shownIds()[shownIds().length - 1]).toBe(200);
});

test("a message found in the search opens a conversation that still scrolls up to its first message", async () => {
  stored = thread(200);
  mount(); await flush(); await pick(4); await openFoundMessage(100);
  const seen = new Set(shownIds());
  for (let i = 0; i < 14; i++) { await scrollEarlier(); shownIds().forEach(id => seen.add(id)); }
  expect(Math.min(...seen)).toBe(1);
});

test("a message found in the search never makes an older message the one that can be edited", async () => {
  stored = thread(200);
  mount(); await flush(); await pick(4); await openFoundMessage(100);
  $(".page-agent .ra-scroll").dispatchEvent(new CustomEvent("conversation-latest")); await flush();
  expect(editable().filter(id => id !== 200)).toEqual([]);
});

function layOutThread(): HTMLElement {
  const scroller = $(".page-agent .ra-scroll");
  Object.defineProperties(scroller, {
    scrollHeight: { get: () => shownIds().length * 100 },
    clientHeight: { value: 600 },
  });
  return scroller;
}

async function scrollLater(): Promise<void> {
  const scroller = $(".page-agent .ra-scroll");
  vi.advanceTimersToNextFrame();
  scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight;
  scroller.dispatchEvent(new Event("scroll"));
  scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 }));
  vi.advanceTimersToNextFrame();
  await flush();
}

async function canRegenerate(id: number): Promise<boolean> {
  $(`.tn[data-id="${id}"] .ra [data-act="more-message"]`).click();
  await flush();
  const offered = !!document.querySelector('[data-pick="regenerate"]');
  closeMenu();
  return offered;
}

test("reading forward from a search result reaches every later message as the conversation grows", async () => {
  stored = thread(320);
  mount(); await flush(); await pick(4); await openFoundMessage(90);
  layOutThread();
  const first = shownIds();
  expect(first).toContain(89);
  expect(first).toContain(91);
  expect(windowTotal()).toBe(100);
  stored.push(turn(321, 3));
  emit({ type: "AgentTurn", turn_id: 321, member_id: 3 });
  await vi.advanceTimersByTimeAsync(500); await flush();
  expect(shownIds()).toEqual(first);
  const seen = new Set(first);
  for (let i = 0; i < 16 && !seen.has(321); i++) {
    await scrollLater();
    const ids = shownIds();
    expect(ids.length).toBeLessThanOrEqual(100);
    expect(ids).toEqual(ids.map((_, index) => ids[0] + index));
    ids.forEach(id => seen.add(id));
    expect(editable()).toEqual(ids.includes(321) ? [321] : []);
  }
  expect([...seen]).toEqual(Array.from({ length: 322 - first[0] }, (_, index) => first[0] + index));
  expect(await canRegenerate(320)).toBe(false);
  expect(await canRegenerate(321)).toBe(true);
}, 15_000);

test("the last message of a full page has no last-message actions until the end is known", async () => {
  stored = thread(150);
  mount(); await flush(); await pick(4); await openFoundMessage(100);
  layOutThread();
  let finish!: () => void;
  api.agentHistoryList.mockImplementationOnce((query: Parameters<typeof historyList>[0]) =>
    new Promise(resolve => { finish = () => resolve(historyList(query)); }));
  await scrollLater(); await scrollLater();
  expect(shownIds()).toContain(150);
  expect(editable()).toEqual([]);
  expect(await canRegenerate(150)).toBe(false);
  expect($(".page-agent .conversation-latest").hidden).toBe(false);
  finish(); await flush();
  expect(editable()).toEqual([150]);
  expect(await canRegenerate(150)).toBe(true);
});

test("a late search read cannot replace a second jump in the same conversation", async () => {
  stored = thread(500);
  mount(); await flush(); await pick(4);
  let finish!: () => void;
  api.agentHistoryList.mockImplementationOnce((query: Parameters<typeof historyList>[0]) =>
    new Promise(resolve => { finish = () => resolve(historyList(query)); }));
  await openFoundMessage(350);
  await openFoundMessage(80);
  const second = shownIds();
  expect(second).toContain(80);
  finish(); await flush();
  expect(shownIds()).toEqual(second);
  layOutThread();
  await scrollLater(); await scrollLater(); await scrollLater();
  expect(shownIds()).toContain(131);
  expect(shownIds()).not.toContain(350);
});

test("sending from an old result shows the new message with its immediate predecessors", async () => {
  stored = thread(400);
  mount(); await flush(); await pick(4); await openFoundMessage(75);
  api.agentAskText.mockImplementation(async (question: string, _files: unknown, member: number, options: { requestId: string }) => {
    stored.push(turn(401, member, { question, session_id: options.requestId }));
  });
  const input = $<HTMLTextAreaElement>(".page-agent .composer .cmp-input");
  input.value = "A new question";
  input.dispatchEvent(new Event("input"));
  $<HTMLFormElement>(".page-agent .composer").requestSubmit();
  await flush(); await vi.advanceTimersByTimeAsync(500); await flush();
  expect(shownIds().slice(-3)).toEqual([399, 400, 401]);
  expect($('[data-id="401"] .owner-message').textContent).toContain("A new question");
  expect(editable()).toEqual([401]);
  expect(document.querySelector(".tn.is-pending")).toBeNull();
});

test("prepending history keeps the first visible message at its screen position", async () => {
  stored = thread(300);
  mount(); await flush(); await pick(4); await openFoundMessage(150);
  const scroller = layOutThread();
  await scrollEarlier();
  const first = shownIds()[0];
  const line = $(`.tn[data-id="${first}"]`);
  for (const node of document.querySelectorAll<HTMLElement>(".thread .tn[data-id]")) {
    node.getBoundingClientRect = () => new DOMRect(0, shownIds().indexOf(Number(node.dataset.id)) * 100 - scroller.scrollTop, 400, 100);
  }
  scroller.scrollTop = 0;
  const top = line.getBoundingClientRect().top;
  await scrollEarlier();
  expect(shownIds()[0]).toBe(first - 20);
  expect(line.isConnected).toBe(true);
  expect(line.getBoundingClientRect().top).toBe(top);
});

test("the latest button wins over a slow forward read and leaves no gap above the newest page", async () => {
  stored = thread(350);
  mount(); await flush(); await pick(4); await openFoundMessage(100);
  layOutThread();
  let finish!: () => void;
  api.agentHistoryList.mockImplementationOnce((query: Parameters<typeof historyList>[0]) =>
    new Promise(resolve => { finish = () => resolve(historyList(query)); }));
  await scrollLater(); await scrollLater();
  stored.push(turn(351, 3));
  $(".page-agent .conversation-latest").click();
  await flush();
  expect(shownIds().slice(-2)).toEqual([350, 351]);
  finish(); await flush();
  expect(editable()).toEqual([351]);
  await scrollEarlier(); await scrollEarlier();
  expect(shownIds()).toEqual(Array.from({ length: 65 }, (_, index) => 287 + index));
});
