// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { recording } from "../test-support/voice";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AgentTurn, AppContext, MainEvent, Member, MembersList } from "../types";

const api = vi.hoisted(() => ({
  statusGet: vi.fn(async () => ({ openrouter: { state: "ok" }, spend: { month_usd: 0, limit_usd: 10 } })),
  agentHistoryList: vi.fn(), agentHistoryClear: vi.fn(), agentHistorySearch: vi.fn(), agentAskText: vi.fn(), agentRetract: vi.fn(),
  agentQuestionOpen: vi.fn(), agentQuestionAnswer: vi.fn(), composerVoice: vi.fn(), agentVoiceComposed: vi.fn(), agentStop: vi.fn(), agentSendNow: vi.fn(),
  cardSave: vi.fn(), cancelSession: vi.fn(), workerCancel: vi.fn(), workerRerun: vi.fn(),
  membersList: vi.fn(), membersRead: vi.fn(), membersViewing: vi.fn(), membersToolChoices: vi.fn(), membersSkillsList: vi.fn(), membersCommandsList: vi.fn(),
  membersUpdate: vi.fn(), groupsUpdate: vi.fn(), membersCreate: vi.fn(), membersGreet: vi.fn(async () => ({ turn_id: 99 })), membersDelete: vi.fn(),
  settingsGet: vi.fn(async () => ({ settings: { computer_ssh_alias: "" } })), membersSetAvatar: vi.fn(), routinesCreate: vi.fn(),
  toolsetsList: vi.fn(), routinesList: vi.fn(), modelsCatalog: vi.fn(), providersList: vi.fn(), brainsCli: vi.fn(), core: vi.fn(),
  roomsList: vi.fn(), roomMessages: vi.fn(), desktopStatus: vi.fn(), desktopOpen: vi.fn(), desktopRenew: vi.fn(), desktopClose: vi.fn(),
}));
vi.mock("../api", () => api);

import { openGroupChat } from "../group-chats";
import { cardFailure } from "../card";
import { Cleared } from "../cleared";
import { createAgent } from "./agent";
import { messageActionsHTML } from "../timeline";
import { installContextMenus } from "../context-menu";
import { closeMenu, toaster } from "../ui";
import { richScrollFollows } from "../message-rich";
import { t } from "../i18n";

const member = (id: number, more: Partial<Member> = {}): Member => ({
  id, name: `成員${id}`, role: "", instructions: "", avatar: "", group_id: null, model: "", tools: null, position: id, created: 0, unread: false, waiting: false, preview: "", last_at: null, ...more,
});
const LIST: MembersList = { members: [member(0, { name: "拉斐爾" }), member(3, { name: "日文老師" }), member(4, { name: "行程管家" })], groups: [] };
const turn = (id: number, more: Partial<AgentTurn> = {}): AgentTurn => ({
  id, created_at_ms: Date.parse("2026-10-20T10:00:00+08:00") + id * 1000, question: `問題 ${id}`, route: "chat",
  prefix: "答", text: `回答 ${id}`, detail: null, status: "done", source: "app", member_id: 3, session_id: `s${id}`, ...more,
});
const asked = (id: number, more: Partial<AgentTurn> = {}): AgentTurn => turn(id, { status: "running", text: "", ...more });

let rows: AgentTurn[] = [];
let send: (event: MainEvent) => void = () => {};
const flush = async (): Promise<void> => { for (let i = 0; i < 30; i++) await Promise.resolve(); await new Promise(resolve => setTimeout(resolve, 0)); for (let i = 0; i < 30; i++) await Promise.resolve(); };
const $ = <T extends HTMLElement>(q: string): T => document.querySelector<T>(q)!;
const box = (): HTMLTextAreaElement => $<HTMLTextAreaElement>(".cmp-input");
const typeInto = (words: string): void => { box().value = words; box().dispatchEvent(new Event("input", { bubbles: true })); };
const press = (key: string, more: KeyboardEventInit = {}): KeyboardEvent => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more });
  box().dispatchEvent(event);
  return event;
};
const pickMessage = (scope: string, pick: "edit" | "cancel"): void => { $(`${scope} [data-act="more-message"]`).click(); $(`#app-popover [data-pick="${pick}"]`).click(); };
const editMessage = async (id: number): Promise<void> => { pickMessage(`[data-id="${id}"]`, "edit"); await flush(); };
const pickMember = async (id: number): Promise<void> => { $(`.mb-col [data-member="${id}"]`).click(); await flush(); };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const addFile = async (name = "mine.png"): Promise<void> => {
  const picker = $<HTMLInputElement>(".cmp-picker");
  Object.defineProperty(picker, "files", { value: [new File([PNG], name, { type: "image/png" })], configurable: true });
  picker.dispatchEvent(new Event("change"));
  await flush();
};
const chips = (): string[] => [...document.querySelectorAll(".composer .cmp-file .cmp-chip")].map(chip => chip.querySelector(".cmp-chip-t")?.textContent ?? chip.querySelector(".cmp-pic")?.getAttribute("aria-label") ?? "");
const composerNow = () => ({ text: box().value, chips: chips(), quote: document.querySelector(".cmp-quote .quote-text")?.textContent ?? null });
const field = (): HTMLTextAreaElement | null => document.querySelector<HTMLTextAreaElement>(".thread [data-edit-input]");
const typeIn = (target: HTMLTextAreaElement, words: string): void => { target.value = words; target.dispatchEvent(new Event("input", { bubbles: true })); };
const pressIn = (target: HTMLElement, key: string): void => { target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); };
const shown = (words: string): number => [...document.querySelectorAll(".thread .owner-message .message-text")].filter(node => node.textContent!.trim() === words).length;
const lines = (id: number): number => document.querySelectorAll(`.thread .tn[data-id="${id}"]`).length;

const id = (n: number, ext: string): string => `${String(n).repeat(32).slice(0, 32)}.${ext}`;
const MIMES: Record<string, string> = { png: "image/png", csv: "text/csv" };
interface Kind { name: string; turn: Partial<AgentTurn>; files: string[]; quote?: string }
const KINDS: Kind[] = [
  { name: "text only", turn: { question: "just words" }, files: [] },
  { name: "one picture", turn: { question: "one pic", attachments: [{ id: id(1, "png"), name: "a.png", mime: "image/png", size: 6 }] }, files: ["a.png"] },
  { name: "several pictures", turn: { question: "three pics", attachments: [1, 2, 3].map(n => ({ id: id(n, "png"), name: `p${n}.png`, mime: "image/png", size: 6 })) }, files: ["p1.png", "p2.png", "p3.png"] },
  { name: "a file", turn: { question: "a sheet", attachments: [{ id: id(4, "csv"), name: "r.csv", mime: "text/csv", size: 6 }] }, files: ["r.csv"] },
  { name: "pictures only", turn: { question: "", attachments: [{ id: id(1, "png"), name: "a.png", mime: "image/png", size: 6 }] }, files: ["a.png"] },
  { name: "a quote", turn: { question: "with a quote", quote: { text: "Saved passage", author: "You" } }, files: [], quote: "Saved passage" },
  { name: "a mention", turn: { question: "@成員4 請看這個" }, files: [] },
  { name: "a skill", turn: { question: "/日文 練習 N2" }, files: [] },
  { name: "a voice note", turn: { question: "口述的問題", source: "voice" }, files: [] },
];

const voice = recording();
function listen(): void {
  voice.edge.mockClear();
  api.composerVoice.mockImplementationOnce(voice.open);
  $(".cmp-voice").click();
  voice.send({ phase: "listening" });
  expect($(".composer").dataset.recording).toBe("listening");
}

function mount(initial: AgentTurn[], mode = "hold") {
  rows = initial;
  const app = { go: vi.fn(), device: () => ({ dictation_mode: mode }), onEvent(handler: (event: MainEvent) => void) { send = handler; return () => {}; }, undo: { begin: vi.fn() }, cleared: new Cleared() } as unknown as AppContext;
  const agent = createAgent(app);
  document.body.append(agent.el);
  agent.el.hidden = false;
  agent.show();
  return agent;
}

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = "";
  for (const fn of Object.values(api)) fn.mockReset();
  api.roomsList.mockResolvedValue({ rooms: [] }); api.roomMessages.mockResolvedValue({ messages: [] });
  api.brainsCli.mockResolvedValue({ clis: [] }); api.providersList.mockResolvedValue({ providers: [] });
  api.agentQuestionOpen.mockResolvedValue(null);
  api.membersList.mockResolvedValue(structuredClone(LIST));
  api.membersRead.mockResolvedValue({}); api.membersViewing.mockResolvedValue({});
  api.membersToolChoices.mockResolvedValue({ tools: [], connections: [] });
  api.membersSkillsList.mockResolvedValue({ skills: [] }); api.membersCommandsList.mockResolvedValue({ commands: [] });
  api.toolsetsList.mockResolvedValue({ groups: [] }); api.routinesList.mockResolvedValue({ routines: [] }); api.modelsCatalog.mockResolvedValue(null);
  api.agentRetract.mockResolvedValue(undefined); api.cancelSession.mockResolvedValue(undefined);
  api.agentStop.mockResolvedValue(undefined); api.workerCancel.mockResolvedValue({ cancelled: true });
  api.agentHistoryList.mockImplementation(async (query: { member_id?: number; limit?: number }) => ({ turns: (query.member_id === 3 ? rows : []).slice(0, query.limit ?? 50) }));
  api.core.mockImplementation(async (method: string, params?: { id?: string; member_id?: number }) => {
    if (method === "attachments.get") return { mime: MIMES[params!.id!.split(".")[1]!] ?? "application/octet-stream", data: btoa("bytes") };
    if (method === "conversations.list") return { conversations: [{ id: 80 + (params?.member_id ?? 0), member_id: params?.member_id ?? 0, is_default: 1, kind: "standard", title: "", created_at_ms: 1, updated_at_ms: 1 }] };
    return { questions: [] };
  });
  api.agentAskText.mockImplementation(async (text: string, files: { name: string; mime: string }[], _member: number, options: { requestId: string; replaceTurnId?: number }) => {
    if (options.replaceTurnId === undefined) { rows = [turn(rows.length ? Math.max(...rows.map(item => item.id)) + 1 : 1, { question: text, session_id: options.requestId, text: "" }), ...rows]; return; }
    rows = rows.map(item => item.id === options.replaceTurnId ? { ...item, question: text, session_id: options.requestId, attachments: files.map(file => ({ name: file.name, mime: file.mime })) } : item);
  });
});
afterEach(() => { voice.close(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const ENDINGS = ["sent", "Escape", "Escape twice after a change", "another conversation and back", "a routine's turn from the core"] as const;
type Ending = typeof ENDINGS[number];

async function finish(ending: Ending, target: number, extra: { words: string }): Promise<void> {
  if (ending === "sent") { typeIn(field()!, extra.words); pressIn(field()!, "Enter"); await flush(); }
  else if (ending === "Escape") { pressIn(field()!, "Escape"); await flush(); }
  else if (ending === "Escape twice after a change") { typeIn(field()!, `${field()!.value} changed`); pressIn(field()!, "Escape"); await flush(); pressIn(field()!, "Escape"); await flush(); }
  else if (ending === "another conversation and back") { await pickMember(4); await pickMember(3); }
  else {
    rows = [turn(target + 100, { text: "a routine turn", source: "routine", route: "routine", prefix: "", question: "每天" }), ...rows];
    send({ type: "AgentTurn", turn_id: target + 100, member_id: 3 });
    await new Promise(resolve => setTimeout(resolve, 450)); await flush();
    expect(field()).not.toBeNull();
    expect(lines(target)).toBe(1);
    pressIn(field()!, "Escape"); await flush();
  }
}

test("a group opened from Tasks has its own thread, waiting pill and way down, then returns to the same place", async () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  api.roomsList.mockResolvedValue({ rooms: [{ id: 1, name: "Launch", member_ids: [3, 4], created: 1 }] });
  api.roomMessages.mockResolvedValue({ messages: [{ id: 22, member_id: 3, text: "Room line", created: 1, status: "done",
    turn: turn(22, { secrets: [{ id: "room-key", name: "Notes", secret: "NOTES_KEY", state: "pending", error: null, expires_at_ms: 0, resumed: false }] }) }] });
  const agent = mount([]);
  await flush();
  agent.show("raphael"); await flush();
  $('.rz-tab[data-view="tasks"]').click();
  const list = $(".mb-chat .ra-scroll");
  list.scrollTop = 125;
  await openGroupChat(1); await flush();
  const group = $(".au-room-pane");
  expect(group.querySelector(".thread")?.textContent).toContain("Room line");
  expect(group.closest("[data-rz-view], [data-rz-mode], [hidden]")).toBeNull();
  const scroll = group.querySelector<HTMLElement>(".ra-scroll")!;
  Object.defineProperty(scroll, "scrollHeight", { value: 900 });
  await vi.waitFor(() => expect(group.querySelector(".waiting-cards:not([hidden])")).not.toBeNull());
  scroll.scrollTop = 0;
  scroll.dispatchEvent(new Event("scroll"));
  const latest = group.querySelector<HTMLButtonElement>(".conversation-latest")!;
  const pill = group.querySelector<HTMLButtonElement>(".waiting-cards")!;
  await vi.waitFor(() => expect([pill.hidden, latest.hidden]).toEqual([false, false]));
  const card = group.querySelector<HTMLElement>('[data-secret-card="room-key"]')!;
  card.scrollIntoView = vi.fn();
  pill.click();
  expect(card.scrollIntoView).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(card);
  const jump = vi.fn();
  scroll.addEventListener("conversation-latest", jump);
  latest.click();
  expect(jump).toHaveBeenCalledOnce();
  agent.show("raphael"); await flush();
  expect($('.rz-tab[aria-selected="true"]').dataset.view).toBe("tasks");
  expect(list.scrollTop).toBe(125);
  agent.hide();
});

test("a refused key save keeps the field and lets Save submit the same key once", async () => {
  const key = { id: "key-8", name: "Notes", secret: "NOTES_KEY", key: true, state: "pending" as const, error: null, expires_at_ms: 0, resumed: false };
  const agent = mount([turn(8, { status: "confirm", secrets: [key] })]);
  await flush(); await pickMember(3);
  api.cardSave.mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValueOnce({ saved: false, card: { ...key, state: "failed", error: "invalid" } }).mockResolvedValueOnce({ saved: true, card: key });
  const input = $<HTMLInputElement>('[data-secret-input="key-8"]');
  const save = $<HTMLButtonElement>('[data-act="card-save"]');
  input.value = "sample";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  save.click();
  expect(save.disabled).toBe(true);
  await flush();
  expect([input.value, save.disabled]).toEqual(["sample", false]);
  expect(document.querySelector("[data-card-retry]")).toBeNull();
  $('[data-act="card-save"]').click(); await flush();
  expect(api.cardSave.mock.calls).toEqual([["key-8", "sample"], ["key-8", "sample"]]);
  expect([input.value, save.disabled]).toEqual(["sample", false]);
  expect($(".card-failure-note").textContent).toBe(t("card.keyInvalid"));
  expect(document.querySelector("[data-card-retry]")).toBeNull();
  $('[data-act="card-save"]').click(); await flush();
  expect(api.cardSave).toHaveBeenCalledTimes(3);
  expect([input.value, save.disabled]).toEqual(["", true]);
  expect(document.querySelector("[data-card-retry]")).toBeNull();
  agent.hide();
});

test("the key card's × retracts its own turn and restores the draft", async () => {
  const agent = mount([turn(8, { status: "confirm", question: "Run the script", secrets: [{
    id: "key-8", name: "SAMPLE_API_KEY", secret: "SAMPLE_API_KEY", key: true, state: "pending", error: null, expires_at_ms: 0, resumed: false,
  }] })]);
  await flush(); await pickMember(3);
  api.agentRetract.mockImplementation(async (session: string) => { rows = rows.filter(item => item.session_id !== session); });
  const card = $('.tn[data-id="8"] .key-card');
  expect(card).not.toBeNull();
  expect(document.querySelector('.tn[data-id="8"] [data-owner-act="cancel"]')).toBeNull();
  const cancel = card.querySelector<HTMLButtonElement>('.card-head > [data-act="cancel-secret-turn"]')!;
  expect(cancel.getAttribute("aria-label")).toBe("取消");
  cardFailure(card, vi.fn());
  cancel.click(); await flush();
  expect(api.agentRetract).not.toHaveBeenCalled();
  expect(card.querySelector("[data-card-retry]")).toBeNull();
  cancel.click(); await flush();
  expect(api.agentRetract).toHaveBeenCalledExactlyOnceWith("s8", 3, 8);
  expect(document.querySelector('[data-secret-card="key-8"]')).toBeNull();
  expect(box().value).toBe("Run the script");
  agent.hide();
});

test("Cancel below a queued bubble withdraws that message", async () => {
  const agent = mount([turn(7, { status: "running", text: "", question: "Working" }), turn(8, { status: "queued", text: "", question: "Queued draft" })]);
  await flush(); await pickMember(3);
  api.agentRetract.mockImplementation(async (session: string) => { rows = rows.filter(item => item.session_id !== session); });
  $('.tn[data-id="8"] .queued-actions [data-act="cancel-message"]').click(); await flush();
  expect(api.agentRetract).toHaveBeenCalledExactlyOnceWith("s8", 3, 8);
  expect(document.querySelector('.tn[data-id="8"]')).toBeNull();
  expect(box().value).toBe("Queued draft");
  agent.hide();
});

describe("every kind of message its member is still thinking about is edited in its own bubble, and the composer is never touched", () => {
  test.each(KINDS.flatMap(kind => ENDINGS.map(ending => [kind.name, ending, kind] as const)))("%s, ending: %s", async (_name, ending, kind) => {
    const original = asked(8, kind.turn);
    const agent = mount([original]); await flush(); await pickMember(3);
    const words = kind.turn.question ?? "";
    $('[data-id="8"] .owner-message [data-act="edit-message"]').click(); await flush();
    expect(field()!.value).toBe(words);
    expect(field()!.closest('.tn[data-id="8"] .owner-message.is-editing')).not.toBeNull();
    if (kind.quote) expect($('.thread [data-id="8"] .owner-message .quote-text').textContent).toBe(kind.quote);
    expect(composerNow()).toEqual({ text: "", chips: [], quote: null });
    expect(lines(8)).toBe(1);
    await finish(ending, 8, { words: "the edit" });
    expect(field()).toBeNull();
    expect(composerNow()).toEqual({ text: "", chips: [], quote: null });
    expect(lines(8)).toBe(1);
    expect(api.agentStop).not.toHaveBeenCalled();
    expect(api.agentRetract).not.toHaveBeenCalled();
    if (ending === "sent") {
      expect(api.agentAskText).toHaveBeenCalledTimes(1);
      expect(api.agentAskText.mock.calls[0]![3]).toEqual(expect.objectContaining({ replaceTurnId: 8 }));
      expect(api.agentAskText.mock.calls[0]![1].map((file: { name: string }) => file.name)).toEqual(kind.files);
      expect(shown("the edit")).toBe(1);
      if (words !== "the edit") expect(shown(words)).toBe(0);
    } else {
      expect(api.agentAskText).not.toHaveBeenCalled();
      if (words) expect(shown(words)).toBe(1);
      expect(document.querySelectorAll('.thread [data-id="8"] .owner-message')).toHaveLength(1);
      expect(original.attachments).toEqual(kind.turn.attachments);
    }
    agent.hide();
  });
});

type Before = { name: string; set(): Promise<void>; kept: { text: string; chips: string[] } };
const BEFORES: Before[] = [
  { name: "empty", set: async () => {}, kept: { text: "", chips: [] } },
  { name: "words being written", set: async () => { typeInto("half a new question"); }, kept: { text: "half a new question", chips: [] } },
  { name: "words and a picture being written", set: async () => { typeInto("with a picture"); await addFile(); }, kept: { text: "with a picture", chips: ["mine.png"] } },
  { name: "a picture only", set: async () => { await addFile(); }, kept: { text: "", chips: ["mine.png"] } },
];

describe("what the composer holds stays there through an edit", () => {
  test.each(BEFORES.flatMap(before => ENDINGS.map(ending => [before.name, ending, before] as const)))("%s, ending: %s", async (_name, ending, before) => {
    const agent = mount([asked(8, { question: "message eight" })]); await flush(); await pickMember(3);
    await before.set();
    await editMessage(8);
    expect(field()!.value).toBe("message eight");
    expect(composerNow()).toEqual({ text: before.kept.text, chips: before.kept.chips, quote: null });
    await finish(ending, 8, { words: "the edit" });
    expect(composerNow()).toEqual({ text: before.kept.text, chips: before.kept.chips, quote: null });
    expect(lines(8)).toBe(1);
    if (ending === "sent") expect(shown("the edit")).toBe(1);
    else expect(shown("message eight")).toBe(1);
    if (before.kept.text) {
      await pickMember(4); await pickMember(3);
      expect(box().value).toBe(before.kept.text);
    }
    agent.hide();
  });
});

describe("only the owner's last message can be edited", () => {
  const menu = (id: number): string[] => {
    $(`[data-id="${id}"] .owner-message [data-act="more-message"]`).click();
    const picks = [...document.querySelectorAll<HTMLElement>("#app-popover [data-pick]")].map(item => item.dataset.pick!);
    closeMenu();
    return picks;
  };

  test("a message the owner sent something after offers no 編輯, whatever its state, and the last one does", async () => {
    const agent = mount([asked(8, { question: "message eight" }), turn(7, { question: "message seven" }), asked(6, { question: "message six", status: "done" })]); await flush(); await pickMember(3);
    expect(menu(7)).not.toContain("edit");
    expect(menu(6)).not.toContain("edit");
    expect(menu(8)).toContain("edit");
    typeInto("my own draft");
    await editMessage(8);
    expect(menu(7)).not.toContain("edit");
    expect(field()!.value).toBe("message eight");
    expect(box().value).toBe("my own draft");
    field()!.focus();
    pressIn(field()!, "Escape"); await flush();
    expect(field()).toBeNull();
    expect(box().value).toBe("my own draft");
    expect(shown("message seven")).toBe(1); expect(shown("message eight")).toBe(1);
    agent.hide();
  });

  test("a message sent after it takes 編輯 away from the one before, also while it is on its way", async () => {
    let finishSend!: () => void;
    const agent = mount([asked(8, { question: "message eight" })]); await flush(); await pickMember(3);
    expect(menu(8)).toContain("edit");
    api.agentAskText.mockImplementationOnce(() => new Promise<void>(resolve => { finishSend = resolve; }));
    typeInto("a newer question"); press("Enter"); await flush();
    expect(menu(8)).not.toContain("edit");
    finishSend(); await flush();
    agent.hide();
  });

  test("a file still being read in the composer stays there while a message is edited", async () => {
    const agent = mount([asked(8, { question: "message eight" })]); await flush(); await pickMember(3);
    const picker = $<HTMLInputElement>(".cmp-picker");
    Object.defineProperty(picker, "files", { value: [new File([PNG], "slow.png", { type: "image/png" })], configurable: true });
    picker.dispatchEvent(new Event("change"));
    pickMessage('[data-id="8"]', "edit"); await flush();
    expect(field()!.value).toBe("message eight");
    pressIn(field()!, "Escape"); await flush();
    expect(chips()).toEqual(["slow.png"]);
    agent.hide();
  });
});

describe("a recording in progress", () => {
  test.each(["sent", "another conversation and back"] as const)("編輯 keeps the edit and the recording apart (%s)", async ending => {
    const agent = mount([], "toggle"); await flush(); await pickMember(3);
    listen();
    typeInto("spoken draft");
    rows = [asked(8, { question: "message eight" })];
    send({ type: "AgentTurn", turn_id: 8, member_id: 3 });
    await vi.waitFor(() => expect(document.querySelector('[data-id="8"]')).not.toBeNull());
    await editMessage(8);
    expect(field()!.value).toBe("message eight");
    expect(box().value).toBe("spoken draft");
    expect($(".composer").dataset.taskState).toBe("recording");
    expect(api.agentVoiceComposed).not.toHaveBeenCalled();
    await finish(ending, 8, { words: "the edit" });
    expect($(".composer").dataset.recording).toBe("listening");
    expect(voice.edge.mock.calls.flat()).not.toContain("cancel");
    expect(box().value).toBe("spoken draft");
    expect(field()).toBeNull();
    expect(lines(8)).toBe(1);
    agent.hide();
  });
});

describe("取消 takes a message back into the composer only while its member has sent no real bubble for it", () => {
  const menuOf = (id: number): string[] => {
    $(`[data-id="${id}"] .owner-message [data-act="more-message"]`).click();
    const picks = [...document.querySelectorAll<HTMLElement>("#app-popover [data-pick]")].map(item => item.dataset.pick!);
    closeMenu();
    return picks;
  };
  const THINKING: [string, Partial<AgentTurn>][] = [
    ["nothing shown yet", {}],
    ["only its thinking and steps", { messages: [{ seq: 1, kind: "progress", text: "Looking at the page", at_ms: 1 }] }],
    ["a question card waiting for the owner", { status: "confirm", text: "May I open the page?" }],
  ];
  const ANSWERED: [string, Partial<AgentTurn>][] = [
    ["only its opening, while it still works", { messages: [{ seq: 1, kind: "reply", text: "Checking the clock first", at_ms: 1 }] }],
    ["a reply bubble while it still works", { messages: [{ seq: 1, kind: "reply", text: "First part", at_ms: 1 }] }],
    ["a picture while it still works", { messages: [{ seq: 1, kind: "media", text: '{"type":"image","id":"x.png"}', at_ms: 1 }] }],
    ["an answer without reply lines while it still works", { text: "Here it is" }],
    ["a page while it still works", { pages: [{ id: "p", title: "Plan", rev: 1, height: 320, source: "html", server: null, fallback: "" }] }],
    ["an answer, and the work is done", { status: "done", text: "Done" }],
    ["no bubble, and the work ended", { status: "done", text: "" }],
    ["a failure", { status: "error", text: "It failed." }],
  ];

  test.each(THINKING)("%s: 取消 and 編輯 are in its menu, and 取消 puts it back in the composer with what was being written", async (_name, more) => {
    const agent = mount([asked(8, { question: "message eight", ...more })]); await flush(); await pickMember(3);
    api.agentRetract.mockImplementation(async (session: string) => { rows = rows.filter(item => item.session_id !== session); });
    expect(menuOf(8)).toEqual(expect.arrayContaining(["edit", "cancel"]));
    typeInto("my own draft");
    pickMessage('[data-id="8"]', "cancel"); await flush();
    expect(api.agentRetract).toHaveBeenCalledExactlyOnceWith("s8", 3, 8);
    expect(document.querySelector('.thread [data-id="8"]')).toBeNull();
    expect(box().value).toBe("my own draft\n\nmessage eight");
    agent.hide();
  });

  test.each(ANSWERED)("%s: no 取消, and 編輯 opens its bubble", async (_name, more) => {
    const agent = mount([asked(8, { question: "message eight", ...more })]); await flush(); await pickMember(3);
    const picks = menuOf(8);
    expect(picks).toContain("edit");
    expect(picks).not.toContain("cancel");
    await editMessage(8);
    expect(field()!.value).toBe("message eight");
    expect(box().value).toBe("");
    expect(api.agentRetract).not.toHaveBeenCalled();
    agent.hide();
  });
});

describe("work that is under way while a message is edited", () => {
  const running = (): AgentTurn => turn(9, { question: "每天", source: "routine", route: "routine", status: "running", session_id: "run9", text: "" });
  const ended = (): AgentTurn => asked(8, { question: "message eight", status: "done" });
  const pressStop = (): void => $(".cmp-stop").click();

  test("Stop gives the queued words back to the composer while a message is edited in its bubble, and the edit is sent as the edit", async () => {
    const agent = mount([running(), ended()]); await flush(); await pickMember(3);
    typeInto("my own draft");
    await editMessage(8);
    api.agentStop.mockResolvedValue({ returned: [{ session_id: "queued1", text: "queued words", attachments: [] }] });
    pressStop(); await flush();
    expect(api.agentStop).toHaveBeenCalledWith("run9", 3, 9);
    expect(box().value).toBe("my own draft\n\nqueued words");
    expect(field()!.value).toBe("message eight");
    rows = rows.map(item => item.id === 9 ? { ...item, status: "done" } : item);
    typeIn(field()!, "eight, rewritten"); pressIn(field()!, "Enter"); await flush();
    expect(api.agentAskText).toHaveBeenCalledTimes(1);
    expect(api.agentAskText.mock.calls[0]![3]).toEqual(expect.objectContaining({ replaceTurnId: 8 }));
    expect(box().value).toBe("my own draft\n\nqueued words");
    expect(shown("eight, rewritten")).toBe(1);
    agent.hide();
  });

  test.each([["the conversation's own work first", true, ["run9", 3, 9]], ["what a side chat handed over when nothing else runs", false, ["side:c1:4:x", 3, 10]]] as const)(
    "Stop ends %s", async (_name, busy, stopped) => {
      const handed = turn(10, { question: "Write the note", scope: "exchange", route: "exchange", source: "side", status: "running", session_id: "side:c1:4:x", text: "" });
      const agent = mount([...(busy ? [running()] : []), handed, ended()]); await flush(); await pickMember(3);
      api.agentStop.mockResolvedValue({ returned: [] });
      pressStop(); await flush();
      expect(api.agentStop.mock.calls).toEqual([stopped]);
      agent.hide();
    });

  test("Escape in a bubble's editor leaves the editor and never stops the work under way; in the composer it stays the work's own", async () => {
    const agent = mount([running(), ended()]); await flush(); await pickMember(3);
    await editMessage(8);
    pressIn(field()!, "Escape"); await flush();
    expect(field()).toBeNull();
    expect($(".cmp-stop").dataset.cancelArmed).not.toBe("true");
    expect(api.agentStop).not.toHaveBeenCalled();
    box().focus();
    press("Escape"); await flush();
    expect($(".cmp-stop").dataset.cancelArmed).toBe("true");
    expect(api.agentRetract).not.toHaveBeenCalled();
    agent.hide();
  });

  test("the 編輯 in sight of a message its member is still thinking about opens its bubble: the words stay in the thread, the work goes on, and 送出 replaces the message where it stands", async () => {
    const agent = mount([asked(8, { question: "message eight", session_id: "run8" })]); await flush(); await pickMember(3);
    $('[data-id="8"] .owner-message [data-act="edit-message"]').click(); await flush();
    expect(field()!.value).toBe("message eight");
    expect(box().value).toBe("");
    expect(document.querySelectorAll('.thread .tn[data-id="8"][data-live="true"]').length).toBeGreaterThan(0);
    pressIn(field()!, "Escape"); await flush();
    expect(field()).toBeNull();
    expect(shown("message eight")).toBe(1);
    $('[data-id="8"] .owner-message [data-act="edit-message"]').click(); await flush();
    typeIn(field()!, "eight, rewritten"); pressIn(field()!, "Enter"); await flush();
    expect(api.agentAskText).toHaveBeenCalledExactlyOnceWith("eight, rewritten", [], 3, expect.objectContaining({ replaceTurnId: 8 }));
    expect(lines(8)).toBe(1);
    expect(shown("eight, rewritten")).toBe(1);
    expect(shown("message eight")).toBe(0);
    expect(box().value).toBe("");
    expect(api.agentStop).not.toHaveBeenCalled();
    expect(api.agentRetract).not.toHaveBeenCalled();
    agent.hide();
  });

  test("取消 on a running message keeps the words being written", async () => {
    const agent = mount([turn(9, { question: "later question", status: "running", session_id: "run9", text: "" }), asked(8, { question: "message eight" })]); await flush(); await pickMember(3);
    api.agentRetract.mockImplementation(async (session: string) => { rows = rows.filter(item => item.session_id !== session); });
    typeInto("my own draft");
    pickMessage('[data-id="9"]', "cancel"); await flush();
    expect(api.agentRetract).toHaveBeenCalledTimes(1);
    expect(box().value).toBe("my own draft\n\nlater question");
    agent.hide();
  });
});

test("取消 on an edit nothing answers yet shows the exchange before it again and gives the edit's words back", async () => {
  const before = asked(8, { question: "Plan Osaka", status: "done", session_id: "s8", messages: [{ seq: 1, kind: "reply", text: "Osaka plan", at_ms: 1 }], version: 2, versions: 2 });
  const agent = mount([asked(8, { question: "Plan Nara", session_id: "edit", version: 3, versions: 3 }), turn(7)]); await flush(); await pickMember(3);
  api.agentRetract.mockImplementation(async () => { rows = [before, turn(7)]; return { deleted: 1 }; });
  pickMessage('[data-id="8"]', "cancel"); await flush();
  expect(api.agentRetract).toHaveBeenCalledExactlyOnceWith("edit", 3, 8);
  expect([shown("Plan Nara"), shown("Plan Osaka")]).toEqual([0, 1]);
  expect($('.thread [data-id="8"] .ans').textContent).toContain("Osaka plan");
  expect($('.thread [data-id="8"] .msg-versions-count').textContent).toBe("2/2");
  expect(box().value).toBe("Plan Nara");
  agent.hide();
});

describe("the message being edited is gone from the conversation", () => {
  test.each(["a turn was removed", "the history was cleared"] as const)("%s: the editor closes, nothing is sent, and the composer keeps its own words", async what => {
    const agent = mount([asked(8, { question: "message eight" }), turn(7, { question: "message seven" })]); await flush(); await pickMember(3);
    typeInto("a half written draft");
    await editMessage(8);
    typeIn(field()!, "eight, rewritten");
    rows = what === "a turn was removed" ? rows.filter(item => item.id !== 8) : [];
    send({ type: "AgentTurn", turn_id: 8, member_id: 3 });
    await new Promise(resolve => setTimeout(resolve, 450)); await flush();
    expect(field()).toBeNull();
    expect(box().value).toBe("a half written draft");
    expect(api.agentAskText).not.toHaveBeenCalled();
    agent.hide();
  });

  test("a message that is still there keeps its editor and the words typed in it through the same read", async () => {
    const agent = mount([asked(8, { question: "message eight" })]); await flush(); await pickMember(3);
    await editMessage(8);
    typeIn(field()!, "eight, rewritten");
    rows = [turn(9, { question: "每天", source: "routine", route: "routine", prefix: "" }), ...rows];
    send({ type: "AgentTurn", turn_id: 9, member_id: 3 });
    await new Promise(resolve => setTimeout(resolve, 450)); await flush();
    expect(field()!.value).toBe("eight, rewritten");
    agent.hide();
  });
});

test("an edit of a split owner turn shows one pending bubble in the original message slot", async () => {
  const message = turn(8, { question: "Also test mobile", text: "Mobile passed." });
  const work = turn(7, { status: "done", text: "", messages: [
    { seq: 1, kind: "reply", text: "I will test the whole page.", at_ms: message.created_at_ms + 100, after_turn_id: 8 },
  ] });
  api.agentAskText.mockReturnValue(new Promise(() => {}));
  const agent = mount([message, work]); await flush(); await pickMember(3);
  try {
    expect(lines(8)).toBe(2);
    await editMessage(8);
    const input = $<HTMLTextAreaElement>("[data-edit-input]");
    input.value = "Also test tablet"; input.dispatchEvent(new Event("input", { bubbles: true }));
    $('[data-act="edit-send"]').click(); await flush();
    expect(shown("Also test tablet")).toBe(1);
    expect($(".thread").textContent?.indexOf("Also test tablet")).toBeLessThan($(".thread").textContent!.indexOf("I will test the whole page."));
    expect($(".thread").textContent).not.toContain("Mobile passed.");
  } finally { agent.hide(); }
});

describe("the actions of a message stand on the message, whatever it carries", () => {
  test.each(KINDS.map(kind => [kind.name, kind] as const))("%s", async (_name, kind) => {
    const agent = mount([turn(8, { ...kind.turn, reactions: undefined })]); await flush(); await pickMember(3);
    const message = $('.thread .tn[data-id="8"] .owner-message');
    expect(message.querySelectorAll(":scope > .message-actions")).toHaveLength(1);
    expect(message.querySelectorAll('[data-act="more-message"]')).toHaveLength(1);
    expect(message.querySelectorAll('[data-act="copy-message"]')).toHaveLength(1);
    const words = (kind.turn.question ?? "").trim() !== "";
    expect(message.querySelectorAll(".bubble")).toHaveLength(words ? 1 : 0);
    expect(message.querySelectorAll(".me-files + .bubble")).toHaveLength(words && kind.files.length ? 1 : 0);
    expect(message.querySelectorAll(".message-actions .message-actions, .me-files .message-actions, .bubble .message-actions")).toHaveLength(0);
    agent.hide();
  });

  test("a group room's own message offers no edit", () => {
    expect(messageActionsHTML(1, false, undefined, false)).not.toContain("data-owner-act");
    expect(messageActionsHTML(1, false, "own", true)).toContain('data-owner-act="own"');
  });
});

describe("only the most used actions stand beside a message; the rest wait in its right-click menu", () => {
  const inSight = (message: Element): (string | undefined)[] =>
    [...message.querySelectorAll<HTMLElement>(":scope > .message-actions > button:not([data-overflow], [hidden]), :scope > .ans-line > .message-actions:not(.part-actions) > button:not([data-overflow], [hidden])")].map(button => button.dataset.act);
  const rightClick = async (target: Element): Promise<HTMLElement[]> => {
    target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 2, clientX: 40, clientY: 40 }));
    target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 40, clientY: 40 }));
    await flush();
    return [...document.querySelectorAll<HTMLElement>("#app-popover [data-pick]")];
  };

  test("a reply has Copy and Read aloud in sight, and its reactions, 回覆 and 重新產生 in the menu", async () => {
    const stop = installContextMenus(document);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: vi.fn(async () => {}) }, configurable: true });
    const agent = mount([turn(8)]); await flush(); await pickMember(3);
    try {
      const reply = $('.tn[data-id="8"] .chat-message[data-reply]');
      expect(inSight(reply)).toEqual(["copy-message", "read-aloud"]);
      expect(reply.querySelector('[data-act="react-message"], [data-act="reply-message"]')).toBeNull();
      expect(reply.querySelector('[data-act="more-message"]')!.hasAttribute("data-overflow")).toBe(true);
      const picks = await rightClick(reply.querySelector(".message-text")!);
      expect(picks.map(item => item.dataset.pick)).toEqual(["reply", "copy", "regenerate"]);
      expect(document.querySelector("#app-popover .menu-reactions [data-lead]")).not.toBeNull();
      document.querySelector<HTMLElement>('#app-popover .menu-reactions [data-lead="👍"]')!.click(); await flush();
      expect(api.core).toHaveBeenCalledWith("agent.react", expect.objectContaining({ turn_id: 8, message_key: "reply", emoji: "👍", active: true }));
      closeMenu(); await flush();
      reply.querySelector<HTMLElement>('[data-act="copy-message"]')!.click(); await flush();
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith("回答 8");
    } finally { agent.hide(); stop(); }
  });

  test("a bubble's actions stand against its last line, so a narrower window that rewraps the words leaves them in place, and a picture keeps them centred", () => {
    const css = readFileSync(join(__dirname, "..", "agent.css"), "utf8");
    expect(css).toContain(".ans-line { display: flex; align-items: last baseline;");
    expect(css).toContain(".chat-message > .message-actions { grid-column: 2; grid-row: 1; align-self: end; }");
    expect(css).toContain(".chat-message:is([data-picture], [data-video]) > .message-actions { align-self: center; }");
  });

  test("each bubble of a reply has its own Copy on its line that copies only that bubble, the menu's 複製 copies the selected words or the bubble or table under the pointer, and 複製整則回覆 the whole reply", async () => {
    const stop = installContextMenus(document);
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const agent = mount([turn(8, { text: "第一段\n\n![圖](https://images.example/a.png)\n\n第二段\n\n| 欄 |\n| --- |\n| 格 |" })]); await flush(); await pickMember(3);
    try {
      const reply = $('.tn[data-id="8"] .chat-message[data-reply]');
      const lines = [...reply.querySelectorAll<HTMLElement>(":scope > .ans-line")];
      expect(lines.map(line => [...line.children].map(child => child.className))).toEqual([["ans", "message-actions"], ["ans", "message-actions part-actions"]]);
      expect(reply.querySelector(":scope > .message-actions")).toBeNull();
      expect(reply.querySelectorAll('.ans-line > .message-actions > [data-act="copy-message"] + [data-act="read-aloud"]')).toHaveLength(2);
      const bubbles = lines.map(line => line.querySelector<HTMLElement>(":scope > .ans")!);
      const copies = lines.map(line => line.querySelector<HTMLElement>(':scope > .message-actions [data-act="copy-message"]')!);
      copies[0].click(); await flush();
      expect(writeText).toHaveBeenLastCalledWith("第一段");
      copies[1].click(); await flush();
      expect(writeText).toHaveBeenLastCalledWith("第二段\n\n| 欄 |\n| --- |\n| 格 |");
      const picks = await rightClick(bubbles[1].querySelector(".message-text")!);
      expect(picks.map(item => item.dataset.pick)).toEqual(["reply", "copy", "copy-whole", "regenerate"]);
      picks.find(item => item.dataset.pick === "copy")!.click(); await flush();
      expect(writeText).toHaveBeenLastCalledWith("第二段\n\n| 欄 |\n| --- |\n| 格 |");
      (await rightClick(reply.querySelector(".message-table td")!)).find(item => item.dataset.pick === "copy")!.click(); await flush();
      expect(writeText).toHaveBeenLastCalledWith("欄\n格");
      (await rightClick(bubbles[0].querySelector(".message-text")!)).find(item => item.dataset.pick === "copy-whole")!.click(); await flush();
      expect(writeText).toHaveBeenLastCalledWith(expect.stringMatching(/^第一段[\s\S]*第二段[\s\S]*格 \|$/u));
      reply.querySelector<HTMLElement>('[data-act="more-message"]')!.click(); await flush();
      document.querySelector<HTMLElement>('#app-popover [data-pick="copy"]')!.click(); await flush();
      expect(writeText).toHaveBeenLastCalledWith("第一段");
      const words = bubbles[1].querySelector(".message-text")!.firstChild!.firstChild!, range = document.createRange();
      range.setStart(words, 1); range.setEnd(words, 3);
      getSelection()!.removeAllRanges(); getSelection()!.addRange(range);
      (await rightClick(bubbles[0].querySelector(".message-text")!)).find(item => item.dataset.pick === "copy")!.click(); await flush();
      expect(writeText).toHaveBeenLastCalledWith("二段");
      getSelection()!.removeAllRanges();
    } finally { agent.hide(); stop(); }
  });

  test("the owner can copy a code block or the exact message even when the block stands alone", async () => {
    const stop = installContextMenus(document);
    const writeText = vi.fn(async () => {}), write = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText, write }, configurable: true });
    const code = "```sh\necho one\n```", both = code + "\n\n```sh\necho two\n```";
    const agent = mount([turn(7, { question: code }), turn(8, { question: both })]); await flush(); await pickMember(3);
    try {
      for (const [id, text] of [[7, code], [8, both]] as const) {
        const block = $(`.tn[data-id="${id}"] .owner-message pre`);
        const items = await rightClick(block);
        expect(items.map(item => item.dataset.pick)).toContain("copy-whole");
        items.find(item => item.dataset.pick === "copy")!.click(); await flush();
        expect(writeText).toHaveBeenLastCalledWith("echo one");
        (await rightClick(block)).find(item => item.dataset.pick === "copy-whole")!.click(); await flush();
        expect(writeText).toHaveBeenLastCalledWith(text);
      }
      expect(write).not.toHaveBeenCalled();
    } finally { agent.hide(); stop(); }
  });

  test("an owner selection copies only selected plain text and the whole choice preserves literal event text", async () => {
    const stop = installContextMenus(document);
    const writeText = vi.fn(async () => {}), write = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText, write }, configurable: true });
    const question = "  A type  of **example**  ", literal = '{"type":"action","text":"Example"}';
    const agent = mount([turn(7, { question: literal }), turn(8, { question })]); await flush(); await pickMember(3);
    try {
      const paragraph = $('.tn[data-id="8"] .owner-message p');
      const range = document.createRange();
      range.setStart(paragraph.firstChild!, 2); range.setEnd(paragraph.firstChild!, 6);
      getSelection()!.removeAllRanges(); getSelection()!.addRange(range);
      (await rightClick(paragraph)).find(item => item.dataset.pick === "copy")!.click(); await flush();
      expect(writeText).toHaveBeenLastCalledWith("type");
      getSelection()!.removeAllRanges(); getSelection()!.addRange(range);
      (await rightClick(paragraph)).find(item => item.dataset.pick === "copy-whole")!.click(); await flush();
      expect(writeText).toHaveBeenLastCalledWith(question);
      $('.tn[data-id="7"] .owner-message [data-act="copy-message"]').click(); await flush();
      expect(writeText).toHaveBeenLastCalledWith(literal);
      expect(write).not.toHaveBeenCalled();
    } finally { getSelection()!.removeAllRanges(); agent.hide(); stop(); }
  });

  test("a private menu uses the words around a chart and treats the drawing alone as no selection", async () => {
    const stop = installContextMenus(document), writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const text = "Start here\n\n| Key | Cost |\n| --- | --- |\n| A | 80 |\n| B | 120 |\n\nfinish there";
    const agent = mount([turn(8, { text })]); await flush(); await pickMember(3);
    try {
      const reply = $('.tn[data-id="8"] .chat-message[data-reply]');
      reply.querySelector<HTMLElement>('[data-rich-act="table-chart"]')!.click();
      const [start, end] = reply.querySelectorAll(".message-text > p");
      const chart = reply.querySelector(".table-chart .chart-key")!;
      const range = document.createRange();
      range.setStart(start!.firstChild!, 6); range.setEnd(end!.firstChild!, 6);
      getSelection()!.removeAllRanges(); getSelection()!.addRange(range);
      (await rightClick(chart)).find(item => item.dataset.pick === "copy")!.click(); await flush();
      expect(writeText).toHaveBeenLastCalledWith("here\nfinish");
      getSelection()!.selectAllChildren(chart);
      const actions = await rightClick(start!);
      expect(actions.map(item => item.dataset.pick)).toEqual(["reply", "copy", "regenerate"]);
      actions.find(item => item.dataset.pick === "copy")!.click(); await flush();
      expect(writeText).toHaveBeenLastCalledWith(text);
    } finally { getSelection()!.removeAllRanges(); agent.hide(); stop(); }
  });

  test("a partial selection in one ordinary reply offers the whole reply and a full selection does not", async () => {
    const stop = installContextMenus(document);
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const agent = mount([turn(8, { text: "One two three" })]); await flush(); await pickMember(3);
    try {
      const paragraph = $('.tn[data-id="8"] .chat-message[data-reply] .message-text p');
      const range = document.createRange();
      range.setStart(paragraph.firstChild!, 4); range.setEnd(paragraph.firstChild!, 7);
      getSelection()!.removeAllRanges(); getSelection()!.addRange(range);
      const items = await rightClick(paragraph);
      items.find(item => item.dataset.pick === "copy-whole")!.click(); await flush();
      expect(writeText).toHaveBeenLastCalledWith("One two three");
      getSelection()!.removeAllRanges(); range.selectNodeContents(paragraph); getSelection()!.addRange(range);
      expect((await rightClick(paragraph)).map(item => item.dataset.pick)).toEqual(["reply", "copy", "regenerate"]);
    } finally { getSelection()!.removeAllRanges(); agent.hide(); stop(); }
  });

  test("in a reply of one bubble the menu copies the whole of it from the words, and offers both the table and the whole reply from the table", async () => {
    const stop = installContextMenus(document);
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const agent = mount([turn(8, { text: "前言\n\n| 欄 |\n| --- |\n| 格 |" })]); await flush(); await pickMember(3);
    try {
      const reply = $('.tn[data-id="8"] .chat-message[data-reply]');
      const fromWords = await rightClick(reply.querySelector(".message-text > p, .message-text > :first-child")!);
      expect(fromWords.map(item => item.dataset.pick)).toEqual(["reply", "copy", "regenerate"]);
      fromWords.find(item => item.dataset.pick === "copy")!.click(); await flush();
      expect(writeText).toHaveBeenLastCalledWith("前言\n\n| 欄 |\n| --- |\n| 格 |");
      const fromTable = await rightClick(reply.querySelector(".message-table td")!);
      expect(fromTable.map(item => item.dataset.pick)).toEqual(["reply", "copy", "copy-whole", "regenerate"]);
      fromTable.find(item => item.dataset.pick === "copy-whole")!.click(); await flush();
      expect(writeText).toHaveBeenLastCalledWith("前言\n\n| 欄 |\n| --- |\n| 格 |");
      (await rightClick(reply.querySelector(".message-table td")!)).find(item => item.dataset.pick === "copy")!.click(); await flush();
      expect(writeText).toHaveBeenLastCalledWith("欄\n格");
    } finally { agent.hide(); stop(); }
  });

  test("a reply that opens with a table is one bubble with one Copy and Read aloud beside it, and its table keeps its own Copy", async () => {
    const agent = mount([turn(8, { text: "| 欄 |\n| --- |\n| 格 |\n\n說明" })]); await flush(); await pickMember(3);
    try {
      const reply = $('.tn[data-id="8"] .chat-message[data-reply]');
      expect(reply.querySelector(':scope > .message-actions [data-act="copy-message"]')).toBeNull();
      expect(reply.querySelector('.message-table [data-rich-act="copy-table"]')).not.toBeNull();
      expect(reply.querySelectorAll(":scope > .ans-line")).toHaveLength(1);
      expect(reply.querySelectorAll(':scope > .ans-line > .message-actions > [data-act="copy-message"] + [data-act="read-aloud"]')).toHaveLength(1);
      expect(reply.querySelector(':scope > .message-actions [data-act="read-aloud"]')).toBeNull();
    } finally { agent.hide(); }
  });

  test("pointing at a map row puts 關於「X」 above the composer without sending it or touching the words already typed, the tag can be removed, and Enter sends it with the words", async () => {
    const map = { title: "健身房", points: [{ label: "家", kind: "home", lat: 24.16, lng: 120.64 }, { label: "健身房 B", kind: "pin", lat: 24.15, lng: 120.66, line: "06:00–23:00", from: [{ label: "家", km: 2.2 }] }] };
    const agent = mount([turn(8, { text: "這兩間最近\n\n```map\n" + JSON.stringify(map) + "\n```" })]); await flush(); await pickMember(3);
    try {
      typeInto("哪一間有游泳池");
      api.agentAskText.mockClear();
      $('.tn[data-id="8"] .message-map .map-row:nth-child(2) .map-from').click(); await flush();
      expect(api.agentAskText).not.toHaveBeenCalled();
      expect(box().value).toBe("哪一間有游泳池");
      expect($(".cmp-quote .message-quote").getAttribute("aria-label")).toBe("關於『健身房 B』");
      expect($(".cmp-quote .quote-text").textContent).toBe("1. 健身房 B — 06:00–23:00 · 家 2.2 km");
      $('.cmp-quote [data-act="remove-quote"]').click(); await flush();
      expect(document.querySelector<HTMLElement>(".cmp-quote")!.hidden).toBe(true);
      $('.tn[data-id="8"] .map-mark[data-point="健身房 B"] > circle').dispatchEvent(new MouseEvent("click", { bubbles: true })); await flush();
      press("Enter"); await flush();
      expect(api.agentAskText).toHaveBeenCalledWith("哪一間有游泳池", expect.anything(), 3, expect.objectContaining({ quote: { text: "1. 健身房 B — 06:00–23:00 · 家 2.2 km", author: "關於『健身房 B』" } }));
    } finally { agent.hide(); }
  });

  test("a sent quote of a map row, a chart's bar, a board card or a table chart's bar jumps back to the reply it came from", async () => {
    const fenced = (kind: string, data: unknown): string => "```" + kind + "\n" + JSON.stringify(data) + "\n```";
    const reply = ["比較如下", fenced("map", { title: "健身房", points: [{ label: "家", kind: "home", lat: 24.16, lng: 120.64 }, { label: "健身房 B", kind: "pin", lat: 24.15, lng: 120.66, line: "06:00–23:00", from: [{ label: "家", km: 2.2 }] }] }),
      fenced("chart", { type: "bar", title: "人數", units: "人", labels: ["一", "二"], series: [{ name: "上午", values: [3, 4] }, { name: "下午", values: [5, 6] }] }),
      fenced("board", { columns: [{ title: "待辦", cards: [{ title: "訂位", line: "四人", owner: "小明" }] }] }),
      "| 店 | 價錢 |\n| --- | --- |\n| 甲 | 988 |\n| 乙 | 1,288 |"].join("\n\n");
    let agent = mount([turn(8, { text: reply })]); await flush(); await pickMember(3);
    const quotes: { text: string; author: string }[] = [];
    for (const part of [".message-map .map-row:nth-child(2)", ".message-chart rect:nth-of-type(4)", ".board-card", ".table-chart rect"]) {
      $(`.tn[data-id="8"] ${part}`).dispatchEvent(new MouseEvent("click", { bubbles: true })); await flush();
      quotes.push({ text: $(".cmp-quote .quote-text").textContent!, author: $(".cmp-quote .message-quote").getAttribute("aria-label")! });
    }
    expect(quotes.map(quote => quote.text)).toEqual(["1. 健身房 B — 06:00–23:00 · 家 2.2 km", "二: 上午 4 人; 下午 6 人", "訂位 — 四人 (小明)", "甲, 988"]);
    agent.hide(); agent.el.remove();
    agent = mount([...quotes.map((quote, i) => turn(9 + i, { question: `第 ${i + 1} 個問題`, text: "好", quote })).reverse(), turn(8, { text: reply })]); await flush(); await pickMember(3);
    try {
      const scrolled = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
      for (const [i] of quotes.entries()) {
        scrolled.mockClear();
        $(`.tn[data-id="${9 + i}"] [data-act="jump-quote"]`).click(); await flush();
        expect((scrolled.mock.contexts[scrolled.mock.contexts.length - 1] as HTMLElement | undefined)?.closest<HTMLElement>(".tn")?.dataset.id).toBe("8");
      }
    } finally { agent.hide(); }
  });

  test("a quote spanning a disclosure finds rendered words in a reply or owner message", async () => {
    const disclosure = "First\n\n<details><summary>**More**</summary>\n\nThe *answer*\n</details>\n\nLast";
    const quotes = ["FirstMoreThe answer", "First\nMore\nThe answer\nLast", "First\nMore\nLast", "Owner\nMore\nThe answer"].map(text => ({ text, author: "Example" }));
    const agent = mount([...quotes.map((quote, i) => turn(9 + i, { quote })).reverse(), turn(8, { text: disclosure }), turn(7, { question: disclosure.replace("First", "Owner") })]);
    await flush(); await pickMember(3);
    try {
      const scrolled = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
      for (const [i, id] of ["8", "8", "8", "7"].entries()) {
        scrolled.mockClear();
        $(`.tn[data-id="${9 + i}"] [data-act="jump-quote"]`).click(); await flush();
        expect((scrolled.mock.contexts[scrolled.mock.contexts.length - 1] as HTMLElement | undefined)?.closest<HTMLElement>(".tn")?.dataset.id).toBe(id);
      }
    } finally { agent.hide(); }
  });

  test("a sent quote that runs over cells of a table or over paragraphs jumps back to the reply it came from", async () => {
    const reply = "先看比較\n\n| 店 | 價錢 |\n| --- | --- |\n| 甲 | 988 |\n| 乙 | 1,288 |\n\n甲比較便宜。";
    const quotes = ["甲\t988\n乙\t1,288", "先看比較\n\n店\t價錢"].map(text => ({ text, author: "小晴" }));
    const agent = mount([...quotes.map((quote, i) => turn(9 + i, { question: `第 ${i + 1} 個問題`, text: "好", quote })).reverse(), turn(8, { text: reply }), turn(7, { text: "別的事" })]); await flush(); await pickMember(3);
    try {
      const scrolled = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
      for (const [i] of quotes.entries()) {
        scrolled.mockClear();
        $(`.tn[data-id="${9 + i}"] [data-act="jump-quote"]`).click(); await flush();
        expect((scrolled.mock.contexts[scrolled.mock.contexts.length - 1] as HTMLElement | undefined)?.closest<HTMLElement>(".tn")?.dataset.id).toBe("8");
      }
    } finally { agent.hide(); }
  });

  test.each([
    { source: "table", prior: false, reads: 0, id: 149 },
    { source: "prose", prior: true, reads: 1, id: 100 },
    { source: "prose", prior: false, reads: 1, id: 149 },
  ])("a quote in a loaded $source with earlier table $prior reads $reads older pages", async ({ source, prior, reads, id }) => {
    const text = "| Part | Cost |\n| --- | --- |\n| Frame | 120 |\n| Wheels | 80 |";
    const quote = { text: "Frame\t120\nWheels\t80", author: "Teacher" };
    const agent = mount([turn(150, { quote }), turn(149, { text: source === "table" ? text : "Frame 120 | Wheels 80" }),
      ...Array.from({ length: 48 }, (_, i) => turn(148 - i))]);
    await flush(); await pickMember(3);
    try {
      const scrolled = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
      api.agentHistoryList.mockClear().mockImplementation(async ({ before_id }) => ({
        turns: before_id === 101 ? [turn(100, prior ? { text } : {}), ...Array.from({ length: 49 }, (_, i) => turn(99 - i))] : [],
      }));
      $('.tn[data-id="150"] [data-act="jump-quote"]').click(); await flush();
      expect(api.agentHistoryList).toHaveBeenCalledTimes(reads);
      expect((scrolled.mock.contexts[scrolled.mock.contexts.length - 1] as HTMLElement).closest<HTMLElement>(".tn")?.dataset.id).toBe(String(id));
    } finally { agent.hide(); }
  });

  test("a form has no Copy of its own, and the menu's 複製 over it copies its source", async () => {
    const stop = installContextMenus(document);
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const board = { columns: [{ title: "待辦", cards: [{ title: "訂位" }] }] };
    const agent = mount([turn(8, { text: "清單如下\n\n```board\n" + JSON.stringify(board) + "\n```" })]); await flush(); await pickMember(3);
    try {
      const reply = $('.tn[data-id="8"] .chat-message[data-reply]');
      expect(reply.querySelector(".message-board .rich-head, .message-board [data-rich-act]")).toBeNull();
      (await rightClick(reply.querySelector(".message-board .board-column h4")!)).find(item => item.dataset.pick === "copy")!.click(); await flush();
      expect(writeText).toHaveBeenLastCalledWith(JSON.stringify(board));
    } finally { agent.hide(); stop(); }
  });

  test("the owner's last message has Copy and 編輯 in sight, an earlier one Copy alone, and 編輯 opens its editor", async () => {
    const stop = installContextMenus(document);
    const agent = mount([turn(9), turn(8)]); await flush(); await pickMember(3);
    try {
      const last = $('.tn[data-id="9"] .owner-message'), earlier = $('.tn[data-id="8"] .owner-message');
      expect(inSight(last)).toEqual(["copy-message", "edit-message"]);
      expect(inSight(earlier)).toEqual(["copy-message"]);
      const picks = await rightClick(earlier.querySelector(".message-text")!);
      expect(picks.map(item => item.dataset.pick)).toEqual(["reply", "copy"]);
      expect(document.querySelector("#app-popover .menu-reactions [data-lead]")).not.toBeNull();
      closeMenu(); await flush();
      $('.tn[data-id="9"] .owner-message [data-act="edit-message"]').click(); await flush();
      expect($<HTMLTextAreaElement>('.tn[data-id="9"] [data-edit-input]').value).toBe("問題 9");
      expect(composerNow().text).toBe("");
    } finally { agent.hide(); stop(); }
  });

  test("編輯 leaves the last message once the owner sends another, and that message is not drawn again", async () => {
    const agent = mount([turn(9)]); await flush(); await pickMember(3);
    try {
      const before = $('.tn[data-id="9"] .owner-message');
      expect(inSight(before)).toEqual(["copy-message", "edit-message"]);
      typeInto("下一個問題"); press("Enter"); await flush();
      expect($('.tn[data-id="9"] .owner-message')).toBe(before);
      expect(inSight(before)).toEqual(["copy-message"]);
      expect(inSight($('.tn[data-id="10"] .owner-message'))).toEqual(["copy-message", "edit-message"]);
    } finally { agent.hide(); }
  });

  test("a message's ⋯ is never drawn: it stays for the right click and the menu key", () => {
    const hidden = readFileSync(join(__dirname, "..", "styles.css"), "utf8").split("\n").find(line => /\)\[data-overflow\]:not\(\.modal-scrim \[data-overflow\]\) \{ display: none; \}/.test(line));
    expect(hidden).toContain('[data-act="more-message"]');
  });
});

const rewindMenu = async (id: number): Promise<HTMLButtonElement | null> => {
  $(`.tn[data-id="${id}"] .owner-message [data-act="more-message"]`).click();
  await flush();
  return document.querySelector('#app-popover [data-pick="rewind"]');
};

test("going back confirms the visible tail and returns the earlier draft after the typed words without sending", async () => {
  const earlier = turn(9, { conversation_id: 83, rewind_candidate: true, read_id: 11 });
  const agent = mount([turn(10, { route: "owner_input" }), earlier, turn(8, { rewind_candidate: true, read_id: 12 })]);
  await flush(); await pickMember(3);
  expect(await rewindMenu(8)).toBeNull(); closeMenu();
  expect(await rewindMenu(10)).toBeNull(); closeMenu();
  typeInto("In progress");
  const action = await rewindMenu(9);
  expect(action?.textContent).toContain(t("chat.rewind"));
  expect(action?.classList.contains("danger")).toBe(true);
  action!.click(); await flush();
  expect($(".mb-confirm").textContent).toContain(t("chat.rewindConfirm"));
  expect(api.core).not.toHaveBeenCalledWith("agent.history.rewind", expect.anything());
  $('[data-dlg="cancel"]').click(); await flush();
  expect(box().value).toBe("In progress");
  (await rewindMenu(9))!.click(); await flush();
  const original = api.core.getMockImplementation()!;
  api.core.mockImplementation(async (method, params) => {
    if (method === "attachments.info") return { mime: "text/csv", size: 6 };
    if (method !== "agent.history.rewind") return original(method, params);
    rows = [rows[0]!];
    return { draft: { text: "Original words", attachments: [{ id: id(4, "csv"), name: "r.csv", mime: "text/csv" }], quote: { author: "Writer", text: "A quote" } } };
  });
  $('[data-dlg="delete"]').click(); await flush();
  expect(api.core).toHaveBeenCalledWith("agent.history.rewind", { member_id: 3, conversation_id: 83, turn_id: 9, expected_last_turn_id: 8, expected_last_position: 12 });
  expect(composerNow()).toEqual({ text: "In progress\n\nOriginal words", chips: ["r.csv"], quote: "A quote" });
  expect(document.activeElement).toBe(box());
  expect(lines(9) + lines(8)).toBe(0);
  expect(api.agentAskText).not.toHaveBeenCalled();
  agent.hide();
});

test.each([["running", "chat.rewindBusy"], ["reminder", "chat.rewindReminder"], ["shared", "chat.rewindShared"], ["changed", "chat.rewindChanged"]] as const)(
  "a refused rewind says why and keeps the conversation and composer %s", async (reason, words) => {
  const agent = mount([turn(9, { rewind_candidate: true }), turn(8, { conversation_id: 83, rewind_candidate: true })]);
  await flush(); await pickMember(3);
  const notice = vi.spyOn(toaster, "info");
  const original = api.core.getMockImplementation()!;
  api.core.mockImplementation(async (method, params) => {
    if (method === "agent.history.rewind") throw new Error(`[1003] ${reason}`);
    return original(method, params);
  });
  typeInto("Kept words");
  (await rewindMenu(8))!.click(); await flush();
  $('[data-dlg="delete"]').click(); await flush();
  expect(notice).toHaveBeenCalledWith(t(words));
  expect(box().value).toBe("Kept words");
  expect(lines(8) + lines(9)).toBeGreaterThan(0);
  agent.hide();
});

test("no earlier message offers Go back while a message is being edited in its bubble", async () => {
  const agent = mount([turn(9, { rewind_candidate: true }), turn(8, { conversation_id: 83, rewind_candidate: true })]);
  await flush(); await pickMember(3);
  expect(await rewindMenu(8)).not.toBeNull(); closeMenu();
  $('[data-id="9"] .owner-message [data-act="edit-message"]').click(); await flush();
  expect(await rewindMenu(8)).toBeNull(); closeMenu();
  agent.hide();
});

test.each(["turn", "task", "handoff", "recording"])("Go back is disabled with its reason while work the thread shows runs %s", async kind => {
  const handoff = { task_id: 72, member_id: 2, member_name: "Colleague", state: "running", mode: "work", evidence: [], source_turn_id: 10, work_turn_id: 12,
    from_member_id: 3, stage_id: "work", reason: null, created_at_ms: 0, ready_at_ms: 0, dispatch_policy: "immediate", result: "" };
  const work = kind === "turn" ? asked(10) : kind === "handoff" ? turn(10, { handoffs: [handoff] as AgentTurn["handoffs"] })
    : kind === "task" ? turn(10, { route: "delegate", task: { id: 7, state: "running", started_at_ms: 1, finished_at_ms: null } }) : turn(10);
  const agent = mount([work, turn(9, { rewind_candidate: true }), turn(8, { conversation_id: 83, rewind_candidate: true })], "toggle");
  await flush(); await pickMember(3);
  if (kind === "recording") listen();
  const action = await rewindMenu(8);
  expect(action?.disabled).toBe(true);
  expect(action?.textContent).toContain(t("chat.rewindBusy"));
  closeMenu(); agent.hide();
});

test("work that starts before Go back is confirmed refuses it without asking the core", async () => {
  const agent = mount([turn(9, { rewind_candidate: true }), turn(8, { conversation_id: 83, rewind_candidate: true })]);
  await flush(); await pickMember(3);
  const notice = vi.spyOn(toaster, "info");
  (await rewindMenu(8))!.click(); await flush();
  rows = [asked(10), ...rows];
  send({ type: "AgentTurn", turn_id: 10, member_id: 3 });
  await new Promise(resolve => setTimeout(resolve, 450)); await flush();
  $('[data-dlg="delete"]').click(); await flush();
  expect(notice).toHaveBeenCalledWith(t("chat.rewindBusy"));
  expect(api.core).not.toHaveBeenCalledWith("agent.history.rewind", expect.anything());
  agent.hide();
});

test("an editor still loading its files does not open once Go back starts", async () => {
  const big = { id: "f9", name: "a.csv", mime: "text/csv", size: 5 * 1024 * 1024 };
  const agent = mount([turn(9, { rewind_candidate: true, attachments: [big] }), turn(8, { conversation_id: 83, rewind_candidate: true })]);
  await flush(); await pickMember(3);
  const original = api.core.getMockImplementation()!;
  let loaded: (value: unknown) => void = () => {};
  api.core.mockImplementation(async (method, params) => method === "attachments.info" ? new Promise(resolve => { loaded = resolve; })
    : method === "agent.history.rewind" ? { draft: { text: "問題 8", attachments: [], quote: null } } : original(method, params));
  $('[data-id="9"] .owner-message [data-act="edit-message"]').click(); await flush();
  (await rewindMenu(8))!.click(); await flush();
  $('[data-dlg="delete"]').click(); await flush();
  loaded({ mime: "text/csv", size: big.size }); await flush();
  expect(document.querySelector('[data-act="edit-send"]')).toBeNull();
  agent.hide();
});

test.each(["shown", "hidden"])("a message read after a full page of later ones leaves the thread when going back to it %s", async page => {
  const kept = Array.from({ length: 50 }, (_, index) => turn(51 - index));
  const agent = mount([turn(53, { rewind_candidate: true, read_id: 53 }), turn(1, { rewind_candidate: true, read_id: 52 }), ...kept]);
  await flush(); await pickMember(3);
  const original = api.core.getMockImplementation()!;
  api.core.mockImplementation(async (method, params) => {
    if (method !== "agent.history.rewind") return original(method, params);
    rows = kept;
    if (page === "hidden") agent.hide();
    return { draft: { text: "問題 1", attachments: [], quote: null } };
  });
  (await rewindMenu(1))!.click(); await flush();
  $('[data-dlg="delete"]').click(); await flush();
  if (page === "hidden") { agent.show(); await flush(); }
  expect(document.querySelector('.tn[data-id="1"]')).toBeNull();
  expect(document.querySelector('.tn[data-id="53"]')).toBeNull();
  expect(document.querySelector('.tn[data-id="51"]')).not.toBeNull();
  agent.hide();
});

test("no bubble editor opens while a confirmed go back runs", async () => {
  const agent = mount([turn(9, { rewind_candidate: true }), turn(8, { conversation_id: 83, rewind_candidate: true })]);
  await flush(); await pickMember(3);
  const original = api.core.getMockImplementation()!;
  let release: (value: unknown) => void = () => {};
  api.core.mockImplementation(async (method, params) => method === "agent.history.rewind"
    ? new Promise(resolve => { release = resolve; }) : original(method, params));
  (await rewindMenu(8))!.click(); await flush();
  $('[data-dlg="delete"]').click(); await flush();
  $('[data-id="9"] .owner-message [data-act="edit-message"]').click(); await flush();
  expect(document.querySelector('[data-act="edit-send"]')).toBeNull();
  expect(await rewindMenu(8)).toBeNull(); closeMenu();
  release({ draft: { text: "問題 8", attachments: [], quote: null } }); await flush();
  expect(box().value).toContain("問題 8");
  agent.hide();
});

test("a refused cancellation says the member already read the message, before any refresh shows it", async () => {
  const agent = mount([asked(7), turn(8, { status: "queued", text: "" })]);
  await flush(); await pickMember(3);
  const notice = vi.spyOn(toaster, "info");
  api.agentRetract.mockResolvedValue({ deleted: 0, read: true });
  $('.tn[data-id="8"] .queued-actions [data-act="cancel-message"]').click(); await flush();
  const name = LIST.members[1]!.name;
  expect(notice).toHaveBeenCalledWith(t("agent.readCannotCancel", { name }));
  agent.hide();
});

test("a cancellation refused for another reason does not say the message was read", async () => {
  const agent = mount([asked(7), turn(8, { status: "queued", text: "" })]);
  await flush(); await pickMember(3);
  const notice = vi.spyOn(toaster, "info");
  api.agentRetract.mockResolvedValue({ deleted: 0 });
  $('.tn[data-id="8"] .queued-actions [data-act="cancel-message"]').click(); await flush();
  expect(notice).not.toHaveBeenCalledWith(t("agent.readCannotCancel", { name: LIST.members[1]!.name }));
  agent.hide();
});

describe("the bubble stays where it stands while it is edited", () => {
  const frame = (): Promise<unknown> => new Promise(requestAnimationFrame);
  const nativeRemove = Element.prototype.remove, nativeScroll = HTMLElement.prototype.scrollIntoView;
  afterEach(() => { HTMLElement.prototype.scrollIntoView = nativeScroll; });

  async function laidOut(last: number, extra = 60) {
    vi.stubGlobal("IntersectionObserver", undefined);
    const agent = mount([8, 7, 6, 5, 4, 3, 2, 1].map(n => turn(n, { question: `message ${n}` })));
    await flush(); await pickMember(3); await frame();
    const scroller = $<HTMLElement>(".ra-scroll");
    const height = (node: Element): number => node.matches(".tn-command") ? 40 :
      (node.getAttribute("data-id") === "8" ? last : 400) + (node.querySelector("[data-msg-editor]") ? extra : 0) +
      (node.matches('[data-version="2"]') ? 20 : 0);
    const turns = (): Element[] => [...scroller.querySelectorAll(".thread > .tn")];
    const total = (): number => turns().reduce((sum, node) => sum + height(node), 0);
    let at = 0;
    Object.defineProperties(scroller, {
      clientHeight: { configurable: true, value: 600 }, clientWidth: { configurable: true, value: 800 },
      scrollHeight: { configurable: true, get: total },
      scrollTop: { configurable: true, get: () => at, set: (value: number) => { at = Math.max(0, Math.min(value, total() - 600)); } },
    });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this === scroller) return new DOMRect(0, 0, 800, 600);
      const own = this.closest(".thread > .tn");
      if (!own) return new DOMRect();
      let top = -at;
      for (const node of turns()) { if (node === own) break; top += height(node); }
      return new DOMRect(0, this.matches(".bubble") ? top + 20 : top, 800, this === own ? height(own) : 40);
    });
    vi.spyOn(Element.prototype, "remove").mockImplementation(function (this: Element) {
      const redrawn = this.matches(".thread > .tn");
      nativeRemove.call(this);
      if (redrawn) at = Math.max(0, Math.min(at, total() - 600 - 870));
    });
    const read = async (top: number): Promise<void> => { scroller.scrollTop = top; scroller.dispatchEvent(new Event("scroll")); await frame(); };
    const bubble = (): number => $('.thread .tn[data-id="8"] .owner-message .bubble').getBoundingClientRect().top;
    const cancel = async (): Promise<void> => { $('.thread [data-act="edit-cancel"]').click(); await flush(); await frame(); };
    return { agent, scroller, read, bubble, cancel };
  }

  test("opening and cancelling the editor keep the bubble's top on its pixel in the middle of a conversation", async () => {
    const { agent, scroller, read, bubble, cancel } = await laidOut(1000);
    await read(2520);
    const before = bubble();
    await editMessage(8); await frame();
    expect(field()).not.toBeNull();
    expect([bubble(), scroller.scrollTop]).toEqual([before, 2520]);
    await cancel();
    expect(field()).toBeNull();
    expect([bubble(), scroller.scrollTop]).toEqual([before, 2520]);
    agent.hide();
  });

  test("opening and cancelling the editor keep the bubble's top on its pixel at the end, where following stops for the editor and comes back", async () => {
    const { agent, scroller, read, bubble, cancel } = await laidOut(400);
    await read(2600);
    expect(richScrollFollows(scroller)).toBe(true);
    const before = bubble();
    await editMessage(8); await frame();
    expect([bubble(), scroller.scrollTop, richScrollFollows(scroller)]).toEqual([before, 2600, false]);
    await cancel();
    expect([bubble(), scroller.scrollTop, richScrollFollows(scroller)]).toEqual([before, 2600, true]);
    agent.hide();
  });

  test.each([0, 120])("sending an edit above a running command restores following only from the end (gap %i)", async gap => {
    api.agentHistoryList.mockImplementation(async (query: { member_id?: number }) =>
      ({ turns: query.member_id === 3 ? rows.slice() : [], commands: [{ id: 1, description: "Checking" }] }));
    const { agent, scroller, read } = await laidOut(400);
    try {
      const bottom = () => scroller.scrollHeight - scroller.clientHeight;
      const before = bottom() - gap;
      await read(before);
      expect(richScrollFollows(scroller)).toBe(!gap);
      await editMessage(8); await frame();
      expect(richScrollFollows(scroller)).toBe(false);
      api.agentAskText.mockImplementationOnce(async (question: string, _files: unknown[], _member: number, options: { requestId: string }) => {
        rows[0] = turn(8, { question, session_id: options.requestId, versions: 2, version: 2, text: "Updated reply" });
      });
      await finish("sent", 8, { words: "Revised question" }); await frame();
      expect(document.querySelector(".thread .tn-command")).not.toBeNull();
      expect($(".thread").textContent).toContain("Updated reply");
      expect([scroller.scrollTop, richScrollFollows(scroller)]).toEqual([gap ? before : bottom(), !gap]);
      rows = [turn(9, { question: "Check", source: "routine", route: "routine", text: "One more detail" }), ...rows];
      send({ type: "AgentTurn", turn_id: 9, member_id: 3 });
      await vi.waitFor(() => {
        if (gap) expect(scroller.dataset.windowLater).toBe("1");
        else expect(scroller.querySelector('.thread .tn[data-id="9"]')?.textContent).toContain("One more detail");
      });
      await frame();
      expect([scroller.scrollTop, richScrollFollows(scroller)]).toEqual([gap ? before : bottom(), !gap]);
      if (!gap) expect($(".thread .tn-command").getBoundingClientRect().bottom).toBe(600);
    } finally { agent.hide(); }
  });

  test("an editor whose buttons would lie under the message box is scrolled only as far as needed and stays there", async () => {
    const { agent, scroller, read } = await laidOut(400);
    await read(2600);
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      if (this.matches("[data-msg-editor]")) scroller.scrollTop += Math.max(0, this.closest(".tn")!.getBoundingClientRect().bottom - 520);
    };
    await editMessage(8);
    const needed = scroller.scrollTop;
    await frame(); await frame();
    expect([needed, scroller.scrollTop]).toEqual([2660, 2660]);
    agent.hide();
  });
});
