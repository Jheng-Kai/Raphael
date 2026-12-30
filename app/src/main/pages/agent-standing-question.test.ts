// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentTurn, AppContext, MainEvent, Member, MembersList, OwnerQuestion } from "../types";

const api = vi.hoisted(() => Object.fromEntries([
  "statusGet", "agentHistoryList", "agentSent", "agentHistoryClear", "agentAskText", "agentRetract", "agentStop", "agentSendNow",
  "agentQuestionOpen", "agentQuestionAnswer", "agentVoiceComposed", "cancelSession", "workerCancel", "workerRerun",
  "membersList", "membersRead", "membersViewing", "membersToolChoices", "membersSkillsList", "membersCommandsList", "membersUpdate",
  "membersGreet", "settingsGet", "toolsetsList", "routinesList", "modelsCatalog", "providersList", "brainsCli", "core", "roomsList",
  "roomMessages", "openExternalUrl", "desktopStatus", "desktopOpen", "desktopRenew", "desktopClose", "desktopControl", "desktopTeach",
  "desktopWallpaper", "ownerClipboardSequence", "desktopClipboard", "ownerQuestionAnswer", "ownerQuestionBring",
].map(name => [name, vi.fn()])));
vi.mock("../api", () => api);

import { Cleared } from "../cleared";
import { createAgent } from "./agent";
import { setLocale } from "../i18n";
import { closeMenu } from "../ui";

const member = (id: number, name: string): Member => ({
  id, name, role: "", instructions: "", avatar: "", group_id: null, model: "", tools: null, position: id, created: 0,
  unread: false, waiting: false, preview: "", last_at: null,
});
const LIST: MembersList = { members: [member(0, "Raphael"), member(3, "Teacher"), member(4, "Planner")], groups: [] };
const turn = (id: number, of: number, more: Partial<AgentTurn> = {}): AgentTurn => ({
  id, created_at_ms: 1_000 * id, question: `question ${id}`, route: "chat", prefix: "", text: `answer ${id}`, detail: null,
  status: "done", source: "app", session_id: `s-${id}`, member_id: of, conversation_id: of * 10 + 1, scope: "private", ...more,
});
const asking = (more: Partial<OwnerQuestion> = {}): AgentTurn => turn(36, 3, { status: "running", text: "", owner_questions: [{ id: "q1", task_id: 7, turn_id: 36, member_id: 3, kind: "ask_owner", card_id: "",
  question: "What should the letter say?", options: [], free_text: true, state: "asked", result: null, created_at_ms: 36_000, ...more }] });

let agent: ReturnType<typeof createAgent>;
let stored: Record<number, AgentTurn[]>;
let tell: (event: MainEvent) => void = () => {};
const flush = async (): Promise<void> => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
const $ = <T extends HTMLElement>(query: string): T => document.querySelector<T>(query)!;
const answer = (): HTMLTextAreaElement => $<HTMLTextAreaElement>('[data-owner-answer-input="q1"]');
function mount(): void {
  const app = {
    go: vi.fn(), device: () => ({ dictation_mode: "toggle" }),
    onEvent(handler: (event: MainEvent) => void) { tell = handler; return () => {}; },
    undo: { begin: vi.fn() }, cleared: new Cleared(),
  } as unknown as AppContext;
  agent = createAgent(app);
  document.body.append(agent.el);
  agent.el.hidden = false;
  agent.show();
}
const pick = async (id: number): Promise<void> => { $(`.mb-col [data-member="${id}"]`).click(); await flush(); };
const write = (words: string, input: HTMLTextAreaElement): void => { input.focus(); input.value = words; input.dispatchEvent(new Event("input", { bubbles: true })); };
beforeEach(() => {
  setLocale("en");
  localStorage.clear();
  document.body.innerHTML = "";
  for (const fn of Object.values(api)) fn.mockReset();
  stored = { 0: [turn(5, 0)], 3: [turn(35, 3)], 4: [turn(45, 4)] };
  api.agentHistoryList.mockImplementation(async (q: { member_id?: number }) => ({ turns: structuredClone(stored[q.member_id ?? 0]) }));
  api.agentQuestionOpen.mockResolvedValue(null);
  api.agentAskText.mockResolvedValue(undefined);
  api.membersList.mockImplementation(async () => structuredClone(LIST));
  api.membersRead.mockResolvedValue({}); api.membersViewing.mockResolvedValue({});
  api.membersGreet.mockResolvedValue({ turn_id: 1 });
  api.membersToolChoices.mockResolvedValue({ tools: [], connections: [] });
  api.membersSkillsList.mockResolvedValue({ skills: [] }); api.membersCommandsList.mockResolvedValue({ commands: [] });
  api.settingsGet.mockResolvedValue({ settings: { computer_ssh_alias: "" } });
  api.toolsetsList.mockResolvedValue({ groups: [] }); api.routinesList.mockResolvedValue({ routines: [] });
  api.modelsCatalog.mockResolvedValue(null); api.providersList.mockResolvedValue({ providers: [] }); api.brainsCli.mockResolvedValue({ clis: [] });
  api.statusGet.mockResolvedValue({ openrouter: { state: "ok" }, spend: { month_usd: 0, limit_usd: 10 } });
  api.roomsList.mockResolvedValue({ rooms: [] });
  api.desktopStatus.mockResolvedValue({ state: "running" }); api.desktopRenew.mockResolvedValue({ state: "running" }); api.desktopClose.mockResolvedValue({});
  api.core.mockImplementation(async (method: string, params: Record<string, unknown> = {}) => {
    if (method === "conversations.list") return { conversations: [{ id: Number(params.member_id) * 10 + 1, member_id: params.member_id, is_default: 1, kind: "main", title: "", created_at_ms: 1, updated_at_ms: 1 }] };
    if (method === "settings.get") return { settings: {} };
    return { questions: [] };
  });
});
afterEach(async () => { closeMenu(); agent.hide(); await flush(); document.body.innerHTML = ""; });
const NOTE = turn(37, 3, { question: "Morning round", source: "routine", route: "routine", text: "Two new files arrived", session_id: "routine:1" });
const COLLEAGUE = turn(37, 3, { scope: "exchange", route: "exchange", source: "member", peer_id: 4, question: "Which figures did you use?", text: "The ones from May", session_id: "handoff:9" });
const LETTER = "Dear Ann, two things are missing";
const items = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(".page-agent .mb-chat:not(.au-room-pane) .thread > li")];
const keys = (): string[] => items().map(item => item.dataset.key!);
const card = (): HTMLElement => $('[data-owner-question="q1"]');
const refresh = async (turns: AgentTurn[], pending: OwnerQuestion[] = []): Promise<void> => {
  stored[3] = turns;
  api.agentHistoryList.mockImplementation(async (q: { member_id?: number }) => ({ turns: structuredClone(stored[q.member_id ?? 0]), pending_questions: q.member_id === 3 ? pending : [] }));
  const reads = api.agentHistoryList.mock.calls.length;
  tell({ type: "AgentTurn", turn_id: turns[0]!.id, member_id: 3 });
  await vi.waitFor(() => expect(api.agentHistoryList.mock.calls.length).toBeGreaterThan(reads));
  await flush();
};
const open = async (turns: AgentTurn[]): Promise<void> => { stored[3] = turns; mount(); await flush(); await pick(3); };
const waiting = (): AgentTurn => ({ ...asking(), status: "done" });

test("a single question stands right after the turn that asked it, with the member's face under it", async () => {
  await open([waiting(), turn(35, 3)]);
  expect(keys().slice(-3)).toEqual(["turn:36", "asked:q1", "presence:3:31"]);
  expect(document.querySelectorAll('[data-owner-question="q1"]')).toHaveLength(1);
  expect(document.querySelectorAll(".page-agent .thread .live-presence")).toHaveLength(1);
  expect(items()[items().length - 1]!.textContent).toBe("");
});

test.each([["a later turn with its reply", NOTE], ["a colleague's exchange", COLLEAGUE]])("a waiting card stands last, below %s, and stays the same element with what was typed", async (_name, later) => {
  await open([waiting(), turn(35, 3)]);
  const before = card();
  write(LETTER, answer()); answer().setSelectionRange(9, 9);
  await refresh([later, waiting(), turn(35, 3)]);
  expect(keys().indexOf("turn:37")).toBeGreaterThan(-1);
  expect(keys().slice(-2)).toEqual(["asked:q1", "presence:3:31"]);
  expect(card()).toBe(before);
  expect([answer().value, document.activeElement === answer(), answer().selectionStart]).toEqual([LETTER, true, 9]);
});

test("work that goes on has its live line above the card and there is one face", async () => {
  await open([turn(37, 3, { status: "running", text: "" }), waiting(), turn(35, 3)]);
  expect(keys().slice(-2)).toEqual(["turn:37", "asked:q1"]);
  expect(document.querySelectorAll(".page-agent .thread .live-presence")).toHaveLength(1);
  expect(items()[items().length - 2]!.querySelector(".live-presence")).not.toBeNull();
});

test("a question whose turn is outside the loaded page stands last too", async () => {
  await open([turn(40, 3)]);
  await refresh([turn(40, 3)], [asking().owner_questions![0]!]);
  expect(keys().slice(-2)).toEqual(["asked:q1", "presence:3:31"]);
});

test("answered after later turns, the card folds under them and a reload shows the same place", async () => {
  await open([waiting(), turn(35, 3)]);
  await refresh([NOTE, waiting(), turn(35, 3)]);
  const done = { ...asking().owner_questions![0]!, turn_id: 38, state: "answered" as const, result: { state: "answered", answer: "Short" } };
  const moved = turn(38, 3, { question: "", text: "", session_id: "s-36:asked-q1", task: { id: 7, state: "done", started_at_ms: 1, finished_at_ms: 2 }, owner_questions: [done] });
  const after = [moved, NOTE, { ...waiting(), owner_questions: [] }, turn(35, 3)];
  await refresh(after);
  const place = () => [items()[items().length - 1]!.dataset.key, items()[items().length - 1]!.querySelector('[data-owner-question="q1"]') !== null, document.querySelectorAll('[data-owner-question="q1"]').length];
  expect(place()).toEqual(["turn:38", true, 1]);
  agent.hide(); document.body.innerHTML = "";
  await open(after);
  expect(place()).toEqual(["turn:38", true, 1]);
});

test("pressing the button of a waiting card out of sight goes to it without moving it", async () => {
  await open([NOTE, waiting(), turn(35, 3)]);
  const target = card();
  target.scrollIntoView = vi.fn();
  vi.spyOn(target, "getBoundingClientRect").mockReturnValue({ top: 900, bottom: 1000 } as DOMRect);
  vi.spyOn($(".page-agent .mb-chat:not(.au-room-pane) .ra-scroll"), "getBoundingClientRect").mockReturnValue({ top: 0, bottom: 400, height: 400 } as DOMRect);
  $(".page-agent .mb-chat:not(.au-room-pane) .ra-scroll").dispatchEvent(new Event("scroll"));
  await vi.waitFor(() => expect($(".waiting-cards:not([hidden])")).not.toBeNull());
  $(".waiting-cards:not([hidden])").click(); await flush();
  expect(target.scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "instant" });
  expect(api.ownerQuestionBring).not.toHaveBeenCalled();
});
