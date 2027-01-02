// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { recording } from "../test-support/voice";
import type { AgentTurn, AppContext, MainEvent, Member, MembersList, OwnerQuestion, PermissionCard, TurnAttachment, MessageQuote } from "../types";

const api = vi.hoisted(() => Object.fromEntries([
  "statusGet", "agentHistoryList", "agentSent", "agentHistoryClear", "agentAskText", "agentRetract", "agentStop", "agentSendNow",
  "agentQuestionOpen", "agentQuestionAnswer", "composerVoice", "agentVoiceComposed", "cancelSession", "workerCancel", "workerRerun",
  "membersList", "membersRead", "membersViewing", "membersToolChoices", "membersSkillsList", "membersCommandsList", "membersUpdate",
  "memberMessagingStatus", "membersGreet", "settingsGet", "toolsetsList", "routinesList", "modelsCatalog", "providersList", "brainsCli", "core", "roomsList",
  "roomMessages", "openAttachment", "openExternalUrl", "desktopStatus", "desktopOpen", "desktopRenew", "desktopClose", "desktopControl", "desktopTeach",
  "desktopWallpaper", "ownerClipboardSequence", "desktopClipboard", "ownerQuestionAnswer", "ownerQuestionBring",
].map(name => [name, vi.fn()])));
vi.mock("../api", () => api);

import { Cleared } from "../cleared";
import { IS_MAC } from "../../shared/platform";
import { cancelGesture } from "../../shared/cancel-gesture";
import { createAgent } from "./agent";
import { setLocale, t } from "../i18n";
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

function mount(mode: "hold" | "toggle" = "toggle"): void {
  const listeners = new Set<(event: MainEvent) => void>();
  tell = event => [...listeners].forEach(listener => listener(event));
  const app = {
    go: vi.fn(), device: () => ({ dictation_mode: mode }),
    onEvent(handler: (event: MainEvent) => void) { listeners.add(handler); return () => void listeners.delete(handler); },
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
  api.memberMessagingStatus.mockResolvedValue({ connected: false, pending: [] });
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
    if (method === "agent.history.side.list") return { chats: [] };
    if (method === "members.library") return { files: [] };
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

test.each([["search", ".side-search-input"], ["new", "#mb-new-name"]] as const)("the tray's %s command opens beside the open panel, a side chat and Find", async (action, field) => {
  mount(); await flush(); await pick(3);
  write("A draft in progress");
  sideKey();
  const side = $<HTMLTextAreaElement>(".side-chat .cmp-input");
  write("Half a question", side);
  agent.show(action); await flush();
  expect(document.activeElement).toBe($(field));
  closeMenu(); $('[data-dlg="cancel"]')?.click(); await flush();
  expect($(field)).toBeNull();
  expect([$(".side-chat .cmp-input") === side, side.value, composer().value]).toEqual([true, "Half a question", "A draft in progress"]);
  $(".side-chat .back-button").click();
  expect($(".mb-det").hidden).toBe(false);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", code: "KeyF", metaKey: IS_MAC, ctrlKey: !IS_MAC, cancelable: true }));
  agent.show(action); await flush();
  expect(document.activeElement).toBe($(field));
  expect($(".mb-det").hidden).toBe(false);
});

test("a dialog in front keeps what was typed when the tray asks for the search", async () => {
  mount(); await flush();
  agent.show("new"); await flush();
  const name = $<HTMLInputElement>("#mb-new-name");
  write("A partial name", name);
  agent.show("search"); await flush();
  expect($(".side-search-input")).toBeNull();
  expect([$("#mb-new-name") === name, name.value]).toEqual([true, "A partial name"]);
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

test("a message said beside a waiting card is handed over at once, and a restart during its answer does not put it back", async () => {
  const card: PermissionCard = { id: "q9", source: "ask", kind: "tool", service: "Mail", tool: "send", summary: "Send the letter?", reason: null,
    digest: "d".repeat(64), always: true, state: "pending", expires_at_ms: Date.now() + 90_000 };
  stored[3] = [turn(36, 3, { status: "confirm", text: "", permissions: [card] }), ...stored[3]!];
  const usual = api.core.getMockImplementation()!;
  let judge!: (judged: { route: string }) => void;
  api.core.mockImplementation((method: string, params: Record<string, unknown> = {}) =>
    method === "agent.permission_input" ? new Promise(resolve => { judge = resolve; }) : usual(method, params));
  api.agentAskText.mockReturnValue(new Promise(() => {}));
  const said = () => api.agentAskText.mock.calls.map(call => call[0]), kept = () => localStorage.getItem("raphael.composer.drafts") ?? "";
  const say = async (words: string) => { write(words); composer().closest("form")!.requestSubmit(); await flush(); };
  mount(); await flush(); await pick(3);
  await say("Which room?");
  expect([said(), kept().includes("Which room?")]).toEqual([[], true]);
  judge({ route: "message" }); await flush();
  expect([said(), kept()]).toEqual([["Which room?"], ""]);
  await say("And when?");
  judge({ route: "message" }); await flush();
  expect([said(), kept()]).toEqual([["Which room?", "And when?"], ""]);
  agent.hide(); document.body.innerHTML = "";
  mount(); await flush(); await pick(3);
  expect(composer().value).toBe("");
});

test("words typed while the app still opens the conversation stay in the box, after the words kept there", async () => {
  localStorage.setItem("raphael.composer.drafts", JSON.stringify({ "member:0:1": { text: "Kept before" } }));
  let open!: () => void;
  const opening = new Promise<void>(resolve => { open = resolve; });
  const usual = api.core.getMockImplementation()!;
  api.core.mockImplementation(async (method: string, params: Record<string, unknown> = {}) => {
    if (method === "conversations.list") await opening;
    return usual(method, params);
  });
  mount(); await flush();
  write("Typed early");
  open(); await flush();
  expect(composer().value).toBe("Kept before\n\nTyped early");
  composer().closest("form")!.requestSubmit(); await flush();
  expect(localStorage.getItem("raphael.composer.drafts")).toBeNull();
});

test("a sentence brought back with the up arrow and left as it is is not kept as unsent", async () => {
  api.agentSent.mockResolvedValue(["Sent yesterday"]);
  const kept = (): string | null => { window.dispatchEvent(new Event("pagehide")); return localStorage.getItem("raphael.composer.drafts"); };
  const recall = async (): Promise<void> => {
    composer().setSelectionRange(0, 0);
    composer().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true })); await flush();
    expect(composer().value).toBe("Sent yesterday");
  };
  mount(); await flush(); await pick(3);
  await recall();
  expect(kept()).toBeNull();
  write("Half written"); await recall();
  expect(kept()).toContain("Half written");
  await pick(4); await pick(3);
  expect(composer().value).toBe("Half written");
  await recall(); write("Sent yesterday, and more");
  expect(kept()).toContain("Sent yesterday, and more");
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

function sideService() {
  const original = api.core.getMockImplementation()!;
  const entry = { id: 9, at_ms: Date.now(), state: "running", question: "", answer: "", attachments: [] as TurnAttachment[] };
  let saved = false, session = "";
  let wake: (() => void) | undefined;
  const reply = (answer: string): void => {
    entry.state = answer ? "done" : "stopped";
    entry.answer = answer;
    wake?.();
  };
  const view = (): AgentTurn => turn(909, 3, { scope: "side", source: "panel", session_id: session, question: entry.question, quote: (entry as { quote?: MessageQuote }).quote,
    attachments: entry.attachments, created_at_ms: entry.at_ms, status: entry.state === "running" ? "running" : entry.answer ? "done" : "error",
    text: entry.answer, messages: entry.answer ? [{ seq: 1, kind: "reply", at_ms: entry.at_ms, text: entry.answer }] : [] });
  api.agentStop.mockImplementation(async () => { reply(""); return { stopped: true }; });
  api.core.mockImplementation(async (method: string, params: Record<string, unknown>) => {
    if (method === "attachments.read") return { kind: "text", text: "Side notes", name: "side.txt" };
    if (method === "agent.history.side.list") return { chats: saved && params.member_id === 3 ? [{ ...entry, chat_id: "one" }] : [] };
    if (method === "agent.history.side.ask") {
      saved = true;
      entry.state = "running";
      entry.answer = "";
      session = `panel:one:${params.request_id}`;
      entry.attachments = ((params.attachments as TurnAttachment[] | undefined) ?? []).map(({ name, mime }, i) => ({ name, mime, id: String(i + 1).repeat(32) + ".txt" }));
      entry.question = String(params.question);
      Object.assign(entry, { quote: params.quote });
      return { id: entry.id, at_ms: entry.at_ms, chat_id: "one", session_id: session, turn_id: 909, attachments: entry.attachments };
    }
    if (method === "agent.history.side.read") {
      if (params.wait_id && entry.state === "running") await new Promise<void>(resolve => { wake = resolve; });
      return { messages: [{ ...entry, turn: view() }] };
    }
    if (method === "agent.history.side.delete") { saved = false; return { deleted: true }; }
    return original(method, params);
  });
  return reply;
}

test("a side question runs beside the main work and reopens from Details after its panel closes", async () => {
  const reply = sideService();
  stored[3] = [turn(35, 3, { status: "running", text: "" })];
  mount(); await flush(); await pick(3);
  write("/btw Which file?");
  composer().closest("form")!.requestSubmit();
  await flush();
  expect(api.core).toHaveBeenCalledWith("agent.history.side.ask", expect.objectContaining({ member_id: 3, question: "Which file?" }));
  expect(composer().value).toBe("");
  expect(api.agentAskText).not.toHaveBeenCalled();
  expect($(".side-chat .owner-message").textContent).toContain("Which file?");
  expect($(".side-chat .room-side-scroll .live-presence .av")).toBeTruthy();
  expect($(".side-chat .live-action").textContent).toBeTruthy();
  expect($(".side-chat").getAttribute("aria-label")).toBe("Side chat");
  expect([...$(".side-chat header").children]).toEqual([$(".side-chat .back-button")]);
  expect($(".side-chat header").textContent).toBe("");
  expect($(".side-chat .close-button")).toBeNull();
  expect($(".mb-det-head").hidden).toBe(true);
  expect($(".mb-chat .thread").textContent).not.toContain("Which file?");
  $(".conversation-trigger").click();
  expect($(".side-chat")).toBeNull();
  reply("The **second** file.");
  await flush();
  $(".conversation-trigger").click(); await flush();
  expect($(".side-chat")).toBeNull();
  expect($(".mb-det-head").hidden).toBe(false);
  expect($(".mb-det").dataset.detailsTab).toBe("details");
  expect($("[data-side-open] .mb-rt-main > b").textContent).toBe("Which file?");
  expect($("[data-side-open] time").textContent).toBeTruthy();
  $("[data-side-open]").click(); await flush();
  expect($(".side-chat .ans strong").textContent).toBe("second");
  expect($(".side-chat .thread-new")).toBeNull();
  expect($(".mb-chat .thread-new")).toBeNull();
  expect($(".mb-chat .thread").textContent).not.toContain("second");
  $(".side-chat .back-button").click();
  expect($(".side-chat")).toBeNull();
  expect(document.activeElement).toBe($("[data-side-open]"));
  $("[data-side-delete]").click();
  expect($(".mb-dialog").textContent).toContain("Which file?");
  $('[data-dlg="cancel"]').click(); await flush();
  expect($(".side-chat-list")).toBeTruthy();
  $("[data-side-delete]").click(); $('[data-dlg="delete"]').click(); await flush();
  expect(api.core).toHaveBeenCalledWith("agent.history.side.delete", expect.objectContaining({ member_id: 3, chat_id: "one" }));
  expect($(".side-chat-list")).toBeNull();
  expect(api.agentStop).not.toHaveBeenCalled();
});

test("unsent words of a side chat survive a restart and leave with the send or the chat", async () => {
  const reply = sideService(), side = () => $<HTMLTextAreaElement>(".side-chat .cmp-input"), kept = () => localStorage.getItem("raphael.composer.drafts") ?? "";
  const restart = async () => {
    agent.hide(); document.body.innerHTML = "";
    mount(); await flush(); await pick(3);
    if (!$("[data-side-open]")) { $(".conversation-trigger").click(); await flush(); }
    $("[data-side-open]").click(); await flush();
  };
  mount(); await flush(); await pick(3);
  write("/btw Which file?");
  composer().closest("form")!.requestSubmit(); await flush();
  reply("The second file."); await flush();
  write("Half a thought", side());
  await vi.waitFor(() => expect(kept()).toContain("Half a thought"));
  await restart();
  expect(side().value).toBe("Half a thought");
  expect(composer().value).toBe("");
  side().closest("form")!.requestSubmit(); await flush();
  expect(kept()).not.toContain("Half a thought");
  reply("Noted."); await flush();
  await restart();
  expect(side().value).toBe("");
  write("Another thought", side());
  await vi.waitFor(() => expect(kept()).toContain("Another thought"));
  $(".side-chat .back-button").click();
  expect(kept()).toContain("Another thought");
  $("[data-side-delete]").click(); $('[data-dlg="delete"]').click(); await flush();
  expect(kept()).not.toContain("Another thought");
});

const sideKey = (): boolean => {
  const event = new KeyboardEvent("keydown", { key: ";", code: "Semicolon", metaKey: IS_MAC, ctrlKey: !IS_MAC, cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

test("a side chat shares the private bubble and composer colours and asks the member by name", async () => {
  const finish = sideService();
  mount(); await flush(); await pick(3);
  expect(sideKey()).toBe(true);
  const main = $(".page-agent .mb-chat:not(.au-room-pane)"), side = $(".side-chat");
  const field = $<HTMLTextAreaElement>(".side-chat .cmp-input");
  expect(field.placeholder).toBe("Ask Teacher");
  expect(field.getAttribute("aria-label")).toBe(field.placeholder);
  expect(side.querySelector(".composer .cmp-pair")).toBeTruthy();
  expect(side.querySelector<HTMLElement>(".cmp-attach")?.hidden).toBe(false);
  write("Which day?", field);
  field.closest("form")!.requestSubmit(); await flush();
  finish("Tomorrow."); await flush();
  expect(side.querySelector(".owner-message .bubble")?.textContent).toContain("Which day?");
  expect(side.querySelector(".ans")?.textContent).toContain("Tomorrow.");
  expect(side.querySelector(".ra-face, .live-presence")).toBeNull();
  expect(main.style.getPropertyValue("--member-bubble")).toMatch(/^#[0-9a-f]{6}$/i);
  expect(side.style.getPropertyValue("--member-bubble")).toBe(main.style.getPropertyValue("--member-bubble"));
  expect(side.dataset.memberBubble).toMatch(/^(light|dark)$/);
  expect(side.dataset.memberBubble).toBe(main.dataset.memberBubble);
  setLocale("zh-TW");
  expect(field.placeholder).toBe("問Teacher");
  expect(side.getAttribute("aria-label")).toBe("側邊對話");
});

test("a side question keeps a waiting file with the main draft", async () => {
  const finish = sideService();
  mount(); await flush(); await pick(3);
  await attach("report.txt");
  write("/btw When?");
  composer().closest("form")!.requestSubmit(); await flush();
  expect(chips()).toEqual(["report.txt"]);
  const request = api.core.mock.calls.find(([method]) => method === "agent.history.side.ask")?.[1];
  expect(request.question).toBe("When?");
  expect(request).not.toHaveProperty("attachments");
  expect($(".side-chat").textContent).not.toContain("report.txt");
  expect(api.agentAskText).not.toHaveBeenCalled();
  finish("Tomorrow."); await flush();
});

test("the side shortcut preserves a main draft and follows a private task conversation", async () => {
  const finish = sideService();
  mount(); await flush(); await pick(3);
  agent.showChatPlace({ page: "member", member: 3, conversation: 34 }); await flush();
  write("Keep this draft");
  expect(sideKey()).toBe(true);
  const field = $<HTMLTextAreaElement>(".side-chat .cmp-input");
  expect(document.activeElement).toBe(field);
  expect(composer().value).toBe("Keep this draft");
  expect(api.core).not.toHaveBeenCalledWith("agent.history.side.ask", expect.anything());
  write("Which task?", field);
  field.closest("form")!.requestSubmit(); await flush();
  expect(api.core).toHaveBeenCalledWith("agent.history.side.ask", expect.objectContaining({ member_id: 3, conversation_id: 34 }));
  finish("The current task."); await flush();
  expect($(".side-chat .ans").textContent).toContain("The current task.");
  agent.showChatPlace({ page: "member", member: 3, conversation: 31 }); await flush();
  expect($(".side-chat")).toBeNull();
  expect(api.agentAskText).not.toHaveBeenCalled();
});

test("new computer activity leaves an open side chat and its draft in place", async () => {
  api.desktopStatus.mockResolvedValue({ state: "stopped", ready: false, control: "member" });
  mount(); await flush(); await pick(3);
  expect(sideKey()).toBe(true); await flush();
  const field = $<HTMLTextAreaElement>(".side-chat .cmp-input");
  write("Still asking", field);
  api.desktopStatus.mockClear().mockResolvedValue({ ...running, works: [{ id: "work", turn_id: 35, state: "running" }] });
  tell({ type: "AgentTurn", member_id: 3, turn_id: 35 });
  await vi.waitFor(() => expect(api.desktopStatus).toHaveBeenCalled());
  await flush();
  expect($(".side-chat .cmp-input") === field).toBe(true);
  expect(field.value).toBe("Still asking");
  expect(document.activeElement === field).toBe(true);
});

test("the shortcut leaves a conversation between members alone", async () => {
  stored[3] = [COLLEAGUE];
  mount(); await flush(); await pick(3);
  $('.exchange-event[data-exchange="37"] .event-count').click(); await flush();
  expect($(".peer-head")).toBeTruthy();
  expect(sideKey()).toBe(false);
  expect($(".side-chat")).toBeNull();
});

test("rewind refreshes a side chat in place and clearing its conversation removes the last row", async () => {
  const original = api.core.getMockImplementation()!;
  const first = { question: "First", state: "done", id: 11, at_ms: 1, answer: "Earlier answer" };
  const history = [first, { ...first, id: 12, question: "Second", answer: "Later answer" }];
  api.core.mockImplementation(async (method: string, params: Record<string, unknown>) => {
    if (method === "agent.history.side.list") return { chats: history.length ? [{ ...first, chat_id: "saved" }] : [] };
    if (method === "agent.history.side.read") return { messages: history.slice() };
    return original(method, params);
  });
  mount(); await flush(); await pick(3);
  $(".conversation-trigger").click(); await flush();
  $("[data-side-open]").click(); await flush();
  const thread = $(".side-chat .thread");
  expect(thread.textContent).toContain("Later answer");
  history.pop();
  tell({ type: "AgentTurn", member_id: 3, turn_id: 0 }); await flush();
  expect($(".side-chat .thread")).toBe(thread);
  expect(thread.textContent).toContain("Earlier answer");
  expect(thread.textContent).not.toContain("Later answer");
  history.pop();
  tell({ type: "AgentTurn", member_id: 3, turn_id: 0 }); await flush();
  expect($(".side-chat, .side-chat-list")).toBeNull();
  expect($(".mb-det-head").hidden).toBe(false);
});

test("the empty side composer takes focus and Stop belongs to its own question alone", async () => {
  sideService();
  stored[3] = [turn(36, 3, { status: "running", text: "" })];
  mount(); await flush(); await pick(3);
  write("/btw");
  composer().closest("form")!.requestSubmit(); await flush();
  const field = $<HTMLTextAreaElement>(".side-chat .cmp-input");
  expect(document.activeElement).toBe(field);
  expect($(".side-chat .thread").children).toHaveLength(0);
  expect(cancelGesture().hasTarget()).toBe(false);
  expect($(".side-chat .cmp-mode").hidden && !$(".side-chat .cmp-attach").hidden).toBe(true);
  write("Which time?", field);
  field.closest("form")!.requestSubmit(); await flush();
  write("Still typing", field);
  expect(cancelGesture().hasTarget()).toBe(true);
  cancelGesture().press();
  expect($(".side-chat .cmp-stop").dataset.cancelArmed).toBe("true");
  cancelGesture().press(); await flush();
  expect(api.agentStop).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^panel:one:/), 3, 909);
  expect(field.value).toBe("Still typing");
  expect($(".side-chat .cmp-stop").hidden).toBe(true);
  expect($(".side-chat .live-presence")).toBeNull();
  expect(api.workerCancel).not.toHaveBeenCalled();
  await pick(4);
  expect($(".side-chat, .side-chat-list")).toBeNull();
});

test.each(["typed", "spoken"] as const)("a %s follow-up in a busy side chat is sent at once and only once", async how => {
  sideService();
  const run = recording();
  api.composerVoice.mockImplementation(run.open);
  mount(); await flush(); await pick(3);
  write("/btw Which file?");
  composer().closest("form")!.requestSubmit(); await flush();
  const field = $<HTMLTextAreaElement>(".side-chat .cmp-input");
  const mic = $<HTMLButtonElement>(".side-chat .cmp-voice"), send = $<HTMLButtonElement>(".side-chat .cmp-send");
  const questions = () => api.core.mock.calls.filter(([name]) => name === "agent.history.side.ask").map(([, params]) => params.question);
  expect([mic.hidden, mic.disabled, $(".side-chat .cmp-stop").hidden, send.hidden]).toEqual([false, false, false, true]);
  write("Which", field);
  expect([mic.hidden, mic.disabled, send.hidden, send.disabled]).toEqual([false, false, false, false]);
  if (how === "spoken") {
    mic.click(); run.send({ phase: "listening" });
    expect($(".side-chat .cmp-stop").hidden).toBe(true);
    mic.click(); run.send("part?");
  } else {
    write("Which part?", field);
    send.click();
  }
  if (how === "spoken") send.click();
  await flush();
  expect(questions()).toEqual(["Which file?", "Which part?"]);
  expect(field.value).toBe("");
  expect(api.agentStop).not.toHaveBeenCalled();
  expect(api.agentAskText).not.toHaveBeenCalled();
});

test("a spoken side question goes only to the side chat and keeps the main work and draft in place", async () => {
  sideService();
  const run = recording();
  api.composerVoice.mockImplementationOnce(run.open);
  stored[3] = [turn(36, 3, { status: "running", text: "" })];
  mount(); await flush(); await pick(3);
  write("Waiting here");
  expect(sideKey()).toBe(true);
  const main = composer().closest("form")!, stop = main.querySelector<HTMLButtonElement>(".cmp-stop")!;
  const field = $<HTMLTextAreaElement>(".side-chat .cmp-input");
  const mic = $(".side-chat .cmp-voice");
  expect(stop.getAttribute("aria-label")).toBe("Stop");
  mic.click();
  run.send({ phase: "listening" });
  write("Which", field);
  expect(mic.getAttribute("aria-label")).toBe("Send");
  expect(main.dataset.taskState).toBe("running");
  expect(stop.getAttribute("aria-label")).toBe("Stop");
  mic.click();
  run.send({ phase: "processing" });
  expect($('[data-key="hearing"]')).toBeNull();
  run.send("file?");
  await flush();
  expect(api.core.mock.calls.filter(([name]) => name === "agent.history.side.ask")).toEqual([
    ["agent.history.side.ask", expect.objectContaining({ member_id: 3, conversation_id: 31, question: "Which file?" })],
  ]);
  expect(run.edge.mock.calls.flat()).toEqual(["start", "up", "down", "up"]);
  expect(mic.getAttribute("aria-label")).toBe(t("agent.voice"));
  $(".side-chat .cmp-stop").click(); await flush();
  expect(api.agentStop).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^panel:one:/), 3, 909);
  expect(composer().value).toBe("Waiting here");
  expect(main.dataset.taskState).toBe("running");
  expect(api.composerVoice).toHaveBeenCalledExactlyOnceWith(expect.any(Function), undefined);
  expect([api.agentVoiceComposed, api.agentAskText, api.workerCancel, api.cancelSession].flatMap(fn => fn.mock.calls)).toEqual([]);
});

test("side dictation leaves the main prediction and microphone untouched even when cancelled", async () => {
  const original = api.core.getMockImplementation()!;
  api.core.mockImplementation((method, params) => method === "agent.predict_next" ? Promise.resolve({ text: "Continue here" })
    : method === "settings.get" ? Promise.resolve({ settings: { next_message_prediction: true } }) : original(method, params));
  const run = recording();
  api.composerVoice.mockImplementationOnce(run.open);
  mount("hold"); await flush(); await pick(3);
  await arrive(turn(36, 3));
  const main = composer().closest("form")!, mic = main.querySelector<HTMLButtonElement>(".cmp-voice")!;
  const prediction = () => main.querySelector(".cmp-empty")?.getAttribute("data-prediction");
  expect(prediction()).toBe("Continue here");
  expect(sideKey()).toBe(true);
  const field = $<HTMLTextAreaElement>(".side-chat .cmp-input");
  const voice = $(".side-chat .cmp-voice");
  voice.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
  run.send({ phase: "listening" });
  mic.click();
  expect(main.dataset.taskState).toBe("idle");
  expect(api.composerVoice).toHaveBeenCalledExactlyOnceWith(expect.any(Function), undefined);
  expect(run.edge.mock.calls.flat()).toEqual(["start"]);
  document.dispatchEvent(new KeyboardEvent("keyup", { key: " " }));
  run.send({ phase: "processing" });
  expect(prediction()).toBe("Continue here");
  expect($('[data-key="hearing"]')).toBeNull();
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
  expect(run.edge.mock.calls.flat()).toEqual(["start", "up", "cancel"]);
  run.send("Too late");
  await flush();
  expect(prediction()).toBe("Continue here");
  expect(api.core).not.toHaveBeenCalledWith("agent.history.side.ask", expect.anything());
  expect(api.agentAskText).not.toHaveBeenCalled();
});

test.each([false, true])("a side transcript returns as a draft only to the chat that closed during recognition, reopened early %s", async reopen => {
  const finish = sideService(), run = recording();
  api.composerVoice.mockImplementationOnce(run.open);
  mount(); await flush(); await pick(3);
  write("/btw First question");
  composer().closest("form")!.requestSubmit(); await flush();
  finish("First answer"); await flush();
  const mic = $(".side-chat .cmp-voice");
  mic.click();
  run.send({ phase: "listening" });
  write("Typed here", $<HTMLTextAreaElement>(".side-chat .cmp-input"));
  mic.click();
  run.send({ phase: "processing" });
  $(".side-chat .back-button").click(); await flush();
  write("Main draft");
  if (reopen) { $("[data-side-open]").click(); await flush(); }
  run.send("spoken here");
  await flush();
  if (!reopen) { $("[data-side-open]").click(); await flush(); }
  expect($<HTMLTextAreaElement>(".side-chat .cmp-input").value).toBe("Typed here spoken here");
  expect(composer().value).toBe("Main draft");
  expect(api.core.mock.calls.filter(([name]) => name === "agent.history.side.ask")).toHaveLength(1);
  expect(api.agentAskText).not.toHaveBeenCalled();
  const field = $<HTMLTextAreaElement>(".side-chat .cmp-input");
  write("Typed here corrected words", field);
  expect(api.core).not.toHaveBeenCalledWith("dictionary.correct", expect.anything());
  field.closest("form")!.requestSubmit(); await flush();
  expect(api.core).toHaveBeenCalledWith("dictionary.correct", { edits: [{ before: "spoken here", after: "corrected words" }] });
});

test("a side recording goes to the overlay when another member opens and keeps both parts with its member", async () => {
  const run = recording();
  api.composerVoice.mockImplementationOnce(run.open);
  mount(); await flush(); await pick(3);
  expect(sideKey()).toBe(true);
  $(".side-chat .cmp-voice").click();
  run.send({ phase: "listening" });
  write("Draft for later", $<HTMLTextAreaElement>(".side-chat .cmp-input"));
  await pick(4);
  expect(run.edge).toHaveBeenLastCalledWith("hidden");
  expect(sideKey()).toBe(true);
  run.send("Late words");
  await flush();
  expect($<HTMLTextAreaElement>(".side-chat .cmp-input").value).toBe("");
  await pick(3);
  expect(sideKey()).toBe(true);
  expect($<HTMLTextAreaElement>(".side-chat .cmp-input").value).toBe("Draft for later Late words");
  expect(api.core).not.toHaveBeenCalledWith("agent.history.side.ask", expect.anything());
  expect(api.agentAskText).not.toHaveBeenCalled();
});

test("Stop in a side recording leaves editable words and never touches the main Stop", async () => {
  const run = recording();
  api.composerVoice.mockImplementationOnce(run.open);
  stored[3] = [turn(36, 3, { status: "running", text: "" })];
  mount(); await flush(); await pick(3);
  expect(sideKey()).toBe(true);
  const main = composer().closest("form")!, field = $<HTMLTextAreaElement>(".side-chat .cmp-input");
  $(".side-chat .cmp-voice").click();
  run.send({phase:"listening"});
  expect(field.placeholder).toBe("Listening…");
  write("Which", field);
  $(".side-chat .cmp-keep").click();
  expect(run.edge).toHaveBeenLastCalledWith("keep");
  run.send("file?");
  await flush();
  expect(field.value).toBe("Which file?");
  expect([field.selectionStart,field.selectionEnd]).toEqual([11,11]);
  expect(main.dataset.taskState).toBe("running");
  expect(main.dataset.recording).toBeUndefined();
  expect(api.core).not.toHaveBeenCalledWith("agent.history.side.ask", expect.anything());
  expect(api.agentStop).not.toHaveBeenCalled();
});

test("a side chat can take its live recording back from the overlay and stop it as a draft", async () => {
  const run = recording();
  api.composerVoice.mockImplementationOnce(run.open);
  mount(); await flush(); await pick(3);
  expect(sideKey()).toBe(true);
  $(".side-chat .cmp-voice").click();
  run.send({ phase: "listening" });
  write("Saved", $<HTMLTextAreaElement>(".side-chat .cmp-input"));
  $(".side-chat .back-button").click(); await flush();
  expect(run.edge).toHaveBeenLastCalledWith("hidden");
  expect(sideKey()).toBe(true);
  expect($(".side-chat .composer").dataset.recording).toBe("listening");
  expect(run.edge).toHaveBeenLastCalledWith("visible");
  $(".side-chat .cmp-keep").click();
  run.send("here");
  await flush();
  expect($<HTMLTextAreaElement>(".side-chat .cmp-input").value).toBe("Saved here");
  expect(api.composerVoice).toHaveBeenCalledOnce();
  expect(api.agentAskText).not.toHaveBeenCalled();
  expect(api.core).not.toHaveBeenCalledWith("agent.history.side.ask", expect.anything());
});

test("returning to a member still at work draws no line, and the line waits for the finished turn", async () => {
  const began = Date.parse("2026-12-24T11:19:05+08:00");
  const four = [7, 37, 301, 309].map((seconds, i) => ({
    kind: "reply" as const, text: "Update " + (i + 1), seq: i + 1, at_ms: began + seconds * 1000,
  }));
  const running = (n: number) => turn(35, 3, {
    status: "running", text: "", created_at_ms: began, messages: four.slice(0, n),
  });
  stored[3] = [running(2)];
  mount(); await flush(); await pick(3);
  expect($(".mb-chat .thread-new")).toBeNull();
  await pick(4);
  stored[3] = [running(4)];
  await pick(3);
  expect($(".mb-chat .thread").textContent).toContain("Update 4");
  expect($(".mb-chat .thread-new")).toBeNull();
  await pick(4); await pick(3);
  expect($(".mb-chat .thread-new")).toBeNull();
});


test("the side file menu, paste and drop keep separate drafts and a saved file-only question opens its file", async () => {
  const finish = sideService();
  mount(); await flush(); await pick(3);
  sideKey();
  const field = $<HTMLTextAreaElement>(".side-chat .cmp-input");
  const picker = $<HTMLInputElement>(".side-chat .cmp-picker");
  const picked = vi.spyOn(picker, "click");
  $(".side-chat .cmp-attach").click();
  expect([...document.querySelectorAll<HTMLElement>("[data-plus]")].map(node => node.dataset.plus)).toEqual(["files", "slash", "apps", "skills"]);
  $('[data-plus="files"]').click();
  expect(picked).toHaveBeenCalledOnce();
  Object.defineProperty(picker, "files", { value: [new File([], "unreadable.txt", { type: "text/plain" })] });
  picker.dispatchEvent(new Event("change"));
  expect(document.querySelector(".toasts")?.textContent).toContain("unreadable.txt");
  expect(document.querySelector(".side-chat .cmp-chip")).toBeNull();
  const file = (name: string) => new File(["body"], name, { type: "text/plain" });
  const drop = (target: HTMLElement, name: string) => {
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files: [file(name)] } });
    target.dispatchEvent(event);
  };
  drop($(".page-agent .ra-stage"), "main.txt");
  drop($(".side-chat .room-side-scroll"), "side.txt");
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", { value: { files: [file("paste.txt")], getData: () => "" } });
  field.dispatchEvent(paste);
  await flush();
  $(".side-chat .back-button").click();
  sideKey(); await flush();
  const own = () => [...document.querySelectorAll(".side-chat .cmp-chip-t")].map(node => node.textContent);
  expect(own()).toEqual(["side.txt", "paste.txt"]);
  expect(chips()).toEqual(["main.txt"]);
  $<HTMLFormElement>(".side-chat form").requestSubmit();
  await flush();
  expect(api.core).toHaveBeenCalledWith("agent.history.side.ask", expect.objectContaining({ question: "", attachments: [
    expect.objectContaining({ name: "side.txt", data: btoa("body") }), expect.objectContaining({ name: "paste.txt", data: btoa("body") }),
  ] }));
  finish("Both files arrived."); await flush();
  $(".side-chat .back-button").click();
  $("[data-side-open]").click(); await flush();
  expect($(".side-chat .owner-message").textContent).toContain("paste.txt");
  $('.side-chat [data-act="attachment-open"]').click();
  await flush();
  expect(api.core).toHaveBeenCalledWith("attachments.read", { id: "1".repeat(32) + ".txt" });
  expect(api.openAttachment).not.toHaveBeenCalled();
  expect($(".side-chat.is-page .pgv").textContent).toContain("Side notes");
  expect($(".side-chat header .pgv-pill").textContent).toBe("side.txt");
  $(".side-chat [data-page-back]").click();
  expect($(".side-chat .owner-message").textContent).toContain("paste.txt");
  expect(api.agentAskText).not.toHaveBeenCalled();
  expect(chips()).toEqual(["main.txt"]);
});

test("a side chat and its main conversation open what they said to each other on the members' own line and page", async () => {
  const original = api.core.getMockImplementation()!;
  const entry = { id: 10, at_ms: Date.now(), state: "running", question: "What was the source?", answer: "" };
  const asked = (state: string) => ({ task_id: null, source_turn_id: 0, work_turn_id: 39, member_id: -2, member_name: "", from_member_id: -1, stage_id: "", mode: "consult",
    state, reason: null, created_at_ms: entry.at_ms, ready_at_ms: entry.at_ms, dispatch_policy: "immediate", request: "Check the source.", result: state === "done" ? "The published record." : "", evidence: [] });
  let seen = "", wake!: () => void;
  api.core.mockImplementation(async (method: string, params: Record<string, unknown>) => {
    if (method === "agent.history.side.list") return { chats: [{ chat_id: "one", question: entry.question, at_ms: entry.at_ms }] };
    if (method === "agent.history.side.read") {
      if (params.wait_id && params.seen === seen && entry.state === "running") await new Promise<void>(resolve => { wake = resolve; });
      return { messages: [{ ...entry, handoffs: seen ? [asked(seen)] : [] }, ...(entry.state === "done" ? [{ ...entry, id: 11, from_main: true, handoffs: [], question: "Summarize this.", answer: "Short version." }] : [])], seen };
    }
    return original(method, params);
  });
  mount(); await flush(); await pick(3); sideKey(); await flush();
  $(".side-chat .back-button").click(); $("[data-side-open]").click(); await flush();
  expect($(".side-chat .handoff-event")).toBeNull();
  seen = "running"; wake(); await flush();
  expect($(".side-chat .handoff-event").textContent).toContain("1 message with Main conversation");
  expect($(".side-chat .live-presence")).toBeTruthy();
  $('.side-chat [data-act="peer-chat"]').click();
  expect($(".mb-det > .peer-chat .peer-pill").textContent).toContain("Side chat");
  expect($(".mb-det > .peer-chat .peer-pill").textContent).toContain("Main conversation");
  seen = "done"; entry.state = "done"; entry.answer = "It's public."; wake(); await flush();
  expect($(".mb-det > .peer-chat").textContent).toContain("The published record.");
  $(".mb-det .peer-close").click();
  expect($(".mb-det > .peer-chat")).toBeNull();
  const lines = [...document.querySelectorAll(".side-chat .handoff-event")].map(line => line.textContent);
  expect(lines).toEqual(["2 messages with Main conversation", "2 messages with Main conversation"]);
  expect(document.querySelectorAll(".side-chat .owner-message")).toHaveLength(1);

  await arrive(turn(39, 3, { question: "Check the source.", source: "side", scope: "exchange", route: "exchange", text: "The published record." }));
  expect($('.tn[data-id="39"] .owner-message')).toBeNull();
  expect($('.tn[data-id="39"] .exchange-event').textContent).toBe("2 messages with Side chat");
  $('.tn[data-id="39"] [data-act="peer-chat"]').click(); await flush();
  expect($(".mb-chat > .peer-chat").textContent).toContain("Check the source.");
  expect($(".mb-chat > .peer-chat").textContent).toContain("The published record.");
  expect($(".mb-det > .peer-chat")).toBeNull();
  $(".mb-chat .peer-close").click();
  $('.side-chat [data-act="peer-chat"]').click(); await flush();
  expect($(".mb-det > .peer-chat").textContent).toContain("The published record.");
  expect($(".mb-chat > .peer-chat")).toBeNull();
});

function selectPassage(message: HTMLElement) {
  const range = document.createRange(); range.selectNodeContents(message);
  range.getClientRects = () => [new DOMRect(120, 120, 80, 20)] as unknown as DOMRectList;
  (document.activeElement as HTMLElement | null)?.blur();
  const selection = document.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
  return $(".quote-pill:not([hidden])");
}

const mainQuote = (): HTMLElement => $(".page-agent .mb-chat:not(.au-room-pane) .cmp-quote");
async function quoteInMain(): Promise<void> {
  stored[3] = [turn(35, 3, { text: "The original" })];
  mount(); await flush(); await pick(3);
  selectPassage($('[data-id="35"] .ans .message-text')).querySelector<HTMLButtonElement>('[data-quote-action="quote"]')!.click();
  expect(mainQuote().textContent).toBe("“The original”");
}

test.each([false, true])("a quote goes with the side question typed below it (side chat already open: %s)", async open => {
  const finish = sideService();
  await quoteInMain();
  if (open) { sideKey(); write("An older thought", $(".side-chat .cmp-input")); }
  write("/btw Which one?");
  composer().closest("form")!.requestSubmit(); await flush();
  expect(api.core.mock.calls.filter(([method]) => method === "agent.history.side.ask").map(([, params]) => [params.question, params.quote]))
    .toEqual([["Which one?", { text: "The original", author: "Teacher" }]]);
  finish("This one."); await flush();
  expect($(".side-chat .owner-message .bubble .quote-text").textContent).toBe("The original");
  expect([$(".side-chat .cmp-quote").hidden, mainQuote().hidden, composer().value]).toEqual([true, true, ""]);
  await pick(4); await pick(3);
  expect(mainQuote().hidden).toBe(true);
  expect(api.agentAskText).not.toHaveBeenCalled();
});

test.each(["sent", "chosen from the menu"])("/btw alone, %s, moves the quote into the side chat's box and asks nothing", async way => {
  sideService();
  await quoteInMain();
  write(way === "sent" ? "/btw" : "/bt"); await flush();
  if (way === "sent") composer().closest("form")!.requestSubmit(); else $('.slash-menu [data-value="app:btw"]').click();
  await flush();
  expect($(".side-chat .cmp-quote").textContent).toBe("“The original”");
  expect(document.activeElement).toBe($(".side-chat .cmp-input"));
  expect([mainQuote().hidden, composer().value]).toEqual([true, ""]);
  expect(api.core).not.toHaveBeenCalledWith("agent.history.side.ask", expect.anything());
  expect(api.agentAskText).not.toHaveBeenCalled();
});

test("a quote stays with the words that are left when the side chat is chosen from the menu", async () => {
  await quoteInMain();
  write("Keep this /bt"); await flush();
  $('.slash-menu [data-value="app:btw"]').click(); await flush();
  expect($(".side-chat .cmp-quote").hidden).toBe(true);
  expect([mainQuote().textContent, composer().value]).toEqual(["“The original”", "Keep this "]);
});

test("asking about a passage reuses the open side chat and leaves the main draft intact", async () => {
  const finish = sideService();
  stored[3] = [turn(35, 3, { text: "The original" })];
  mount(); await flush(); await pick(3);
  write("Main draft");
  const passage = $('[data-id="35"] .ans .message-text');
  const send = () => selectPassage(passage).querySelector<HTMLButtonElement>('[data-quote-action="side"]')!.click();
  send();
  const field = $<HTMLTextAreaElement>(".side-chat .cmp-input");
  expect(document.activeElement).toBe(field);
  expect($(".side-chat .cmp-quote").textContent).toBe("“The original”");
  field.closest("form")!.requestSubmit(); await flush();
  expect(api.core.mock.calls.some(([method]) => method === "agent.history.side.ask")).toBe(false);
  write("Which one?", field);
  send();
  expect($(".side-chat .cmp-input")).toBe(field);
  expect(field.value).toBe("Which one?");
  field.closest("form")!.requestSubmit(); await flush();
  expect(api.core).toHaveBeenCalledWith("agent.history.side.ask", expect.objectContaining({
    question: "Which one?", quote: { text: "The original", author: "Teacher" },
  }));
  finish("This one."); await flush();
  expect($(".side-chat .owner-message .bubble .quote-text").textContent).toBe("The original");
  expect($(".side-chat .cmp-quote").hidden).toBe(true);
  expect(composer().value).toBe("Main draft");
  const bar = selectPassage($(".side-chat .ans .message-text"));
  expect(bar.querySelectorAll("button")).toHaveLength(1);
  bar.querySelector("button")!.click();
  expect($(".side-chat .cmp-quote").textContent).toBe("“This one.”");
  $(".side-chat .back-button").click(); await flush();
  $("[data-side-open]").click(); await flush();
  expect($(".side-chat .cmp-quote").textContent).toBe("“This one.”");
  expect($(".side-chat .owner-message .bubble .quote-text").textContent).toBe("The original");
  setLocale("zh-TW");
  expect($(".side-chat .cmp-quote").textContent).toBe(t("chat.quoted", { p0: "This one." }));
  expect(api.agentAskText).not.toHaveBeenCalled();
});


async function openSideTurn(current: AgentTurn, waiting = "permission") {
  const original = api.core.getMockImplementation()!;
  const entry = { id: 11, chat_id: "review", at_ms: 60000, state: waiting ? "waiting" : "done", question: current.question, answer: "", turn: current, waiting };
  current.session_id = "panel:review:first";
  api.core.mockImplementation(async (method: string, params: Record<string, unknown>) => {
    if (method === "agent.history.side.list") return { chats: [{ ...entry }] };
    if (method === "agent.history.side.read") return { messages: [structuredClone(entry)] };
    return original(method, params);
  });
  mount(); await flush(); await pick(3); sideKey(); await flush();
  $(".side-chat .back-button").click();
  const row = $('[data-side-open="review"]');
  row.click(); await flush();
  return { entry, row };
}

const permissionTurn = () => turn(93, 3, { status: "confirm", question: "Review the change", text: "",
  messages: [{ seq: 1, at_ms: 60001, kind: "reply", text: "I checked both." }],
  permissions: [{ id: "review-card", after_seq: 1, state: "pending", source: "ask", kind: "tool", service: "Notes",
    tool: "save", summary: "Keep both entries", digest: "review-digest", always: true, expires_at_ms: 0, reason: "" }] });

test("a side permission uses the member card in the panel and stays above its result", async () => {
  const { row, entry } = await openSideTurn(permissionTurn());
  expect(row.querySelector("time")).toBeNull();
  expect(row.textContent).toContain(t("cards.waiting"));
  expect($(".side-chat .ans").textContent).toContain("I checked both.");
  expect($('.side-chat [data-act="copy-message"]')).toBeTruthy();
  expect($(".mb-chat .permission-card")).toBeNull();
  expect($(".side-chat .permission-card").textContent).toContain(t("perm.once"));
  expect($('.side-chat [data-act="perm-always"]')).toBeTruthy();
  const allow = $<HTMLButtonElement>('.side-chat [data-act="perm-once"]');
  expect(allow.disabled).toBe(false);
  entry.turn.permissions![0]!.state = "allowed";
  entry.state = "done";
  entry.waiting = "";
  entry.turn.status = "done";
  entry.turn.messages!.push({ seq: 2, at_ms: 61000, kind: "reply", text: "Saved." });
  allow.click(); await flush();
  expect(api.agentQuestionAnswer.mock.calls[0]?.slice(0, 3)).toEqual(["review-card", true, false]);
  const words = $(".side-chat .thread").textContent!;
  expect(words.indexOf(t("cards.allowed"))).toBeGreaterThan(words.indexOf("I checked both."));
  expect(words.indexOf("Saved.")).toBeGreaterThan(words.indexOf(t("cards.allowed")));
  expect(api.agentAskText).not.toHaveBeenCalled();
});

test("a side choice submits the panel question without changing the main draft", async () => {
  await openSideTurn(asking({ options: ["Monday", "Tuesday"] }), "question");
  write("Keep these words");
  expect($(".mb-chat .owner-question")).toBeNull();
  const choices = document.querySelectorAll<HTMLButtonElement>(".side-chat [data-owner-option]");
  expect(choices).toHaveLength(2);
  api.ownerQuestionAnswer.mockResolvedValue({ accepted: true });
  choices[1]!.click(); await flush();
  expect(api.ownerQuestionAnswer.mock.calls[0]?.slice(0, 2)).toEqual(["q1", "Tuesday"]);
  expect(composer().value).toBe("Keep these words");
});

test("a typed side permission is judged for the displayed chat and never sent as a new question", async () => {
  const card = permissionTurn();
  await openSideTurn(card);
  const original = api.core.getMockImplementation()!;
  api.core.mockImplementation(async (method, params) => method === "agent.permission_input" ? { route: "answered" } : original(method, params));
  const input = $<HTMLTextAreaElement>(".side-chat .cmp-input");
  write("Please do", input);
  input.closest("form")!.requestSubmit(); await flush();
  expect(api.core).toHaveBeenCalledWith("agent.permission_input", expect.objectContaining({
    member_id: 3, id: "review-card", chat_id: "review", text: "Please do", digest: "review-digest",
  }));
  expect(api.core.mock.calls.some(([method]) => method === "agent.history.side.ask")).toBe(false);
  expect(api.agentAskText).not.toHaveBeenCalled();
});

test("words whose judgement a restart cut off stand in the side chat's own box again", async () => {
  localStorage.setItem("raphael.composer.drafts", JSON.stringify({ "checking:3:31:review": { text: "Please do" } }));
  await openSideTurn(permissionTurn());
  expect([$<HTMLTextAreaElement>(".side-chat .cmp-input").value, composer().value]).toEqual(["Please do", ""]);
  expect(localStorage.getItem("raphael.composer.drafts")).not.toContain("checking:");
});

test("a side card notice returns to that panel and the approval never takes over the main box", async () => {
  await openSideTurn(permissionTurn());
  $(".side-chat .back-button").click();
  write("My next thought");
  tell({ type: "AgentQuestion", id: "review-card", chat_id: "review", conversation_id: 31, member_id: 3,
    tier: "T3", prefix: "", text: "Check the details", timeout_ms: 0 });
  await flush();
  expect($(".mb-chat .ask-card-host:not([hidden])")).toBeNull();
  expect(composer().value).toBe("My next thought");
  await pick(4);
  tell({ type: "OpenSideChat", chat_id: "review", conversation_id: 31, member_id: 3 });
  await flush();
  expect($(".side-chat [data-permission-card]").dataset.permissionCard).toBe("review-card");
  expect(composer().value).toBe("My next thought");
  expect($(".side-chat .cmp-stop").hidden).toBe(false);
  $(".side-chat .cmp-stop").click(); await flush();
  expect(api.agentStop).toHaveBeenCalledExactlyOnceWith("panel:review:first", 3, 93);
});

test("a waiting side worker asks in the panel dock and is answered there", async () => {
  const original = api.core.getMockImplementation()!;
  let answered = false;
  api.core.mockImplementation(async (method, params) => {
    if (method === "background.questions.list" && params.chat_id === "review") return { questions: answered ? [] :
      [{ task_id: 54, id: "sub-work", member_id: 3, text: "Approve this step", digest: "steps" }] };
    if (method === "background.answer") { answered = true; return { status: "approved" }; }
    return original(method, params);
  });
  await openSideTurn(turn(93, 3, { text: "Checking" }));
  const choice = $(".side-chat .room-thread-dock .bgq-yes");
  expect(choice).toBeTruthy();
  expect($(".mb-chat .bgq-yes")).toBeNull();
  choice.click(); await flush();
  expect(api.core).toHaveBeenCalledWith("background.answer", { task_id: 54, question_id: "sub-work", approved: true });
  expect($(".side-chat .bgq-yes")).toBeNull();
});

test("the side reply row quotes and reacts to its own message without changing the main box", async () => {
  await openSideTurn(turn(35, 3, { messages: [{ seq: 1, kind: "reply", at_ms: 70000, text: "Panel answer" }],
    reactions: { "1": ["🎉"] } }), "");
  write("A main draft");
  const reply = $(".side-chat [data-message='1']");
  expect(reply.querySelector('[data-act="copy-message"]')).toBeTruthy();
  expect(reply.querySelector('[data-act="read-aloud"]')).toBeTruthy();
  reply.querySelector<HTMLButtonElement>('[data-act="more-message"]')!.click();
  await flush();
  $('#app-popover [data-pick="reply"]').click();
  await flush();
  expect($(".side-chat .cmp-quote").textContent).toContain("Panel answer");
  reply.querySelector<HTMLButtonElement>("[data-reaction]")!.click();
  await flush();
  expect(api.core).toHaveBeenCalledWith("agent.react", { member_id: 3, conversation_id: 31, turn_id: 35,
    chat_id: "review", message_key: "1", active: false, emoji: "🎉" });
  expect(composer().value).toBe("A main draft");
});

test("a side next step goes only to this panel and keeps its unsent words", async () => {
  await openSideTurn(turn(77, 3, { messages: [
    { seq: 1, kind: "reply", at_ms: 70000, text: "One thing remains." },
    { seq: 2, kind: "event", at_ms: 70001, text: JSON.stringify({ type: "next_step", question: "Go on?", options: ["Go ahead"] }) },
  ] }), "");
  const original = api.core.getMockImplementation()!;
  api.core.mockImplementation(async (method, params) => method === "agent.history.side.ask" ? { chat_id: "review", id: 12, at_ms: 70002 } : original(method, params));
  const input = $<HTMLTextAreaElement>(".side-chat .cmp-input");
  write("Other words", input);
  $(".side-chat .next-step button").click(); await flush();
  expect(api.core).toHaveBeenCalledWith("agent.history.side.ask", expect.objectContaining({ member_id: 3, chat_id: "review", question: "Go ahead" }));
  expect(input.value).toBe("Other words");
  expect(api.agentAskText).not.toHaveBeenCalled();
});

test("a side member draft can be edited and accepted in the same card", async () => {
  const card = permissionTurn();
  card.review = { id: "review-card", drafts: [{ id: "profile", member_id: 7, name: "Reader", role: "Reading",
    group: "", avatar_preset: "", personality: "", instructions: "", blurb: "" }] };
  await openSideTurn(card);
  expect($(".side-chat .permission-card")).toBeNull();
  const role = $<HTMLInputElement>('.side-chat [data-draft-field="role"]');
  expect(role.value).toBe("Reading");
  role.value = "Editing";
  role.dispatchEvent(new Event("input", { bubbles: true }));
  $('.side-chat [data-draft-act="confirm"]').click();
  await flush();
  expect(api.agentQuestionAnswer.mock.calls[0]?.slice(0, 4)).toEqual(["review-card", true, false,
    [expect.objectContaining({ member_id: 7, role: "Editing" })]]);
});

test("a side permission outside the reading area counts and jumps only in its panel", async () => {
  await openSideTurn(permissionTurn());
  const box = $(".side-chat .room-side-scroll"), card = $(".side-chat [data-permission-card]");
  box.getBoundingClientRect = () => new DOMRect(0, 0, 300, 480);
  let top = 530;
  card.getBoundingClientRect = () => new DOMRect(0, top, 260, 190);
  card.scrollIntoView = vi.fn(() => { top = 100; });
  box.dispatchEvent(new Event("scroll"));
  await new Promise(requestAnimationFrame);
  const pill = $(".side-chat .waiting-cards");
  expect(pill.hidden).toBe(false);
  expect(pill.textContent).toContain("1");
  expect($(".mb-chat .waiting-cards").hidden).toBe(true);
  pill.click();
  await new Promise(requestAnimationFrame);
  expect(document.activeElement).toBe(card);
  expect(pill.hidden).toBe(true);
});

test("a request from the main conversation keeps its review in the panel after the decision", async () => {
  const turn = permissionTurn();
  turn.source = "main";
  const { entry } = await openSideTurn(turn);
  expect($(".side-chat .exchange-event")).not.toBeNull();
  expect($(".side-chat .owner-message")).toBeNull();
  entry.state = "done";
  entry.waiting = "";
  turn.status = "done";
  turn.permissions![0]!.state = "allowed";
  turn.messages!.push({ seq: 2, at_ms: 61000, kind: "reply", text: "Reviewed and saved." });
  $('.side-chat [data-act="perm-once"]').click(); await flush();
  expect($(".side-chat .permission-card").textContent).toContain(t("cards.allowed"));
  $('.side-chat [data-act="peer-chat"]').click(); await flush();
  expect($(".mb-det > .peer-chat").textContent).toContain("Reviewed and saved.");
});


test("a side computer card lets the owner take over through the member's viewer", async () => {
  await openSideTurn(turn(933, 3, { status: "running", text: "", computers: [{
    id: "panel-screen", seq: 1, reason: "sign_in", app: "Notes", state: "control", error: null, note: null, expires_at_ms: 0,
  }] }), "computer");
  $('.side-chat [data-act="card-takeover"]').click(); await flush();
  expect($(".desktop-panel").hasAttribute("data-expanded")).toBe(true);
  expect(api.desktopOpen).toHaveBeenCalled();
});

test("a desktop handover for a side turn appears and stops in its own thread", async () => {
  api.desktopStatus.mockResolvedValue({ ...running, works: [{ id: "panel-control", state: "waiting_control", turn_id: 936, reason: "password" }] });
  await openSideTurn(turn(936, 3, { status: "running", text: "" }), "computer");
  const control = $('.side-chat [data-card-desktop="skip"]');
  expect(document.querySelectorAll('[data-desktop-work="panel-control"]')).toHaveLength(1);
  control.click(); await flush();
  expect(api.agentStop).toHaveBeenCalledExactlyOnceWith("panel:review:first", 3);
});
