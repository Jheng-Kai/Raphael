// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentTurn, AppContext, MainEvent, Member, MembersList } from "./types";

const api = vi.hoisted(() => Object.fromEntries([
  "statusGet", "agentHistoryList", "agentSent", "agentHistoryClear", "agentAskText", "agentRetract", "agentStop", "agentSendNow",
  "agentQuestionOpen", "agentQuestionAnswer", "composerVoice", "agentVoiceComposed", "cancelSession", "workerCancel", "workerRerun",
  "membersList", "membersRead", "membersViewing", "membersToolChoices", "membersSkillsList", "membersCommandsList", "membersUpdate",
  "memberMessagingStatus", "membersGreet", "settingsGet", "settingsSet", "toolsetsList", "routinesList", "modelsCatalog", "providersList", "brainsCli", "core", "roomsList",
  "roomMessages", "openAttachment", "openExternalUrl", "desktopStatus", "desktopRenew", "desktopClose",
  "ownerClipboardSequence", "membersSkillReport",
].map(name => [name, vi.fn()])));
vi.mock("./api", () => api);

import { Cleared } from "./cleared";
import { createAgent } from "./pages/agent";
import { setLocale, t } from "./i18n";
import { closeMenu } from "./ui";

const member = (id: number, name: string): Member => ({
  id, name, role: "", instructions: "", avatar: "", group_id: null, model: "", tools: null, position: id, created: 0,
  unread: false, waiting: false, preview: "", last_at: null,
});
const LIST: MembersList = { members: [member(0, "Raphael"), member(3, "Teacher")], groups: [] };
const turn = (id: number, more: Partial<AgentTurn> = {}): AgentTurn => ({
  id, created_at_ms: 1_000 * id, question: `question ${id}`, route: "chat", prefix: "", text: `answer ${id}`, detail: null,
  status: "done", source: "panel", session_id: `panel:one:r${id}`, member_id: 3, conversation_id: 31, scope: "side", ...more,
});

let agent: ReturnType<typeof createAgent>;
let side: AgentTurn[];
let tell: (event: MainEvent) => void;
const go = vi.fn();
const flush = async (): Promise<void> => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
const $ = <T extends HTMLElement>(query: string): T => document.querySelector<T>(query)!;
const field = (): HTMLTextAreaElement => $<HTMLTextAreaElement>(".side-chat .cmp-input");
const main = (): HTMLTextAreaElement => $<HTMLTextAreaElement>(".page-agent .mb-chat:not(.au-room-pane) .cmp-input");
const write = (words: string, input: HTMLTextAreaElement = field()): void => { input.focus(); input.value = words; input.dispatchEvent(new Event("input", { bubbles: true })); };
const submit = async (): Promise<void> => { field().closest("form")!.requestSubmit(); await flush(); };
const calls = (method: string): Record<string, unknown>[] => api.core.mock.calls.filter(([name]) => name === method).map(([, params]) => params);
const click = async (query: string): Promise<void> => { $(query).click(); await flush(); };
const own = (id: number, query: string): string => `.side-chat .tn[data-id="${id}"] ${query}`;
const pick = async (id: number, action: string): Promise<void> => {
  await click(own(id, '.owner-message [data-act="more-message"]'));
  await click(`#app-popover [data-pick="${action}"]`);
};

async function open(turns: AgentTurn[]): Promise<void> {
  side = turns;
  const listeners = new Set<(event: MainEvent) => void>();
  tell = event => [...listeners].forEach(listener => listener(event));
  const app = {
    go, device: () => ({ dictation_mode: "toggle" }),
    onEvent(handler: (event: MainEvent) => void) { listeners.add(handler); return () => void listeners.delete(handler); },
    undo: { begin: vi.fn() }, cleared: new Cleared(),
  } as unknown as AppContext;
  agent = createAgent(app);
  document.body.append(agent.el);
  agent.el.hidden = false;
  agent.show();
  await flush();
  $('.mb-col [data-member="3"]').click(); await flush();
  $(".conversation-trigger").click(); await flush();
  await click("[data-side-open]");
}

beforeEach(() => {
  setLocale("en");
  localStorage.clear();
  document.body.innerHTML = "";
  go.mockClear();
  for (const fn of Object.values(api)) fn.mockReset();
  api.agentHistoryList.mockImplementation(async () => ({ turns: [] }));
  api.agentQuestionOpen.mockResolvedValue(null);
  api.membersList.mockImplementation(async () => structuredClone(LIST));
  api.membersRead.mockResolvedValue({}); api.membersViewing.mockResolvedValue({});
  api.memberMessagingStatus.mockResolvedValue({ connected: false, pending: [] });
  api.membersGreet.mockResolvedValue({ turn_id: 1 });
  api.membersToolChoices.mockResolvedValue({ tools: [], connections: [] });
  api.membersSkillsList.mockResolvedValue({ skills: [{ id: 4, name: "report", description: "Totals", enabled: true, user_invocable: true }] });
  api.membersCommandsList.mockResolvedValue({ commands: [] });
  api.settingsGet.mockResolvedValue({ settings: {} });
  api.toolsetsList.mockResolvedValue({ groups: [] }); api.routinesList.mockResolvedValue({ routines: [] });
  api.modelsCatalog.mockResolvedValue(null); api.providersList.mockResolvedValue({ providers: [] }); api.brainsCli.mockResolvedValue({ clis: [] });
  api.statusGet.mockResolvedValue({ openrouter: { state: "ok" }, spend: { month_usd: 0, limit_usd: 10 } });
  api.roomsList.mockResolvedValue({ rooms: [] });
  api.desktopStatus.mockResolvedValue({ state: "stopped" }); api.desktopClose.mockResolvedValue({}); api.ownerClipboardSequence.mockResolvedValue(null);
  api.agentStop.mockResolvedValue({ stopped: true });
  api.agentSendNow.mockResolvedValue({ sent: true });
  api.agentRetract.mockResolvedValue({ deleted: 1 });
  api.core.mockImplementation(async (method: string, params: Record<string, unknown> = {}) => {
    if (method === "conversations.list") return { conversations: [{ id: 31, member_id: 3, is_default: 1, kind: "main", title: "", created_at_ms: 1, updated_at_ms: 1 }] };
    if (method === "agent.history.side.list") return { chats: params.member_id === 3 ? [{ chat_id: "one", question: "Saved", at_ms: 1 }] : [] };
    if (method === "agent.history.side.read") {
      if (params.wait_id) await new Promise(() => {});
      return { messages: side.map(item => ({ id: item.id, at_ms: item.created_at_ms, question: item.question, answer: item.text, state: item.status === "done" || item.status === "error" ? "done" : "running", turn: structuredClone(item) })), seen: "" };
    }
    if (method === "agent.history.side.ask") return { chat_id: "one", id: 90, at_ms: 90_000, turn_id: 90, session_id: `panel:one:${params.request_id}` };
    if (method === "members.library") return { files: [] };
    if (method === "settings.get") return { settings: {} };
    return { questions: [] };
  });
});
afterEach(async () => { closeMenu(); agent.hide(); await flush(); document.body.innerHTML = ""; });

const running = (): AgentTurn[] => [turn(1), turn(2, { status: "running", text: "" }), turn(3, { status: "queued", text: "", question: "Waiting words" })];

test("words sent while a side answer runs go at once and show at once", async () => {
  await open([turn(2, { status: "running", text: "" })]);
  let admit!: (value: unknown) => void;
  const original = api.core.getMockImplementation()!;
  api.core.mockImplementation((method, params) => method === "agent.history.side.ask" ? new Promise(resolve => { admit = resolve; }) : original(method, params));
  write("And also this");
  await submit();
  expect(calls("agent.history.side.ask")).toEqual([{ member_id: 3, conversation_id: 31, chat_id: "one", question: "And also this", quote: undefined, request_id: expect.any(String) }]);
  expect($(".side-chat .thread").textContent).toContain("And also this");
  expect(field().value).toBe("");
  expect(main().value).toBe("");
  admit({ chat_id: "one", id: 90, at_ms: 90_000, turn_id: 90, session_id: "panel:one:x" });
  await flush();
  expect(api.agentAskText).not.toHaveBeenCalled();
});

test("a waiting side message is sent now through the same call as in the main conversation", async () => {
  await open(running());
  await click(own(3, '[data-act="send-now"]'));
  expect(api.agentSendNow).toHaveBeenCalledExactlyOnceWith("panel:one:r3", 3, 3);
});

test("a waiting side message is taken back into the side box and the main box is left alone", async () => {
  await open(running());
  write("Main words", main());
  api.agentRetract.mockImplementation(async () => { side = side.slice(0, 2); return { deleted: 1 }; });
  await click(own(3, '[data-act="cancel-message"]'));
  expect(api.agentRetract).toHaveBeenCalledExactlyOnceWith("panel:one:r3", 3, 3);
  expect(field().value).toBe("Waiting words");
  expect(main().value).toBe("Main words");
  expect($(".side-chat .thread").textContent).not.toContain("Waiting words");
});

test("words taken back from a chat that empties come back even when the change is told first", async () => {
  await open([turn(2, { status: "running", text: "" }), turn(3, { status: "queued", text: "", question: "Only words" })]);
  api.agentRetract.mockImplementation(async () => {
    side = [];
    const original = api.core.getMockImplementation()!;
    api.core.mockImplementation((method, params) => method === "agent.history.side.list" ? Promise.resolve({ chats: [] }) : original(method, params));
    tell({ type: "SideChatChanged", member_id: 3, conversation_id: 31, chat_id: "one" });
    await flush();
    return { deleted: 1 };
  });
  await click(own(3, '[data-act="cancel-message"]'));
  expect(field().value).toBe("Only words");
  expect($(".side-chat .thread").textContent).not.toContain("answer");
  write("Only words again");
  await submit();
  expect(calls("agent.history.side.ask")).toEqual([expect.objectContaining({ chat_id: undefined, question: "Only words again" })]);
});

test("Stop in a side chat gives unread words back to that chat's box", async () => {
  await open(running());
  api.agentStop.mockImplementation(async () => {
    side = [side[0]!];
    return { stopped: true, returned: [{ turn_id: 3, session_id: "panel:one:r3", text: "Waiting words", attachments: [] }] };
  });
  await click(".side-chat .cmp-stop");
  expect(api.agentStop).toHaveBeenCalledExactlyOnceWith("panel:one:r2", 3, 2);
  expect(field().value).toBe("Waiting words");
  expect(main().value).toBe("");
});

test("words returned after the side panel closed are waiting when that chat is opened again", async () => {
  await open(running());
  let answer!: (value: unknown) => void;
  api.agentStop.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
  await click(".side-chat .cmp-stop");
  await click(".side-chat .back-button");
  answer({ stopped: true, returned: [{ turn_id: 3, session_id: "panel:one:r3", text: "Waiting words", attachments: [] }] });
  await flush();
  expect(main().value).toBe("");
  await click("[data-side-open]");
  expect(field().value).toBe("Waiting words");
});

test("the last side message is edited in its bubble and replaces that turn", async () => {
  await open([turn(1), turn(2)]);
  expect($(own(1, '[data-act="edit-message"]'))?.hidden ?? true).toBe(true);
  await click(own(2, '[data-act="edit-message"]'));
  const editor = $<HTMLTextAreaElement>(".side-chat [data-edit-input]");
  expect(editor.value).toBe("question 2");
  write("Better words", editor);
  await click('.side-chat [data-act="edit-send"]');
  expect(calls("agent.history.side.ask")).toEqual([{ member_id: 3, conversation_id: 31, chat_id: "one", question: "Better words", quote: undefined, request_id: expect.any(String), replace_turn_id: 2 }]);
  expect(api.agentAskText).not.toHaveBeenCalled();
});

test("a side answer is regenerated with the same words", async () => {
  await open([turn(2)]);
  await click(own(2, '[data-act="more-message"][data-regenerate="true"]'));
  await click('#app-popover [data-pick="regenerate"]');
  expect(calls("agent.history.side.ask")).toEqual([expect.objectContaining({ chat_id: "one", question: "question 2", replace_turn_id: 2 })]);
});

test("an unfinished side answer is continued", async () => {
  await open([turn(2, { status: "error", unfinished_cause: "service" })]);
  await click(own(2, '[data-act="continue-turn"]'));
  expect(calls("agent.history.side.ask")).toEqual([expect.objectContaining({ chat_id: "one", question: "", resume_turn_id: 2 })]);
});

test("earlier versions of a side message are paged through", async () => {
  await open([turn(2, { version: 2, versions: 2 })]);
  const original = api.core.getMockImplementation()!;
  api.core.mockImplementation((method, params) => method === "agent.history.version"
    ? Promise.resolve({ turn: turn(2, { question: "First wording", version: 1, versions: 2 }), version: 1, versions: 2 }) : original(method, params));
  await click(own(2, '[data-act="version-previous"]'));
  expect(calls("agent.history.version")).toEqual([{ member_id: 3, conversation_id: 31, turn_id: 2, version: 1 }]);
  expect($(".side-chat .thread").textContent).toContain("First wording");
});

test("a side chat is rewound to an earlier message and its words come back", async () => {
  await open([turn(1, { rewind_candidate: true }), turn(2, { rewind_candidate: true })]);
  const original = api.core.getMockImplementation()!;
  api.core.mockImplementation(async (method, params) => {
    if (method !== "agent.history.rewind") return original(method, params);
    side = [];
    return { draft: { text: "question 1", attachments: [] } };
  });
  await click(own(1, '.owner-message [data-act="more-message"]'));
  await click('#app-popover [data-pick="rewind"]');
  await click(`#app-popover [data-ask="go"], #app-popover .btn.danger, .mb-dialog [data-dlg="delete"]`);
  expect(calls("agent.history.rewind")).toEqual([{ member_id: 3, conversation_id: 31, turn_id: 1, expected_last_turn_id: 2, expected_last_position: 2 }]);
  expect(field().value).toBe("question 1");
  expect(main().value).toBe("");
});

test("a side message is replied to in the side box", async () => {
  await open([turn(2)]);
  await pick(2, "reply");
  expect($(".side-chat .cmp-quote").textContent).toContain("question 2");
});

test("the side composer has the slash menu, and folder, permission and model are chosen in the main conversation alone", async () => {
  await open([turn(2)]);
  expect($(".side-chat .cmp-mode").hidden).toBe(true);
  expect($(".side-chat .cmp-folder")).toBeNull();
  expect($(".side-chat .cmp-model").childElementCount).toBe(0);
  expect($(".page-agent .cmp-mode").hidden).toBe(false);
  expect($(".page-agent .cmp-folder")).toBeTruthy();
  expect($(".page-agent .cmp-model .mp-trigger")).toBeTruthy();
  write("/");
  await flush();
  const offered = $("#app-popover.slash-menu").textContent!;
  expect(offered).toContain("/report");
  expect(offered).toContain("/usage");
  expect(offered).toContain("/skill-doctor");
  expect(offered).not.toContain("/btw");
  expect(offered).not.toContain("/compact");
});

test("usage typed in a side chat opens the usage page and compact stays ordinary words", async () => {
  await open([turn(2)]);
  write("/usage"); closeMenu();
  await submit();
  expect(go).toHaveBeenCalledWith("settings", "usage");
  expect(calls("agent.history.side.ask")).toEqual([]);
  write("/compact"); closeMenu();
  await submit();
  expect(calls("agent.history.side.ask")).toEqual([expect.objectContaining({ question: "/compact" })]);
  expect($(".side-chat .thread").textContent).not.toContain(t("work.compacting"));
});

test("a change of a side turn redraws its chat", async () => {
  await open([turn(2, { status: "running", text: "" })]);
  side = [turn(2, { text: "Finished now" })];
  tell({ type: "SideChatChanged", member_id: 3, conversation_id: 31, chat_id: "one" });
  await flush();
  expect($(".side-chat .thread").textContent).toContain("Finished now");
});

test("an expired sign-in is renewed from the side answer that met it, as in the main conversation", async () => {
  await open([turn(1, { status: "error", route: "agent", text: "Sign in again.", failure: { kind: "auth", provider: "cli:claude", resets_at: null, cause: "expired" } })]);
  expect($('.side-chat .turn-signin [data-act="cli-signin"]').textContent).toBe(t("conn.relogin"));
});

test("a sentence brought back in a side chat and left as it is is not kept as unsent, and the words before it are", async () => {
  await open([turn(1, { question: "Asked before" })]);
  const up = async (): Promise<void> => { field().setSelectionRange(0, 0); field().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true })); await flush(); expect(field().value).toBe("Asked before"); };
  const kept = async (): Promise<string[]> => {
    await new Promise(resolve => setTimeout(resolve, 350));
    return Object.values<{ text: string }>(JSON.parse(localStorage.getItem("raphael.composer.drafts") ?? "{}")).map(words => words.text);
  };
  await up();
  expect(await kept()).toEqual([]);
  write("Half written"); await up();
  expect(await kept()).toEqual(["Half written"]);
  await click(".side-chat [data-nav-back]");
  expect(await kept()).toEqual(["Half written"]);
});

test("a side message may be as long as a main one", async () => {
  await open([turn(1)]);
  write("a".repeat(100_000)); await submit();
  expect(calls("agent.history.side.ask")).toHaveLength(1);
  write("b".repeat(100_001)); await submit();
  expect(calls("agent.history.side.ask")).toHaveLength(1);
  expect(field().value).toHaveLength(100_001);
});
