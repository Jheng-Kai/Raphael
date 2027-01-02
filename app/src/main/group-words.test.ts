// @vitest-environment happy-dom
import { recording } from "./test-support/voice";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AppContext, Member, RoomMessage } from "./types";

const api = vi.hoisted(() => Object.fromEntries([
  "membersList", "roomsCreate", "roomsList", "roomMessages", "roomSend", "roomsDelete", "roomsUpdate", "roomStop", "composerVoice", "core",
  "pagesOpen", "pagesViewing", "ownerQuestionBring", "openTeamFile", "agentSent",
].map(name => [name, vi.fn()])));
vi.mock("./api", () => api);

import { configureRooms, createRoomPane, clearRoomSelection } from "./group-chats";
import { setLocale } from "./i18n";

const member = (id: number, name: string): Member => ({
  id, name, role: "", instructions: "", avatar: "", group_id: null, model: "", tools: null, position: id, created: 0,
  unread: false, waiting: false, preview: "", last_at: null, chief: id === 1,
});
const message = (id: number, member_id: number | null, text: string): RoomMessage => ({
  id, room_id: 1, member_id, text, created: id, request_id: null, reply_to: null, turn_id: null, status: "done",
});
const flush = async (): Promise<void> => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
const $ = <T extends HTMLElement>(query: string): T => document.querySelector<T>(query)!;
const room = (): HTMLTextAreaElement => $<HTMLTextAreaElement>("#room-message");
const side = (): HTMLTextAreaElement => $<HTMLTextAreaElement>(".room-side-thread .cmp-input");
const write = (input: HTMLTextAreaElement, words: string): void => { input.value = words; input.dispatchEvent(new Event("input", { bubbles: true })); };
const submit = async (input: HTMLTextAreaElement): Promise<void> => { input.closest("form")!.requestSubmit(); await flush(); };
const attach = async (place: string, name: string): Promise<void> => {
  const picker = $<HTMLInputElement>(`${place} .cmp-picker`);
  Object.defineProperty(picker, "files", { value: [new File(["figures"], name, { type: "text/plain" })], configurable: true });
  picker.dispatchEvent(new Event("change")); await flush();
};
const files = (place: string): string[] => [...document.querySelectorAll(`${place} .cmp-chip-t`)].map(chip => chip.textContent ?? "");
const notice = (): HTMLElement | null => document.querySelector(".composer-failure");
const retry = async (): Promise<void> => { $(".composer-failure [data-card-retry]").click(); await flush(); };
const sends = (): unknown[][] => api.roomSend.mock.calls.map(([id, text, , , files, quote, thread]) => [id, text, (files as unknown[]).length, quote, thread]);
const open = async (id: number): Promise<void> => { await view.open(id); await flush(); };
const openThread = async (): Promise<void> => { $('[data-room-act="thread"][data-message="12"]').click(); await flush(); };
const speak = async (place: string): Promise<void> => {
  const mic = $<HTMLButtonElement>(`${place} .cmp-voice`);
  mic.click(); voice.send({ phase: "listening" }); await flush();
  mic.click(); voice.send({ phase: "processing" }); await flush();
  expect(api.composerVoice).toHaveBeenCalledOnce();
};
const held = <T>(): { promise: Promise<T>; resolve(value: T): void; reject(error: Error): void } => {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  return { promise: new Promise<T>((yes, no) => { resolve = yes; reject = no; }), resolve: value => resolve(value), reject: error => reject(error) };
};
const SAID = "Let us move the launch to the third of March and tell the printer today";
const GROUP = ".au-room-pane > .ra-stage", THREAD = ".room-side-thread";
let view: ReturnType<typeof createRoomPane>;
let threadId = 3;
let voice: ReturnType<typeof recording>;

beforeEach(async () => {
  setLocale("en"); localStorage.clear(); document.body.innerHTML = ""; threadId++;
  for (const fn of Object.values(api)) fn.mockReset();
  voice = recording();
  api.composerVoice.mockImplementation(voice.open);
  api.membersList.mockImplementation(async () => ({ members: [member(1, "Alice"), member(2, "Bob")], groups: [], team_context: { primary_id: 1 } }));
  api.roomsList.mockImplementation(async () => ({ rooms: [1, 2].map(id => ({ id, name: `Group ${id}`, member_ids: [1, 2], group_id: null, created: 1, is_team: 0 })) }));
  api.roomMessages.mockImplementation(async (_room: number, _before?: number, thread?: number) =>
    thread === undefined ? { messages: [message(11, 1, "Shall we ship?"), message(12, 2, "The figures are ready")] } : { parent: message(12, 2, "The figures are ready"), messages: [] });
  api.roomSend.mockImplementation(async () => ({ message_id: 20, duplicate: false }));
  api.roomStop.mockResolvedValue({ stopped: true }); api.roomsUpdate.mockResolvedValue({}); api.agentSent.mockResolvedValue([]);
  api.core.mockImplementation(async (method: string) => method === "rooms.thread_open" ? { thread_id: threadId } : { questions: [] });
  const app = { device: () => ({ dictation_mode: "toggle" }), onEvent: vi.fn(() => () => {}), go: vi.fn() } as unknown as AppContext;
  configureRooms(app); clearRoomSelection();
  view = createRoomPane(app, vi.fn()); document.body.append(view.el);
  await open(1);
});
afterEach(async () => { view.close(); await flush(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

test.each(["another group", "a member's conversation"])("a spoken group message goes to its own group, with the words typed beside it, when the owner opens %s before it is written out", async place => {
  write(room(), "About the launch:"); await attach(GROUP, "plan.txt");
  await speak(GROUP);
  if (place === "another group") await open(2); else view.close();
  voice.send(SAID); await flush();
  expect(sends()).toEqual([[1, `About the launch: ${SAID}`, 1, undefined, undefined]]);
  await open(1);
  expect([room().value, files(GROUP)]).toEqual(["", []]);
});

test.each(["nothing was understood", "the speech could not be written out", "the message could not be sent"])("typed words and speech come back to their own group when %s after a switch to another", async how => {
  write(room(), "About the launch:");
  await speak(GROUP);
  await open(2);
  if (how === "the message could not be sent") api.roomSend.mockRejectedValueOnce(new Error("offline"));
  voice.send(how === "the speech could not be written out" ? { phase: "failed" } : how === "nothing was understood" ? "" : SAID);
  await flush();
  expect([room().value, notice()]).toEqual(["", null]);
  if (how === "the message could not be sent") expect($(".toast").textContent).toBeTruthy();
  else expect([sends(), document.querySelector(".toast")]).toEqual([[], null]);
  await open(1);
  expect([room().value, notice() !== null]).toEqual(how === "the message could not be sent" ? [`About the launch: ${SAID}`, true] : ["About the launch:", false]);
});

test("a failed reply goes to the member it answered when it is sent again", async () => {
  api.roomSend.mockRejectedValueOnce(new Error("offline"));
  $('[data-room-act="reply"][data-message="12"]').click(); await flush();
  write(room(), "Please send them to me"); await submit(room());
  await retry();
  expect(sends()).toEqual([[1, "Please send them to me", 0, 12, undefined], [1, "Please send them to me", 0, 12, undefined]]);
  expect(api.roomSend.mock.calls[0]![2]).toBe(api.roomSend.mock.calls[1]![2]);
});

test("the notice of a failed message stays with its group and never sends what is being written in another", async () => {
  api.roomSend.mockRejectedValueOnce(new Error("offline"));
  write(room(), "Ship it"); await submit(room());
  expect(notice()).not.toBeNull();
  await open(2);
  expect(notice()).toBeNull();
  write(room(), "Half a thought about the bud");
  await open(1); await retry();
  expect(sends()).toEqual([[1, "Ship it", 0, undefined, undefined], [1, "Ship it", 0, undefined, undefined]]);
  await open(2);
  expect([room().value, notice()]).toEqual(["Half a thought about the bud", null]);
});

test.each(["another group", "a member's conversation"])("a message that fails while the owner is in %s waits in its own group with its files, its quotation and its notice", async place => {
  const sending = held<unknown>();
  api.roomSend.mockImplementationOnce(() => sending.promise);
  $('[data-room-act="reply"][data-message="12"]').click(); await flush();
  write(room(), "Please send them to me"); await attach(GROUP, "plan.txt"); await submit(room());
  if (place === "another group") await open(2); else view.close();
  sending.reject(new Error("offline")); await flush();
  expect($(".toast").textContent).toBeTruthy();
  await open(1);
  expect([room().value, files(GROUP), $(".cmp-quote").hidden, notice() !== null]).toEqual(["Please send them to me", ["plan.txt"], false, true]);
});

test("a message that fails after the owner looked at another group and came back joins what is being written, with its notice", async () => {
  const sending = held<unknown>();
  api.roomSend.mockImplementationOnce(() => sending.promise);
  write(room(), "The long plan for the launch"); await submit(room());
  await open(2); await open(1);
  write(room(), "And one more thing");
  sending.reject(new Error("offline")); await flush();
  expect([room().value, notice() !== null]).toEqual(["And one more thing\n\nThe long plan for the launch", true]);
});

test("a message the core refuses in a side thread stays with its files and is sent once by Try again", async () => {
  await openThread();
  api.roomSend.mockRejectedValueOnce(new Error("adjust room membership before sending"));
  write(side(), "Which month do these figures cover?"); await attach(THREAD, "figures.txt");
  await submit(side());
  expect([side().value, files(THREAD)]).toEqual(["Which month do these figures cover?", ["figures.txt"]]);
  await retry();
  expect(sends()).toEqual(Array(2).fill([1, "Which month do these figures cover?", 1, undefined, threadId]));
  expect(api.roomSend.mock.calls[0]![2]).toBe(api.roomSend.mock.calls[1]![2]);
  expect([side().value, files(THREAD), notice()]).toEqual(["", [], null]);
});

test("messages sent quickly in a side thread arrive in order, each once, and words written meanwhile stay", async () => {
  const first = held<unknown>();
  api.roomSend.mockImplementationOnce(() => first.promise);
  await openThread();
  write(side(), "Which month?"); await submit(side());
  write(side(), "Which month?"); await submit(side());
  write(side(), "And in which curr");
  first.resolve({ message_id: 20, duplicate: false }); await flush();
  expect(sends().map(([, text]) => text)).toEqual(["Which month?", "Which month?"]);
  expect(new Set(api.roomSend.mock.calls.map(call => call[2])).size).toBe(2);
  expect(side().value).toBe("And in which curr");
});

test("words waiting in a side thread are there when it is opened again", async () => {
  await openThread(); write(side(), "One more question"); await attach(THREAD, "figures.txt");
  $("[data-thread-close]").click(); await flush();
  expect(document.querySelector(THREAD)).toBeNull();
  await openThread();
  expect([side().value, files(THREAD), notice()]).toEqual(["One more question", ["figures.txt"], null]);
});

test("a sentence brought back in a group or in its thread and left as it is is not kept as unsent, and the words before it are", async () => {
  api.agentSent.mockResolvedValue(["Sent before"]);
  const recall = async (input: HTMLTextAreaElement): Promise<void> => {
    input.setSelectionRange(0, 0);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true })); await flush();
    expect(input.value).toBe("Sent before");
  };
  await recall(room()); await open(2); await open(1);
  expect(room().value).toBe("");
  write(room(), "Half written"); await recall(room()); await open(2); await open(1);
  expect(room().value).toBe("Half written");
  await openThread(); write(side(), "Half a reply"); await recall(side());
  $("[data-thread-close]").click(); await flush(); await openThread();
  expect(side().value).toBe("Half a reply");
});

test("a message spoken in a side thread is sent there when the thread is closed before it is written out", async () => {
  await openThread(); await speak(THREAD);
  $("[data-thread-close]").click(); await flush();
  voice.send(SAID); await flush();
  expect(sends()).toEqual([[1, SAID, 0, undefined, threadId]]);
  await openThread();
  expect(side().value).toBe("");
});

test.each([GROUP, THREAD])("Stop keeps the spoken draft in %s even when recognition finishes elsewhere", async where => {
  if (where === THREAD) await openThread();
  const field = where === THREAD ? side : room;
  const mic = $<HTMLButtonElement>(`${where} .cmp-voice`);
  mic.click();
  voice.send({ phase:"listening" });
  expect(field().placeholder).toBe("Listening…");
  write(field(), "First");
  $(`${where} .cmp-keep`).click();
  expect(voice.edge).toHaveBeenLastCalledWith("keep");
  voice.send({phase:"processing"});
  if (where === THREAD) $("[data-thread-close]").click();
  else await open(2);
  await flush();
  voice.send("second");
  await flush();
  expect(room().value).toBe("");
  if (where === THREAD) await openThread();
  else await open(1);
  expect(field().value).toBe("First second");
  expect(sends()).toEqual([]);
});

test("the recording row returns to its own group and thread with the overlay hidden", async () => {
  await openThread();
  $(`${THREAD} .cmp-voice`).click();
  voice.send({phase:"listening"});
  write(side(), "In this thread");
  $("[data-thread-close]").click(); await flush();
  expect(voice.edge).toHaveBeenLastCalledWith("hidden");
  expect(room().closest("form")!.dataset.recording).toBeUndefined();
  await openThread();
  expect(voice.edge).toHaveBeenLastCalledWith("visible");
  expect(side().closest("form")!.dataset.recording).toBe("listening");
  $(`${THREAD} .cmp-voice`).click();
  voice.send("only"); await flush();
  expect(sends()).toEqual([[1, "In this thread only", 0, undefined, threadId]]);
});

test("a group shows the date and time first, after a pause and on a new day, and its thread does the same", async () => {
  const start = new Date(2026, 9, 20, 9, 0).getTime();
  const said = [0, 14, 29, 24 * 60].map((minutes, i) => ({ ...message(12 + i, i % 2 ? null : 1, `Words ${i}`), created: start + minutes * 60_000 }));
  api.roomMessages.mockImplementation(async (_room: number, _before?: number, thread?: number) => thread === undefined ? { messages: said } : { parent: said[0], messages: said.slice(1) });
  const rows = (place: string): (string | undefined)[] => [...document.querySelectorAll<HTMLElement>(`${place} .thread > li`)]
    .map(row => row.matches(".day") ? "day" : row.dataset.roomMessage ?? row.dataset.sideMessage);
  await open(2); await open(1); await openThread();
  expect(rows(GROUP + ":not(.room-side-thread)")).toEqual(["day", "12", "13", "day", "14", "day", "15"]);
  expect(rows(THREAD)).toEqual(["day", "12", "13", "day", "14", "day", "15"]);
});
