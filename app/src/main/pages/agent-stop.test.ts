// @vitest-environment happy-dom
import { recording } from "../test-support/voice";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import type { AgentStep, AgentTurn, AppContext, MainEvent, Member, ProactiveStep, ProactiveTask, TurnMessage } from "../types";

const voice = recording();
const api = vi.hoisted(() => Object.fromEntries([
  "agentHistoryList", "subagentConversation", "agentQuestionOpen", "agentQuestionAnswer", "agentAskText", "composerVoice", "agentVoiceComposed", "agentStop", "agentSendNow", "agentRetract", "cancelSession", "workerCancel",
  "membersList", "membersPresets", "membersRead", "membersViewing", "membersToolChoices", "toolsetsList",
  "routinesList", "modelsCatalog", "providersList", "brainsCli", "core", "roomsList", "statusGet",
  "membersGreet", "ownerQuestionAnswer",
].map(name => [name, vi.fn()])));
vi.mock("../api", () => api);
import { Cleared } from "../cleared";
import { writeDraftWords } from "../composer-drafts";
import { createAgent } from "./agent";
import { ico } from "../ui";

const isMic = (button: Element): boolean => { const icon = document.createElement("template"); icon.innerHTML = ico("mic"); return button.childElementCount === 1 && button.firstElementChild!.isEqualNode(icon.content.firstElementChild); };

const conversations = [
  { id: 1, member_id: 0, is_default: 1, kind: "main", title: "", created_at_ms: 1, updated_at_ms: 1 },
  { id: 31, member_id: 3, is_default: 1, kind: "main", title: "", created_at_ms: 1, updated_at_ms: 1 },
];
let turns: AgentTurn[];
let emit: (event: MainEvent) => void;
let agent: ReturnType<typeof createAgent>;
const $ = <T extends HTMLElement>(selector: string): T => document.querySelector<T>(selector)!;
const flush = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); };
const refresh = async (event: MainEvent = { type: "MembersChanged" }) => { emit(event); await vi.advanceTimersByTimeAsync(400); await flush(); };
const choose = async (member: number, _conversation = 1) => {
  if (member === 0) agent.show("raphael"); else $(`.mb-col [data-member="${member}"]`).click();
  await flush();
};
const live = (more: Partial<AgentTurn> = {}): AgentTurn => ({
  id: 11, session_id: "reply-11", created_at_ms: Date.now(), question: "Please prepare the report", source: "app",
  route: "answer", prefix: "", text: "", detail: null, status: "running", member_id: 0, conversation_id: 1, messages: [], ...more,
});
const predictionCalls = () => api.core.mock.calls.filter(([method]) => method === "agent.predict_next");
const prediction = () => document.querySelector(".cmp-empty")?.getAttribute("data-prediction");
const key = (word: string, options: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", { key: word, bubbles: true, cancelable: true, ...options });
  $(".cmp-input").dispatchEvent(event);
  return event;
};
function mockPrediction(result: Promise<{ text: string }>, enabled = true) {
  const fallback = api.core.getMockImplementation()!;
  api.core.mockImplementation((method, params) => method === "agent.predict_next" ? result
    : method === "settings.get" ? Promise.resolve({ settings: { next_message_prediction: enabled } })
    : fallback(method, params));
}
async function finishPredictionTurn() {
  turns = [live({ status: "done", text: "Here is the outline." })];
  await refresh({ type: "AgentTurn", turn_id: 11, member_id: 0 });
}

test("a finished private turn suggests words once and only Tab loads them without sending", async () => {
  mockPrediction(Promise.resolve({ text: "Draft the first section" }));
  mount(); await flush();
  await finishPredictionTurn();
  expect(prediction()).toBe("Draft the first section");
  await refresh({ type: "AgentTurn", turn_id: 11, member_id: 0 });
  expect(predictionCalls()).toEqual([["agent.predict_next", { turn_id: 11 }]]);
  const input = $<HTMLTextAreaElement>(".cmp-input");
  key("Enter");
  expect(input.value).toBe("");
  expect(api.agentAskText).not.toHaveBeenCalled();
  expect(key("Tab", { isComposing: true }).defaultPrevented).toBe(false);
  expect(input.value).toBe("");
  expect(key("Tab").defaultPrevented).toBe(true);
  expect(input.value).toBe("Draft the first section");
  expect(input.selectionStart).toBe(input.value.length);
  expect(api.agentAskText).not.toHaveBeenCalled();
  expect(key("Tab").defaultPrevented).toBe(false);
});

test.each(["typed", "pasted", "accepted"])("a suggestion hides while words are %s and comes back once the field is empty, until a message is sent", async how => {
  let resolve!: (result: { text: string }) => void;
  mockPrediction(new Promise(done => { resolve = done; }));
  api.agentAskText.mockReturnValue(new Promise(() => {}));
  mount(); await flush();
  await finishPredictionTurn();
  const input = $<HTMLTextAreaElement>(".cmp-input");
  if (how === "accepted") { resolve({ text: "Draft the first section" }); await flush(); key("Tab"); }
  else {
    input.value = "One more";
    input.dispatchEvent(new Event(how === "typed" ? "input" : "paste", { bubbles: true }));
    resolve({ text: "Draft the first section" }); await flush();
  }
  expect(input.value).not.toBe("");
  expect(prediction()).toBeFalsy();
  input.value = "";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await flush();
  expect(prediction()).toBe("Draft the first section");
  input.value = "One more thing";
  $(".composer").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await flush();
  expect(api.agentAskText).toHaveBeenCalled();
  input.value = "";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await flush();
  expect(prediction()).toBeFalsy();
});

test.each(["Escape", "dictation", "navigation", "new turn"])("a late next-message prediction is discarded after %s", async cause => {
  let resolve!: (result: { text: string }) => void;
  mockPrediction(new Promise(done => { resolve = done; }));
  mount(); await flush();
  await finishPredictionTurn();
  expect(predictionCalls()).toHaveLength(1);
  if (cause === "Escape") key("Escape");
  if (cause === "dictation") emit({ type: "Dictation", phase: "listening", agent: true, member_id: 0 });
  if (cause === "navigation") await choose(3, 31);
  if (cause === "new turn") {
    turns.push(live({ id: 12, session_id: "reply-12" }));
    await refresh({ type: "AgentTurn", turn_id: 12, member_id: 0 });
  }
  resolve({ text: "Draft the first section" }); await flush();
  expect(prediction()).toBeFalsy();
});

test.each(["off", "queued", "stopped", "failed", "history"])("the composer does not request a prediction for %s", async cause => {
  mockPrediction(Promise.resolve({ text: "Draft the first section" }), cause !== "off");
  if (cause === "history") turns = [live({ status: "done", text: "An older answer." })];
  mount(); await flush();
  if (cause !== "history") {
    turns = [live({ status: cause === "stopped" ? "cancelled" : cause === "failed" ? "error" : "done", text: "Here is the outline." })];
    if (cause === "queued") turns.unshift(live({ id: 10, status: "queued" }));
    await refresh({ type: "AgentTurn", turn_id: 11, member_id: 0 });
  }
  expect(predictionCalls()).toEqual([]);
  expect(prediction()).toBeFalsy();
});
const expectStop = (state = "running") => {
  expect($(".composer").dataset.taskState).toBe(state);
  expect($(".cmp-stop").getAttribute("aria-label")).toBe("停止");
  expect($(".cmp-stop").hidden).toBe(false);
  expect(isMic($(".cmp-voice"))).toBe(true);
};
const press = () => $(".cmp-stop").click();
const pressVoice = () => {
  $(".cmp-voice").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  document.body.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
};
const pointer = (button: HTMLElement, type: string) => {
  button.setPointerCapture = vi.fn();
  button.dispatchEvent(new PointerEvent(type, { button: 0, pointerId: 7, bubbles: true }));
};
const pointerClick = (button: HTMLElement) => button.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true }));
function mount(mode: "hold" | "toggle" = "hold") {
  agent = createAgent({ go: vi.fn(), device: () => ({ dictation_mode: mode }), cleared: new Cleared(),
    undo: { begin: vi.fn() }, onEvent(handler: typeof emit) { emit = handler; return () => {}; },
  } as unknown as AppContext);
  document.body.append(agent.el); agent.el.hidden = false; agent.show();
}

test.each(["hold", "toggle"] as const)("with the mouse Stop works when the button is let go, not when it is pressed (%s)", async mode => {
  turns = [live()];
  api.agentStop.mockResolvedValue({ stopped: true, returned: [] });
  mount(mode); await flush();
  const button = $(".cmp-stop");
  pointer(button, "pointerdown"); await flush();
  expect(api.agentStop).not.toHaveBeenCalled();
  pointer(button, "pointerup"); pointerClick(button); await flush();
  expect(api.agentStop).toHaveBeenCalledExactlyOnceWith("reply-11", 0, 11);
  expect(api.composerVoice).not.toHaveBeenCalled();
});

test("while work runs the field sends message after message and stops nothing", async () => {
  turns = [live()];
  mount(); await flush();
  expectStop();
  const input = $<HTMLTextAreaElement>(".cmp-input");
  for (const words of ["First addition", "Second addition", "Third addition"]) {
    input.value = words;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect($<HTMLButtonElement>(".cmp-send").disabled).toBe(false);
    $(".cmp-send").click();
    await flush();
    expect(input.value).toBe("");
    expect($<HTMLButtonElement>(".cmp-send").disabled).toBe(true);
  }
  expect(api.agentAskText.mock.calls.map(call => call[0])).toEqual(["First addition", "Second addition", "Third addition"]);
  expect(api.agentStop).not.toHaveBeenCalled();
  expectStop();
});

test.each(["hold", "toggle"] as const)("dictation during work sends to the same conversation and leaves its work alone in %s mode", async mode => {
  turns = [live({ member_id: 3, conversation_id: 31 })];
  mount(mode); await flush(); await choose(3, 31);
  expectStop();
  const mic = $<HTMLButtonElement>(".cmp-voice"), stop = $<HTMLButtonElement>(".cmp-stop");
  expect(mic.disabled || mic.hidden || stop.disabled).toBe(false);
  if (mode === "hold") pointer(mic, "pointerdown");
  else pressVoice();
  expect(api.composerVoice).toHaveBeenCalledExactlyOnceWith(expect.any(Function), { memberId: 3, conversationId: 31 });
  voice.send({ phase: "listening" });
  await refresh();
  expect($(".composer").dataset.taskState).toBe("recording");
  expect(stop.hidden).toBe(true);
  expect($(".cmp-voice")).toBe(mic);
  expect(mic.getAttribute("aria-label")).toBe("送出");
  if (mode === "hold") { pointer(mic, "pointerup"); pointerClick(mic); }
  else pressVoice();
  expect(voice.edge.mock.calls.flat()).toEqual(mode === "hold" ? ["start", "up"] : ["start", "up", "down", "up"]);
  voice.send({ phase: "pasted" });
  await flush();
  expectStop();
  expect([api.agentStop, api.workerCancel, api.cancelSession, api.agentAskText].flatMap(fn => fn.mock.calls)).toEqual([]);
});

test("the working member's microphone takes the typed words and picture and Escape only cancels recording", async () => {
  turns = [live()];
  mount("toggle"); await flush();
  await compose("Take this");
  const mic = $<HTMLButtonElement>(".cmp-voice");
  expect(mic.hidden || mic.disabled || $(".cmp-send").hidden).toBe(false);
  mic.click(); voice.send({ phase: "listening" });
  key("Escape");
  expect(voice.edge).toHaveBeenLastCalledWith("cancel");
  expect($<HTMLTextAreaElement>(".cmp-input").value).toBe("Take this");
  expect($(".cmp-file .cmp-chip")).not.toBeNull();
  mic.click(); voice.send({ phase: "listening" }); mic.click(); await flush();
  expect(api.agentVoiceComposed).toHaveBeenCalledExactlyOnceWith("Take this", [PHOTO], 0, 1, undefined);
  expect(api.agentStop).not.toHaveBeenCalled();
  expect(api.cancelSession).not.toHaveBeenCalled();
});

test.each([0, 3])("Enter after a press in member %s's conversation sends what the box holds", async member => {
  mount(); await flush(); await choose(member, member ? 31 : 1);
  agent.el.hidden = false;
  const input = $<HTMLTextAreaElement>(".cmp-input"), scroll = $(".ra-scroll");
  input.value = "Ship it";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  expect(scroll.tabIndex).toBe(0);
  scroll.focus();
  document.getSelection()!.collapse(input.querySelector("p")!.firstChild!, 7);
  const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  scroll.dispatchEvent(event);
  await flush();
  expect(event.defaultPrevented).toBe(true);
  expect(api.agentAskText.mock.calls.map(call => call[0])).toEqual(["Ship it"]);
});

test("a voice turn replaces recognition with the transcript while the answer is pending", async () => {
  mount("toggle"); await flush(); await choose(0, 1);
  emit({ type: "Dictation", phase: "listening", agent: true, member_id: 0 });
  emit({ type: "Dictation", phase: "processing", agent: true, member_id: 0 });
  expect(document.querySelector('[data-key="hearing"]')).not.toBeNull();
  expectStop("ack");

  const question = "Will it rain tomorrow?";
  turns = [live({ source: "voice", question, conversation_id: 1 })];
  await refresh({ type: "AgentTurn", turn_id: 11, member_id: 0 });
  expect(document.querySelector('[data-key="hearing"]')).toBeNull();
  expect($('.tn[data-id="11"] .me').textContent).toContain(question);
  expect(document.querySelector('.tn[data-id="11"] .live-presence')).not.toBeNull();
  expect(document.querySelector('.tn[data-id="11"] [data-reply]')).toBeNull();
  expectStop();

  turns = [{ ...turns[0]!, status: "done", text: "Bring an umbrella." }];
  await refresh({ type: "AgentTurn", turn_id: 11, member_id: 0 });
  expect($('.tn[data-id="11"] .ra [data-reply]').textContent).toContain("Bring an umbrella.");
});

test.each([[0, 1], [3, 31]])("the composer voice press stays in member %s conversation %s through navigation", async (member, conversation) => {
  mount(); await flush(); await choose(member, conversation);
  const button = $(".cmp-voice");
  pointer(button, "pointerdown");
  await vi.advanceTimersByTimeAsync(300); await flush();
  expect(api.composerVoice).toHaveBeenCalledExactlyOnceWith(expect.any(Function), { memberId: member, conversationId: conversation });
  expect(voice.edge.mock.calls.flat()).toEqual(["start"]);
  voice.send({ phase: "listening" });
  await choose(member === 0 ? 3 : 0, member === 0 ? 31 : 1);
  pointer(button, "pointerup"); pointerClick(button); await flush();
  expect(voice.edge.mock.calls.flat()).toEqual(["start", "hidden", "up"]);
  voice.send({ phase: "pasted" });
  expect(document.querySelector('[data-key="hearing"]')).toBeNull();
  await choose(member, conversation); expectStop("ack");
  turns = [live({ member_id: member, conversation_id: conversation, source: "voice", status: "done", text: "Report ready" })];
  await refresh({ type: "AgentTurn", turn_id: 11, member_id: member });
  expect(document.querySelector('[data-key="hearing"]')).toBeNull();
  expect(document.body.textContent).toContain("Report ready");
});

test("a member's voice button records a voice message on a click, a hold and a key", async () => {
  mount(); await flush(); await choose(3, 31);
  const button = $(".cmp-voice");
  pointer(button, "pointerdown");
  expect(voice.edge.mock.calls.flat()).toEqual(["start"]);
  pointer(button, "pointerup"); pointerClick(button); await flush();
  voice.close();
  pointer(button, "pointerdown"); await vi.advanceTimersByTimeAsync(600);
  pointer(button, "pointerup"); pointerClick(button); await flush();
  voice.close();
  button.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); await flush();
  document.body.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true })); await flush();
  expect(voice.edge.mock.calls.flat()).toEqual(["start", "up", "start", "up", "start", "up"]);
  expect(api.composerVoice.mock.calls.map(call => call[1])).toEqual(Array(3).fill({ memberId: 3, conversationId: 31 }));
});

const PICTURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const compose = async (words: string) => {
  const picker = $<HTMLInputElement>(".cmp-picker");
  Object.defineProperty(picker, "files", { value: [new File([PICTURE], "photo.png", { type: "image/png" })], configurable: true });
  picker.dispatchEvent(new Event("change")); await flush();
  const field = $<HTMLTextAreaElement>(".cmp-input"); field.value = words; field.dispatchEvent(new Event("input", { bubbles: true }));
};
const PHOTO = { name: "photo.png", mime: "image/png", data: expect.any(String) };
const holdAndRelease = async (member: number) => {
  const button = $(".cmp-voice");
  pointer(button, "pointerdown"); await vi.advanceTimersByTimeAsync(300); await flush();
  expect(api.composerVoice).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ memberId: member }));
  voice.send({ phase: "listening" });
  pointer(button, "pointerup"); pointerClick(button); await flush();
};

test.each([[0, 1], [3, 31]])("the voice button sends the composer's words and picture with the recording (member %s, conversation %s)", async (member, conversation) => {
  mount(); await flush(); await choose(member, conversation);
  await compose("Look at this");
  await holdAndRelease(member);
  expect(api.agentVoiceComposed).toHaveBeenCalledExactlyOnceWith("Look at this", [PHOTO], member, conversation, undefined);
  const up = voice.edge.mock.calls.findIndex(call => call[0] === "up");
  expect(up).toBeGreaterThan(0);
  expect(api.agentVoiceComposed.mock.invocationCallOrder[0]).toBeLessThan(voice.edge.mock.invocationCallOrder[up]!);
  expect($<HTMLTextAreaElement>(".cmp-input").value).toBe("");
  expect(document.querySelector(".cmp-file .cmp-chip")).toBeNull();
});

test("in toggle mode the second press hands the composer over once, before the key's two edges", async () => {
  mount("toggle"); await flush(); await choose(3, 31);
  await compose("");
  const button = $(".cmp-voice");
  pointer(button, "pointerdown"); pointer(button, "pointerup"); pointerClick(button); await flush();
  expect(api.agentVoiceComposed).not.toHaveBeenCalled();
  voice.send({ phase: "listening" });
  voice.edge.mockClear();
  pointer(button, "pointerdown"); pointer(button, "pointerup"); pointerClick(button); await flush();
  expect(api.agentVoiceComposed).toHaveBeenCalledExactlyOnceWith("", [PHOTO], 3, 31, undefined);
  expect(voice.edge.mock.calls.flat()).toEqual(["down", "up"]);
  expect(api.agentVoiceComposed.mock.invocationCallOrder[0]).toBeLessThan(voice.edge.mock.invocationCallOrder[0]!);
  expect(document.querySelector(".cmp-file .cmp-chip")).toBeNull();
});

test("the composer's own send while recording ends the recording with the picture, and sends no second message", async () => {
  mount("toggle"); await flush(); await choose(3, 31);
  await compose("Look at this");
  const button = $(".cmp-voice");
  pointer(button, "pointerdown"); pointer(button, "pointerup"); pointerClick(button); await flush();
  voice.send({ phase: "listening" });
  voice.edge.mockClear();
  $<HTMLTextAreaElement>(".cmp-input").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); await flush();
  expect(api.agentVoiceComposed).toHaveBeenCalledExactlyOnceWith("Look at this", [PHOTO], 3, 31, undefined);
  expect(voice.edge.mock.calls.flat()).toEqual(["down", "up"]);
  expect(api.agentAskText).not.toHaveBeenCalled();
  expect($<HTMLTextAreaElement>(".cmp-input").value).toBe("");
  expect(document.querySelector(".cmp-file .cmp-chip")).toBeNull();
});

test("an empty composer sends the voice edges at once, with nothing handed over", async () => {
  mount(); await flush(); await choose(3, 31);
  const button = $(".cmp-voice");
  pointer(button, "pointerdown"); await vi.advanceTimersByTimeAsync(300); await flush();
  voice.send({ phase: "listening" });
  pointer(button, "pointerup"); pointerClick(button);
  expect(voice.edge.mock.calls.flat()).toEqual(["start", "up"]);
  expect(api.agentVoiceComposed).not.toHaveBeenCalled();
});

test("a recording that does not take the composer leaves it as it was", async () => {
  api.agentVoiceComposed.mockResolvedValue(false);
  mount(); await flush(); await choose(3, 31);
  await compose("Keep me");
  await holdAndRelease(3);
  expect($<HTMLTextAreaElement>(".cmp-input").value).toBe("Keep me");
  expect(document.querySelector(".cmp-file .cmp-chip")).not.toBeNull();
  expect(voice.edge).toHaveBeenLastCalledWith("up");
});

test.each(["cancelled", "failed"] as const)("a voice message that is %s gives the composer its words and picture back", async phase => {
  mount(); await flush(); await choose(3, 31);
  await compose("Look at this");
  await holdAndRelease(3);
  expect($<HTMLTextAreaElement>(".cmp-input").value).toBe("");
  voice.send({ phase: "processing" });
  voice.send({ phase });
  expect($<HTMLTextAreaElement>(".cmp-input").value).toBe("Look at this");
  expect(document.querySelector(".cmp-file .cmp-chip")).not.toBeNull();
});

test("a change to the whole conversation keeps a voice message that is still being heard", async () => {
  mount(); await flush(); await choose(3, 31);
  await compose("Look at this");
  await holdAndRelease(3);
  voice.send({ phase: "processing" });
  emit({ type: "AgentTurn", turn_id: 0, member_id: 3 });
  voice.send({ phase: "failed" });
  expect($<HTMLTextAreaElement>(".cmp-input").value).toBe("Look at this");
});

test("a voice message that reached the history is not given back by a later cancel", async () => {
  mount(); await flush(); await choose(3, 31);
  await compose("Look at this");
  await holdAndRelease(3);
  voice.send({ phase: "processing" });
  emit({ type: "AgentTurn", turn_id: 11, member_id: 3 });
  voice.send({ phase: "cancelled" });
  expect($<HTMLTextAreaElement>(".cmp-input").value).toBe("");
  expect(document.querySelector(".cmp-file .cmp-chip")).toBeNull();
});

test.each(["pointercancel", "lostpointercapture"])("%s ends a member's voice message once", async event => {
  mount(); await flush(); await choose(3, 31);
  const button = $(".cmp-voice"); pointer(button, "pointerdown");
  pointer(button, event); pointer(button, "pointerup"); pointerClick(button); await flush();
  expect(voice.edge.mock.calls.flat()).toEqual(["start", "up"]);
});

beforeEach(() => {
  vi.useFakeTimers(); document.body.innerHTML = ""; localStorage.clear();
  for (const fn of Object.values(api)) fn.mockReset();
  turns = [];
  api.agentQuestionOpen.mockResolvedValue(null);
  api.membersList.mockResolvedValue({ groups: [], members: [0, 3].map(id => ({ id, name: id ? "小晴" : "拉斐爾", role: "", avatar: "", position: id,
    group_id: null, instructions: "", model: "", tools: null, created: 0, unread: false, waiting: false, preview: "", last_at: null } as Member)) });
  api.membersPresets.mockResolvedValue({ presets: [] }); api.membersRead.mockResolvedValue({}); api.membersViewing.mockResolvedValue({});
  api.membersToolChoices.mockResolvedValue({ tools: [], connections: [] }); api.toolsetsList.mockResolvedValue({ groups: [] });
  api.routinesList.mockResolvedValue({ routines: [] }); api.roomsList.mockResolvedValue({ rooms: [] }); api.membersGreet.mockResolvedValue({ turn_id: 1 });
  api.brainsCli.mockResolvedValue({ clis: [] }); api.providersList.mockResolvedValue({ providers: [] });
  api.composerVoice.mockImplementation(voice.open); api.agentVoiceComposed.mockResolvedValue(true); api.cancelSession.mockResolvedValue(undefined);
  api.core.mockImplementation(async (method: string, params: { member_id?: number } = {}) => method === "conversations.list"
    ? { conversations: conversations.filter(c => c.member_id === params.member_id) } : { questions: [] });
  api.agentHistoryList.mockImplementation(async (q: { member_id?: number; conversation_id?: number }) => ({ turns: turns.filter(turn =>
    turn.member_id === (q.member_id ?? 0) && turn.conversation_id === q.conversation_id) }));
  api.agentStop.mockImplementation(async (session: string) => { turns = turns.map(turn => turn.session_id === session ? { ...turn, status: "denied" } : turn); });
});
afterEach(() => { voice.close(); agent?.hide(); vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); });

test("Escape twice takes back a waiting permission and leaves the earlier turn of the same chat", async () => {
  turns = [live({ id: 10, status: "done", question: "Earlier question", text: "Earlier answer" }),
    live({ status: "confirm", permissions: [{ id: "check", source: "ask", kind: "tool", service: "Notes", tool: "write",
      summary: "Write notes", reason: null, digest: "d".repeat(64), always: false, state: "pending", expires_at_ms: Date.now() + 30_000 }] })];
  api.agentStop.mockResolvedValue({ stopped: true, returned: [{ turn_id: 11, session_id: "reply-11", text: turns[1]!.question }] });
  mount(); agent.el.hidden = false; await flush();
  expect($(".thread").textContent).toContain("Earlier answer");
  expect(document.querySelector('.tn[data-id="11"]')).not.toBeNull();
  api.agentHistoryList.mockReturnValue(new Promise(() => {}));
  for (let press = 0; press < 2; press++) $(".cmp-input").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await flush();
  expect(api.agentStop).toHaveBeenCalledExactlyOnceWith("reply-11", 0, 11);
  expect($<HTMLTextAreaElement>(".cmp-input").value).toBe("Please prepare the report");
  expect(document.querySelector('.tn[data-id="11"]')).toBeNull();
  expect($(".thread").textContent).toContain("Earlier answer");
});

test("Stop targets the running turn and appends every queued draft after current words", async () => {
 turns=[live(),live({id:12,session_id:"queued-b",status:"queued",question:"Second"}),live({id:13,session_id:"queued-c",status:"queued",question:"Third"})];
 api.agentStop.mockResolvedValue({stopped:true,returned:[{session_id:"queued-b",text:"Second",attachments:[{id:"stored-example",name:"example.txt",mime:"text/plain",size:7}]},{session_id:"queued-c",text:"Third",attachments:[]}]});
 const originalCore = api.core.getMockImplementation()!;
 api.core.mockImplementation((method,params) => method === "attachments.get" ? Promise.resolve({mime:"text/plain",data:"ZXhhbXBsZQ=="}) : originalCore(method,params));
 mount();await flush();
 const field=$<HTMLTextAreaElement>(".cmp-input");field.value="Already typed";field.dispatchEvent(new Event("input"));
 press();await flush();
 expect(api.agentStop).toHaveBeenCalledWith("reply-11",0,11);
 expect(field.value).toBe("Already typed\n\nSecond\n\nThird");
 expect(document.querySelector('.cmp-file')?.textContent).toContain("example.txt");
 expect(api.core).toHaveBeenCalledWith("attachments.get", {id:"stored-example"});
});

test.each(["Stop", "Cancel"])("a file still being read when %s returns words goes on being read and is sent with them", async how => {
 turns=[live(),live({id:12,session_id:"queued-b",status:"queued",question:"Second"})];
 api.agentStop.mockResolvedValue({stopped:true,returned:[{session_id:"queued-b",turn_id:12,text:"Second",attachments:[]}]});
 api.agentRetract.mockResolvedValue({deleted:1});
 mount();await flush();
 let read!:(bytes:ArrayBuffer)=>void;
 const file=new File(["note"],"note.txt",{type:"text/plain"});
 Object.defineProperty(file,"arrayBuffer",{value:()=>new Promise<ArrayBuffer>(resolve=>{read=resolve;})});
 const picker=$<HTMLInputElement>(".cmp-picker");
 Object.defineProperty(picker,"files",{value:[file],configurable:true});
 picker.dispatchEvent(new Event("change"));await flush();
 if(how==="Stop")press();else $('.queued-actions [data-act="cancel-message"]').click();
 await flush();
 expect($<HTMLTextAreaElement>(".cmp-input").value).toBe("Second");
 expect($(".cmp-file .cmp-chip").getAttribute("aria-busy")).toBe("true");
 read(new TextEncoder().encode("note").buffer as ArrayBuffer);await flush();
 expect($(".cmp-file .cmp-chip").hasAttribute("aria-busy")).toBe(false);
 $<HTMLFormElement>(".composer").requestSubmit();await flush();
 expect(api.agentAskText.mock.lastCall!.slice(0,2)).toEqual(["Second",[{name:"note.txt",mime:"text/plain",data:"bm90ZQ=="}]]);
});

test("a message the core has just taken in keeps its look when its turn starts: no Cancel or Send now row, the thinking line and Stop stay", async () => {
 turns=[live({id:12,session_id:"fresh-12",status:"queued",question:"Hello there",messages:[]})];
 mount();await flush();
 const line=()=>$('.tn[data-id="12"]');
 const bubble=()=>line().querySelector(".owner-message .bubble")!.outerHTML;
 const before=bubble();
 expect(line().querySelector(".queued-actions")).toBeNull();
 expect(line().querySelector(".live-presence")).not.toBeNull();
 expect($(".composer").dataset.taskState).not.toBe("idle");
 turns=[live({id:12,session_id:"fresh-12",status:"running",question:"Hello there",messages:[]})];
 await refresh({type:"AgentTurn",turn_id:12,member_id:0});
 expect(bubble()).toBe(before);
 expect(line().querySelector(".live-presence")).not.toBeNull();
 expect($(".composer").dataset.taskState).not.toBe("idle");
});

test("a reply while work continues counts on latest before the turn ends", async () => {
 vi.stubGlobal("IntersectionObserver",undefined);
 onTestFinished(() => { vi.unstubAllGlobals(); });
 turns=[live()];
 mount();await flush();
 const scroll=$(".ra-scroll");
 Object.defineProperties(scroll,{scrollHeight:{value:1200},clientHeight:{value:300}});
 scroll.scrollTop=300;
 scroll.dispatchEvent(new WheelEvent("wheel",{deltaY:-100}));
 scroll.scrollTop=200;
 scroll.dispatchEvent(new Event("scroll"));
 await vi.advanceTimersByTimeAsync(50);
 const words:TurnMessage={seq:1,kind:"reply",text:"I found the report.",at_ms:Date.now()};
 turns=[live({messages:[words]})];
 await refresh({type:"AgentTurn",turn_id:11,member_id:0});
 expect($(".conversation-latest").dataset.news).toBe("1");
 turns=[live({status:"done",text:words.text,messages:[words]})];
 await refresh({type:"AgentTurn",turn_id:11,member_id:0});
 expect($(".conversation-latest").dataset.news).toBe("1");
});

test("a queued message shows its own actions and sends immediately by turn", async () => {
 turns=[live({question:"Original request"}),live({id:12,session_id:"queued-b",status:"queued",question:"Second",text:"",messages:[]})];
 api.agentSendNow.mockImplementation(async (session: string) => {
   turns = turns.map(turn => turn.session_id === "reply-11" ? { ...turn, status: "superseded" } : turn.session_id === session ? { ...turn, status: "running" } : turn);
   return { sent: true, stopped: true };
 });
 mount();await flush();
 const menu=async (id:number)=>{ $(`.tn[data-id="${id}"] [data-act="more-message"]`).click(); await flush(); return [...document.querySelectorAll<HTMLElement>("#app-popover [data-pick]")].map(item=>item.dataset.pick); };
 const button=$('.tn[data-id="12"] .bubble + .queued-actions [data-act="send-now"]');
 expect(button.textContent).toContain("立即送出");
 expect(button.previousElementSibling?.getAttribute("data-act")).toBe("cancel-message");
 expect($('.tn[data-id="12"]').textContent).not.toContain("排隊中");
 const queued=await menu(12);
 expect(queued).toContain("copy");
 expect(queued).not.toContain("cancel");
 expect(queued).not.toContain("send-now");
 document.body.click();await flush();
 button.click();await flush();
 expect(api.agentSendNow).toHaveBeenCalledTimes(1);
 expect(api.agentSendNow).toHaveBeenCalledWith("queued-b",0,12);
 expect(api.agentStop).not.toHaveBeenCalled();
 expect(api.core).not.toHaveBeenCalledWith("agent.history.retract",expect.anything());
 expect(document.querySelector('.tn[data-id="11"] [data-act="send-now"]')).toBeNull();
});

test("send now takes the queued actions away at the press and keeps them away until the message starts, while the member's work is still stopping", async () => {
 turns=[live({question:"Original request"}),live({id:12,session_id:"queued-b",status:"queued",question:"Second",text:"",messages:[]})];
 let answer!:(value:{sent:boolean;stopped?:boolean})=>void;
 api.agentSendNow.mockImplementation(()=>new Promise(resolve=>{answer=resolve;}));
 mount();await flush();
 const actions=()=>document.querySelector('.tn[data-id="12"] .queued-actions');
 $('.tn[data-id="12"] [data-act="send-now"]').click();await flush();
 expect(actions()).toBeNull();
 answer({sent:true,stopped:true});await flush();
 expect(turns.find(turn=>turn.id===12)?.status).toBe("queued");
 expect(actions()).toBeNull();
 turns=turns.map(turn=>turn.id===12?{...turn,status:"running"}:turn.id===11?{...turn,status:"superseded"}:turn);
 await refresh({type:"AgentTurn",turn_id:12,member_id:0});
 expect(actions()).toBeNull();
 expect(api.agentSendNow).toHaveBeenCalledTimes(1);
});

test.each([["refused", () => api.agentSendNow.mockResolvedValue({sent:false})], ["failed", () => api.agentSendNow.mockRejectedValue(new Error("busy"))]] as const)("send now that is %s gives the queued actions back", async (_, answer) => {
 turns=[live({question:"Original request"}),live({id:12,session_id:"queued-b",status:"queued",question:"Second",text:"",messages:[]})];
 answer();
 mount();await flush();
 $('.tn[data-id="12"] [data-act="send-now"]').click();await flush();
 expect(api.agentSendNow).toHaveBeenCalledTimes(1);
 expect([...document.querySelectorAll<HTMLElement>('.tn[data-id="12"] .queued-actions [data-act]')].map(button=>button.dataset.act)).toEqual(["cancel-message","send-now"]);
});

test("send now on a message the running work has not read yet takes it back and sends it on its own", async () => {
 turns=[live({question:"Original request"}),{...live({id:12,session_id:"handed-b",question:"Second",text:"",messages:[]}),route:"owner_input",status:"done",steering:true}];
 api.agentSendNow.mockResolvedValue({sent:true,stopped:true});
 mount();await flush();
 $('.tn[data-id="12"] .bubble + .queued-actions [data-act="send-now"]').click();await flush();
 expect(api.agentSendNow).toHaveBeenCalledWith("handed-b",0,12);
});

test("cancelling a message the member already read leaves it in the conversation and gives nothing back to the composer", async () => {
 turns=[live({question:"Original request"}),{...live({id:12,session_id:"handed-b",question:"Second",text:"",messages:[]}),route:"owner_input",status:"done",steering:true}];
 api.agentRetract.mockImplementation(async()=>{turns=turns.map(turn=>turn.id===12?{...turn,steering:false}:turn);return {deleted:0};});
 mount();await flush();
 $('.tn[data-id="12"] .queued-actions [data-act="cancel-message"]').click();await flush();
 expect(api.agentRetract).toHaveBeenCalledExactlyOnceWith("handed-b",0,12);
 expect($('.tn[data-id="12"]').textContent).toContain("Second");
 expect(document.querySelector('.tn[data-id="12"] .queued-actions')).toBeNull();
 expect($<HTMLTextAreaElement>(".cmp-input").value).toBe("");
});

test.each(["Stop", "Send now"] as const)("%s on a turn that waits for the owner's yes closes that question in the shell, as a no", async way => {
 turns=[live({status:"confirm"}),...(way==="Send now"?[live({id:12,session_id:"queued-b",status:"queued",question:"Second",text:"",messages:[]})]:[])];
 api.agentSendNow.mockResolvedValue({sent:true,stopped:true});api.agentQuestionAnswer.mockResolvedValue(undefined);
 mount();await flush();
 emit({type:"AgentQuestion",id:"q-stop",prefix:"問",text:"Allow the sample action?",tier:"T2",timeout_ms:30_000,yes:"Yes",no:"No",conversation_id:1} as MainEvent);await flush();
 expect($<HTMLElement>(".ask-card-host").hidden).toBe(false);
 if(way==="Stop"){expectStop("waiting");press();}
 else $('.tn[data-id="12"] [data-act="send-now"]').click();
 await flush();
 expect(api.agentQuestionAnswer).toHaveBeenCalledExactlyOnceWith("q-stop",false);
 const other=api.agentQuestionAnswer.mock.invocationCallOrder[0]!,stopped=(way==="Stop"?api.agentStop:api.agentSendNow).mock.invocationCallOrder[0]!;
 expect(stopped).toBeLessThan(other);
});

test("one live line stays between read and waiting messages through an unchanged refresh", async () => {
 turns=[live(),live({id:12,session_id:"queued-b",status:"queued",question:"Second",text:"",messages:[]}),live({id:13,session_id:"steered-c",status:"done",route:"owner_input",question:"Third",text:"",messages:[]})];
 mount();await flush();
 expect(document.querySelectorAll(".thread .live-presence")).toHaveLength(1);
 const presence=$(".thread .live-presence");
 const lines=[...document.querySelectorAll(".thread > li")];
 expect(lines[lines.length-1]?.getAttribute("data-id")).toBe("12");
 expect(lines[lines.length-2]?.contains(presence)).toBe(true);
 expect(lines[lines.length-3]?.getAttribute("data-id")).toBe("13");
 await refresh({type:"AgentTurn",turn_id:12,member_id:0});
 expect($(".thread .live-presence")).toBe(presence);
});

test.each([[0, 1], [3, 31]])("a queued channel bubble stays below replies until read and above its answer in member %i", async (member_id, conversation_id) => {
 const work = live({ member_id, conversation_id });
 const incoming = live({ id: 12, session_id: "phone", source: "telegram", member_id, conversation_id,
  question: "Later Telegram message", created_at_ms: work.created_at_ms - 5000, status: "queued" });
 turns = [work];
 mount(); await flush(); await choose(member_id, conversation_id);
 const ids = () => [...document.querySelectorAll<HTMLElement>(".thread > li[data-id]")].map(row => row.dataset.id);
 turns = [incoming, work];
 await refresh({ type: "AgentTurn", turn_id: 12, member_id });
 expect(ids()).toEqual(["11", "12"]);
 const bubble = () => $('.thread [data-id="12"] .bubble');
 const original = bubble();
 expect(original).not.toBeNull();
 const words = () => [...document.querySelectorAll(".thread .message-text")].map(line => line.textContent);
 expect($(".thread > li:last-child").contains(original)).toBe(true);
 expect($(".thread > li:last-child").previousElementSibling?.querySelector(".live-presence")).toBeTruthy();
 const reply = { seq: 1, kind: "reply" as const, text: "The running reply", at_ms: work.created_at_ms - 10_000, after_turn_id: 12 };
 turns = [{ ...work, messages: [reply] }, incoming];
 await refresh({ type: "AgentTurn", turn_id: 11, member_id });
 const order = [work.question, reply.text, incoming.question];
 expect(words()).toEqual(order);
 expect(bubble()).toBe(original);
 const done = { ...work, status: "done", text: reply.text, messages: [reply] };
 const read = { ...incoming, read_id: 13, status: "running" };
 turns = [done, read];
 await refresh({ type: "AgentTurn", turn_id: 12, member_id });
 expect(ids()).toEqual(["11", "12"]);
 expect(bubble()).toBe(original);
 expect(words()).toEqual(order);
 turns = [done, { ...read, status: "done", text: "The new answer" }];
 await refresh({ type: "AgentTurn", turn_id: 12, member_id });
 await vi.advanceTimersByTimeAsync(5000); await flush();
 expect(bubble()).toBe(original);
 expect(words()).toEqual([...order, "The new answer"]);
});

test("Cancel on a queued Telegram message takes back that message alone: the chat's running reply and its later messages stay", async () => {
 const chat = "member:3:telegram:42";
 const work = live({ session_id: chat, source: "telegram", member_id: 3, conversation_id: 31, question: "Running Telegram request" });
 turns = [work, live({ id: 12, session_id: chat, source: "telegram", status: "queued", member_id: 3, conversation_id: 31, question: "Later Telegram message" })];
 api.agentRetract.mockImplementation(async () => { turns = turns.filter(turn => turn.id !== 12); });
 mount(); await flush(); await choose(3, 31);
 const ids = () => [...document.querySelectorAll<HTMLElement>(".thread > li[data-id]")].map(row => row.dataset.id);
 $('.tn[data-id="12"] .queued-actions [data-act="cancel-message"]').click(); await flush();
 expect(api.agentRetract).toHaveBeenCalledWith(chat, 3, 12);
 expect(document.querySelector(".toast")).toBeNull();
 expect(ids()).toEqual(["11"]);
 expect($<HTMLTextAreaElement>(".cmp-input").value).toBe("Later Telegram message");
 turns = [work, live({ id: 13, session_id: chat, source: "telegram", status: "queued", member_id: 3, conversation_id: 31, question: "Another Telegram message" })];
 await refresh({ type: "AgentTurn", turn_id: 13, member_id: 3 });
 expect(ids()).toEqual(["11", "13"]);
});

test("a file message keeps the same bubble below replies received while waiting", async () => {
 const work = live();
 const waiting = live({ id: 12, session_id: "queued-file", status: "queued", question: "Check these notes",
  attachments: [{ id: "stored-example", name: "notes.txt", mime: "text/plain", size: 7 }] });
 const reply = { seq: 1, kind: "reply" as const, text: "The report is ready.", at_ms: Date.now(), after_turn_id: 12 };
 const bubble = () => $('.thread [data-key="turn:12"] .bubble');
 const words = () => [...document.querySelectorAll(".thread .message-text")].map(line => line.textContent);
 const expectLiveLast = () => {
  expect(document.querySelectorAll(".thread .live-presence")).toHaveLength(1);
  expect($(".thread > li:last-child").querySelector(".live-presence")).not.toBeNull();
 };
 turns = [work, waiting];
 mount(); await flush();
 const original = bubble();
 expect(original).not.toBeNull();
 expect(original.closest(".owner-content")?.textContent).toContain("notes.txt");
 turns = [{ ...work, messages: [reply] }, waiting];
 await refresh({ type: "AgentTurn", turn_id: 11, member_id: 0 });
 const order = [work.question, reply.text, waiting.question];
 expect(words()).toEqual(order);
 expect(bubble()).toBe(original);
 expect([...original.nextElementSibling!.querySelectorAll<HTMLElement>("[data-act]")].map(button => button.dataset.act)).toEqual(["cancel-message", "send-now"]);
 expect(presences()).toHaveLength(1);
 expect($(".thread > li:last-child").previousElementSibling?.contains(presences()[0]!)).toBe(true);
 const done = { ...work, status: "done", text: reply.text, messages: [reply] };
 turns = [done, { ...waiting, status: "running", read_id: 13 }];
 await refresh({ type: "AgentTurn", turn_id: 12, member_id: 0 });
 expect(bubble()).toBe(original);
 expect(words()).toEqual(order);
 expect(document.querySelector(".thread .queued-actions")).toBeNull();
 expectLiveLast();
 turns = [done, { ...waiting, status: "done", read_id: 13, text: "The notes match." }];
 await refresh({ type: "AgentTurn", turn_id: 12, member_id: 0 });
 await vi.advanceTimersByTimeAsync(5000); await flush();
 expect(bubble()).toBe(original);
 expect(words()).toEqual([...order, "The notes match."]);
 expect(document.querySelector(".thread .live-presence")).toBeNull();
});

test("send now puts the second bubble first below the live line and it reads the other", async () => {
 const said = (seq: number, text: string, after_turn_id: number): TurnMessage => ({ seq, kind: "reply", text, at_ms: Date.now(), after_turn_id });
 const work = live({ messages: [said(1, "Starting.", 11), said(2, "First reply.", 13), said(3, "Second reply.", 13)] });
 const first = live({ id: 12, session_id: "first", status: "queued", queue_seq: 2, question: "Check the totals" });
 const second = live({ id: 13, session_id: "second", status: "queued", queue_seq: 3, question: "Include shipping" });
 turns = [work, first, second];
 api.agentSendNow.mockImplementation(async () => {
  turns = [work, first, { ...second, queue_seq: 1 }];
  return { sent: true, stopped: true };
 });
 mount(); await flush();
 const words = () => [...document.querySelectorAll(".thread .message-text")].map(line => line.textContent);
 const earlier = [work.question, "Starting.", "First reply.", "Second reply."];
 expect(words()).toEqual([...earlier, first.question, second.question]);
 const bubbles = () => [12, 13].map(id => $(`.thread [data-id="${id}"] .bubble`));
 const original = bubbles();
 $('.tn[data-id="13"] [data-act="send-now"]').click();
 await flush();
 await refresh({ type: "AgentTurn", turn_id: 13, member_id: 0 });
 const order = [...earlier, second.question, first.question];
 expect(words()).toEqual(order);
 expect(presences()).toHaveLength(1);
 expect($(".thread > li:nth-last-child(3)").contains(presences()[0]!)).toBe(true);
 bubbles().forEach((bubble, index) => expect(bubble).toBe(original[index]));
 turns = [{ ...work, status: "superseded" }, { ...second, status: "done", queue_seq: undefined, read_id: 14, messages: [said(1, "Totals checked.", 15)] },
  { ...first, status: "done", queue_seq: undefined, read_id: 15, route: "owner_input" }];
 await refresh({ type: "AgentTurn", turn_id: 12, member_id: 0 });
 await vi.advanceTimersByTimeAsync(5000); await flush();
 expect(words()).toEqual([...order, "Totals checked."]);
 expect(presences()).toHaveLength(0);
 bubbles().forEach((bubble, index) => expect(bubble).toBe(original[index]));
});

test("send now keeps the same bubble below earlier replies without a cancellation reply", async () => {
 const start = Date.now() - 150_000;
 const old = live({ id: 2072, created_at_ms: start, messages: [
   { seq: 1, kind: "reply", text: "I opened the site.", at_ms: start + 1000 },
   { seq: 2, kind: "reply", text: "I will test the whole page.", at_ms: start + 133_000, after_turn_id: 2073 },
 ] });
 const next = live({ id: 2073, session_id: "queued-mobile", created_at_ms: start + 76_000, status: "queued", question: "Also test mobile" });
 turns = [old, next];
 api.agentSendNow.mockImplementation(async () => {
   turns = [{ ...old, status: "superseded" }, { ...next, read_id: 2074, status: "done", text: "The mobile checks passed." }];
   return { sent: true, stopped: true };
 });
 mount(); await flush();
 const pieces = () => [...document.querySelectorAll(".thread .message-text")].map(line => line.textContent?.trim());
 const bubble = $('.tn[data-key="turn:2073"] .bubble');
 expect(bubble).not.toBeNull();
 expect(pieces()).toEqual(["Please prepare the report", "I opened the site.", "I will test the whole page.", "Also test mobile"]);
 $('.tn[data-id="2073"] [data-act="send-now"]').click();
 await flush();
 await refresh({ type: "AgentTurn", turn_id: 2072, member_id: 0 });
 expect(api.agentSendNow).toHaveBeenCalledExactlyOnceWith("queued-mobile", 0, 2073);
 expect($('.tn[data-key="turn:2073"] .bubble')).toBe(bubble);
 expect(pieces()).toEqual(["Please prepare the report", "I opened the site.", "I will test the whole page.", "Also test mobile", "The mobile checks passed."]);
 expect($(".thread").textContent).not.toContain("已取消");
 expect(document.querySelector('.tn[data-id="2072"][data-status="cancelled"], .tn[data-id="2072"].is-latest-failure')).toBeNull();
});

test("a steered bubble waits below the live line then divides the work at the read point", async () => {
 const start = Date.now();
 const said = (seq: number, kind: TurnMessage["kind"], text: string, after: number): TurnMessage => ({
  seq, kind, text, at_ms: start + after, after_turn_id: seq > 2 ? 13 : 12,
 });
 const before = [said(1, "progress", "Laying out the poster", 1000), said(2, "reply", "A first layout is ready.", 2000)];
 const file = said(3, "media", JSON.stringify({ attachment: { id: `${"a".repeat(32)}.txt`, name: "poster-notes.txt", mime: "text/plain", size: 7 } }), 6000);
 const addition = live({ id: 12, session_id: "steered-12", route: "owner_input", status: "done", question: "Generate a picture instead", text: "", created_at_ms: start + 3000 });
 const read = { ...addition, read_id: 13 };
 const thread = () => $(".thread").textContent ?? "";
 const inOrder = (...words: string[]) => {
  const at = words.map(word => thread().indexOf(word));
  expect(at.every(index => index >= 0), `${words.join(" < ")} in ${thread()}`).toBe(true);
  expect(at, words.join(" < ")).toEqual([...at].sort((a, b) => a - b));
 };
 const work = live({ question: "Make a poster for the open day", messages: before });
 turns = [work, { ...addition, steering: true, queue_seq: 2 }];
 mount(); await flush();
 const bubble = () => $('.thread [data-id="12"] .bubble');
 const original = bubble();
 expect(original.nextElementSibling?.querySelector(".queued-send-now")).toBeTruthy();
 expect($(".thread > li:last-child").previousElementSibling?.querySelector(".live-presence")).toBeTruthy();
 inOrder("Make a poster for the open day", "A first layout is ready.", "Generate a picture instead");
 turns = [work, read];
 await refresh({ type: "AgentTurn", turn_id: 12, member_id: 0 });
 expect(bubble()).toBe(original);
 expect(document.querySelector(".queued-actions")).toBeNull();
 inOrder("Make a poster for the open day", "A first layout is ready.", "Generate a picture instead");
 turns = [{ ...work, messages: [...before, file] }, read];
 await refresh({ type: "AgentTurn", turn_id: 11, member_id: 0 });
 inOrder("Make a poster for the open day", "A first layout is ready.", "Generate a picture instead");
 expect(thread()).not.toContain("poster-notes.txt");
 expect(document.querySelectorAll(".thread .live-presence")).toHaveLength(1);
 const reply = "Made as a generated picture, as you asked.";
 turns = [{ ...work, status: "done", text: reply, messages: [...before, file, said(4, "reply", reply, 9000)] }, read];
 await refresh({ type: "AgentTurn", turn_id: 11, member_id: 0 });
 await vi.advanceTimersByTimeAsync(5000); await flush();
 inOrder("Make a poster for the open day", "A first layout is ready.", "Generate a picture instead", reply, "poster-notes.txt");
 const last = [...document.querySelectorAll(".thread > li")].pop()!;
 expect(last.querySelector(".owner-message")).toBeNull();
 expect(last.textContent).toContain(reply);
 expect($('.tn[data-id="12"] .owner-message').textContent).toContain("Generate a picture instead");
 expect(document.querySelectorAll('.thread .owner-message')).toHaveLength(2);
 expect(thread().split(reply)).toHaveLength(2);
 expect(bubble()).toBe(original);
});

test("the count opens a live subagent conversation and only its own worker changes refresh its work", async () => {
  const task = { task_id: 47, source_turn_id: 11, member_id: 0, model: "sample", model_name: "Sample", state: "running" as const,
    reason: null, waiting_owner: 0, created_at_ms: Date.now() };
  const page = { ...task, goal: "Check the schedule", context: "Read all dates", steps: [], report: "", files: [] };
  turns = [live({ delegates: [task] })];
  api.subagentConversation.mockResolvedValue(page);
  mount(); await flush();
  expect(api.subagentConversation).not.toHaveBeenCalled();
  $(".thread [data-subagent-turn]").click();
  await flush();
  expect(api.subagentConversation).toHaveBeenCalledExactlyOnceWith(1, 11, 47);
  const view = $(".peer-chat");
  expect(view.textContent).toContain(page.goal);
  const change = { type: "WorkerChanged" as const, task_id: 47, state: "running", running: true };
  await refresh({ ...change, task_id: 48 });
  expect(api.subagentConversation).toHaveBeenCalledOnce();
  api.subagentConversation.mockResolvedValue({ ...page, steps: [{ kind: "progress", text: "Checking Friday." }] });
  await refresh(change);
  expect($(".peer-chat")).toBe(view);
  expect(view.textContent).toContain("Checking Friday.");
  expect(api.subagentConversation).toHaveBeenCalledTimes(2);
  turns = [live({ delegates: [{ ...task, state: "done" }] })];
  api.subagentConversation.mockResolvedValue({ ...page, state: "done", report: "The plan is ready." });
  await refresh({ ...change, state: "done", running: false });
  expect($(".peer-chat [data-reply]").textContent).toContain("The plan is ready.");
  expect(view.querySelector(".live-presence")).toBeNull();
  $(".peer-close").click();
  expect(view.isConnected).toBe(false);
  await refresh(change);
  expect(api.subagentConversation).toHaveBeenCalledTimes(3);
});

test("a colleague's exchange that came while the member worked stands above its live line, and above its reply once done", async () => {
 const start = Date.now();
 const said = (seq: number, kind: TurnMessage["kind"], text: string, after: number): TurnMessage => ({
  seq, kind, text, at_ms: start + after, after_turn_id: seq > 1 ? 12 : 11,
 });
 const before = [said(1, "reply", "Checking the site first.", 1000)];
 const asked = live({ id: 12, session_id: "exchange-12", route: "exchange", scope: "exchange", source: "member", peer_id: 3, status: "done",
  question: "Any findings yet?", text: "Two so far.", created_at_ms: start + 3000 });
 const isAbove = (upper: Element, lower: Element) => !!(upper.compareDocumentPosition(lower) & Node.DOCUMENT_POSITION_FOLLOWING);
 turns = [live({ question: "Test the website", messages: [...before, said(2, "progress", "Running cd on the computer", 4000)] }), asked];
 mount(); await flush();
 const presence = $(".thread .live-presence"), line = $('.thread [data-exchange="12"]');
 expect(document.querySelectorAll(".thread .live-presence")).toHaveLength(1);
 expect(presence.textContent).toContain("Running cd on the computer");
 expect(isAbove(line, presence), "the exchange line stands above the work's live line").toBe(true);
 expect(isAbove($('.tn[data-id="11"]:not([data-after])'), line), "what the work said before stays above it").toBe(true);
 expect($('.tn[data-id="11"]:not([data-after])').textContent).toContain("Checking the site first.");
 const reply = "The site passes every check.";
 turns = [live({ question: "Test the website", status: "done", text: reply, messages: [...before, said(3, "reply", reply, 9000)] }), asked];
 await refresh({ type: "AgentTurn", turn_id: 11, member_id: 0 });
 await vi.advanceTimersByTimeAsync(5000); await flush();
 const last = [...document.querySelectorAll(".thread > li")].pop()!;
 expect(last.matches('.tn[data-id="11"][data-after="12"]') && last.textContent?.includes(reply)).toBe(true);
 expect(isAbove($('.thread [data-exchange="12"]'), last)).toBe(true);
});

test("messages before the first announcement share one presence below the newest bubble", async () => {
 api.agentAskText.mockReturnValue(new Promise(() => {}));
 mount(); await flush();
 const field = $<HTMLTextAreaElement>(".cmp-input");
 for (const text of ["First pending request", "Second pending request"]) {
  field.value=text; field.dispatchEvent(new Event("input"));
  $(".composer").dispatchEvent(new Event("submit", {bubbles:true,cancelable:true}));
 }
 expect(document.querySelectorAll(".thread .live-presence")).toHaveLength(1);
 expect($(".thread > li:last-child").contains($(".thread .live-presence"))).toBe(true);
});

test.each(["running", "queued", "waiting", "turn"])("a restored %s reply keeps Stop after roster updates", async kind => {
  turns = [live(kind === "turn" ? {} : { status: "done", task: { id: 7, state: kind } as AgentTurn["task"] })];
  mount(); await flush();
  await refresh(); expectStop();
  if (kind !== "turn") {
    api.workerCancel.mockResolvedValue({ cancelled: true }); press(); await flush();
    expect(api.workerCancel).toHaveBeenCalledExactlyOnceWith(7);
  } else {
    press(); await flush(); expect(api.agentStop).toHaveBeenCalledExactlyOnceWith("reply-11", 0, 11);
  }
  expect(api.composerVoice).not.toHaveBeenCalled();
});

test("a typed request remains stoppable before the CLI's first turn and through member refresh", async () => {
  api.agentAskText.mockReturnValue(new Promise(() => {})); mount(); await flush();
  $<HTMLTextAreaElement>(".cmp-input").value = "Please prepare the report";
  $(".composer").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await refresh(); expectStop("ack"); press(); await flush();
  expect(api.agentStop).toHaveBeenCalledExactlyOnceWith(api.agentAskText.mock.lastCall![3].requestId, 0);
  expect(api.composerVoice).not.toHaveBeenCalled();
});

test("a pending request keeps one live avatar through the running announcement without clock writes", async () => {
  api.agentAskText.mockReturnValue(new Promise(() => {})); mount(); await flush();
  $<HTMLTextAreaElement>(".cmp-input").value = "Please prepare the report";
  $(".composer").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  const pending = $(".is-pending .live-presence");
  expect(pending).not.toBeNull();
  expect(pending.querySelector("button, [data-act], .work-time, .think")).toBeNull();
  await vi.advanceTimersByTimeAsync(3000);
  expect($(".is-pending .live-presence")).toBe(pending);
  turns = [live({ session_id: api.agentAskText.mock.lastCall![3].requestId })];
  await refresh({ type: "AgentTurn", turn_id: 11, member_id: 0 });
  expect(document.querySelector(".is-pending")).toBeNull();
  const running = $('[data-id="11"] .live-presence');
  await vi.advanceTimersByTimeAsync(1000);
  await refresh({ type: "AgentTurn", turn_id: 11, member_id: 0 });
  expect($('[data-id="11"] .live-presence')).toBe(running);
  expect(document.querySelector(".work-time")).toBeNull();
});

test("a spoken pending request becomes one live avatar when its running turn arrives", async () => {
  mount(); await flush(); await choose(0, 1);
  emit({ type: "Dictation", phase: "processing", agent: true, member_id: 0 });
  await vi.advanceTimersByTimeAsync(3000);
  expect($(".is-pending .live-presence")).not.toBeNull();
  turns = [live({ conversation_id: 1, source: "voice" })];
  await refresh({ type: "AgentTurn", turn_id: 11, member_id: 0 });
  expect($('[data-id="11"] .live-presence')).not.toBeNull();
  expect(document.querySelector(".work-time")).toBeNull();
});

test("a finished reply shows every message without a waiting style", async () => {
  turns = [live()]; mount(); await flush();
  turns = [live({ status: "done", messages: [
    { seq: 1, kind: "reply", text: "First answer", at_ms: Date.now() },
    { seq: 2, kind: "reply", text: "The next answer is here", at_ms: Date.now() },
  ] })];
  await refresh({ type: "AgentTurn", turn_id: 11, member_id: 0 });
  expect(document.body.textContent).toContain("The next answer");
  expect(document.querySelector(".ans.thinking, .work-section.is-live")).toBeNull();
  expect($(".work-toggle")).toBeNull();
});

test.each([[0, 1], [3, 31]])("voice processing for member %s is stoppable before any turn is announced", async (member, conversation) => {
  mount(); await flush(); await choose(member, conversation);
  emit({ type: "Dictation", phase: "listening", agent: true, member_id: member });
  emit({ type: "Dictation", phase: "processing", agent: true, member_id: member });
  expectStop("ack"); press(); await flush();
  expect(api.cancelSession).toHaveBeenCalledExactlyOnceWith();
  expect(api.agentStop).not.toHaveBeenCalled(); expect(api.composerVoice).not.toHaveBeenCalled();
});

test("a private recording keeps its button through recognition and hands Stop to the work once sent", async () => {
  mount("toggle"); await flush(); await choose(0, 1);
  const button = $<HTMLButtonElement>(".cmp-voice");
  expect($(".composer").dataset.taskState).toBe("idle");
  expect(isMic(button)).toBe(true);
  pressVoice(); await flush();
  voice.send({ phase: "listening" });
  expect($(".composer").dataset.taskState).toBe("recording");
  expect($(".cmp-voice")).toBe(button);
  expect(button.tagName).toBe("BUTTON"); expect(button.type).toBe("button"); expect(button.disabled).toBe(false);
  expect(button.getAttribute("aria-label")).toBe("送出");
  expect(button.dataset.tooltip).toBe("送出"); expect(button.hasAttribute("title")).toBe(false);
  expect(button.querySelector(".cmp-plane")).not.toBeNull(); expect(isMic(button)).toBe(false);
  expect(button.querySelector('[d*="M6 6"], .i')).toBeNull();
  voice.edge.mockClear(); pressVoice(); await flush();
  expect(voice.edge.mock.calls.map(call => call[0])).toEqual(["down", "up"]);
  expect(api.cancelSession).not.toHaveBeenCalled();
  voice.send({ phase: "processing" });
  expect($(".cmp-voice")).toBe(button);
  expect(button.disabled).toBe(true);
  expect($<HTMLButtonElement>(".cmp-keep").disabled).toBe(true);
  voice.send({ phase: "pasted" });
  expectStop("ack");
  expect(button.querySelector(".cmp-plane")).toBeNull();
  press(); await flush();
  expect(api.cancelSession).toHaveBeenCalledExactlyOnceWith();
});

test("a request at the shortcut is Raphael's alone and returns with Stop after navigation to a slime and back", async () => {
  mount(); await flush(); await choose(0, 1);
  emit({ type: "Dictation", phase: "processing", agent: true, member_id: 0 });
  expectStop("ack");
  await choose(3, 31); expect($(".composer").dataset.taskState).toBe("idle");
  expect(document.querySelector('[data-key="hearing"]')).toBeNull();
  await choose(0, 1); expectStop("ack");
  turns = [live({ conversation_id: 1, source: "voice", status: "done", text: "Report ready" })];
  await refresh({ type: "AgentTurn", turn_id: 11, member_id: 0 });
  expect($(".composer").dataset.taskState).toBe("idle");
});

test("running Raphael and member turns survive navigation and page reopening without new send events", async () => {
  turns = [live({ conversation_id: 1 }), live({ id: 12, session_id: "member-reply", member_id: 3, conversation_id: 31 })];
  mount(); await flush(); await choose(3, 31); await refresh(); expectStop();
  await choose(0, 1); await refresh(); expectStop();
  agent.hide(); agent.show(); await flush(); await refresh(); expectStop();
  press(); await flush(); expect(api.agentStop).toHaveBeenCalledExactlyOnceWith("reply-11", 0, 11);
  expect(turns.find(turn => turn.id === 12)!.status).toBe("running");
});

const words = (line: Element) => {
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT), found: string[] = [];
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) found.push(walker.currentNode.textContent.replace(/\s+/g, " ").trim());
  return found.join(" | ");
};
const threadItems = () => [...document.querySelectorAll<HTMLElement>(".thread > li")].map(line =>
  `${line.dataset.id ?? ""}/${line.dataset.after ?? ""}: ${words(line)}`);
const replyTexts = () => [...document.querySelectorAll(".thread .message-text")].filter(text => !text.closest(".owner-message"))
  .map(text => (text.textContent ?? "").trim());
const deltaReads = () => api.agentHistoryList.mockImplementation(async (q: { member_id?: number; conversation_id?: number; after_id?: number; turn_ids?: number[] }) => {
  const mine = turns.filter(turn => turn.member_id === (q.member_id ?? 0) && turn.conversation_id === q.conversation_id);
  if (q.after_id === undefined) return { turns: mine };
  return { turns: mine.filter(turn => q.turn_ids?.includes(turn.id) || turn.id > q.after_id!), delta: true, removed_ids: [], has_more: false,
    next_after_id: Math.max(q.after_id, ...mine.map(turn => turn.id)) };
});
const reopen = async (at: number, stored: AgentTurn[]) => {
  agent.hide(); agent.el.remove();
  vi.setSystemTime(at); turns = stored;
  mount(); await flush(); await vi.advanceTimersByTimeAsync(400); await flush();
};

test("a background task reports on both sides of a read message live and after reopening history", async () => {
  deltaReads();
  const before = { seq: 1, kind: "reply" as const, text: "First report", at_ms: Date.now(), after_turn_id: 12 };
  const after = { ...before, seq: 2, text: "Final report", at_ms: Date.now() - 5000, after_turn_id: 14 };
  const work = live({ status: "done", task: task(7), messages: [before] });
  const extra = live({ id: 12, session_id: "extra", question: "Include the appendix", route: "owner_input", status: "done" });
  const between = live({ id: 13, session_id: "other", question: "Another request", status: "done", text: "Already answered" });
  const shown = () => [...document.querySelectorAll(".thread .message-text")].map(node => node.textContent);
  turns = [work, { ...extra, steering: true, queue_seq: 2 }, between];
  mount(); await flush();
  const order = [work.question, before.text, between.question, between.text, extra.question];
  expect(shown()).toEqual(order);
  const bubble = $('.thread [data-id="12"] .bubble');
  turns = [work, { ...extra, read_id: 14 }, between];
  await refresh({ type: "AgentTurn", turn_id: 12, member_id: 0 });
  expect(shown()).toEqual(order);
  turns = [{ ...work, task: task(7, { state: "done", finished_at_ms: Date.now() }), messages: [before, after] }, turns[1]!, between];
  await refresh({ type: "AgentTurn", turn_id: 11, member_id: 0 });
  expect(shown()).toEqual([...order, after.text]);
  expect($('.thread [data-id="12"] .bubble')).toBe(bubble);
  await reopen(Date.now(), turns);
  expect(shown()).toEqual([...order, after.text]);
  expect($('.thread [data-id="11"][data-after="12"] .message-text').textContent).toBe(after.text);
});

test("reload reconstructs committed visible messages", async () => {
  deltaReads();
  const start = Date.now(), lines: TurnMessage[] = [], steps: AgentStep[] = [];
  const earlier = live({ id: 10, session_id: "reply-10", created_at_ms: start - 60_000, status: "done", question: "Earlier question", text: "Earlier answer",
    messages: [{ seq: 1, kind: "reply", text: "《答。Earlier answer》", at_ms: start - 59_000 }] });
  const say = (kind: TurnMessage["kind"], text: string) => lines.push({ seq: lines.length + 1, kind, text, at_ms: Date.now() });
  const did = (tool: string, server: string) => steps.push({ kind: "tool", tool, server, outcome: "ok", ms: 600, reason: null, at_ms: Date.now() });
  const round: (() => Partial<AgentTurn>)[] = [
    () => ({}),
    () => { say("progress", "《告。正在搜尋網路。》"); return {}; },
    () => { did("web_search", "Raphael"); say("reply", "《答。找到三筆結果。》"); say("reply", "《答。先整理重點，再寄給你。》"); return {}; },
    () => { say("progress", "《告。正在寄信。》"); did("send_email", "Gmail"); return {}; },
    () => { say("reply", "《答。信已寄出。》"); return { status: "done", text: "信已寄出。" }; },
  ];
  const cursor = "raphael.chat.seen.member:0:1";
  const seen: { at: number; stored: AgentTurn[]; items: string[]; place: string }[] = [];
  for (const [index, next] of round.entries()) {
    const over = next();
    turns = [earlier, live({ created_at_ms: start, question: "Search and mail the summary", messages: [...lines], steps: [...steps], ...over })];
    if (index === 0) { mount(); await flush(); } else await refresh({ type: "AgentTurn", turn_id: 11, member_id: 0 });
    await vi.advanceTimersByTimeAsync(5000); await flush();
    seen.push({ at: Date.now(), stored: turns, items: threadItems(), place: localStorage.getItem(cursor)! });
  }
  expect(api.agentHistoryList.mock.calls.some(([query]) => (query as { turn_ids?: number[] }).turn_ids?.includes(11))).toBe(true);
  expect(seen[seen.length - 1]!.items.join(" ")).toMatch(/Earlier answer.*Search and mail the summary.*找到三筆結果。 \| 先整理重點，再寄給你。 \| 信已寄出。/);
  for (const { at, stored, items, place } of seen) {
    expect(place).toBeTruthy();
    localStorage.setItem(cursor, place);
    await reopen(at, stored);
    expect(document.querySelector(".thread-new")).toBeNull();
    expect(threadItems(), `reopened at ${at - start} ms`).toEqual(items);
  }
});

test("published text equals reloaded final", async () => {
  const sentences = ["好的，我來查一下。🔍", "整理第一份報告。", "完成！✅", "整理第二份報告。", "完成！✅", "（備註：金額以「千元」計。）👨‍👩‍👧"];
  const lines: TurnMessage[] = [];
  deltaReads();
  turns = [live()];
  mount(); await flush();
  for (const sentence of sentences) {
    lines.push({ seq: lines.length + 1, kind: "reply", text: `《答。${sentence}》`, at_ms: Date.now() });
    turns = [live({ messages: [...lines] })];
    await refresh({ type: "AgentTurn", turn_id: 11, member_id: 0 });
  }
  await vi.advanceTimersByTimeAsync(5000); await flush();
  const published = replyTexts();
  expect(published).toEqual(sentences);
  const final = { ...turns[0]!, status: "done", text: sentences.join("\n\n") };
  turns = [final];
  await refresh({ type: "AgentTurn", turn_id: 11, member_id: 0 });
  await vi.advanceTimersByTimeAsync(5000); await flush();
  expect(replyTexts()).toEqual(published);
  await reopen(Date.now(), [final]);
  expect(replyTexts()).toEqual(published);
});

test("repeated Stop presses send one cancellation and cannot turn into a voice press", async () => {
  turns = [live()]; mount(); await flush();
  let finish!: () => void;
  api.agentStop.mockReturnValue(new Promise<void>(resolve => { finish = resolve; }));
  press(); await refresh(); press(); await flush();
  expect(api.agentStop).toHaveBeenCalledTimes(1);
  expect($<HTMLButtonElement>(".cmp-stop").disabled).toBe(true);
  expect($<HTMLButtonElement>(".cmp-voice").disabled).toBe(false);
  expect(api.composerVoice).not.toHaveBeenCalled(); finish(); await flush();
});

test("opening Raphael after Alt+Space processing does not mistake an older voice turn for its answer", async () => {
  turns = [live({ id: 90, conversation_id: 1, source: "voice", status: "done", created_at_ms: Date.now() - 60_000, text: "Earlier answer" })];
  mount(); await flush();
  emit({ type: "Dictation", phase: "listening", agent: true, member_id: 0 });
  emit({ type: "Dictation", phase: "processing", agent: true, member_id: 0 });
  await choose(0, 1); expectStop("ack");
});

test("typed acknowledgement becomes a running turn, then idle before the native call finishes", async () => {
  let finish!: () => void;
  api.agentAskText.mockReturnValue(new Promise<void>(resolve => { finish = resolve; }));
  mount(); await flush();
  $<HTMLTextAreaElement>(".cmp-input").value = "Please prepare the report";
  $(".composer").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  expectStop("ack");
  turns = [live({ session_id: api.agentAskText.mock.lastCall![3].requestId })];
  await refresh({ type: "AgentTurn", turn_id: 11, member_id: 0 }); expectStop();
  turns = [{ ...turns[0], status: "done", text: "Report ready" }];
  await refresh({ type: "AgentTurn", turn_id: 11, member_id: 0 });
  expect($(".composer").dataset.taskState).toBe("idle"); finish(); await flush();
  expect($(".composer").dataset.taskState).toBe("idle");
});

test.each(["failed", "cancelled", "pasted"] as const)("voice %s releases its pre-turn Stop", async phase => {
  mount(); await flush(); await choose(0, 1);
  emit({ type: "Dictation", phase: "processing", agent: true, member_id: 0 }); expectStop("ack");
  emit({ type: "Dictation", phase, agent: true, member_id: 0 });
  expect($(".composer").dataset.taskState).toBe("idle");
  expect(isMic($(".cmp-voice"))).toBe(true);
});

test("Stop follows the running worker in its conversation before a newer submission", async () => {
  turns = [live({ status: "done", task: { id: 7, state: "running", started_at_ms: 1, finished_at_ms: null } })];
  api.agentAskText.mockReturnValue(new Promise(() => {})); mount(); await flush();
  $<HTMLTextAreaElement>(".cmp-input").value = "A newer reply";
  $(".composer").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await choose(3, 31); expect($(".composer").dataset.taskState).toBe("idle");
  await choose(0, 1); expectStop("running"); press(); await flush();
  expect(api.agentStop).toHaveBeenCalledExactlyOnceWith("reply-11", 0, 11);
  expect(api.workerCancel).toHaveBeenCalledExactlyOnceWith(7);
});

test("Stop still ends the worker when stopping its conversation's request fails", async () => {
  turns = [live({ status: "done", task: { id: 7, state: "running", started_at_ms: 1, finished_at_ms: null } })];
  api.agentStop.mockRejectedValue(new Error("Synthetic core failure"));
  api.workerCancel.mockResolvedValue({ cancelled: true });
  mount(); await flush(); expectStop("running");
  press(); await flush();
  expect(api.agentStop).toHaveBeenCalledExactlyOnceWith("reply-11", 0, 11);
  expect(api.workerCancel).toHaveBeenCalledExactlyOnceWith(7);
});


test("Stop gives back the words it took even when ending the worker fails, and says so", async () => {
  turns = [live({ status: "done", task: { id: 7, state: "running", started_at_ms: 1, finished_at_ms: null } }), live({ id: 12, session_id: "queued-b", status: "queued", question: "Second" })];
  api.agentStop.mockResolvedValue({ stopped: true, returned: [{ session_id: "queued-b", text: "Second", attachments: [] }] });
  api.workerCancel.mockRejectedValue(new Error("Synthetic core failure"));
  mount(); await flush(); press(); await flush();
  expect($<HTMLTextAreaElement>(".cmp-input").value).toBe("Second");
  expect(document.querySelector(".toast")?.textContent).toBeTruthy();
});

test("unchanged history refresh touches no live line, face, composer or scroll", async () => {
  turns = [live({ task: { id: 71, state: "running", started_at_ms: Date.now() - 5000 } as AgentTurn["task"] })];
  mount(); await flush();
  const line = $(".tn"), face = $(".mb-chief .av"), input = $<HTMLTextAreaElement>(".cmp-input");
  input.value = "Draft stays"; input.focus(); input.setSelectionRange(3, 3);
  const dock = $(".ra-dock"), dockChanges = vi.fn();
  const observer = new MutationObserver(dockChanges); observer.observe(dock, { childList: true, subtree: true });
  api.membersViewing.mockClear(); api.routinesList.mockClear();
  await refresh({ type: "WorkerChanged", task_id: 71, state: "running", running: true });
  expect($(".tn")).toBe(line); expect($(".mb-chief .av")).toBe(face);
  expect(input.value).toBe("Draft stays"); expect(input.selectionStart).toBe(3); expect(document.activeElement).toBe(input);
  expect(api.membersViewing).not.toHaveBeenCalled(); expect(api.routinesList).not.toHaveBeenCalled();
  expect(dockChanges).not.toHaveBeenCalled(); observer.disconnect();
});

test("an unchanged history refresh updates the day heading across local midnight", async () => {
  vi.setSystemTime(new Date(2026, 9, 20, 23, 59));
  turns = [live({ status: "done", text: "A settled reply" })];
  mount(); await flush();
  const line = $('.tn[data-id="11"]');
  expect($('.thread .day').textContent).toMatch(/^今天 [上下]午\d+:\d\d$/);
  vi.setSystemTime(new Date(2026, 9, 21, 0, 1));
  emit({ type: "WorkerChanged", task_id: 999, state: "running", running: true });
  await vi.advanceTimersByTimeAsync(1100); await flush();
  expect($('.thread .day').textContent).toMatch(/^昨天 [上下]午\d+:\d\d$/);
  expect($('.tn[data-id="11"]')).toBe(line);
});

test("unrelated worker refresh is bounded but a loaded handoff stays prompt", async () => {
  turns = [live({ handoffs: [{ task_id: 72, member_id: 3, member_name: "Colleague", state: "running", mode: "work", evidence: [], source_turn_id: 11, work_turn_id: 12, from_member_id: 0, stage_id: "work", reason: null, created_at_ms: 0, ready_at_ms: 0, dispatch_policy: "immediate", result: "" }] as AgentTurn["handoffs"] })]; mount(); await flush();
  api.agentHistoryList.mockClear(); api.membersList.mockClear();
  for (let i = 0; i < 20; i++) { emit({ type: "WorkerChanged", task_id: 999, state: "running", running: true }); await vi.advanceTimersByTimeAsync(200); }
  expect(api.agentHistoryList.mock.calls.length).toBeLessThanOrEqual(4);
  expect(api.membersList.mock.calls.length).toBeLessThanOrEqual(4);
  api.agentHistoryList.mockClear();
  emit({ type: "WorkerChanged", task_id: 72, state: "running", running: true }); await vi.advanceTimersByTimeAsync(160);
  expect(api.agentHistoryList).toHaveBeenCalledTimes(1);
});

test("slow history reads still publish while worker events outrun them", async () => {
  turns = [live()]; mount(); await flush();
  api.agentHistoryList.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve({ turns: [live({ text: "Progress arrived" })] }), 450)));
  for (let i = 0; i < 12; i++) { emit({ type: "WorkerChanged", task_id: 71, state: "running", running: true }); await vi.advanceTimersByTimeAsync(200); }
  expect(document.body.textContent).toContain("Progress arrived");
});

test("a failed typed send restores the exact draft and clears the failure on successful retry", async () => {
 api.agentAskText.mockRejectedValueOnce(new Error("Synthetic unavailable")).mockResolvedValue(undefined);
 mount(); await flush();
 const input = $<HTMLTextAreaElement>(".cmp-input"); input.value = "Please review the note";
 input.dispatchEvent(new Event("input", {bubbles:true}));
 $(".composer").dispatchEvent(new Event("submit", {bubbles:true,cancelable:true})); await flush();
 expect(input.value).toBe("Please review the note"); expect(document.querySelector(".composer-failure [data-card-retry]")).not.toBeNull();
 const failed = $(".composer-failure");
 expect(failed.getAttribute("role")).toBe("alert"); expect(failed.querySelector(".card-title")!.textContent).toBe("你的訊息");
 expect(failed.querySelector(".card-status.is-failed")!.textContent).toBe("未能傳送"); expect(failed.querySelector(".card-failure-note")).toBeNull();
 input.dispatchEvent(new Event("input", {bubbles:true}));
 $(".cmp-send").click(); await flush();
 expect(api.agentAskText).toHaveBeenCalledTimes(2); expect(document.querySelector(".composer-failure")).toBeNull();
});

test("a message the core did not take comes back with its files and the reason, after what was typed meanwhile", async () => {
 let refuse!: (reason: string) => void;
 api.agentAskText.mockReturnValueOnce(new Promise((_, reject) => { refuse = reject; }));
 mount(); await flush();
 const picker = $<HTMLInputElement>(".cmp-picker");
 Object.defineProperty(picker, "files", { value: [new File(["note"], "note.txt", { type: "text/plain" })], configurable: true });
 picker.dispatchEvent(new Event("change")); await flush();
 const input = $<HTMLTextAreaElement>(".cmp-input"); input.value = "Please review the note";
 $<HTMLFormElement>(".composer").requestSubmit(); await flush();
 expect(api.agentAskText).toHaveBeenCalledTimes(1);
 input.value = "Typed meanwhile"; input.dispatchEvent(new Event("input", { bubbles: true }));
 refuse("[-32602] Invalid params: attachment is unavailable"); await flush();
 expect(input.value).toBe("Typed meanwhile\n\nPlease review the note");
 expect($(".cmp-file").textContent).toContain("note.txt");
 expect($(".composer-failure .card-failure-note").textContent).toBe("附加的檔案無法讀取");
 expect(document.querySelector(".owner-message")).toBeNull();
});

test("a message Stop gave back is not given back again when its send ends in an error", async () => {
 let refuse!: (reason: string) => void;
 api.agentAskText.mockReturnValueOnce(new Promise((_, reject) => { refuse = reject; }));
 mount(); await flush();
 const input = $<HTMLTextAreaElement>(".cmp-input"); input.value = "Please review the note";
 $<HTMLFormElement>(".composer").requestSubmit(); await flush();
 const { requestId } = api.agentAskText.mock.lastCall![3];
 api.agentStop.mockResolvedValue({ stopped: true, returned: [{ session_id: requestId, text: "Please review the note", attachments: [] }] });
 press(); await flush();
 refuse("[-32603] storage failed"); await flush();
 expect(input.value).toBe("Please review the note");
 expect(document.querySelector(".composer-failure")).toBeNull();
});

const refusedLater = () => {
 let refuse!: (reason: string) => void;
 api.agentAskText.mockReturnValueOnce(new Promise((_, reject) => { refuse = reject; }));
 return async () => { refuse("[-32602] Invalid params: attachment is unavailable"); await flush(); };
};
const sendWords = async (words: string) => {
 const input = $<HTMLTextAreaElement>(".cmp-input"); input.value = words; input.dispatchEvent(new Event("input", { bubbles: true }));
 $<HTMLFormElement>(".composer").requestSubmit(); await flush();
};

test("a message refused while another conversation is open waits in its own with the reason, also after a restart", async () => {
 mount(); await flush();
 const refuse = refusedLater(); await sendWords("Please review the note");
 await choose(3, 31); await refuse();
 expect($<HTMLTextAreaElement>(".cmp-input").value).toBe(""); expect(document.querySelector(".composer-failure")).toBeNull();
 await choose(0);
 expect($<HTMLTextAreaElement>(".cmp-input").value).toBe("Please review the note");
 expect($(".composer-failure .card-failure-note").textContent).toBe("附加的檔案無法讀取");
 await choose(3, 31); expect(document.querySelector(".composer-failure")).toBeNull();
 window.dispatchEvent(new Event("pagehide")); agent.el.remove(); mount(); await flush();
 await choose(3, 31); await choose(0);
 expect($<HTMLTextAreaElement>(".cmp-input").value).toBe("Please review the note");
});

test("Try again after coming back sends the refused words once and takes the failure away", async () => {
 mount(); await flush();
 const refuse = refusedLater(); await sendWords("Please review the note");
 await choose(3, 31); await refuse(); await choose(0);
 api.agentAskText.mockResolvedValue(undefined);
 $(".composer-failure [data-card-retry]").click(); await flush();
 expect(api.agentAskText.mock.calls.map(call => call[0])).toEqual(["Please review the note", "Please review the note"]);
 await choose(3, 31); await choose(0);
 expect(document.querySelector(".composer-failure")).toBeNull();
 expect($<HTMLTextAreaElement>(".cmp-input").value).toBe("");
});

test("words that come back beside another quotation keep their own passage above them", async () => {
 const quoting = (text: string) => ({ text, author: "You" });
 writeDraftWords("member:0:1", { text: "Explain this", quote: quoting("First passage\nsecond line") });
 mount(); await flush();
 const refuse = refusedLater(); $<HTMLFormElement>(".composer").requestSubmit(); await flush();
 await choose(3, 31); writeDraftWords("member:0:1", { text: "And this", quote: quoting("Other passage") });
 await choose(0);
 expect($(".cmp-quote .quote-text").textContent).toBe("Other passage");
 await refuse();
 expect($(".cmp-quote .quote-text").textContent).toBe("Other passage");
 expect($<HTMLTextAreaElement>(".cmp-input").value).toBe("And this\n\n> First passage\n> second line\n\nExplain this");
});

test("/compact typed over the words a page put in the composer is the command, not the page's answer", async () => {
 turns = [live({ status: "done", text: "Pick one", owner_questions: [{ id: "q1", turn_id: 11, kind: "show_page", state: "asked", question: "Pick one",
  options: [], card_id: "p1", created_at_ms: 1 }] as unknown as AgentTurn["owner_questions"] })];
 writeDraftWords("member:0:1", { text: "The second plan", pageId: "p1" });
 api.agentAskText.mockResolvedValue(undefined); api.ownerQuestionAnswer.mockResolvedValue({ status: "answered", accepted: true });
 mount(); await flush();
 expect(document.querySelector('[data-owner-page="p1"][data-card-state="asked"]')).not.toBeNull();
 await sendWords("/compact");
 expect(api.ownerQuestionAnswer).not.toHaveBeenCalled();
 expect(api.agentAskText.mock.calls.map(call => call[0])).toEqual(["/compact"]);
});

const presences = () => [...document.querySelectorAll<HTMLElement>(".thread .live-presence")];
const at = (id: number, more: Partial<AgentTurn> = {}) => live({ id, session_id: `slime-${id}`, created_at_ms: 1_000_000 + id * 1000, question: `Request ${id}`, ...more });
const task = (id: number, more: Partial<NonNullable<AgentTurn["task"]>> = {}) => ({ id, state: "running", started_at_ms: 1, finished_at_ms: null, ...more }) as AgentTurn["task"];
const reply = (text: string) => [{ seq: 1, kind: "reply" as const, text, at_ms: 1_000_000 }];

test("a reply that handed work to the background shows one slime, on the task line", async () => {
  turns = [at(21, { status: "done", text: "Queued in the background", messages: reply("Queued in the background"), task: task(7, { progress: "Starting the research" }) })];
  mount(); await flush();
  expect(presences()).toHaveLength(1);
  expect(presences()[0]!.closest("li")?.dataset.id).toBe("21");
  expect(presences()[0]!.querySelector(".live-action")?.textContent).toBe("Starting the research");
});

test("a turn that is running without a task shows one slime", async () => {
  turns = [at(22)];
  mount(); await flush();
  expect(presences()).toHaveLength(1);
  expect(presences()[0]!.closest("li")?.dataset.id).toBe("22");
});

test("two background tasks of one member show one slime, on the newest", async () => {
  turns = [at(23, { status: "done", text: "First", messages: reply("First"), task: task(8, { progress: "The older task" }) }),
    at(24, { status: "done", text: "Second", messages: reply("Second"), task: task(9, { progress: "The newer task" }) })];
  mount(); await flush();
  expect(presences()).toHaveLength(1);
  expect(presences()[0]!.closest("li")?.dataset.id).toBe("24");
  expect(presences()[0]!.querySelector(".live-action")?.textContent).toBe("The newer task");
  const stands = presences()[0]!;
  await refresh({ type: "AgentTurn", turn_id: 24, member_id: 0 });
  expect(presences()).toHaveLength(1);
  expect(presences()[0]).toBe(stands);
});

test("a task line with words wins over a face that only waits, as in the owner's picture", async () => {
  turns = [at(25, { status: "done", text: "Queued in the background", messages: reply("Queued in the background"), task: task(10, { state: "waiting", waiting_owner: 1 }) }),
    at(26, { status: "done", text: "", messages: [], task: task(11, { progress: "Checking the sandbox" }) })];
  mount(); await flush();
  expect(presences()).toHaveLength(1);
  expect(presences()[0]!.closest("li")?.dataset.id).toBe("26");
  expect(presences()[0]!.querySelector(".live-action")?.textContent).toBe("Checking the sandbox");
  turns = [turns[0]!, { ...turns[1]!, task: task(11, { state: "done", finished_at_ms: 2 }) }];
  await refresh({ type: "AgentTurn", turn_id: 26, member_id: 0 });
  expect(presences()).toHaveLength(1);
  expect(presences()[0]!.closest("li")?.dataset.id).toBe("25");
});

test("a message just sent takes the one slime from a task that waits", async () => {
  turns = [at(27, { status: "done", text: "Waiting", messages: reply("Waiting"), task: task(12, { state: "waiting", waiting_owner: 1 }) })];
  api.agentAskText.mockReturnValue(new Promise(() => {}));
  mount(); await flush();
  expect(presences()).toHaveLength(1);
  $<HTMLTextAreaElement>(".cmp-input").value = "One more thing";
  $(".composer").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await flush();
  expect(presences()).toHaveLength(1);
  expect($(".thread > li:last-child").contains(presences()[0]!)).toBe(true);
});

const plan = (over: Partial<ProactiveTask> = {}): ProactiveTask => ({ id: 5, title: "Sample plan", goal: "", state: "running", conversation_id: 1, proposal_id: null,
  plan_turn_id: null, run_turn_id: 31, created_at_ms: 1, started_at_ms: 1, finished_at_ms: null, done: 1, total: 2, members: [],
  steps: ["done", "running"].map((state, index) => ({ id: index + 1, position: index + 1, goal: `Step ${index + 1}`, note: "", kind: "work", state, result: "", member_id: 3, member_name: "Sample", attempts: 1 }) as ProactiveStep), ...over });
const asks: Partial<ProactiveTask> = { state: "needs", waiting: { kind: "elsewhere", step_id: 2, member_id: 3, member_name: "Sample" } };
const shownLines = () => [...document.querySelectorAll<HTMLElement>(".thread > li.tn")].map(line => line.dataset.id ??
  ([...line.querySelectorAll("[data-rz-steps], [data-rz-waiting]")].map(part => part.matches("[data-rz-steps]") ? "plan" : "asks").join("+") || (line.querySelector(".live-presence") ? "face" : "sent")));

test("a task's checklist is the last thing in its conversation while it works, what it waits for right beneath it, under every later message and over the working face, and leaves the thread once every step is done", async () => {
  turns = [at(31, { status: "done", text: "Sample note", messages: reply("Sample note") })];
  api.agentHistoryList.mockImplementation(async () => ({ turns, plan: plan() }));
  mount(); await flush();
  expect(shownLines()).toEqual(["31", "plan"]);
  api.agentHistoryList.mockImplementation(async () => ({ turns, plan: plan(asks) }));
  turns = [...turns, at(32)];
  await refresh({ type: "AgentTurn", turn_id: 32, member_id: 0 });
  expect(shownLines()).toEqual(["31", "32", "plan+asks", "face"]);
  expect(presences()).toHaveLength(1);
  turns = [turns[0]!, at(32, { status: "done", text: "Answered", messages: reply("Answered") })];
  api.agentHistoryList.mockImplementation(async () => ({ turns, plan: plan({ state: "review", done: 2, steps: plan().steps!.map(step => ({ ...step, state: "done" })) }) }));
  await refresh({ type: "AgentTurn", turn_id: 32, member_id: 0 });
  expect(shownLines()).toEqual(["31", "32"]);
  expect(document.querySelector(".tn-plan")).toBeNull();
  api.agentAskText.mockReturnValue(new Promise(() => {}));
  $<HTMLTextAreaElement>(".cmp-input").value = "One more thing";
  $(".composer").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); await flush();
  expect(shownLines()).toEqual(["31", "32", "face"]);
  expect(presences()).toHaveLength(1);
});

test.each([
  ["with no words", ""], ["as an earlier version kept it, with a reply", "Started."],
])("a task's conversation opens with its checklist alone: its start, %s, is no message there, and nobody greets", async (_name, text) => {
  turns = [at(31, { session_id: "proactive:5:run", status: "done", question: "Start", text, messages: text ? reply(text) : [] })];
  api.agentHistoryList.mockImplementation(async () => ({ turns, plan: plan() }));
  mount(); await flush();
  expect(shownLines()).toEqual(["plan"]);
  expect(document.querySelector(".thread")!.textContent).not.toContain("Start");
  await refresh({ type: "MembersChanged" });
  expect(api.membersGreet).not.toHaveBeenCalled();
});

test("a member's step in a task is headed by that member, whose face works below the checklist and beside its own words", async () => {
  const step = (more: Partial<AgentTurn>) => at(32, { source: "routine", route: "routine", question: "Collect the list",
    task_step: { task_id: 5, conversation_id: 1, member_id: 3, member_name: "Sample" }, ...more });
  const face = () => $(".live-presence .slime-surface").dataset.slimeReuse!.split(":").slice(-1)[0];
  turns = [step({})];
  api.agentHistoryList.mockImplementation(async () => ({ turns, plan: plan() }));
  mount(); await flush();
  expect(shownLines()).toEqual(["32", "plan", "face"]);
  expect($(".thread .routine-origin b").textContent).toBe("Sample");
  expect($(".thread .routine-origin").textContent).toBe("Sample");
  expect(presences()).toHaveLength(1);
  expect(face()).toBe("3");
  turns = [step({ status: "done", text: "Three lists", messages: reply("Three lists") }), at(33)];
  await refresh({ type: "AgentTurn", turn_id: 33, member_id: 0 });
  expect($('.tn[data-id="32"] [data-path-member]').dataset.pathMember).toBe("3");
  expect(face()).toBe("0");
});

test("one step leaves the checklist to the header and keeps its waiting card above the working face", async () => {
  turns = [at(32)];
  let current = plan({ done: 0, total: 1, steps: plan().steps!.slice(1) });
  api.agentHistoryList.mockImplementation(async () => ({ turns, plan: current }));
  mount(); await flush();
  expect(document.querySelector(".tn-plan")).toBeNull();
  current = { ...current, ...asks };
  await refresh({ type: "AgentTurn", turn_id: 32, member_id: 0 });
  expect(shownLines()).toEqual(["32", "asks", "face"]);
  expect(document.querySelector(".rz-steps")).toBeNull();
});

test("closing the search brings a task's checklist back at once", async () => {
  turns = [at(31, { status: "done", text: "Sample note", messages: reply("Sample note") })];
  api.agentHistoryList.mockImplementation(async () => ({ turns, plan: plan() }));
  mount(); await flush();
  window.dispatchEvent(new CustomEvent("raphael:conversation-shortcut", { detail: "find" }));
  expect(shownLines()).toEqual(["31"]);
  $<HTMLInputElement>(".ra-find-input").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(shownLines()).toEqual(["31", "plan"]);
});

test("a conversation that is no task's has no checklist", async () => {
  turns = [at(31, { status: "done", text: "Sample note", messages: reply("Sample note") })];
  mount(); await flush();
  expect(shownLines()).toEqual(["31"]);
});

const seven = (state: string, over: Partial<NonNullable<AgentTurn["task"]>> = {}) => task(7, { state, ...over } as Partial<NonNullable<AgentTurn["task"]>>);
const ended = (state: string) => seven(state, { finished_at_ms: 2 });

test.each([
  ["a running turn the restart expired", { status: "running" }, { status: "expired" }],
  ["a task the restart interrupted", { status: "done", task: seven("waiting") }, { status: "error", task: ended("interrupted") }],
  ["a queued hand-off the restart ended", { status: "running", task: seven("queued") }, { status: "error", task: ended("interrupted") }],
] as const)("a core that restarted and ended %s takes Stop away without any other event", async (_name, before, after) => {
  turns = [live(before as Partial<AgentTurn>)];
  mount(); await flush(); expectStop();
  turns = [live(after as Partial<AgentTurn>)];
  await refresh({ type: "CoreReady" });
  expect($(".composer").dataset.taskState).toBe("idle");
  expect(isMic($(".cmp-voice"))).toBe(true);
});

test("a core that became ready reads the open conversation's newest page whole, so turns drawn from the last start's snapshot are replaced", async () => {
  turns = [live({ status: "done", text: "From the snapshot" })];
  mount(); await flush();
  turns = [live({ status: "done", text: "From the core" })];
  api.agentHistoryList.mockClear(); api.core.mockClear();
  await refresh({ type: "CoreReady" });
  const pages = api.agentHistoryList.mock.calls.map(([query]) => query as Record<string, unknown>);
  expect(pages.length).toBeGreaterThan(0);
  expect(pages.every(query => !("after_id" in query) && !("turn_ids" in query))).toBe(true);
  expect(api.core.mock.calls.some(([method]) => method === "conversations.list")).toBe(true);
  expect(document.body.textContent).toContain("From the core");
  expect(document.body.textContent).not.toContain("From the snapshot");
});

test("an end the page was never told of still takes Stop away, by the read it makes while Stop shows", async () => {
  turns = [live({ status: "done", task: seven("running") })];
  mount(); await flush(); expectStop();
  turns = [live({ status: "done", text: "Finished", task: ended("done") })];
  await vi.advanceTimersByTimeAsync(20_000); await flush();
  expect($(".composer").dataset.taskState).toBe("idle");
});

test("the read made while Stop shows stops with it: an idle composer reads nothing by itself", async () => {
  turns = [live({ status: "done", text: "Finished" })];
  mount(); await flush();
  expect($(".composer").dataset.taskState).toBe("idle");
  api.agentHistoryList.mockClear();
  await vi.advanceTimersByTimeAsync(120_000); await flush();
  expect(api.agentHistoryList).not.toHaveBeenCalled();
});

const STATUSES = ["running", "confirm", "done", "error", "expired", "cancelled", "denied"] as const;
const STATES = [null, "queued", "running", "waiting", "done", "failed", "limit", "cancelled", "interrupted"] as const;
test.each(STATUSES.flatMap(status => STATES.map(state => [status, state] as const)))(
  "a turn %s with a task %s shows Stop only while something is in progress, and Stop ends that", async (status, state) => {
    turns = [live({ status, ...(state ? { task: seven(state, state === "queued" || state === "running" || state === "waiting" ? {} : { finished_at_ms: 2 }) } : {}) })];
    mount(); await flush();
    const working = status === "running" || status === "confirm" || state === "queued" || state === "running" || state === "waiting";
    expect($(".composer").dataset.taskState !== "idle").toBe(working);
    if (!working) return;
    press(); await flush();
    expect(api.agentStop).toHaveBeenCalledWith("reply-11", 0, 11);
    if (state === "queued" || state === "running" || state === "waiting") expect(api.workerCancel).toHaveBeenCalledWith(7);
    else expect(api.workerCancel).not.toHaveBeenCalled();
  });

const TURN_STATUSES = ["queued", "running", "confirm", "done", "denied", "expired", "error", "cancelled"] as const;
const TASK_STATES = [null, "queued", "running", "waiting", "done", "failed", "limit", "cancelled", "interrupted"] as const;
const inProgress = (status: string, state: string | null): boolean => status === "queued" || status === "running" || status === "confirm" || state === "queued" || state === "running" || state === "waiting";
const taskOf = (state: string | null): AgentTurn["task"] => state === null ? null : task(7, { state, ...(["done", "failed", "limit", "cancelled", "interrupted"].includes(state) ? { finished_at_ms: 2 } : {}) });

test.each(TURN_STATUSES.flatMap(status => TASK_STATES.map(state => [status, state] as const)))("a %s turn with task %s: Stop only while work is in progress", async (status, state) => {
  turns = [live({ status, ...(state === null ? {} : { task: taskOf(state) }) })];
  mount(); await flush();
  if (inProgress(status, state)) expectStop();
  else {
    expect($(".composer").dataset.taskState).toBe("idle");
    expect($(".cmp-stop").hidden).toBe(true);
    expect(isMic($(".cmp-voice"))).toBe(true);
  }
});

test("Stop in a task targets its own step when another conversation is working too", async () => {
  turns = [live({ id: 12, session_id: "proactive:5:1:1:0", route: "routine", source: "routine", task: seven("running"),
    task_step: { task_id: 5, conversation_id: 1, member_id: 3, member_name: "Sample" } }), live({ conversation_id: 4 })];
  api.agentHistoryList.mockImplementation(async () => ({ turns, plan: plan() }));
  mount(); await flush();
  expectStop();
  press(); await flush();
  expect(api.agentStop).toHaveBeenCalledExactlyOnceWith("proactive:5:1:1:0", 0, 12);
  expect(api.workerCancel).toHaveBeenCalledExactlyOnceWith(7);
});

test("a turn of another conversation of the member never offers Stop here", async () => {
  turns = [live({ conversation_id: 4, status: "running" })];
  mount(); await flush(); await choose(0, 1);
  expect($(".composer").dataset.taskState).toBe("idle");
});

const BEFORE_RESTART = [
  ["a running turn", { status: "running" }],
  ["a turn that waits for a yes", { status: "confirm" }],
  ["a queued task", { status: "done", task: taskOf("queued") }],
  ["a running task", { status: "done", task: taskOf("running") }],
  ["a waiting task", { status: "done", task: taskOf("waiting") }],
] as const;
const AFTER_RESTART = [
  ["expired", { status: "expired" }],
  ["interrupted", { status: "error", task: taskOf("interrupted") }],
  ["done", { status: "done", task: taskOf("done") }],
] as const;

test.each(BEFORE_RESTART.flatMap(([from, before]) => AFTER_RESTART.map(([to, after]) => [from, to, before, after] as const)))("a core that restarted while the page stayed open: %s, now %s, leaves no Stop", async (_from, _to, before, after) => {
  turns = [live(before as Partial<AgentTurn>)];
  mount(); await flush(); expectStop();
  turns = [live(after as Partial<AgentTurn>)];
  await refresh({ type: "CoreReady" });
  expect($(".composer").dataset.taskState).toBe("idle");
  expect(isMic($(".cmp-voice"))).toBe(true);
});

test.each(BEFORE_RESTART)("%s ended while the window was hidden: shown again, the button is not Stop", async (_name, before) => {
  turns = [live(before as Partial<AgentTurn>)];
  mount(); await flush(); expectStop();
  agent.hide();
  turns = [live({ status: "done", text: "Finished", task: taskOf("done") })];
  emit({ type: "CoreReady" });
  await vi.advanceTimersByTimeAsync(400); await flush();
  agent.show(); await vi.advanceTimersByTimeAsync(400); await flush();
  expect($(".composer").dataset.taskState).toBe("idle");
});

test("a recording is not Stop, and the read made while Stop shows is not made for it", async () => {
  turns = [live({ status: "done", text: "Finished" })];
  mount("toggle"); await flush(); await choose(0, 1);
  pressVoice(); voice.send({ phase: "listening" });
  expect($(".composer").dataset.taskState).toBe("recording");
  api.agentHistoryList.mockClear();
  await vi.advanceTimersByTimeAsync(120_000); await flush();
  expect(api.agentHistoryList).not.toHaveBeenCalled();
  expect($(".cmp-voice").getAttribute("aria-label")).toBe("送出");
});

test("the recording ended without being sent: the button is the voice emblem, not Stop", async () => {
  turns = [];
  mount("toggle"); await flush(); await choose(0, 1);
  pressVoice(); voice.send({ phase: "listening" });
  expect($(".composer").dataset.taskState).toBe("recording");
  voice.close();
  await flush();
  expect($(".composer").dataset.taskState).toBe("idle");
  expect(isMic($(".cmp-voice"))).toBe(true);
});

test.each(["away", "back"])("an accepted page answer leaves a later picture when the owner is %s", async where => {
  turns = [live({ status: "done", owner_questions: [{
    id: "date", kind: "show_page", state: "asked", question: "Which day?", options: [], free_text: true,
    task_id: 1, turn_id: 11, member_id: 0, card_id: "calendar", result: null,
  }] })];
  writeDraftWords("member:0:1", { text: "Monday", pageId: "calendar" });
  let accept!: () => void;
  api.ownerQuestionAnswer.mockReturnValueOnce(new Promise(resolve => { accept = () => resolve({ status: "answered", accepted: true }); }));
  mount(); await flush();
  const input = $<HTMLTextAreaElement>(".cmp-input");
  $<HTMLFormElement>(".composer").requestSubmit();
  expect(api.ownerQuestionAnswer).toHaveBeenCalledExactlyOnceWith("date", "Monday");
  await compose("Monday");
  await choose(3);
  input.value = "Monday";
  input.dispatchEvent(new Event("input"));
  if (where === "back") await choose(0);
  accept(); await flush();
  if (where === "away") {
    expect(input.value).toBe("Monday");
    await choose(0);
  }
  expect(input.value).toBe("");
  expect(document.querySelector(".cmp-file .cmp-chip")).not.toBeNull();
  expect($(".cmp-page-note").hidden).toBe(true);
});

test.each(["away", "back"])("a member keeps a file that finishes reading while the owner is %s", async where => {
  mount(); await flush();
  const picker = $<HTMLInputElement>(".cmp-picker");
  let finish!: () => void;
  const file = new File([PICTURE], "later.png", { type: "image/png" });
  Object.defineProperty(file, "arrayBuffer", { value: () => new Promise(resolve => { finish = () => resolve(PICTURE.buffer); }) });
  Object.defineProperty(picker, "files", { value: [file] });
  picker.dispatchEvent(new Event("change"));
  await flush();
  $<HTMLFormElement>(".composer").requestSubmit();
  await choose(3);
  expect(document.querySelector(".cmp-chip")).toBeNull();
  expect($(".composer").hasAttribute("aria-busy")).toBe(false);
  if (where === "back") await choose(0);
  const chip = document.querySelector(".cmp-chip");
  if (where === "back") expect(chip?.getAttribute("aria-busy")).toBe("true");
  finish(); await flush();
  expect(api.agentAskText).not.toHaveBeenCalled();
  if (where === "away") {
    expect(document.querySelector(".cmp-chip")).toBeNull();
    await choose(0);
  } else expect($(".cmp-chip")).toBe(chip);
  expect($(".cmp-chip").hasAttribute("aria-busy")).toBe(false);
  $<HTMLFormElement>(".composer").requestSubmit(); await flush();
  expect(api.agentAskText.mock.calls[0][1]).toEqual([{ name: "later.png", mime: "image/png", data: expect.any(String) }]);
});

test.each(["recording", "transcribing", "back", "here"])("member dictation joins a page draft without sending while %s", async when => {
  writeDraftWords("member:0:1", { text: "Page words", pageId: "pick" });
  mount(); await flush();
  const button = $(".cmp-voice");
  pointer(button, "pointerdown"); await vi.advanceTimersByTimeAsync(300); await flush();
  voice.send({ phase: "listening" });
  if (when === "recording") await choose(3);
  pointer(button, "pointerup"); pointerClick(button); await flush();
  expect(api.composerVoice).toHaveBeenCalledExactlyOnceWith(expect.any(Function), { memberId: 0, conversationId: 1 });
  expect(voice.edge).toHaveBeenLastCalledWith("keep");
  expect(api.agentVoiceComposed).not.toHaveBeenCalled();
  voice.send({ phase: "processing" });
  if (when === "transcribing" || when === "back") await choose(3);
  if (when === "back") { await choose(0); await compose("Edited words"); }
  voice.send("spoken words");
  if (when === "recording" || when === "transcribing") {
    expect($<HTMLTextAreaElement>(".cmp-input").value).toBe("");
    await choose(0);
  }
  expect($<HTMLTextAreaElement>(".cmp-input").value).toBe(when === "back" ? "Edited words spoken words" : "Page words spoken words");
  expect($(".cmp-page-note").hidden).toBe(false);
  if (when === "back") expect(document.querySelector(".cmp-file .cmp-chip")).not.toBeNull();
  expect(document.querySelector('[data-key="hearing"]')).toBeNull();
  expect(api.agentAskText).not.toHaveBeenCalled();
  expect(api.ownerQuestionAnswer).not.toHaveBeenCalled();
});

test("a parked question leaves the microphone and Stop targets only the work beside it", async () => {
  const card = at(32, { status: "done", task: task(12, { state: "waiting", waiting_owner: 1 }), owner_questions: [{
    id: "pick", kind: "ask_owner", state: "asked", question: "Which day?", options: [], free_text: true,
    task_id: 12, turn_id: 32, member_id: 0, card_id: "", result: null,
  }] });
  turns = [card];
  mount(); await flush();
  expect(isMic($(".cmp-voice"))).toBe(true);
  expect(document.querySelector('.thread .tn-under .live-presence [data-state="idle"]')).not.toBeNull();
  expect(document.querySelector(".thread .live-action")).toBeNull();
  api.agentHistoryList.mockClear();
  for (let press = 0; press < 2; press++) $(".cmp-input").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await vi.advanceTimersByTimeAsync(20_000); await flush();
  expect(api.agentHistoryList).not.toHaveBeenCalled();
  expect(api.agentStop).not.toHaveBeenCalled();
  const field = $<HTMLTextAreaElement>("[data-owner-answer-input]");
  field.value = "Monday";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  turns = [at(31), card];
  await refresh({ type: "AgentTurn", turn_id: 31, member_id: 0 });
  expectStop();
  press(); await flush();
  expect(api.agentStop).toHaveBeenCalledExactlyOnceWith("slime-31", 0, 31);
  expect(api.workerCancel).not.toHaveBeenCalled();
  expect(api.ownerQuestionAnswer).not.toHaveBeenCalled();
  expect($("[data-owner-answer-input]")).toBe(field);
  expect(field.value).toBe("Monday");
});

test("private Stop returns dictation to the end of the draft with its files and no pending turn", async () => {
  mount("toggle"); await flush(); await choose(3, 31);
  const field = $<HTMLTextAreaElement>(".cmp-input"), mic = $<HTMLButtonElement>(".cmp-voice");
  const placeholder = field.placeholder;
  mic.click(); voice.send({ phase: "listening" });
  expect(field.placeholder).toBe("正在聽…");
  const keep = $<HTMLButtonElement>(".cmp-keep");
  expect(keep.hidden || keep.disabled).toBe(false);
  await compose("Check");
  keep.click();
  voice.send({ phase: "processing" });
  expect([field.placeholder, mic.disabled, keep.disabled]).toEqual(["正在辨識…", true, true]);
  expect(voice.edge.mock.calls.flat()).toEqual(["start", "up", "keep"]);
  expect($(".cmp-voice")).toBe(mic);
  expect(document.querySelector('[data-key="hearing"]')).toBeNull();
  voice.send("this");
  await flush();
  expect(field.value).toBe("Check this");
  expect(field.placeholder).toBe(placeholder);
  expect([field.selectionStart, field.selectionEnd]).toEqual([10, 10]);
  expect(document.activeElement).toBe(field);
  expect(document.querySelector(".cmp-file .cmp-chip")).not.toBeNull();
  expect(document.querySelector('[data-key="hearing"]')).toBeNull();
  expect(api.agentAskText).not.toHaveBeenCalled();
  expect(api.agentVoiceComposed).not.toHaveBeenCalled();
  expect(api.cancelSession).not.toHaveBeenCalled();
});

test("an open microphone follows its private conversation away and back before Stop", async () => {
  mount("toggle"); await flush(); await choose(3,31);
  const field = $<HTMLTextAreaElement>(".cmp-input");
  pressVoice(); voice.send({phase:"listening"});
  await choose(0,1);
  expect($(".composer").dataset.recording).toBeUndefined();
  expect(isMic($(".cmp-voice"))).toBe(true);
  pressVoice();
  expect(api.composerVoice).toHaveBeenCalledOnce();
  await choose(3,31);
  expect(voice.edge.mock.calls.flat()).toEqual(["start","up","hidden","visible"]);
  expect(field.placeholder).toBe("正在聽…");
  $(".cmp-keep").click();
  await choose(0,1);
  voice.send("For later");
  expect(field.value).toBe("");
  await choose(3,31);
  expect(field.value).toBe("For later");
  expect(api.agentVoiceComposed).not.toHaveBeenCalled();
});
