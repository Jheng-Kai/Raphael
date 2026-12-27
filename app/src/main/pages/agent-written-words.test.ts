// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentTurn, AppContext, MainEvent, Member, MembersList, OwnerQuestion } from "../types";

const api = vi.hoisted(() => Object.fromEntries([
  "statusGet", "agentHistoryList", "agentSent", "agentHistoryClear", "agentAskText", "agentRetract", "agentStop", "agentSendNow",
  "agentQuestionOpen", "agentQuestionAnswer", "agentVoice", "agentVoiceComposed", "cancelSession", "workerCancel", "workerRerun",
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
const ORIGIN = "http://127.0.0.1:5000";
const running = { state: "running", ready: true, control: "member", transport: "docker" };

let agent: ReturnType<typeof createAgent>;
let stored: Record<number, AgentTurn[]>;
let tell: (event: MainEvent) => void = () => {};
const flush = async (): Promise<void> => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
const $ = <T extends HTMLElement>(query: string): T => document.querySelector<T>(query)!;
const composer = (): HTMLTextAreaElement => $<HTMLTextAreaElement>(".page-agent .mb-chat:not(.au-room-pane) .cmp-input");
const answer = (): HTMLTextAreaElement => $<HTMLTextAreaElement>('[data-owner-answer-input="q1"]');
const ticked = (): string[] => [...document.querySelectorAll<HTMLElement>('[data-owner-option][aria-checked="true"]')].map(row => row.dataset.ownerOption!);
const chips = (): string[] => [...document.querySelectorAll(".page-agent .mb-chat:not(.au-room-pane) .cmp-file .cmp-chip-t")].map(chip => chip.textContent ?? "");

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
const write = (words: string, input: HTMLTextAreaElement | HTMLInputElement = composer()): void => { input.focus(); input.value = words; input.dispatchEvent(new Event("input", { bubbles: true })); };
const arrive = async (next: AgentTurn): Promise<void> => {
  stored[3] = [next, ...stored[3]!.filter(turn => turn.id !== next.id)];
  tell({ type: "AgentTurn", turn_id: next.id, member_id: 3 }); await vi.waitFor(() => expect($(`.tn[data-id="${next.id}"]`)).not.toBeNull()); await flush();
};
async function attach(name: string): Promise<void> {
  const picker = $<HTMLInputElement>(".page-agent .cmp-picker");
  Object.defineProperty(picker, "files", { value: [new File(["figures"], name, { type: "text/plain" })], configurable: true });
  picker.dispatchEvent(new Event("change"));
  await flush();
}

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
  api.desktopStatus.mockResolvedValue(running); api.desktopRenew.mockResolvedValue(running); api.desktopClose.mockResolvedValue({});
  api.desktopOpen.mockResolvedValue({ session: "one", url: `${ORIGIN}/one/vnc.html` });
  api.desktopControl.mockResolvedValue(running); api.desktopWallpaper.mockResolvedValue({}); api.ownerClipboardSequence.mockResolvedValue(null);
  api.desktopClipboard.mockResolvedValue({ put: true });
  api.core.mockImplementation(async (method: string, params: Record<string, unknown> = {}) => {
    if (method === "conversations.list") return { conversations: [{ id: Number(params.member_id) * 10 + 1, member_id: params.member_id, is_default: 1, kind: "main", title: "", created_at_ms: 1, updated_at_ms: 1 }] };
    if (method === "settings.get") return { settings: {} };
    return { questions: [] };
  });
});
afterEach(async () => { closeMenu(); agent.hide(); await flush(); document.body.innerHTML = ""; });

test.each([["search", ".side-search-input"], ["new", "#mb-new-name"]] as const)("the tray's %s command keeps focus and the unsent draft", async (action, field) => {
  mount(); await flush();
  write("A draft in progress");
  agent.hide();
  agent.show(action); await flush();
  const input = $<HTMLInputElement>(field);
  expect(document.activeElement).toBe(input);
  write("A partial name", input);
  agent.show(action); await flush();
  expect(document.querySelectorAll(field)).toHaveLength(1);
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("A partial name");
  expect(composer().value).toBe("A draft in progress");
  expect(api.agentAskText).not.toHaveBeenCalled();
});

const LETTER = "Dear Ann, thank you for the figures. Two things are missing";
const COLLEAGUE = turn(37, 3, { scope: "exchange", route: "exchange", source: "member", peer_id: 4, question: "Which figures did you use?", text: "The ones from May", session_id: "handoff:9" });

test("an answer being written on a question card is still there after a look at another member, with the options that were ticked", async () => {
  stored[3] = [asking({ options: ["Short", "Friendly"], multiple: true }), turn(35, 3)];
  mount(); await flush(); await pick(3);
  write(LETTER, answer()); $('[data-owner-option="Friendly"]').click();
  await pick(4); await pick(3);
  expect([answer().value, ticked()]).toEqual([LETTER, ["Friendly"]]);
  expect($<HTMLButtonElement>('[data-owner-answer="choices"]').disabled).toBe(false);
});

test("a colleague's message that arrives in the thread leaves the answer, the caret and the typing where they were", async () => {
  stored[3] = [asking(), turn(35, 3)];
  mount(); await flush(); await pick(3);
  write(LETTER, answer()); answer().setSelectionRange(9, 9);
  await arrive(COLLEAGUE);
  expect([answer().value, document.activeElement === answer(), answer().selectionStart]).toEqual([LETTER, true, 9]);
});

test("an answer that was given, or taken back by hand, does not come back on the next card", async () => {
  stored[3] = [asking(), turn(35, 3)];
  api.ownerQuestionAnswer.mockResolvedValue({});
  mount(); await flush(); await pick(3);
  write(LETTER, answer()); write("", answer());
  await pick(4); await pick(3);
  expect(answer().value).toBe("");
  write(LETTER, answer()); $('[data-owner-answer="text"]').click(); await flush();
  expect(api.ownerQuestionAnswer).toHaveBeenCalledWith("q1", LETTER);
  await pick(4); await pick(3);
  expect(answer().value).toBe("");
});

const EXAMPLE = "Tell me what is new in my inbox";
const tryAnApp = async (): Promise<void> => { agent.show(`draft:${EXAMPLE}`); await flush(); };

test("Try it on a connected app puts its example in an empty composer, in the place of an earlier one, and sends nothing", async () => {
  mount(); await flush(); await pick(3);
  agent.show("draft:Show my open issues"); await flush();
  await tryAnApp();
  expect(composer().value).toBe(EXAMPLE);
  expect(api.agentAskText).not.toHaveBeenCalled();
});

test("Try it on a connected app comes after the message and the file the owner was putting together", async () => {
  mount(); await flush(); await pick(3);
  write("Please check these three contracts before Friday, and tell Ann"); await attach("figures.txt");
  await tryAnApp();
  expect([composer().value, chips()]).toEqual([`Please check these three contracts before Friday, and tell Ann\n\n${EXAMPLE}`, ["figures.txt"]]);
});

function frameSays(state: string): void {
  const frame = $<HTMLIFrameElement>(".desktop-screen iframe");
  window.dispatchEvent(new MessageEvent("message", { source: frame.contentWindow, origin: ORIGIN, data: { type: "raphael-desktop", state } }));
}

async function tryTaughtSkill(): Promise<void> {
  if ($(".conversation-trigger").getAttribute("aria-expanded") !== "true") $(".conversation-trigger").click();
  $('[data-det="tab"][data-tab="computer"]').click(); await flush();
  frameSays("connected"); frameSays("painted"); await flush();
  api.desktopTeach.mockResolvedValueOnce({ id: "demo", state: "recording", text: "" });
  $('[data-desktop="teach"]').click(); await flush();
  api.desktopTeach.mockResolvedValueOnce({ id: "demo", state: "draft", text: "Open the report and total it" });
  $('[data-desktop="teach"]').click(); await flush();
  api.desktopTeach.mockResolvedValueOnce({ skill: { id: 9, name: "report" } });
  $('[data-res="skill-save"]').click(); await flush();
  $<HTMLInputElement>("[data-teach-input]").value = "Quarter two";
  $('[data-desktop="try-teach"]').click(); await flush();
}
const TRIAL = 'Try the skill "report" once with this new input: Quarter two';

test("trying a taught skill sends its words alone and leaves both composers empty", async () => {
  let answered!: () => void;
  api.agentAskText.mockImplementation(() => new Promise<void>(resolve => { answered = resolve; }));
  mount(); await flush(); await pick(3);
  await tryTaughtSkill();
  expect(api.agentAskText.mock.calls.map(call => call.slice(0, 3))).toEqual([[TRIAL, [], 3]]);
  await pick(4); answered(); await flush();
  expect(composer().value).toBe("");
  await pick(3);
  expect(composer().value).toBe("");
});

test("trying a taught skill does not send the file that waits in the composer", async () => {
  mount(); await flush(); await pick(3);
  write("Compare this with last year"); await attach("figures.txt");
  expect(chips()).toEqual(["figures.txt"]);
  await tryTaughtSkill();
  expect(api.agentAskText.mock.calls.map(call => call.slice(0, 3))).toEqual([[TRIAL, [], 3]]);
});

test("words waiting in the composer stay with their member while a taught skill is tried", async () => {
  let answered!: () => void;
  api.agentAskText.mockImplementation(() => new Promise<void>(resolve => { answered = resolve; }));
  mount(); await flush(); await pick(3);
  write("Compare this with last year");
  await tryTaughtSkill();
  await pick(4); answered(); await flush();
  const planner = composer().value;
  await pick(3);
  expect({ planner, teacher: composer().value }).toEqual({ planner: "", teacher: "Compare this with last year" });
});
