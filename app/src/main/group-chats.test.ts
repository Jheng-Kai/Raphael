// @vitest-environment happy-dom
/// <reference types="node" />
import { recording } from "./test-support/voice";
import { toaster } from "./ui";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startComposition } from "./test-support/composition";
import { beforeEach, expect, test, vi } from "vitest";
import type { AppContext, HandoffView, Member } from "./types";
import * as chatComposer from "./chat-composer";
import * as richScroll from "./message-rich";
import * as ui from "./ui";
import * as timeline from "./timeline";
const api=vi.hoisted(()=>({membersList:vi.fn(),roomsCreate:vi.fn(),roomsList:vi.fn(),roomMessages:vi.fn(),roomSend:vi.fn(),composerVoice:vi.fn(),roomsDelete:vi.fn(),roomsUpdate:vi.fn(),roomStop:vi.fn(),core:vi.fn(),pagesOpen:vi.fn(),pagesViewing:vi.fn(async()=>({viewing:null})),ownerQuestionAnswer:vi.fn(),ownerQuestionBring:vi.fn(),openTeamFile:vi.fn().mockResolvedValue(undefined),agentSent:vi.fn(async()=>["typed in this room"])}));
vi.mock("./api",()=>api);
import { configureRooms, openNewGroupChat, openGroupChat, openRoomsMenu, createRoomsSection, createRoomPane, clearRoomSelection } from "./group-chats";
import { getLocale, setLocale, t } from "./i18n";
import { setAvatar } from './avatar';
import { createMemberColumn } from "./member-column";
import { installContextMenus } from "./context-menu";
import { stepOpenLayer } from "./dismissals";
import { installNavInput } from "./nav-input";
import { memberColor, ownerBubble } from "./owner-bubble";
import { roomOrder } from "./room-order";
import { setReplySpeechEnabled } from "./reply-speech";

test("room latest takes the newest unseen writer's colour and leaves owner words out", async () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  try {
    const message = (id: number, member_id: number | null) => ({ id, member_id, text: "Reply " + id, created: id, status: "done" });
    const messages = [message(4, 2)];
    api.roomMessages.mockResolvedValue({ messages });
    const view = await pane(), scroll = view.el.querySelector<HTMLElement>(".ra-scroll")!;
    const button = view.el.querySelector<HTMLButtonElement>(".conversation-latest")!;
    Object.defineProperties(scroll, { scrollHeight: { value: 1200 }, clientHeight: { value: 300 } });
    scroll.scrollTop = 300;
    scroll.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
    scroll.scrollTop = 200;
    scroll.dispatchEvent(new Event("scroll"));
    await new Promise(requestAnimationFrame);
    for (const writer of [1, 2]) {
      messages.push(message(messages.length + 4, writer), message(messages.length + 5, null));
      await view.refresh();
      expect(button.dataset.news).toBe(String(writer));
      expect(button.style.getPropertyValue("--member-bubble")).toBe(ownerBubble(memberColor({ id: writer })).fill);
    }
    view.close();
    await view.open(1);
    expect(button.dataset.news).toBeUndefined();
    view.close();
  } finally { vi.unstubAllGlobals(); }
});

test("room order keeps existing messages in place through a refresh and an older page", () => {
 const first = { id: 2, created: 100 };
 const incoming = { id: 3, created: 50 };
 const report = { id: 4, created: 10 };
 const shown = roomOrder([incoming, first]);
 expect(shown).toEqual([first, incoming]);
 expect(roomOrder([report, first, incoming])).toEqual([...shown, report]);
 const older = { id: 1, created: 200 };
 expect(roomOrder([report, ...shown, older])).toEqual([older, ...shown, report]);
});

test('an avatar repaint uses the loaded room and roster without IPC reads', async () => {
  const section=createRoomsSection();document.body.append(section);await flush();
  await pane(); api.roomsList.mockClear();api.membersList.mockClear();api.roomMessages.mockClear();
  setAvatar(null);await flush();
  expect(api.roomsList).not.toHaveBeenCalled();
  expect(api.membersList).not.toHaveBeenCalled();
  expect(api.roomMessages).not.toHaveBeenCalled();
});
const flush=async():Promise<void>=>{for(let i=0;i<24;i++)await Promise.resolve();};
const room={id:1,name:"Launch",member_ids:[1,2],group_id:null,created:1,is_team:0};
let event:(e:any)=>void;
let app:AppContext;
const pane=async()=>{const view=createRoomPane(app,vi.fn());document.body.append(view.el);await view.open(1);return view;};
const draft=(text:string)=>{const input=document.querySelector<HTMLTextAreaElement>("#room-message")!;input.value=text;input.dispatchEvent(new Event("input"));return input;};

test.each([
  ["page question", 2, { owner_questions: [{ id: "date", member_id: 2, kind: "show_page", state: "asked", question: "Choose a date", options: [], free_text: true }] }],
  ["pairing", 2, { pairings: [{ id: "pair", member_id: 2, platform: "telegram", code: "12345", who: "Alex", state: "pending" }] }],
  ["key request", 1, { secrets: [{ id: "room-key", name: "Notes", secret: "NOTES_KEY", state: "pending" }] }],
])("a room pill uses the card's speaker or asking member for a %s", async (_kind, memberId, turn) => {
  api.roomMessages.mockResolvedValue({ messages: [{ id: 22, member_id: 1, text: "Question", created: 1, status: "done", turn }] });
  const view = await pane();
  const card = view.el.querySelector<HTMLElement>(".conversation-card")!;
  const pill = view.el.querySelector<HTMLButtonElement>(".waiting-cards")!;
  const { members } = await api.membersList();
  await vi.waitFor(() => expect(pill.hidden).toBe(false));
  const { fill, words } = ownerBubble(memberColor(members.find((m: Member) => m.id === memberId)!));
  expect(pill.style.getPropertyValue("--member-bubble")).toBe(fill);
  expect(pill.style.getPropertyValue("--member-ink")).toBe(`var(--on-tint-${words})`);
  card.scrollIntoView = vi.fn();
  pill.click();
  expect(card.scrollIntoView).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(card);
  view.close();
});

test("the up arrow in a room brings back only what the owner typed in that room", async () => {
  api.roomMessages.mockResolvedValue({ messages: [] });
  await pane(); await flush();
  const input = draft("");
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true })); await flush();
  expect(api.agentSent).toHaveBeenCalledExactlyOnceWith({ room_id: 1 });
  expect(input.value).toBe("typed in this room");
});

test("a room page appends to its composer and waits for the owner's send", async () => {
  const page = { id: "room-page-draft", title: "Sample page", rev: 0, height: 320, source: "html", server: null };
  api.pagesOpen.mockResolvedValue({ ...page, url: "http://127.0.0.1:9/room-page-draft" });
  api.roomMessages.mockResolvedValue({ messages: [{ id: 22, member_id: 1, text: "Page", created: 1, status: "done", turn: { pages: [page] } }] });
  const view = await pane(); await flush();
  const input = draft("My room draft");
  const frame = view.el.querySelector<HTMLIFrameElement>(".pg-frame")!;
  frame.dispatchEvent(new Event("load"));
  view.el.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  Object.defineProperty(navigator, "userActivation", { value: { isActive: true }, configurable: true });
  Object.defineProperty(frame, "contentWindow", { value: { postMessage: vi.fn() }, configurable: true });
  const focus = vi.spyOn(document, "activeElement", "get").mockReturnValue(frame);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
  const event = new MessageEvent("message", { data: { raphaelPage: 1, type: "send", text: "Page room words" } });
  Object.defineProperty(event, "source", { value: frame.contentWindow });
  window.dispatchEvent(event); focus.mockRestore(); await flush();
  expect(api.roomSend).not.toHaveBeenCalled();
  expect(input.value).toBe("My room draft\nPage room words");
  expect(document.activeElement).toBe(input);
  expect(view.el.querySelector<HTMLElement>(".cmp-page-note")!.hidden).toBe(false);
  view.el.querySelector<HTMLFormElement>("form.composer")!.requestSubmit(); await flush();
  expect(api.roomSend).toHaveBeenCalledExactlyOnceWith(1, "My room draft\nPage room words", expect.any(String), getLocale(), [], undefined);
  view.close(); Reflect.deleteProperty(navigator, "userActivation");
});

test("bringing a room question releases queued scroll corrections before revealing its moved turn", async () => {
 const question={id:'pending-room',kind:'ask_owner',state:'asked',question:'Choose a date',turn_id:10};
 api.roomMessages.mockResolvedValue({messages:[],pending_questions:[question]});
 const view=await pane();
 const pending = '.waiting-cards:not([hidden])';
 await vi.waitFor(()=>expect(view.el.querySelector(pending)).not.toBeNull());
 const released=vi.spyOn(richScroll,'releaseRichScroll');
 api.ownerQuestionBring.mockResolvedValue({turn_id:99});
 api.roomMessages.mockResolvedValue({messages:[{id:999,member_id:1,text:'Moved question',created:2,status:'done',turn_id:99}],pending_questions:[{...question,turn_id:99}]});
 view.el.querySelector<HTMLButtonElement>(pending)!.click();
 await vi.waitFor(()=>expect(released).toHaveBeenCalledOnce());
 expect(view.el.querySelector('[data-room-message="999"]')).not.toBeNull();
 released.mockRestore(); view.close();
});

test("startup rooms recover from a failed first read without a CoreReady event", async () => {
 vi.useFakeTimers();
 try {
  api.roomsList.mockRejectedValueOnce(new Error("The core is starting"));
  const section=createRoomsSection();document.body.append(section);await flush();
  expect(section.querySelector('[data-room="1"]')).toBeNull();
  await vi.advanceTimersByTimeAsync(3500);await flush();
  expect(section.querySelector('[data-room="1"] b')?.textContent).toBe("Launch");
  const reads=api.roomsList.mock.calls.length;
  await vi.advanceTimersByTimeAsync(10000);
  expect(api.roomsList).toHaveBeenCalledTimes(reads);
  section.remove();
 } finally { vi.useRealTimers(); }
});

test("startup rooms retry a failed roster and stop after a successful empty list", async () => {
 vi.useFakeTimers();
 try {
  api.membersList.mockRejectedValueOnce(new Error("The core is starting"));
  api.roomsList.mockResolvedValue({rooms:[]});
  const section=createRoomsSection();document.body.append(section);await flush();
  await vi.advanceTimersByTimeAsync(3500);await flush();
  expect(api.membersList.mock.calls.length).toBeGreaterThan(1);
  const reads=api.roomsList.mock.calls.length;
  await vi.advanceTimersByTimeAsync(10000);
  expect(api.roomsList).toHaveBeenCalledTimes(reads);
  section.remove();
 } finally { vi.useRealTimers(); }
});

test("a detached sidebar stops startup retries", async () => {
 vi.useFakeTimers();
 try {
  api.roomsList.mockRejectedValue(new Error("The core is starting"));
  const section=createRoomsSection();document.body.append(section);await flush();section.remove();
  await vi.advanceTimersByTimeAsync(10000);
  expect(api.roomsList).toHaveBeenCalledTimes(1);
  api.roomsList.mockResolvedValue({rooms:[room]});
 } finally { vi.useRealTimers(); }
});

test("startup retry delay stays bounded during a longer core outage", async () => {
 vi.useFakeTimers();
 try {
  api.roomsList.mockRejectedValue(new Error("The core is starting"));
  const section=createRoomsSection();document.body.append(section);await flush();
  await vi.advanceTimersByTimeAsync(3850);
  const reads=api.roomsList.mock.calls.length;
  await vi.advanceTimersByTimeAsync(1999);
  expect(api.roomsList).toHaveBeenCalledTimes(reads);
  api.roomsList.mockResolvedValue({rooms:[room]});
  await vi.advanceTimersByTimeAsync(1);await flush();
  expect(api.roomsList).toHaveBeenCalledTimes(reads+1);
  expect(section.querySelector('[data-room="1"] b')?.textContent).toBe("Launch");
  section.remove();
 } finally { api.roomsList.mockResolvedValue({rooms:[room]});vi.useRealTimers(); }
});

test("returning to a visible window refreshes room rows without a core event", async () => {
 const section=createRoomsSection();document.body.append(section);await flush();
 const hidden=vi.spyOn(document,"hidden","get").mockReturnValue(true);
 try {
  document.dispatchEvent(new Event("visibilitychange"));
  api.roomsList.mockResolvedValue({rooms:[{...room,name:"Changed while hidden"}]});
  hidden.mockReturnValue(false);document.dispatchEvent(new Event("visibilitychange"));await flush();
  expect(section.querySelector('[data-room="1"] b')?.textContent).toBe("Changed while hidden");
 } finally { hidden.mockRestore();section.remove(); }
});

test("room drafts retain files and quotes in memory and words across a new pane", async () => {
 const view=await pane(); draft('Unsent room words');
 const file=new File(['Sample file'],'sample.txt',{type:'text/plain'});
 const transfer={files:[file],types:['Files']};const drop=new Event('drop',{bubbles:true,cancelable:true});Object.defineProperty(drop,'dataTransfer',{value:transfer});view.el.querySelector('.ra-stage')!.dispatchEvent(drop);
 await new Promise(resolve=>setTimeout(resolve,0));await flush();
 view.close();await view.open(1);
 expect(view.el.querySelector<HTMLTextAreaElement>('#room-message')!.value).toBe('Unsent room words');
 expect(view.el.querySelector('.cmp-chip-t')?.textContent).toBe('sample.txt');
 view.close();view.el.remove();
 const next=await pane();expect(next.el.querySelector<HTMLTextAreaElement>('#room-message')!.value).toBe('Unsent room words');
 expect(next.el.querySelector('.cmp-chip')).toBeNull();next.close();
});

test("mouse Back keeps the side thread's draft and Forward reopens a clean side thread", async () => {
  api.roomMessages.mockResolvedValue({ messages: [{ id: 12, member_id: 1, text: "Parent message", created: 1, status: "done" }] });
  const view = await pane();
  api.core.mockResolvedValueOnce({ thread_id: 4 });
  const opener = view.el.querySelector<HTMLButtonElement>('[data-room-act="thread"]')!;
  opener.focus();
  opener.click();
  await vi.waitFor(() => expect(view.el.querySelector(".room-side-thread")).not.toBeNull());
  await flush();
  const back = () => window.dispatchEvent(new MouseEvent("mousedown", { button: 3, cancelable: true }));
  const stop = installNavInput(window, stepOpenLayer);
  try {
    const input = view.el.querySelector<HTMLTextAreaElement>(".room-side-thread .cmp-input")!;
    input.value = "Unsent side reply";
    back();
    expect(input.isConnected).toBe(true);
    expect(input.value).toBe("Unsent side reply");
    input.value = "";
    back();
    expect(view.el.querySelector(".room-side-thread")).toBeNull();
    expect(view.el.querySelector('[data-room-message="12"]')).not.toBeNull();
    api.core.mockResolvedValueOnce({ thread_id: 4 });
    window.dispatchEvent(new MouseEvent("mousedown", { button: 4, cancelable: true }));
    await vi.waitFor(() => expect(view.el.querySelector(".room-side-thread")).not.toBeNull());
  } finally { stop(); view.close(); }
});

test("an own message with pictures stands in a room and in its side thread as in a private conversation, with the room of its buttons kept (R-UI-159)", async () => {
  const sent = { id: 12, member_id: null, text: "Compare these two.", created: 1, status: "done", attachments: [{ id: `${"a".repeat(32)}.png`, name: "plan.png", mime: "image/png", size: 2048 }] };
  api.roomMessages.mockImplementation(async (_room: number, _before?: number, thread?: number) => thread === 4 ? { parent: sent, messages: [{ ...sent, id: 13, text: "" }] } : { messages: [sent] });
  const view = await pane(); await flush();
  const beside = (message: Element) => [...message.querySelectorAll<HTMLElement>(":scope > .message-actions > .btn")].map(button => [button.dataset.act ?? button.dataset.roomAct, button.classList.contains("row")]);
  try {
    const message = view.el.querySelector('[data-room-message="12"] .owner-message')!;
    expect(message.querySelector(":scope > .owner-content > .me-files + .bubble")).not.toBeNull();
    expect(beside(message)).toEqual([["copy-message", true], ["react-message", false], ["thread", false]]);
    api.core.mockResolvedValueOnce({ thread_id: 4 });
    view.el.querySelector<HTMLButtonElement>('[data-room-act="thread"]')!.click();
    await vi.waitFor(() => expect(view.el.querySelector('[data-side-message="13"]')).not.toBeNull());
    const side = view.el.querySelector('[data-side-message="12"] .owner-message')!;
    expect(side.querySelector(":scope > .owner-content > .me-files + .bubble")).not.toBeNull();
    expect(beside(side)).toEqual([["react-message", false], ["copy-message", true]]);
    expect(view.el.querySelector('[data-side-message="13"] .me-files')).not.toBeNull();
    expect(view.el.querySelector('[data-side-message="13"] .bubble')).toBeNull();
  } finally { api.roomMessages.mockReset(); view.close(); }
});

test("a member's message in a room and in its side thread has a Copy beside each bubble that copies that bubble alone", async () => {
  const said = "第一段\n\n![圖](https://images.example/a.png)\n\n第二段";
  api.roomMessages.mockImplementation(async (_room: number, _before?: number, thread?: number) => thread === 4
    ? { parent: { id: 12, member_id: 1, text: said, created: 1, status: "done" }, messages: [{ id: 13, member_id: 1, text: said, created: 2, status: "done" }] }
    : { messages: [{ id: 12, member_id: 1, text: said, created: 1, status: "done" }] });
  const rich = vi.spyOn(ui, "copyRich").mockResolvedValue(undefined);
  const view = await pane(); await flush();
  try {
    const message = view.el.querySelector<HTMLElement>('[data-room-message="12"] .chat-message[data-room-part]')!;
    const copies = [...message.querySelectorAll<HTMLElement>(':scope > .ans-line > .part-actions [data-act="copy-message"]')];
    expect(copies).toHaveLength(2);
    expect(message.querySelector(':scope > .message-actions :is([data-act="copy-message"], [data-act="read-aloud"])')).toBeNull();
    expect(copies.map(copy => copy.nextElementSibling?.getAttribute("data-act"))).toEqual(["read-aloud", "read-aloud"]);
    copies[1]!.click(); await flush();
    expect(rich.mock.lastCall![0]).toBe("第二段");
    expect(rich.mock.lastCall![1]).not.toContain("第一段");
    copies[0]!.click(); await flush();
    expect(rich.mock.lastCall![0]).toBe("第一段");
    api.core.mockResolvedValueOnce({ thread_id: 4 });
    view.el.querySelector<HTMLButtonElement>('[data-room-act="thread"]')!.click();
    await vi.waitFor(() => expect(view.el.querySelector('.room-side-thread [data-side-message="13"]')).not.toBeNull());
    const side = view.el.querySelector<HTMLElement>('.room-side-thread [data-side-message="13"] .chat-message')!;
    const sideCopies = [...side.querySelectorAll<HTMLElement>(':scope > .ans-line > .part-actions [data-act="copy-message"]')];
    expect(sideCopies).toHaveLength(2);
    expect(side.querySelector(':scope > .message-actions :is([data-act="copy-message"], [data-act="read-aloud"])')).toBeNull();
    expect(sideCopies.map(copy => copy.nextElementSibling?.getAttribute("data-act"))).toEqual(["read-aloud", "read-aloud"]);
    sideCopies[1]!.click(); await flush();
    expect(rich.mock.lastCall![0]).toBe("第二段");
  } finally { rich.mockRestore(); api.roomMessages.mockReset(); view.close(); }
});

test.each([["words", "Words"], ["a code block", "Words\n\n```js\nconst a = 1;\n```"], ["a table", "Words\n\n| a |\n| --- |\n| 1 |"], ["a picture", "Words\n\n![Picture](https://images.example/a.png)"]])
("a reply that ends with %s has all its buttons in one row beside its last bubble, in a room and its side thread", async (_, said) => {
  api.roomMessages.mockImplementation(async (_room: number, _before?: number, thread?: number) => thread === 4
    ? { parent: { id: 12, member_id: 1, text: said, created: 1, status: "done" }, messages: [] }
    : { messages: [{ id: 12, member_id: 1, text: said, created: 1, status: "done" }] });
  const view = await pane(); await flush();
  const rows = (message: Element) => [...message.querySelectorAll(".message-actions")].map(row => [...row.querySelectorAll<HTMLElement>(":scope > button")].map(button => button.dataset.roomAct ?? button.dataset.act));
  try {
    const message = view.el.querySelector('[data-room-message="12"] .chat-message')!;
    expect(rows(message)).toEqual([["copy-message", "read-aloud", "react-message", "thread", "reply"]]);
    expect(message.querySelector(":scope > .ans-line > .shared-actions")).not.toBeNull();
    api.core.mockResolvedValueOnce({ thread_id: 4 });
    view.el.querySelector<HTMLButtonElement>('[data-room-act="thread"]')!.click();
    await vi.waitFor(() => expect(view.el.querySelector('.room-side-thread [data-side-message="12"]')).not.toBeNull());
    expect(rows(view.el.querySelector('.room-side-thread [data-side-message="12"] .chat-message')!)).toEqual([["copy-message", "read-aloud", "react-message"]]);
  } finally { api.roomMessages.mockReset(); view.close(); }
});

test("a right click on a message in a room or its side thread opens the menu of the buttons beside it", async () => {
  api.roomMessages.mockImplementation(async (_room: number, _before?: number, thread?: number) => thread === 4
    ? { parent: { id: 12, member_id: 1, text: "Words", created: 1, status: "done" }, messages: [] }
    : { messages: [{ id: 12, member_id: 1, text: "Words", created: 1, status: "done" }] });
  const view = await pane(); await flush();
  const press = (selector: string): string[] => {
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 5, clientY: 5 });
    view.el.querySelector(selector)!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    const labels = [...document.querySelectorAll('.menu.mb-menu [role="menuitem"]')].map(item => item.textContent!.trim());
    ui.closeMenu();
    return labels;
  };
  try {
    expect(press('[data-room-message="12"] .ans')).toEqual([t("chat.copy"), t("speech.read"), t("chat.react"), t("rooms.thread"), t("rooms.reply")]);
    api.core.mockResolvedValueOnce({ thread_id: 4 });
    view.el.querySelector<HTMLButtonElement>('[data-room-act="thread"]')!.click();
    await vi.waitFor(() => expect(view.el.querySelector('.room-side-thread [data-side-message="12"]')).not.toBeNull());
    expect(press('.room-side-thread [data-side-message="12"] .ans')).toEqual([t("chat.copy"), t("speech.read"), t("chat.react")]);
  } finally { api.roomMessages.mockReset(); view.close(); }
});

test("a room Copy keeps only its bubble's current ticks in plain text and HTML", async () => {
  const text = "- [ ] First\n\n![Picture](https://images.example/a.png)\n\n- [ ] Second";
  api.roomMessages.mockResolvedValue({ messages: [{ id: 12, member_id: 1, text, created: 1, status: "done" }] });
  const rich = vi.spyOn(ui, "copyRich").mockResolvedValue(undefined);
  const view = await pane();
  try {
    const message = view.el.querySelector('[data-room-message="12"] .chat-message')!;
    const first = message.querySelector<HTMLInputElement>(".message-task > input")!;
    await vi.waitFor(() => expect(first.disabled).toBe(false));
    first.click();
    expect(first.checked).toBe(true);
    for (const copy of message.querySelectorAll<HTMLButtonElement>('[data-act="copy-message"]')) {
      copy.click(); await flush();
    }
    expect(rich.mock.calls.map(([words, html]) => {
      const doc = new DOMParser().parseFromString(html, "text/html");
      return [words, [...doc.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].map(box => box.checked)];
    })).toEqual([["- [x] First", [true]], ["- [ ] Second", [false]]]);
  } finally { rich.mockRestore(); view.close(); }
});

test("Read aloud follows each finished bubble in a room and its thread and disappears from both when switched off", async () => {
  const reply = { id: 12, member_id: 1, text: "Ready", created: 1, status: "done" };
  const rest = [
    { ...reply, id: 13, status: "running", text: "Writing" },
    { ...reply, id: 14, text: " " },
    { ...reply, id: 15, text: "![圖](https://images.example/a.png)" },
    { ...reply, id: 16, member_id: null },
  ];
  api.roomMessages.mockImplementation(async (_room: number, _before?: number, thread?: number) => thread === 4
    ? { parent: reply, messages: [...rest, { ...reply, id: 17 }] }
    : { messages: [{ ...reply, text: JSON.stringify({ messages: ["Ready", "Here"] }) }, ...rest] });
  const view = await pane(); await flush();
  try {
    api.core.mockResolvedValueOnce({ thread_id: 4 });
    view.el.querySelector<HTMLButtonElement>('[data-room-message="12"] [data-room-act="thread"]')!.click();
    await vi.waitFor(() => expect(view.el.querySelector('[data-side-message="17"]')).not.toBeNull());
    const speakers = () => [...view.el.querySelectorAll('[data-act="read-aloud"]')].map(button =>
      button.matches('.ans-line > .part-actions > [data-act="copy-message"] + button') ? button.closest(".ans-line")?.querySelector(".ans")?.textContent : "detached");
    expect(speakers()).toEqual(["Ready", "Here", "Ready", "Ready"]);
    setReplySpeechEnabled(false);
    expect(speakers()).toEqual([]);
    setReplySpeechEnabled(true);
    expect(speakers()).toEqual(["Ready", "Here", "Ready", "Ready"]);
  } finally { setReplySpeechEnabled(true); api.roomMessages.mockReset(); view.close(); }
});

test("a form in a room's message and in its side thread copies its source from the menu a right click opens over it", async () => {
  const board = { columns: [{ title: "待辦", cards: [{ title: "訂位" }] }] };
  const said = "清單如下\n\n```board\n" + JSON.stringify(board) + "\n```";
  api.roomMessages.mockImplementation(async (_room: number, _before?: number, thread?: number) => thread === 4
    ? { parent: { id: 12, member_id: 1, text: said, created: 1, status: "done" }, messages: [{ id: 13, member_id: 1, text: said, created: 2, status: "done" }] }
    : { messages: [{ id: 12, member_id: 1, text: said, created: 1, status: "done" }] });
  const copied = vi.fn(async (_text: string) => {}), clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { value: { writeText: copied }, configurable: true });
  const stop = installContextMenus(document);
  const view = await pane(); await flush();
  const copyOver = async (part: Element): Promise<void> => {
    part.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 40, clientY: 40 }));
    const items = [...document.querySelectorAll<HTMLElement>("#app-popover [role=menuitem]")];
    expect(items.map(item => item.textContent)).toEqual([t("chat.copy")]);
    items[0]!.click(); await flush();
  };
  try {
    await copyOver(view.el.querySelector('[data-room-message="12"] .message-board .board-column h4')!);
    expect(copied).toHaveBeenLastCalledWith(JSON.stringify(board));
    copied.mockClear();
    api.core.mockResolvedValueOnce({ thread_id: 4 });
    view.el.querySelector<HTMLButtonElement>('[data-room-act="thread"]')!.click();
    await vi.waitFor(() => expect(view.el.querySelector('.room-side-thread [data-side-message="13"]')).not.toBeNull());
    await copyOver(view.el.querySelector('.room-side-thread [data-side-message="13"] .message-board .board-card')!);
    expect(copied).toHaveBeenLastCalledWith(JSON.stringify(board));
  } finally {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard); else delete (navigator as { clipboard?: unknown }).clipboard;
    stop(); api.roomMessages.mockReset(); view.close();
  }
});

test("a page in a room's side thread opens instead of staying in its loading state", async () => {
  const page = { id: "side-page", title: "Sample page", rev: 0, height: 320, source: "html", server: null };
  api.pagesOpen.mockResolvedValue({ ...page, url: "http://127.0.0.1:9/side-page" });
  api.roomMessages.mockImplementation(async (_room: number, _before?: number, thread?: number) => thread === 4
    ? { parent: { id: 12, member_id: 1, text: "Parent message", created: 1, status: "done" }, messages: [{ id: 13, member_id: 1, text: "Page", created: 2, status: "done", turn: { pages: [page] } }] }
    : { messages: [{ id: 12, member_id: 1, text: "Parent message", created: 1, status: "done" }] });
  const view = await pane();
  api.core.mockResolvedValueOnce({ thread_id: 4 });
  view.el.querySelector<HTMLButtonElement>('[data-room-act="thread"]')!.click();
  await vi.waitFor(() => expect(view.el.querySelector('.room-side-thread .pg-card[data-page="side-page"]')).not.toBeNull());
  await flush();
  try {
    expect(api.pagesOpen).toHaveBeenCalledWith("side-page", expect.anything());
    const pane = view.el.querySelector<HTMLElement>(".room-side-thread")!;
    const header = view.el.querySelector(":scope > .mb-head")!, before = header.innerHTML;
    const frame = pane.querySelector<HTMLIFrameElement>(".pg-card .pg-frame")!;
    frame.dispatchEvent(new Event("load"));
    pane.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
    expect(pane.matches(".ra-stage.is-page")).toBe(true);
    expect(pane.querySelector(":scope > .pgv .pgv-frame-box > iframe")).toBe(frame);
    expect(pane.querySelector(":scope > .ra-dock > .composer")).not.toBeNull();
    expect(pane.querySelector(":scope > .ra-scroll")).not.toBeNull();
    expect(header.innerHTML).toBe(before);
    pane.querySelector<HTMLButtonElement>("header [data-page-back]")!.click();
    expect(pane.querySelector(".pg-card .pg-frame")).toBe(frame);
    expect(pane.matches(".ra-stage")).toBe(false);
    pane.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
    pane.querySelector<HTMLButtonElement>("[data-thread-close]")!.click();
    expect(pane.isConnected).toBe(false);
    expect(header.innerHTML).toBe(before);
  } finally { api.roomMessages.mockReset(); view.close(); }
});

test("a deleted room drops its stored words and reply target", async () => {
 api.roomMessages.mockResolvedValue({messages:[{id:12,member_id:1,text:'Quoted sample',created:1,status:'done'}]});
 const view=await pane();document.querySelector<HTMLElement>('[data-room-act="reply"]')!.click();draft('Unsent sample');
 view.close();await view.open(1);
 expect(view.el.querySelector('.cmp-quote')!.querySelector('.quote-author')!.textContent).toBe('Alice');
 view.close();view.el.remove();
 const next=await pane();expect(next.el.querySelector('.cmp-quote')!.querySelector('.quote-author')!.textContent).toBe('Alice');
 api.roomsList.mockResolvedValue({rooms:[]});await next.refresh();
 expect(JSON.parse(localStorage.getItem('raphael.composer.drafts')??'{}')['room:1']).toBeUndefined();
});

test("a room report with an older timestamp appears after bubbles already shown", async () => {
 const owner = { id: 12, member_id: null, created: 100, text: "Owner message", status: "done" };
 const peer = { id: 13, member_id: 1, created: 200, text: "Member reply", status: "done" };
 api.roomMessages.mockResolvedValue({ messages: [owner, peer] });
 const view = await pane();
 const rows = () => [...view.el.querySelectorAll<HTMLElement>("[data-room-message]")];
 const before = rows();
 const report = { id: 14, member_id: 1, created: 10, text: "Report delivered", kind: "report", status: "done" };
 api.roomMessages.mockResolvedValue({ messages: [report, owner, peer] });
 await view.refresh();
 expect(rows().map(row => row.dataset.roomMessage)).toEqual(["12", "13", "14"]);
 expect(rows()[0]).toBe(before[0]);
 expect(rows()[1]).toBe(before[1]);
 view.close();
});

test("a running room member shows progress below new bubbles and publishes its reply there", async () => {
 const first = { id: 12, member_id: null, created: 100, text: "First", status: "done" };
 const work = { id: 13, member_id: 1, created: 110, text: "", status: "running" };
 const second = { id: 14, member_id: null, created: 120, text: "Second", status: "done" };
 api.roomMessages.mockResolvedValue({ messages: [first, work] });
 const view = await pane();
 const rows = () => [...view.el.querySelectorAll<HTMLElement>("[data-room-message]")];
 const before = rows()[0];
 api.roomMessages.mockResolvedValue({ messages: [first, work, second] });
 await view.refresh();
 expect(rows().map(row => row.dataset.roomMessage)).toEqual(["12", "14", "13"]);
 expect(rows()[2].querySelector(".live-presence")).not.toBeNull();
 api.roomMessages.mockResolvedValue({ messages: [first, second, { ...work, text: "The work is ready.", status: "done", arrival_id: 15 }] });
 await view.refresh();
 expect(rows().map(row => row.dataset.roomMessage)).toEqual(["12", "14", "13"]);
 expect(rows()[0]).toBe(before);
 expect(rows()[2].textContent).toContain("The work is ready.");
 expect(rows()[2].querySelector('[data-act="read-aloud"]')).not.toBeNull();
 api.roomMessages.mockClear();
 try {
   setReplySpeechEnabled(false);
   expect(rows()[2].querySelector('[data-act="read-aloud"]')).toBeNull();
   expect(rows()[0]).toBe(before);
   setReplySpeechEnabled(true);
   expect(rows()[2].querySelector('[data-act="read-aloud"]')).not.toBeNull();
   expect(api.roomMessages).not.toHaveBeenCalled();
 } finally {
   setReplySpeechEnabled(true);
   view.close();
 }
});

test("only consecutive room receipts fold, and an arriving receipt keeps the line and the intervening message", async () => {
 const task = (id:number, created:number):HandoffView => ({task_id:id,source_turn_id:1,work_turn_id:100+id,member_id:1,member_name:"Alice",from_member_id:0,
  stage_id:"",mode:"work",state:"done",reason:null,created_at_ms:created,ready_at_ms:created,after_room_message_id:id===1||id===2 ? 0 : 1,dispatch_policy:"immediate",result:"Sample result",evidence:[]});
 const history={messages:[{id:1,member_id:0,text:"A separating message",created:5,status:"done"}],handoffs:[task(1,1),task(2,2),task(3,7),task(4,8)]};
 api.roomMessages.mockResolvedValue(history);
 const view=await pane();
 const groups=view.el.querySelectorAll<HTMLElement>('[data-handoff-group]'); expect(groups).toHaveLength(2);
 expect([...view.el.querySelectorAll('.au-room-thread > li:not(.day)')].map(row=>row.classList.contains('handoff-row'))).toEqual([true,false,true]);
 expect(groups[0].textContent).toContain('2 messages');
 const message=view.el.querySelector('[data-room-message="1"]'); history.handoffs.push(task(5,3)); await view.refresh();
 const refreshed=view.el.querySelectorAll('[data-handoff-group]');
 expect(refreshed[0]).toBe(groups[0]);
 expect(refreshed[0].textContent).toContain('2 messages');
 expect(refreshed[1].textContent).toContain('3 messages'); expect(view.el.querySelector('[data-room-message="1"]')).toBe(message);
 view.close();
});

test("a group with nothing said keeps no line for a preview, so its name stands alone", async () => {
 api.roomsList.mockResolvedValue({rooms:[{...room,preview:""}]});
 const section=createRoomsSection(() => false);document.body.append(section);await flush();
 expect(section.querySelector('[data-room="1"] .mb-row-main')!.children).toHaveLength(1);
});

test("room rows render the RPC summary and select only the visible conversation page", async () => {
 let active = true;
 const last_at = Date.UTC(2026, 9, 30, 9, 10);
 api.roomsList.mockResolvedValue({rooms:[{...room,preview:"Latest room reply",last_at,unread:true}]});
 const section=createRoomsSection(() => active);document.body.append(section);await flush();
 expect(section.querySelector('[data-room="1"] .mb-row-p')?.textContent).toBe('Latest room reply');
 expect(section.querySelector('time')).toBeNull();
 expect(section.querySelector('[data-room="1"] .is-unread')).not.toBeNull();
 openGroupChat(1);await flush();
 expect(section.querySelector('[data-room="1"]')?.getAttribute('aria-current')).toBe('true');
 active=false;section.dispatchEvent(new Event('sidebar-draw'));
 expect(section.querySelector('[aria-current="true"]')).toBeNull();
 active=true;section.dispatchEvent(new Event('sidebar-draw'));
 expect(section.querySelector('[data-room="1"]')?.getAttribute('aria-current')).toBe('true');
});

test("a room update during opening never draws an incomplete room before the newer refresh finishes", async () => {
 let first!: (value: unknown) => void, next!: (value: unknown) => void;
 api.roomsList.mockReturnValueOnce(new Promise(resolve => {first=resolve;})).mockReturnValueOnce(new Promise(resolve => {next=resolve;}));
 const view=createRoomPane(app,vi.fn());document.body.append(view.el);
 const opening=view.open(1);
 const refreshing=view.refresh();
 first({rooms:[room]});
 await expect(opening).resolves.toBeUndefined();
 expect(view.el.querySelector('.au-room-heading')?.textContent).toBe('');
 next({rooms:[room]});await refreshing;await flush();
 expect(view.el.querySelector('.au-room-heading b')?.textContent).toBe('Launch');
  expect([...view.el.querySelector('.au-room-heading')!.children].map(child => child.tagName.toLowerCase() + '.' + child.className)).toEqual(['div.au-room-faces', 'b.']);
 view.close();
});

test("a message sent while room details load keeps the requested room identity", async () => {
 let release!: (value: unknown) => void;
 api.roomsList.mockReturnValueOnce(new Promise(resolve => {release=resolve;}));
 const view=createRoomPane(app,vi.fn());document.body.append(view.el);
 const opening=view.open(1);
 draft("Sent while loading");document.querySelector('form.composer')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
 await flush();
 expect(api.roomSend.mock.calls[0]?.slice(0,2)).toEqual([1,"Sent while loading"]);
 release({rooms:[room]});await opening;await flush();
 expect(view.el.querySelector('.au-room-heading b')?.textContent).toBe('Launch');
  expect([...view.el.querySelector('.au-room-heading')!.children].map(child => child.tagName.toLowerCase() + '.' + child.className)).toEqual(['div.au-room-faces', 'b.']);
 view.close();
});

test("an open room deleted elsewhere closes before its missing history can produce an error", async () => {
 const view=await pane();
 api.roomsList.mockResolvedValue({rooms:[]});
 api.roomMessages.mockRejectedValue(new Error("room not found"));
 event({type:"RoomsChanged"}); await flush();
 expect(view.active).toBe(false);
 expect(document.body.textContent).not.toContain("room not found");
 expect(document.body.textContent).toContain("This group was deleted");
});
test("deletion racing the history request rechecks existence before reporting an error",async()=>{
 const view=await pane();
 api.roomsList.mockResolvedValueOnce({rooms:[room]}).mockResolvedValue({rooms:[]});
 api.roomMessages.mockRejectedValue(new Error("room not found"));
 event({type:"RoomsChanged"});await flush();
 expect(view.active).toBe(false);expect(document.body.textContent).not.toContain("room not found");
});
test("a hidden room keeps unread messages until its visible history is acknowledged", async () => {
 const hidden = document.createElement("div"); hidden.hidden = true; document.body.append(hidden);
 const view = createRoomPane(app, vi.fn()); hidden.append(view.el);
 api.roomsList.mockResolvedValue({rooms:[{...room,unread:true,read_message_id:24}]});
 api.roomMessages.mockResolvedValue({messages:[
   {id:10,arrival_id:24,member_id:2,text:"Seen",created:1,status:"done"},
   {id:11,arrival_id:25,member_id:null,text:"What changed?",created:2,status:"done"},
   {id:12,arrival_id:26,member_id:1,text:"Ready",created:3,status:"done"},
 ]});
 await view.open(1);
 expect(view.el.querySelector(".thread-new")).toBeNull();
 expect(api.roomsUpdate).not.toHaveBeenCalled();
 hidden.hidden = false; await view.refresh();
 expect(api.roomsUpdate).toHaveBeenCalledWith(1, {read:true,read_through:12});
 view.close();
});

test("the sidebar offers no everyone group: an empty former team room is gone, one with a conversation stays", async () => {
 const rows=async(rooms:unknown[])=>{
  api.roomsList.mockResolvedValue({rooms});
  const section=createRoomsSection();document.body.append(section);await flush();
  const names=[...section.querySelectorAll('[data-room] b')].map(el=>el.textContent);
  section.remove();
  return names;
 };
 expect(await rows([])).toEqual([]);
 expect(await rows([{...room,id:2,is_team:1}])).toEqual([]);
 expect(await rows([room,{...room,id:2,is_team:1,last_at:5}])).toEqual(["Launch","Everyone"]);
 expect(api.roomsCreate).not.toHaveBeenCalled();
});
beforeEach(()=>{ localStorage.clear();document.body.innerHTML="";vi.clearAllMocks();setLocale("en");const members=[{id:0,name:"Raphael",avatar:"",raphael:true},{id:1,name:"Alice",avatar:""},{id:2,name:"Bob",avatar:""}] as unknown as Member[];api.membersList.mockResolvedValue({members,groups:[],team_context:{primary_id:1,chief_id:1}});api.roomsCreate.mockResolvedValue({room});api.roomsList.mockResolvedValue({rooms:[room]});api.roomMessages.mockResolvedValue({messages:[]});api.roomSend.mockResolvedValue({message_id:1,duplicate:false});app={device:()=>({dictation_mode:"toggle"}),go:vi.fn(),onEvent:(fn:any)=>{event=fn;return()=>{};}} as unknown as AppContext;clearRoomSelection();configureRooms(app);api.roomsUpdate.mockResolvedValue({room});});
test("a primary changes room picker order and becomes the required chief", async () => {
 const { members } = await api.membersList();
 api.membersList.mockResolvedValue({ members, groups: [], team_context: { primary_id: 2 } });
 await openNewGroupChat();
 expect([...document.querySelectorAll<HTMLElement>('[data-dlg="member"]')].map(row=>row.dataset.member)).toEqual(['2','1']);
 const chief=document.querySelector<HTMLButtonElement>('[data-dlg="member"][data-member="2"]')!;
 expect(chief.disabled).toBe(true); expect(chief.getAttribute('aria-pressed')).toBe('true');
 expect(document.querySelector('[data-dlg="member"][data-member="1"]')!.getAttribute('aria-pressed')).toBe('false');
 document.querySelector<HTMLElement>('[data-dlg="member"][data-member="1"]')!.click();
 expect([...document.querySelectorAll<HTMLElement>('[data-dlg="member"][aria-pressed="true"]')].map(row=>row.querySelector('.room-row-name')!.textContent)).toEqual(['Bob','Alice']);
 expect(document.querySelector('[data-picked]')).toBeNull();
 expect(api.roomsCreate).not.toHaveBeenCalled();
 document.querySelector<HTMLElement>('[data-dlg="cancel"]')!.click();
});

test("new group requires members and saves checked identities",async()=>{
 await openNewGroupChat();document.querySelector<HTMLInputElement>('#room-name')!.value="Launch";document.querySelector("#room-name")!.dispatchEvent(new Event("input"));document.querySelector<HTMLElement>('[data-dlg="create"]')!.click();await flush();expect(api.roomsCreate).not.toHaveBeenCalled();expect(document.querySelector('input[type="checkbox"]')).toBeNull();expect(document.querySelector<HTMLInputElement>('#room-name')!.placeholder).toBeTruthy();document.querySelector<HTMLElement>('[data-member="1"]')!.click();expect(document.querySelector('[data-member="1"]')!.getAttribute('aria-pressed')).toBe('true');document.querySelector<HTMLElement>('[data-dlg="member"][data-member="2"]')!.click();document.querySelector<HTMLElement>('[data-dlg="create"]')!.click();await flush();expect(api.roomsCreate).toHaveBeenCalledWith({name:"Launch",member_ids:[1,2],group_id:null,default_responder:"auto",request_id:expect.any(String)});expect(app.go).toHaveBeenCalledWith('agent');expect(document.querySelector('.au-room-dialog')).toBeNull();
});
test("failed send retains the draft and reuses its idempotency key on retry",async()=>{
 api.roomSend.mockRejectedValueOnce(new Error("offline"));await pane();const input=draft("@Alice hello");document.querySelector<HTMLElement>('.cmp-send')!.click();await flush();const id=api.roomSend.mock.calls[0][2];expect(input.value).toBe("@Alice hello");document.querySelector<HTMLElement>('.cmp-send')!.click();await flush();expect(api.roomSend.mock.calls[1][2]).toBe(id);expect(input.value).toBe("");
});

test("Stop during send acknowledgement also cancels the exchange once accepted",async()=>{
 let accept!:(value:unknown)=>void;
 api.roomSend.mockImplementationOnce(()=>new Promise(resolve=>{accept=resolve;}));
 api.roomStop.mockResolvedValue({stopped:true});await pane();draft("Start work");
 document.querySelector<HTMLElement>('.cmp-send')!.click();
 expect(document.querySelector<HTMLElement>('.composer')!.dataset.taskState).toBe('ack');
 document.querySelector<HTMLButtonElement>('.cmp-stop')!.click();await flush();
 expect(api.roomStop).toHaveBeenCalledOnce();
 accept({message_id:1,duplicate:false});await flush();
 expect(api.roomStop).toHaveBeenCalledTimes(2);
 expect(document.querySelector<HTMLElement>('.composer')!.dataset.taskState).toBe('idle');
});

test("generated room names preserve owner edits and creation retries reuse the request",async()=>{
 api.roomsCreate.mockRejectedValueOnce(new Error("offline"));
 await openNewGroupChat();
 expect(document.querySelector<HTMLButtonElement>('[data-dlg="member"][data-member="1"]')!.disabled).toBe(true);
 document.querySelector<HTMLElement>('[data-dlg="member"][data-member="2"]')!.click();
 const input=document.querySelector<HTMLInputElement>('#room-name')!;
 expect(input.value).toBe('Alice · Bob');input.value='Owner name';input.dispatchEvent(new Event('input'));
 document.querySelector<HTMLElement>('[data-dlg="create"]')!.click();await flush();
 document.querySelector<HTMLElement>('[data-dlg="create"]')!.click();await flush();
 expect(api.roomsCreate.mock.calls[0][0]).toEqual(api.roomsCreate.mock.calls[1][0]);
 expect(api.roomsCreate.mock.calls[1][0].name).toBe('Owner name');
});

test("a room reply names its source inside the bubble or says that it is gone",async()=>{
 api.roomMessages.mockResolvedValue({messages:[
  {id:1,member_id:null,text:'Please **check** the [launch list](https://example.test) today',created:0,status:'done'},
  {id:2,member_id:1,text:'Answer',created:1,status:'done',reply_reference:{message_id:1,author_kind:'owner',author_member_id:null}},
  {id:3,member_id:1,text:'Kept reply',created:1,status:'done',reply_reference:{message_id:9,unavailable:true}},
 ]});await pane();
 const quote=document.querySelector<HTMLElement>('[data-room-message="2"] .ans > .room-quote.message-quote')!;
 expect([quote.querySelector('.quote-author')!.textContent,quote.querySelector('.quote-text')!.textContent]).toEqual(['You','Please check the launch list today']);
 expect(quote.matches('button[data-room-act="jump-reply"][data-message="1"]')).toBe(true);
 expect(quote.getAttribute('aria-label')).toBe('Reply to You: Please check the launch list today');
 expect(quote.nextElementSibling!.matches('.message-text')).toBe(true);
 expect(document.querySelector('.chat-message > .message-quote')).toBeNull();
 const gone=document.querySelector('[data-room-message="3"] .room-quote.is-missing')!;
 expect([gone.tagName,gone.textContent]).toEqual(['SPAN','Source unavailable']);
 expect(document.querySelector('.au-room-meta, .au-room-reply')).toBeNull();
});

const RECEIPT = JSON.stringify({ tool_slug: "GMAIL_FETCH_EMAILS", successful: true, data: { subject: "Renewal notice" } });
const RECEIPT_WORDS = "Gmail \u00b7 Completed: Renewal notice";

test("a quote of a connected app's result holds the words that message shows", async () => {
 api.roomMessages.mockResolvedValue({messages:[
  {id:1,member_id:1,text:RECEIPT,created:0,status:'done'},
  {id:2,member_id:2,text:'Noted',created:1,status:'done',reply_reference:{message_id:1,author_kind:'member',author_member_id:1}},
 ]});await pane();
 const shown=document.querySelector('[data-room-message="1"] .ans')!.textContent!.trim();
 expect(shown).toContain('Renewal notice');
 expect(shown).not.toContain('GMAIL_FETCH_EMAILS');
 expect(document.querySelector('[data-room-message="2"] .quote-text')!.textContent).toBe(shown);
});

test("the list's last line shows a connected app's result as the message does", async () => {
 api.roomsList.mockResolvedValue({rooms:[{...room,preview:RECEIPT,preview_member_id:1}]});
 const section=createRoomsSection();document.body.append(section);await flush();
 const line=section.querySelector('[data-room="1"] .mb-row-p')!.textContent!;
 expect(line).toContain(RECEIPT_WORDS);
 expect(line).not.toContain('tool_slug');
});

test("a quote of a message not loaded says it is an earlier one, and the name before it is never cut while there is room",async()=>{
 api.roomMessages.mockResolvedValue({messages:[{id:4,member_id:1,text:'Answer',created:1,status:'done',reply_reference:{message_id:3,author_kind:'owner',author_member_id:null}}]});await pane();
 const quote=document.querySelector<HTMLElement>('[data-room-message="4"] .room-quote')!;
 expect([quote.querySelector('.quote-author')!.textContent,quote.querySelector('.quote-text')!.textContent]).toEqual(['You','Earlier message']);
 const css=(await import("node:fs")).readFileSync((await import("node:path")).join(import.meta.dirname,"agent.css"),"utf8");
 expect(css).toContain(".quote-author { font-weight: var(--weight-medium);");
});

test("the room voice target seeds correction learning while preserving reply delivery",async()=>{
 const create=vi.spyOn(chatComposer,"createChatComposer");
 try {
  api.core.mockResolvedValue({learned:["SampleToolX"]});
  api.roomMessages.mockResolvedValue({messages:[{id:7,member_id:1,text:"Ready",created:1,status:"done"}]});
  await pane();document.querySelector<HTMLElement>('[data-room-act="reply"]')!.click();
  create.mock.results[create.mock.results.length-1].value.say("Please use Sample Tool Ex");
  draft("Please use SampleToolX");document.querySelector<HTMLElement>('.cmp-send')!.click();await flush();
  expect(api.roomSend).toHaveBeenCalledWith(1,"Please use SampleToolX",expect.any(String),"en",[],7);
  expect(api.core).toHaveBeenCalledWith("dictionary.correct",{edits:[{before:"Please use Sample Tool Ex",after:"Please use SampleToolX"}]});
  expect(document.querySelector('.cmp-quote')!.textContent).toBe("");
 } finally { create.mockRestore(); }
});
test("live replies keep the composer draft, speaker identity and escaped text",async()=>{
 await pane();const input=draft("Unsaved draft");api.roomMessages.mockResolvedValue({messages:[{id:1,member_id:1,text:"<script>untrusted()</script>",created:1,status:"done"}]});event({type:"RoomsChanged",room_id:1});await flush();expect(input.value).toBe("Unsaved draft");expect(document.querySelector('.au-room-thread')!.textContent).toContain("Alice");expect(document.querySelector('.au-room-thread script')).toBeNull();
});
test("sidebar section loads rooms and opens the selected thread",async()=>{
 const section=createRoomsSection();document.body.append(section);await flush();expect(section.textContent).toContain("Launch");section.querySelector<HTMLElement>('[data-room="1"]')!.click();await flush();expect(app.go).toHaveBeenCalledWith('agent');expect(document.querySelector('.au-room-dialog')).toBeNull();
});

test("loading older messages survives live refresh and stops offering exhausted history",async()=>{
 const latest=Array.from({length:100},(_,i)=>({id:i+101,room_id:1,member_id:null,text:`Message ${i+101}`,created:1,status:"done"}));
 api.roomMessages.mockResolvedValueOnce({messages:latest});await pane();
 api.roomMessages.mockResolvedValueOnce({messages:[{...latest[0],id:1,text:"Oldest message"}]});
 document.querySelector<HTMLElement>('[data-room-act="older"]')!.click();await flush();
 expect(document.querySelector('[data-room-act="older"]')).toBeNull();
 api.roomMessages.mockResolvedValue({messages:latest});event({type:"RoomsChanged",room_id:1});await flush();
 expect(document.querySelector('.au-room-thread')!.textContent).toContain("Oldest message");
});

test("an open group closes when its room is deleted live",async()=>{
 const view=await pane();api.roomsList.mockResolvedValue({rooms:[]});event({type:"RoomsChanged",room_id:1});await flush();expect(view.el.hidden).toBe(true);
});

test("compact rooms menu opens an existing room and offers creation",async()=>{
 const anchor=document.createElement("button");document.body.append(anchor);await openRoomsMenu(anchor);
 document.querySelector<HTMLElement>('#app-popover [data-value="1"]')!.click();await flush();expect(app.go).toHaveBeenCalledWith('agent');expect(document.querySelector('.au-room-dialog')).toBeNull();
 await openRoomsMenu(anchor);
 document.querySelector<HTMLElement>('#app-popover [data-action]')!.click();await flush();expect(document.querySelector('#room-name')).not.toBeNull();
});


test("room thread uses owner bubbles and keeps room turns out of private navigation",async()=>{
 api.roomMessages.mockResolvedValue({messages:[{id:1,member_id:null,text:"Hello",created:1,status:"done"},{id:2,member_id:1,text:"Done",created:2,status:"done",turn_id:23}]});
 await pane();expect(document.querySelector('.me .bubble .message-text')!.textContent).toBe("Hello");expect(document.querySelector('.ra .au-room-author')!.textContent).toBe("Alice");
 expect(document.querySelector('[data-room-act="turn"]')).toBeNull();expect(document.querySelector('.cmp-attach')).not.toBeNull();expect(document.querySelector('.cmp-voice')).not.toBeNull();expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test("the focused room pill opens its context menu with either key and regains focus", async () => {
  const stop = installContextMenus(), view = await pane();
  try {
    const pill = view.el.querySelector<HTMLElement>(".au-room-heading")!;
    expect(pill.tabIndex).toBe(0);
    pill.focus();
    for (const key of ["ContextMenu", "F10"]) {
      const event = new KeyboardEvent("keydown", { key, shiftKey: key === "F10", bubbles: true, cancelable: true });
      pill.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      expect(document.querySelector('#app-popover [data-pick="members"]')).not.toBeNull();
      expect(pill.getAttribute("aria-expanded")).toBe("true");
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(pill.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement).toBe(pill);
    }
  } finally { stop(); view.close(); }
});

test("room header members menu saves selected identities",async()=>{
 await pane();document.querySelector<HTMLElement>('[data-room-menu]')!.click();document.querySelector<HTMLElement>('#app-popover [data-pick="members"]')!.click();
 await flush();
 document.querySelector<HTMLElement>('[data-dlg="member"][data-member="1"]')!.click();document.querySelector<HTMLElement>('[data-dlg="save"]')!.click();await flush();expect(api.roomsUpdate).toHaveBeenCalledWith(1,{member_ids:[1,2],default_responder:"auto"});
});

test("the waiting room line speaks for its visible dot", async () => {
  api.roomsList.mockResolvedValue({ rooms: [{ ...room, waiting: true }] });
  const section = createRoomsSection();
  document.body.append(section);
  await flush();
  expect(section.querySelector(".mb-row-p")?.textContent).toBe(t("members.waitingShort"));
  expect(section.querySelector('.mb-dot[data-light="waiting"][aria-hidden="true"]')).not.toBeNull();
  expect(section.querySelector(".mb-dot[aria-label]")).toBeNull();
});

test("a hidden room keeps its face, focus and open menu through a member redraw", async () => {
  api.roomsList.mockResolvedValue({ rooms: [{ ...room, hidden: true }] });
  const list = await api.membersList(), previews = new Map<number, string>();
  const column = createMemberColumn({
    view: () => ({ list, current: 0, previews, fresh: new Set() }),
    select: vi.fn(), newMember: vi.fn(), newGroup: vi.fn(), moveMember: vi.fn(), deleteMember: vi.fn(),
    renameGroup: vi.fn(), editSources: vi.fn(), deleteGroup: vi.fn(),
  });
  const stop = installContextMenus();
  document.body.append(column.el);
  column.draw();
  await flush();
  try {
    const folder = column.el.querySelector<HTMLElement>(".mb-hidden")!;
    folder.querySelector<HTMLElement>("[data-group-fold]")!.click();
    const row = folder.querySelector<HTMLElement>('[data-room="1"]')!;
    const face = row.querySelector("svg.slime")!;
    expect(face).not.toBeNull();
    expect(folder.querySelector(".mb-gcount")!.textContent).toBe("1");
    const count = folder.querySelector(".mb-gcount")!.firstChild;
    row.focus();
    previews.set(1, "First update");
    column.draw();
    expect(document.activeElement).toBe(row);
    expect(folder.querySelector(".mb-gcount")!.firstChild).toBe(count);
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, button: 2 }));
    const menu = document.querySelector("#app-popover")!, focused = document.activeElement;
    expect(menu.contains(focused)).toBe(true);
    list.members[2].hidden = true;
    previews.set(1, "Another update");
    column.draw();
    expect(folder.querySelector(".mb-gcount")!.textContent).toBe("2");
    expect(folder.querySelector("[data-room]")).toBe(row);
    expect(row.querySelector("svg.slime")).toBe(face);
    expect(folder.querySelector("[data-room-more]")?.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(focused);
    expect(menu.isConnected).toBe(true);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(document.activeElement).toBe(row);
    api.roomsList.mockResolvedValue({ rooms: [room] });
    event({ type: "RoomsChanged", room_id: 1 });
    await flush();
    expect(folder.querySelector("[data-room]")).toBeNull();
    expect(folder.querySelector(".mb-gcount")!.textContent).toBe("1");
    expect(column.el.querySelectorAll("[data-room]")).toHaveLength(1);
  } finally { stop(); ui.closeMenu(); column.el.remove(); }
});

test("Escape returns a room menu to the visible button after its row moves", async () => {
  const section = createRoomsSection(), stop = installContextMenus();
  document.body.append(section);
  await flush();
  try {
    const row = section.querySelector<HTMLElement>('[data-room="1"]')!;
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, button: 2 }));
    ui.patchHTML(section, `<div>${section.innerHTML}</div>`);
    const moved = section.querySelector<HTMLElement>('[data-room="1"]')!;
    expect(moved).not.toBe(row);
    expect(moved.matches("[aria-expanded], [aria-controls]")).toBe(false);
    expect(section.querySelector("[data-room-more]")?.getAttribute("aria-controls")).toBe("app-popover");
    expect(document.querySelector("#app-popover")).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(document.activeElement).toBe(moved);
  } finally { stop(); ui.closeMenu(); }
});

test("a room menu stays marked on the same room when another row arrives above it", async () => {
  const section = createRoomsSection();
  document.body.append(section);
  await flush();
  const more = section.querySelector<HTMLElement>('[data-room-more="1"]')!;
  more.click();
  api.roomsList.mockResolvedValue({ rooms: [{ ...room, id: 2, name: "Planning" }, room] });
  event({ type: "RoomsChanged", room_id: 2 });
  await flush();
  expect(section.querySelector("[data-room-more]")?.getAttribute("data-room-more")).toBe("2");
  expect(section.querySelector('[data-room-more][aria-expanded="true"]')).toBe(more);
  expect(more.getAttribute("data-room-more")).toBe("1");
  expect(more.getAttribute("aria-controls")).toBe("app-popover");
  ui.closeMenu();
  expect(more.getAttribute("aria-expanded")).toBe("false");
  expect(more.hasAttribute("aria-controls")).toBe(false);
});

test("room rows expose rename, membership and confirmed deletion through more",async()=>{
 const section=createRoomsSection();document.body.append(section);await flush();
 expect(section.querySelector('[data-room-delete]')).toBeNull();
 const more=section.querySelector<HTMLButtonElement>('[data-room-more="1"]')!;
 expect(more.getAttribute('aria-haspopup')).toBe('menu');more.click();
 expect([...document.querySelectorAll('#app-popover [data-pick]')].map(el=>(el as HTMLElement).dataset.pick)).toEqual(['pin','rename','members','roles','hide','delete']);
  expect([...document.querySelectorAll('#app-popover [role="menu"] > *, #app-popover > *')].filter(el => el.matches('[data-pick], .menu-sep')).map(el => (el as HTMLElement).dataset.pick ?? '-')).toEqual(['pin','-','rename','members','roles','-','hide','delete']);
  const marks = [...document.querySelectorAll('#app-popover [data-pick="members"] svg, #app-popover [data-pick="roles"] svg')].map(svg => svg.innerHTML);
  expect(marks[0]).not.toBe(marks[1]);
 expect(document.querySelector('#app-popover .danger')?.getAttribute('data-pick')).toBe('delete');
 document.querySelector<HTMLElement>('[data-pick="delete"]')!.click();await flush();
 expect(document.querySelector('.mb-delete')).not.toBeNull();
 expect(api.roomsDelete).not.toHaveBeenCalled();
 document.querySelector<HTMLElement>('[data-dlg="cancel"]')!.click();await flush();
 expect(api.roomsDelete).not.toHaveBeenCalled();
 more.click();document.querySelector<HTMLElement>('[data-pick="delete"]')!.click();await flush();
 document.querySelector<HTMLElement>('[data-dlg="delete"]')!.click();await flush();
 expect(api.roomsDelete).toHaveBeenCalledWith(1);
});

test("reply quotes name their source including Raphael's zero id and escape names",async()=>{
 api.membersList.mockResolvedValue({members:[{id:0,name:'Raphael',avatar:''},{id:1,name:'<img src=x onerror=bad()>',avatar:''}],groups:[]});
 api.roomMessages.mockResolvedValue({messages:[{id:1,member_id:0,text:'Agreed',reply_reference:{message_id:8,author_kind:'member',author_member_id:1},reply_to_member:1,kind:'message',created:1,status:'done'},{id:2,member_id:1,text:'Thanks',reply_reference:{message_id:9,author_kind:'member',author_member_id:0},reply_to_member:0,created:2,status:'done'}]});
 await pane();const quotes=[...document.querySelectorAll('.room-quote')];
 expect(quotes.map(el=>el.querySelector('.quote-author')!.textContent)).toEqual(['<img src=x onerror=bad()>','Raphael']);
 expect(document.querySelector('.room-quote img')).toBeNull();
});

test("a room table at the end of a reply is a rich card while its work goes on and stays one when it ends",async()=>{
 const message={id:91,member_id:1,text:'Summary\n\n| Name | Value |\n| --- | --- |\n| partial | complete |',created:1,status:'running'};
 api.roomMessages.mockResolvedValue({messages:[message]});await pane();
 const table=(): string=>document.querySelector('.ans > .message-text > .message-table')!.outerHTML;
 const running=table();
 expect(document.querySelector('.au-room-message .message-text')!.textContent).not.toContain('| partial');
 api.roomMessages.mockResolvedValue({messages:[{...message,status:'done'}]});
 event({type:'RoomsChanged',room_id:1});await flush();
 expect(table()).toBe(running);
 expect(document.querySelectorAll('.au-room-message .ans')).toHaveLength(1);
});

test("a member that waits for an answer elsewhere still reads as thinking while it speaks in a room",async()=>{
 api.membersList.mockResolvedValue({groups:[],members:[{id:1,name:"Alice",avatar:"pack:a:r0c0",role:"",group_id:null,pinned:false,position:0,unread:false,waiting:true,activity:"blocked",activity_label:"Waiting for your answer"}]});
 api.roomMessages.mockResolvedValue({messages:[{id:1,member_id:1,text:'',created:1,status:'running'}]});await pane();
 expect(document.querySelector('.au-room-thinking')!.textContent).toBe('AliceThinking');
});

test("each working member has a live action row which disappears when completed",async()=>{
 const replies=[{id:1,member_id:1,text:'',created:1,status:'running'},{id:2,member_id:0,text:'',created:2,status:'running'}];
 api.roomMessages.mockResolvedValue({messages:replies});const view=await pane();
 expect(document.querySelectorAll('.au-room-thinking')).toHaveLength(2);
 expect(document.querySelector('.au-room-thinking')!.textContent).toBe('AliceThinking');
 expect(document.querySelector('.au-room-thinking .av')).not.toBeNull();
 expect(document.querySelectorAll('.au-room-message')).toHaveLength(0);
 const parts = ["First.", "Second.\n\nMore."];
 const turn = { id: 44, messages: parts.map((text, seq) => ({ kind: "reply", seq, text, at_ms: seq + 1 })) };
 const lines = () => [...document.querySelectorAll("[data-room-part] .ans")].map(node => node.textContent);
 api.roomMessages.mockResolvedValue({ messages: [{ ...replies[0], turn }, replies[1]] });
 await view.refresh();
 expect(lines()).toEqual(["First.", "Second.More."]);
 expect(document.querySelectorAll('.live-presence')).toHaveLength(2);
 api.roomMessages.mockResolvedValue({messages:[{...replies[0],turn,status:'done',text:parts.join("\n\n")},{...replies[1],status:'done',text:'Finished'}]});
 event({type:'RoomsChanged',room_id:1});await flush();
 expect(document.querySelector('.au-room-thinking')).toBeNull();
 expect(lines()).toEqual(["First.", "Second.More.", "Finished"]);
 expect(document.querySelectorAll('.au-room-message')).toHaveLength(2);
});

test("new room saves a selected default responder and resets it when that member leaves",async()=>{
 await openNewGroupChat();document.querySelector<HTMLInputElement>('#room-name')!.value='Plans';document.querySelector('#room-name')!.dispatchEvent(new Event('input'));
 for(const id of [1,2])document.querySelector<HTMLElement>(`[data-dlg="member"][data-member="${id}"]`)!.click();
 document.querySelector<HTMLElement>('[data-dlg="responder"]')!.click();
 document.querySelector<HTMLElement>('#app-popover [data-value="member:2"]')!.click();
 document.querySelector<HTMLElement>('[data-dlg="create"]')!.click();await flush();
 expect(api.roomsCreate).toHaveBeenCalledWith({name:'Plans',member_ids:[1,2],group_id:null,default_responder:'member:2',request_id:expect.any(String)});
 await openNewGroupChat();
 for(const id of [1,2])document.querySelector<HTMLElement>(`[data-dlg="member"][data-member="${id}"]`)!.click();
 document.querySelector<HTMLElement>('[data-dlg="responder"]')!.click();document.querySelector<HTMLElement>('#app-popover [data-value="member:2"]')!.click();
 document.querySelector<HTMLElement>('[data-dlg="member"][data-member="2"]')!.click();
 expect(document.querySelector('[data-dlg="responder"]')!.textContent).toContain('Everyone decides');
});

test("reply controls target a member message and can be cancelled",async()=>{
 api.roomMessages.mockResolvedValue({messages:[{id:12,member_id:1,text:'Ready',created:1,status:'done'}]});await pane();
 document.querySelector<HTMLElement>('[data-room-act="reply"]')!.click();
 expect(document.querySelector('.cmp-quote')!.querySelector('.quote-author')!.textContent).toBe('Alice');
 draft('More details');document.querySelector<HTMLElement>('.cmp-send')!.click();await flush();
 expect(api.roomSend.mock.calls[0][5]).toBe(12);
 document.querySelector<HTMLElement>('[data-room-act="reply"]')!.click();document.querySelector<HTMLElement>('[data-act="remove-quote"]')!.click();
 expect((document.querySelector('.cmp-quote') as HTMLElement).hidden).toBe(true);
});

test("active exchanges expose stop, and the chief's wrap-up is its ordinary message",async()=>{
 api.roomStop.mockResolvedValue({stopped:true});
 api.roomMessages.mockResolvedValue({messages:[{id:12,member_id:1,text:'Bob owns testing',kind:'wrapup',created:1,status:'done'}],exchange:{state:'running',stop_requested:0}});
 await pane();
 const wrapup=document.querySelector('.au-room-wrapup')!;
 expect(wrapup.querySelector('.au-room-author')!.textContent).toBe('Alice');
 expect(wrapup.textContent).not.toContain('Wrap-up');
 expect(wrapup.querySelector('h3')).toBeNull();
 expect(document.querySelector('.au-room-crown')!.getAttribute('aria-label')).toBe('Chief of staff');
 expect(document.querySelector('.au-room-crown')!.childElementCount).toBe(0);
 document.querySelector<HTMLElement>('.au-room-pane .composer[data-task-state="running"] .cmp-stop')!.click();await flush();expect(api.roomStop).toHaveBeenCalledWith(1);
 api.roomMessages.mockResolvedValue({messages:[],exchange:{state:'stopped',stop_requested:1}});event({type:'RoomsChanged',room_id:1});await flush();
 expect(document.querySelector('.au-room-pane .composer[data-task-state="running"] .cmp-stop')).toBeNull();
});

test("a blocked reply is a line of the thread after its exchange, with its reason in words",async()=>{
 const intent=(id:number,origin:number,reason:string)=>({id,origin_message_id:origin,source_message_id:origin,recipient_id:1,recipient_name:'Alice',state:'blocked',reason});
 api.roomMessages.mockResolvedValue({messages:[{id:1,member_id:null,text:'@Alice check',created:1,status:'done'},{id:2,member_id:0,text:'On it.',created:2,status:'done',origin_message_id:1},
   {id:3,member_id:null,text:'@Alice again',created:3,status:'done'}],exchange:{state:'stopped',stop_requested:1,reply_intents:[intent(7,1,'cli_rate_limited'),intent(8,3,'cli_quota'),intent(9,3,'mystery')]}});
 await pane();
 const rows=[...document.querySelectorAll('.au-room-thread > li:not(.day)')].map(row=>row.matches('.room-intent-blocked')?row.textContent:(row as HTMLElement).dataset.roomMessage);
 expect(rows).toEqual(['1','2',"Alice couldn't reply: Rate limited for too many requests",'3',"Alice couldn't reply: Subscription quota used up","Alice couldn't reply: Something went wrong"]);
 expect(document.querySelector('.au-room-controls')!.textContent).toBe('');
});

test("the owner's Stop after a member spoke leaves no line for the members that had not (R-CHAT-STOP-02), before anyone spoke it does",async()=>{
 const intent=(id:number,origin:number,reason:string)=>({id,origin_message_id:origin,source_message_id:origin,recipient_id:1,recipient_name:'Alice',state:'blocked',reason});
 api.roomMessages.mockResolvedValue({messages:[{id:1,member_id:null,text:'@Alice @Bob check',created:1,status:'done'},{id:2,member_id:0,text:'On it.',created:2,status:'done',origin_message_id:1},
   {id:3,member_id:null,text:'@Alice again',created:3,status:'done'}],exchange:{state:'stopped',stop_requested:1,reply_intents:[intent(7,1,'owner'),intent(8,3,'owner'),intent(9,1,'cli_quota')]}});
 await pane();
 const rows=[...document.querySelectorAll('.au-room-thread > li:not(.day)')].map(row=>row.matches('.room-intent-blocked')?row.textContent:(row as HTMLElement).dataset.roomMessage);
 expect(rows).toEqual(['1','2',"Alice couldn't reply: Subscription quota used up",'3',expect.stringContaining("Alice couldn't reply")]);
 expect(rows.filter(row=>String(row).includes('Alice'))).toHaveLength(2);
});

test("a named member that passed, a stalled reply and an API brain's limits each say so, not that something went wrong",async()=>{
 const intent=(id:number,reason:string)=>({id,origin_message_id:1,source_message_id:1,recipient_id:1,recipient_name:'Alice',state:'blocked',reason});
 api.roomMessages.mockResolvedValue({messages:[{id:1,member_id:null,text:'@Alice check',created:1,status:'done'}],exchange:{state:'stopped',stop_requested:0,
   reply_intents:[intent(7,'no_reply'),intent(8,'stalled'),intent(9,'usage_limit'),intent(10,'rate_limit'),intent(11,'cli_context_overflow'),intent(12,'cli_safety_filter')]}});
 await pane();
 expect([...document.querySelectorAll('.room-intent-blocked')].map(row=>row.textContent)).toEqual(["Alice couldn't reply: Gave no answer",
   "Alice couldn't reply: No progress for too long","Alice couldn't reply: Subscription quota used up",
   "Alice couldn't reply: Rate limited for too many requests","Alice couldn't reply: Too much text to read at once",
   "Alice couldn't reply: Blocked by Google's safety filter"]);
});

test("a hand-off line names its assignee and opens their conversation with the request, result and files, never its number",async()=>{
 api.roomMessages.mockResolvedValue({messages:[{id:1,member_id:0,text:'Alice, write the report.',created:1,status:'done',turn_id:5}],exchange:null,handoffs:[{task_id:42,source_turn_id:5,work_turn_id:6,member_id:1,member_name:'Alice',from_member_id:0,stage_id:'stage-xyz',mode:'work',state:'done',reason:null,created_at_ms:2,ready_at_ms:2,dispatch_policy:'immediate',request:'Write the report.',result:'Report ready.',evidence:[{kind:'artifact',uri:'out/report.html',mime:'text/html',digest:'abc',verdict:'verified'}]}]});
 const view=await pane();
 const line=document.querySelector<HTMLElement>('[data-handoff="42"]')!;
 expect(line.textContent).toBe(`2 messages between ${t("agent.title")} and Alice`);
 line.querySelector<HTMLElement>('.event-count')!.click();
 const chat=view.el.querySelector<HTMLElement>(':scope > .peer-chat')!;
 expect(chat.getAttribute('aria-label')).toBe(`${t("agent.title")} ⇄ Alice`);
 expect([...chat.querySelectorAll('.peer-line')].map(row=>row.querySelector('.peer-who')!.textContent)).toEqual([t("agent.title"),'Alice']);
 expect(chat.querySelector('.peer-line .message-text')!.textContent).toBe('Write the report.');
 expect(chat.querySelector('.handoff-files')!.textContent).toBe('report.html');
 expect(line.textContent+chat.textContent).not.toMatch(/42|abc|stage-xyz/);
 chat.querySelector<HTMLElement>('.peer-close')!.click();
 expect(view.el.querySelector('.peer-chat')).toBeNull();
});

test("a member's own work is its own line that opens its conversation, and each pair of members has its own line",async()=>{
 const base={source_turn_id:5,member_name:'Alice',stage_id:'',mode:'work' as const,reason:null,created_at_ms:2,ready_at_ms:2,dispatch_policy:'immediate' as const,request:'',result:'',evidence:[]};
 api.roomMessages.mockResolvedValue({messages:[{id:1,member_id:0,text:'Team, compare the sources.',created:1,status:'done',turn_id:5}],exchange:null,handoffs:[
  {...base,task_id:41,work_turn_id:61,member_id:1,from_member_id:1,own_work:true,state:'running'},
  {...base,task_id:42,work_turn_id:62,member_id:1,from_member_id:0,state:'running',request:'Check the first source.'},
  {...base,task_id:43,work_turn_id:63,member_id:2,member_name:'Bob',from_member_id:0,state:'done',request:'Check the second source.',result:'Bob, done.'},
  {...base,task_id:44,work_turn_id:64,member_id:2,member_name:'Bob',from_member_id:0,state:'done',request:'And the third.',result:'Done too.'}]});
 const view=await pane();
 const lines=[...view.el.querySelectorAll<HTMLElement>('.handoff-row > .handoff-event')];
 expect(lines.map(line=>line.textContent)).toEqual([`Alice's private workRunning`,`1 message between ${t("agent.title")} and AliceRunning`,`4 messages between ${t("agent.title")} and Bob`]);
 expect(lines[0]!.dataset.act).toBeUndefined();
 const opened=vi.fn();window.addEventListener('raphael:open-member',opened);
 try {
  lines[0]!.click();
  expect(opened.mock.calls[0][0].detail).toEqual({memberId:1,turnId:61});
  expect(view.el.querySelector('.peer-chat')).toBeNull();
 } finally { window.removeEventListener('raphael:open-member',opened); }
 lines[2]!.querySelector<HTMLElement>('.event-count')!.click();
 const chat=view.el.querySelector<HTMLElement>(':scope > .peer-chat')!;
 expect(chat.getAttribute('aria-label')).toBe(`${t("agent.title")} ⇄ Bob`);
 expect([...chat.querySelectorAll('.peer-line .message-text')].map(text=>text.textContent)).toEqual(['Check the second source.','Bob, done.','And the third.','Done too.']);
 view.close();
});

test("the board a group's pill opens hangs centred under it",async()=>{
 api.roomMessages.mockResolvedValue({messages:[],handoffs:[],decisions:[{id:4,member_id:0,text:'One stage owner'}]});
 const view=await pane();
 const toggle=view.el.querySelector<HTMLButtonElement>('.room-meeting-row button')!;
 toggle.getBoundingClientRect=()=>new DOMRect(101,40,768,32);
 const spies=[vi.spyOn(HTMLElement.prototype,"clientLeft","get").mockReturnValue(1),vi.spyOn(HTMLElement.prototype,"offsetWidth","get").mockReturnValue(360)];
 toggle.click();
 expect(parseFloat(document.getElementById("app-popover")!.style.left)+180).toBe(485);
 toggle.click();
 for(const spy of spies)spy.mockRestore();
 view.close();
});

test("concurrent speech stays visible beside the board and a report opens its real private turn",async()=>{
 const task:HandoffView={task_id:42,source_turn_id:5,work_turn_id:6,member_id:1,member_name:'Alice',from_member_id:1,
  stage_id:'review',mode:'work',state:'done',reason:null,created_at_ms:2,ready_at_ms:2,dispatch_policy:'immediate',result:'Public result',evidence:[{id:51,kind:'artifact',uri:'out/review.txt',digest:'receipt',verdict:'verified'}]};
 api.roomMessages.mockResolvedValue({messages:[
  {id:1,member_id:0,text:'',created:1,status:'running'},
  {id:2,member_id:1,text:'',created:1,status:'running'},
  {id:3,member_id:1,text:'Public result',created:2,status:'done',kind:'report',report:task}],
  handoffs:[task],decisions:[{id:4,member_id:0,text:'One stage owner'}]});
 const view=await pane();
 expect(view.el.querySelectorAll('.au-room-thinking')).toHaveLength(2);
 const row=view.el.querySelector<HTMLElement>('.room-meeting-row')!;
 expect(row.hidden).toBe(false);
 expect(view.el.querySelector('.ra-scroll')!.contains(row)).toBe(false);
 expect(view.el.querySelector('.thread [data-room-board]')).toBeNull();
 row.querySelector<HTMLButtonElement>('button')!.click();
 expect(document.querySelector('#app-popover [data-room-board]')?.textContent).toContain('One stage owner');
 expect(document.querySelector('#app-popover .card-status')).not.toBeNull();
 row.querySelector<HTMLButtonElement>('button')!.click();
 api.core.mockResolvedValueOnce({kind:"text",name:"review.txt",text:"Approved artifact"});
 view.el.querySelector<HTMLButtonElement>('[data-room-act="artifact-open"]')!.click(); await flush();
 expect(view.el.querySelector('.file-source')?.textContent).toBe("Approved artifact"); view.el.querySelector<HTMLButtonElement>('[data-page-back]')!.click();
 expect(view.el.querySelectorAll('[data-room-report="42"]')).toHaveLength(1);
 expect(view.el.querySelector('[data-handoff="42"]')).toBeNull();
 const opened=vi.fn();window.addEventListener('raphael:open-member',opened);
 try {
  view.el.querySelector<HTMLButtonElement>('[data-room-act="private-work"]')!.click();
  expect(app.go).toHaveBeenCalledWith('agent');
  expect(opened.mock.calls[0][0].detail).toEqual({memberId:1,turnId:6});
 } finally { window.removeEventListener('raphael:open-member',opened);view.close(); }
});

test("a closing message is what the chief wrote, escaped, with no parts imposed on it",async()=>{
 setLocale('zh-TW');
 api.membersList.mockResolvedValue({members:[{id:0,name:'拉斐爾',avatar:''},{id:1,name:'小晴',avatar:''}],groups:[]});
 api.roomMessages.mockResolvedValue({messages:[{id:12,member_id:0,kind:'wrapup',created:1,status:'done',text:'我們先測試，小晴來做。<script>bad()</script>'}]});
 await pane();
 const card=document.querySelector('.au-room-wrapup')!;
 expect(card.querySelector('h3')).toBeNull();
 expect(card.textContent).toContain('我們先測試，小晴來做。');
 expect(card.textContent).toContain('<script>bad()</script>');
 expect(card.querySelector('script')).toBeNull();
});

test("a member's question waits in the room above its composer, and its row says so",async()=>{
 setLocale('zh-TW');
 const question={id:'q1',task_id:9,member_id:1,prefix:'問',text:'本機指令',tier:'ask',created_at_ms:1,expires_at_ms:2,room_id:1,permission:{id:'q1',source:'background',kind:'local_command',service:'小晴',tool:'local_exec',summary:'Get-Process',reason:'D:/repo',digest:'d',always:false,state:'pending',expires_at_ms:2}};
 api.core.mockImplementation(async(method:string,params:{room_id?:number})=>method==='background.questions.list'?{questions:params.room_id===1?[question]:[]}:{});
 api.roomMessages.mockResolvedValue({messages:[]});
 await pane();await flush();
 const card=document.querySelector('.au-room-pane .ra-dock .ra-bgq .permission-card')!;
 expect(card.textContent).toContain('Get-Process');
 expect(api.core).toHaveBeenCalledWith('background.questions.list',{room_id:1});
 expect(card.querySelector('[data-act="local-settings"]')).toBeNull();
 api.roomsList.mockResolvedValue({rooms:[{...room,waiting:true,preview:'舊的預覽'}]});
 const section=createRoomsSection(()=>true);document.body.append(section);await flush();
 expect(section.querySelector('[data-room="1"] .mb-dot.is-wait')).not.toBeNull();
 expect(section.querySelector('[data-room="1"] .mb-row-p')!.textContent).toBe('等你處理');
});


test("unchanged room reads retain heading faces and lines; unrelated workers read nothing", async () => {
  api.roomMessages.mockResolvedValue({ messages: [{ id: 71, room_id: 1, member_id: 1, text: "A settled reply", created: 1, status: "done" }] });
  const view = await pane(), line = view.el.querySelector(".tn"), face = view.el.querySelector(".au-room-faces .av");
  const input = draft("Unsent draft"); input.focus(); input.setSelectionRange(3, 3);
  await view.refresh();
  expect(view.el.querySelector(".tn")).toBe(line); expect(view.el.querySelector(".au-room-faces .av")).toBe(face);
  expect(document.activeElement).toBe(input); expect(input.selectionStart).toBe(3);
  api.roomMessages.mockClear();
  event({ type: "WorkerChanged", task_id: 999, state: "running", running: true }); await flush();
  event({ type: "RoomsChanged", room_id: 2 }); await flush();
  expect(api.roomMessages).not.toHaveBeenCalled(); view.close();
});

test("a new room message retains older slime lines across animation clocks", async () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
  let view: Awaited<ReturnType<typeof pane>> | undefined;
  try {
    const message = { id: 71, room_id: 1, member_id: 1, text: "A settled reply", created: 1, status: "done" };
    api.roomMessages.mockResolvedValue({ messages: [message] }); view = await pane();
    const line = view.el.querySelector('[data-room-message="71"]'), face = line!.querySelector("svg.slime");
    clock.mockReturnValue(3000);
    api.roomMessages.mockResolvedValue({ messages: [message, { ...message, id: 72, text: "A new reply", created: 2 }] });
    await view.refresh();
    expect(view.el.querySelector('[data-room-message="71"]')).toBe(line);
    expect(line!.querySelector("svg.slime")).toBe(face);
    expect(view.el.querySelector('[data-room-message="72"]')?.textContent).toContain("A new reply");
  } finally { clock.mockRestore(); view?.close(); }
});

test("late room delivery retains the next draft saved while switching away", async () => {
 let accept!: (value: unknown) => void;
 api.roomSend.mockImplementationOnce(()=>new Promise(resolve=>{accept=resolve;}));
 const view=await pane();draft('Submitted sample');view.el.querySelector<HTMLFormElement>('form.composer')!.requestSubmit();await flush();
 draft('Next unfinished sample');view.close();
 accept({message_id:1,duplicate:false});await flush();await view.open(1);
 expect(view.el.querySelector<HTMLTextAreaElement>('#room-message')!.value).toBe('Next unfinished sample');view.close();
});

test("empty meetings hide the pinned row and an open board refreshes in place",async()=>{
 const view=await pane();
 const row=view.el.querySelector<HTMLElement>('.room-meeting-row')!;
 expect(row.hidden).toBe(true);
 const task:HandoffView={task_id:42,source_turn_id:5,work_turn_id:6,member_id:1,member_name:'Alice',from_member_id:1,
  stage_id:'Review',mode:'work',state:'running',reason:null,created_at_ms:2,ready_at_ms:2,dispatch_policy:'immediate',result:'',evidence:[]};
 api.roomMessages.mockResolvedValue({messages:[],handoffs:[task],decisions:[]});
 await view.refresh();
 expect(row.hidden).toBe(false);
 const anchor=row.querySelector<HTMLButtonElement>('button')!;
 anchor.click();
 const panel=document.querySelector('#app-popover')!;
 expect(anchor.getAttribute('aria-expanded')).toBe('true');
 api.roomMessages.mockResolvedValue({messages:[],handoffs:[{...task,state:'done'}],decisions:[{id:5,member_id:0,text:'Ship it'}]});
 await view.refresh();
 expect(row.querySelector('button')).toBe(anchor);
 expect(document.querySelector('#app-popover')).toBe(panel);
 expect(panel.querySelector('.card-status.is-done')).not.toBeNull();
 expect(panel.textContent).toContain('Ship it');
 api.roomMessages.mockResolvedValue({messages:[],handoffs:[],decisions:[]});
 await view.refresh();
 expect(row.hidden).toBe(true);
 expect(document.querySelector('#app-popover')).toBeNull();
 view.close();
});

test("a room is made of slimes: Raphael is not offered, the chief is the required first member, and no chief means no room to make",async()=>{
 const people=[{id:0,name:"Raphael",avatar:"",raphael:true},{id:1,name:"Alice",avatar:""},{id:2,name:"Bob",avatar:""}] as unknown as Member[];
 api.membersList.mockResolvedValue({members:people,groups:[],team_context:{primary_id:2,chief_id:2}});
 await openNewGroupChat();
 expect([...document.querySelectorAll<HTMLElement>('[data-dlg="member"]')].map(row=>row.dataset.member)).toEqual(['2','1']);
 const chief=document.querySelector<HTMLButtonElement>('[data-dlg="member"][data-member="2"]')!;
 expect(chief.disabled).toBe(true);expect(chief.getAttribute('aria-pressed')).toBe('true');
 expect(document.querySelector<HTMLInputElement>('#room-name')!.value).toBe('Bob');
 document.querySelector<HTMLElement>('[data-dlg="cancel"]')!.click();
 api.membersList.mockResolvedValue({members:people.slice(0,1),groups:[],team_context:{primary_id:null,chief_id:null}});
 await openNewGroupChat();
 expect(document.querySelector('[data-dlg="member"], #room-name')).toBeNull();
 expect(api.roomsCreate).not.toHaveBeenCalled();
});

test("one speaker's messages that follow each other are marked as one run, and a quote, a thread or a card ends it", async () => {
  const say = (id: number, member_id: number | null, more: object = {}) => ({ id, member_id, text: `words ${id}`, created: id, status: "done", ...more });
  api.roomMessages.mockResolvedValue({ messages: [
    say(1, 1), say(2, 1), say(3, 1, { reply_count: 2, reply_thread_id: 9 }), say(4, 1), say(5, 2), say(6, null), say(7, null),
    say(8, null, { reply_reference: { message_id: 1, author_kind: "member", author_member_id: 1 } }),
  ] });
  const view = await pane();
  expect([...view.el.querySelectorAll<HTMLElement>(".au-room-message")].map(line => `${line.dataset.roomMessage}${line.classList.contains("is-continued") ? "+" : ""}`))
    .toEqual(["1", "2+", "3+", "4", "5", "6", "7+", "8"]);
  view.close();
});

test.each([[2, 2, undefined], [4, 4, undefined], [9, 4, "+5"], [24, 4, "+20"]])("the header of a group of %i shows %i faces and counts the rest", async (size, faces, more) => {
  const members = Array.from({ length: size }, (_, at) => ({ id: at + 1, name: `Member ${at + 1}`, avatar: null, role: "" }));
  const plain = await api.membersList();
  api.membersList.mockResolvedValue({ ...plain, members });
  api.roomsList.mockResolvedValue({ rooms: [{ ...room, member_ids: members.map(member => member.id) }] });
  const view = await pane();
  const heading = view.el.querySelector(".au-room-heading")!;
  expect(heading.querySelectorAll(".au-room-participant")).toHaveLength(faces as number);
  expect(heading.querySelector(".au-room-rest")?.textContent).toBe(more);
  expect(heading.querySelector(".au-room-rest")?.getAttribute("data-tooltip")?.split(" · ").length).toBe(more ? size - 4 : undefined);
  expect(heading.querySelector("b")?.textContent).toBe("Launch");
  const css = readFileSync(join(__dirname, "automations.css"), "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain(".au-room-rest { align-self: center; margin-left: var(--sp-1); font-size: var(--fs-xs); line-height: 18px; color: var(--text-2); }");
  view.close();
  api.membersList.mockResolvedValue(plain);
  api.roomsList.mockResolvedValue({ rooms: [room] });
});

test("composing a room name leaves the room open until the next Enter", async () => {
  await openNewGroupChat();
  document.querySelector<HTMLElement>('[data-dlg="member"][data-member="2"]')!.click();
  const input = document.querySelector<HTMLInputElement>("#room-name")!;
  const commit = startComposition(input, "會議");
  expect(api.roomsCreate).not.toHaveBeenCalled();
  commit();
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await flush();
  expect(api.roomsCreate).toHaveBeenCalledWith(expect.objectContaining({ name: "會議" }));
});

test("a chosen row is filled with the selected fill, at rest and under the pointer", () => {
  const css = readFileSync(join(__dirname, "automations.css"), "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain('\n.btn.room-row[aria-pressed="true"], .btn.room-row[aria-pressed="true"]:hover:not(:disabled) { background: var(--fill); }\n');
});

test("in the group dialog a chosen row has no fill of its own and its circle wears the switch's colour", () => {
  const css = readFileSync(join(__dirname, "automations.css"), "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain('\n.au-group-dialog .btn.room-row[aria-pressed="true"]:not(:hover) { background: transparent; }\n');
  expect(css).toContain('\n.au-group-dialog .btn.room-row[aria-pressed="true"] .room-row-mark { background: var(--tg-on); }\n');
});

test("group saves hold every choice and Cancel until a failure restores the draft", async () => {
  for (const kind of ["create", "members", "roles"]) {
    if (kind === "create") {
      await openNewGroupChat();
      document.querySelector<HTMLElement>('[data-dlg="member"][data-member="2"]')!.click();
    } else {
      await pane();
      document.querySelector<HTMLElement>('[data-room-menu]')!.click();
      document.querySelector<HTMLElement>(`#app-popover [data-pick="${kind}"]`)!.click();
      await flush();
    }
    const dialog = document.querySelector<HTMLElement>(".au-group-dialog")!;
    const name = dialog.querySelector<HTMLInputElement>("#room-name");
    if (name) name.value = "Draft";
    const controls = [...dialog.querySelectorAll<HTMLButtonElement>("button")];
    const before = controls.map(button => button.disabled);
    const call = kind === "create" ? api.roomsCreate : api.roomsUpdate;
    let refuse!: (error: Error) => void;
    call.mockClear().mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject; }));
    const save = dialog.querySelector<HTMLButtonElement>('[data-dlg="create"], [data-dlg="save"]')!;
    save.click();
    expect(controls.every(button => button.disabled)).toBe(true);
    if (name) expect(name.readOnly).toBe(true);
    save.click();
    dialog.querySelector<HTMLButtonElement>('[data-dlg="cancel"]')!.click();
    document.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", bubbles: true}));
    expect(dialog.isConnected).toBe(true);
    expect(call).toHaveBeenCalledOnce();
    refuse(new Error("offline"));
    await flush();
    expect(controls.map(button => button.disabled)).toEqual(before);
    if (name) {
      expect(name.value).toBe("Draft");
      expect(name.readOnly).toBe(false);
    }
    dialog.querySelector<HTMLButtonElement>('[data-dlg="cancel"]')!.click();
    expect(dialog.isConnected).toBe(false);
    document.body.replaceChildren();
  }
});

test("generated group names fit the field without splitting a visible character", async () => {
  const list = await api.membersList();
  const prefix = "a".repeat(23);
  for (const character of ["😀", "a\u0301", "👩‍💻", "🇵🇹"]) {
    for (const initial of [true, false]) {
      const start = initial ? prefix : "a".repeat(20);
      api.membersList.mockResolvedValueOnce({...list, members: [
        {id: 1, name: initial ? start + character : start, avatar: ""},
        {id: 2, name: character, avatar: ""},
      ]});
      await openNewGroupChat();
      const name = document.querySelector<HTMLInputElement>("#room-name")!;
      if (!initial) document.querySelector<HTMLButtonElement>('[data-dlg="member"][data-member="2"]')!.click();
      expect(name.value).toBe(start);
      expect(name.value.length).toBeLessThanOrEqual(name.maxLength);
      document.querySelector<HTMLButtonElement>('[data-dlg="cancel"]')!.click();
    }
  }
});

test("a pairing card drawn again while its answer is on the way keeps its buttons held, in a group and in its side thread", async () => {
  const turn = { id: 22, pairings: [{ id: "pair", member_id: 1, platform: "telegram", code: "12345", who: "Alex", state: "pending" }] };
  const said = { id: 22, member_id: 1, text: "Question", created: 1, status: "done", turn };
  let round = 0;
  api.roomMessages.mockImplementation(async (_room: number, _before?: number, thread?: number) => {
    const message = { ...said, turn: { ...turn, pairings: [{ ...turn.pairings[0]!, code: `code-${round++}` }] } };
    return thread === 4 ? { parent: message, messages: [] } : { messages: [message] };
  });
  api.core.mockImplementation(async (method: string) => method.startsWith("messaging.") ? new Promise(() => {}) : { thread_id: 4 });
  const view = await pane(); await flush();
  const allow = (place: string) => view.el.querySelector<HTMLButtonElement>(`${place} [data-act="pairing-allow"]`)!;
  try {
    view.el.querySelector<HTMLButtonElement>('[data-room-act="thread"]')!.click();
    await vi.waitFor(() => expect(allow(".room-side-thread")).not.toBeNull());
    for (const place of [".au-room-thread", ".room-side-thread"]) {
      const first = allow(place);
      first.click();
      if (place === ".au-room-thread") await view.refresh(); else event({ type: "RoomsChanged", room_id: 1 });
      await flush();
      expect(first.isConnected).toBe(false);
      expect(allow(place).disabled).toBe(true);
    }
  } finally { api.core.mockReset(); api.roomMessages.mockReset(); view.close(); }
});

test("grouping checks each adjacent pair once and never draws cards for a cached row", async () => {
  const messages = [1, 2, 3].map(id => ({ id, member_id: 1, text: String(id), created: id, status: "done", turn: {
    id, pairings: id === 2 ? [{ id: "pair", member_id: 1, platform: "telegram", code: "12345", who: "Alex", state: "pending" }] : [],
  } }));
  const render = vi.spyOn(timeline, "conversationCardsHTML");
  api.roomMessages.mockResolvedValue({ messages });
  const view = await pane();
  try {
    expect(render).toHaveBeenCalledTimes(3);
    expect([...view.el.querySelectorAll(".au-room-message")].map(item => item.classList.contains("is-continued"))).toEqual([false, true, false]);
    const check = vi.spyOn(timeline, "hasConversationCards");
    render.mockClear();
    view.el.querySelector<HTMLElement>('[data-room-act="reply"]')!.click();
    expect(check).toHaveBeenCalledTimes(2);
    expect(render).not.toHaveBeenCalled();
    check.mockRestore();
  } finally { render.mockRestore(); view.close(); }
});

test("a face in a room and its thread is tied to the last bubble of words even when cards follow it", () => {
  const css = readFileSync("src/main/automations.css", "utf8").replace(/\r\n/g, "\n");
  const tied = /\n {2}([^\n{]+) \{ anchor-name: --speaker-line; \}/.exec(css)![1]!;
  const lastWords = ".ra-body > .chat-message:not(:has(~ .chat-message > :is(.ans, .ans-line, .rich-block))) > .ans-line:not(:has(~ .rich-block)) > .message-actions";
  expect(tied).toContain(`.au-room-thread .tn > .ra > ${lastWords}`);
  expect(tied).toContain(`.room-side-thread .tn > .ra > ${lastWords}`);
  expect(tied).not.toContain(".chat-message:last-child");
});

test("a room's thread starts and ends at a private conversation's distances from the header and the message box", () => {
  const room = readFileSync("src/main/automations.css", "utf8").replace(/\r\n/g, "\n"), agent = readFileSync("src/main/agent.css", "utf8").replace(/\r\n/g, "\n");
  expect(agent).toContain(".thread > .day:first-child { margin-top: var(--sp-1); }");
  expect(room).toContain(".au-room-thread { padding: var(--sp-1) 0 0; }");
  expect(agent).toContain(".ra-older:empty { display: none; }");
});

test("a room copies literal owner text even when it looks like a receipt", async () => {
  const text = '{"type":"action","text":"Example"}';
  api.roomMessages.mockResolvedValue({ messages: [{ id: 12, member_id: null, text, created: 1, status: "done" }] });
  const copy = vi.spyOn(ui, "copyButton").mockResolvedValue(true);
  const view = await pane();
  try {
    view.el.querySelector<HTMLButtonElement>('.owner-message [data-act="copy-message"]')!.click();
    expect(copy).toHaveBeenCalledWith(expect.any(HTMLElement), text);
  } finally { copy.mockRestore(); view.close(); }
});

test("only touching bubbles join a speaker's messages in the room and its side thread", async () => {
  const picture = "![View](https://example.com/scene.png)", diagram = "```mermaid\nflowchart LR\nA-->B\n```";
  const chart = '```chart\n{"type":"bar","title":"Visitors","units":"people","labels":["Mon","Tue"],"series":[{"name":"Visits","values":[3,2]}]}\n```';
  const file = { id: "a".repeat(32) + ".csv", name: "data.csv", mime: "text/csv", size: 20 };
  const messages = ["First", diagram, "Next", picture, "Next", chart, "Next", "Before\n\n" + picture, "Next",
    picture + "\n\nAfter", "Next", "Before\n\n" + diagram + "\n\nAfter", "Next", "```chart\n{}\n```", "Last",
    "Owner", "", "Next", "With file", "Last"].map((text, i) => ({
    id: i + 1, member_id: i < 15 ? 1 : null, text, created: i + 1, status: "done", attachments: [16, 18].includes(i) ? [file] : [],
  }));
  api.roomMessages.mockImplementation(async (_room: number, _before?: number, thread?: number) => thread === 4
    ? { parent: { ...messages[0], id: 30 }, messages } : { messages });
  const view = await pane();
  try {
    const joined = (attr: string) => [...view.el.querySelectorAll(`[data-${attr}-message].is-continued`)].map(node => Number(node.getAttribute(`data-${attr}-message`)));
    expect(joined("room")).toEqual([8, 11, 12, 13, 14, 15, 20]);
    api.core.mockResolvedValueOnce({ thread_id: 4 });
    view.el.querySelector<HTMLButtonElement>('[data-room-act="thread"]')!.click();
    await vi.waitFor(() => expect(view.el.querySelector('[data-side-message="20"]')).not.toBeNull());
    expect(joined("side")).toEqual([8, 11, 12, 13, 14, 15, 20]);
  } finally { api.roomMessages.mockReset(); view.close(); }
});

test("a room groups the edges of the displayed parts of a reply envelope", async () => {
  const picture = "![View](https://example.com/scene.png)";
  const messages = ["First", JSON.stringify({ messages: [picture, "After"] }), "Next", JSON.stringify({ messages: ["Before", picture] }), "Last"]
    .map((text, i) => ({ id: i + 1, member_id: 1, text, created: i + 1, status: "done" }));
  api.roomMessages.mockResolvedValue({ messages });
  const view = await pane();
  try {
    expect([...view.el.querySelectorAll<HTMLElement>(".au-room-message.is-continued")].map(node => node.dataset.roomMessage)).toEqual(["3", "4"]);
  } finally { view.close(); }
});

test("paged room Find counts owner and member cells without table punctuation or chart duplicates", async () => {
  const table = "| Part | Cost |\n| --- | --- |\n| Frame | 120 |\n| Wheel | 80 |";
  const messages = Array.from({ length: 40 }, (_, at) => ({
    id: at + 1, created: at + 1, member_id: at === 0 ? null : 1, status: "done", text: at === 0 || at === 39 ? table : "Other",
  }));
  api.roomMessages.mockResolvedValue({ messages });
  const view = await pane();
  try {
    view.find();
    const field = view.el.querySelector<HTMLInputElement>(".ra-find-input")!;
    const search = async (words: string) => {
      field.value = words; field.dispatchEvent(new Event("input"));
      await vi.waitFor(() => expect(view.el.querySelector(".ra-find-count")!.textContent).not.toBe(t("common.loading")));
    };
    await search("---");
    expect(view.el.querySelector(".ra-find-count")!.textContent).toBe(t("chat.findEmpty"));
    await search("Frame");
    expect(view.el.querySelector(".ra-find-count")!.textContent).toBe("2/2");
    expect(view.el.querySelector('[data-room-message="40"] td mark.is-current')?.textContent).toBe("Frame");
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(view.el.querySelector('[data-room-message="1"] td mark.is-current')?.textContent).toBe("Frame");
  } finally { view.close(); }
});

test("a room and a side thread retry their own page answers above the visible composer", async () => {
  const page = { id: "project", title: "Project", rev: 1, height: 320, source: "html", server: null };
  api.pagesOpen.mockResolvedValue({ ...page, url: "http://127.0.0.1:9/project" });
  const message = (id: number) => ({ id, member_id: 1, text: "Choose", created: id, status: "done", turn: {
    id, pages: [page], owner_questions: [{ id: "choose-" + id, member_id: 1, turn_id: id, kind: "show_page",
      card_id: page.id, state: "asked", question: "Which project?", options: [], free_text: true }],
  } });
  api.roomMessages.mockImplementation(async (_room: number, _before?: number, thread?: number) => ({ messages: [message(thread ? 22 : 11)] }));
  const view = await pane();
  try {
    for (const side of [false, true]) {
      if (side) {
        api.core.mockResolvedValueOnce({ thread_id: 84 });
        view.el.querySelector<HTMLButtonElement>('[data-room-act="thread"]')!.click();
        await vi.waitFor(() => expect(view.el.querySelector(".room-side-thread .pg-frame")).not.toBeNull());
      }
      const stage = view.el.querySelector<HTMLElement>(side ? ".room-side-thread" : ":scope > .ra-stage")!;
      stage.querySelector<HTMLIFrameElement>(".pg-frame")!.dispatchEvent(new Event("load"));
      stage.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
      const form = stage.querySelector<HTMLFormElement>(":scope > .ra-dock .composer")!;
      const input = form.querySelector<HTMLTextAreaElement>(".cmp-input")!;
      const id = side ? "choose-22" : "choose-11";
      const words = side ? "Second project" : "First project";
      input.value = words;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      api.ownerQuestionAnswer.mockRejectedValueOnce(new Error("core is not running")).mockResolvedValueOnce({ status: "answered", accepted: true });
      form.requestSubmit();
      await flush();
      expect(api.ownerQuestionAnswer).toHaveBeenLastCalledWith(id, words);
      expect(input.value).toBe(words);
      expect(form.querySelector(".composer-failure")?.textContent).toContain(t("format.010"));
      form.querySelector<HTMLButtonElement>("[data-card-retry]")!.click();
      await flush();
      expect(api.ownerQuestionAnswer).toHaveBeenLastCalledWith(id, words);
      expect(input.value).toBe("");
      expect(form.querySelector(".composer-failure")).toBeNull();
      if (!side) view.el.querySelector<HTMLButtonElement>(".mb-head [data-page-back]")!.click();
    }
    expect(api.ownerQuestionAnswer).toHaveBeenCalledTimes(4);
    expect(api.roomSend).not.toHaveBeenCalled();
  } finally { api.roomMessages.mockReset(); view.close(); }
});

test("room Find keeps a neighbouring thread and uncovers the room when the thread overlaps", async () => {
  api.roomMessages.mockResolvedValue({ messages: [{ id: 12, member_id: 1, text: "Parent", created: 1, status: "done" }] });
  const view = await pane();
  const main = document.createElement("main");
  main.className = "main can-split-thread";
  document.body.append(main);
  main.append(view.el);
  const open = async () => {
    api.core.mockResolvedValueOnce({ thread_id: 82 });
    view.el.querySelector<HTMLButtonElement>('[data-room-act="thread"]')!.click();
    await flush();
    return view.el.querySelector<HTMLTextAreaElement>(".room-side-thread .cmp-input")!;
  };
  try {
    const input = await open();
    input.value = "Unsent";
    input.dispatchEvent(new Event("input"));
    view.find();
    const field = view.el.querySelector<HTMLInputElement>(".ra-find input")!;
    expect(document.activeElement).toBe(field);
    field.value = "Parent";
    main.classList.remove("can-split-thread");
    expect(input.isConnected).toBe(true);
    main.classList.add("can-split-thread");
    expect(input.value).toBe("Unsent");
    main.classList.remove("can-split-thread");
    input.focus();
    view.find();
    expect(input.isConnected).toBe(false);
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("Parent");
    const reopened = await open();
    expect(reopened.value).toBe("Unsent");
    expect(reopened.closest(".room-side-thread")!.contains(document.activeElement)).toBe(true);
    view.el.querySelector<HTMLButtonElement>('[data-room-act="reply"]')!.click();
    expect(reopened.isConnected).toBe(false);
    expect(view.el.querySelector(".ra-dock")!.contains(document.activeElement)).toBe(true);
  } finally { view.close(); }
});

test("a side thread still opening cannot take focus back from room Find", async () => {
  api.roomMessages.mockResolvedValue({ messages: [{ id: 12, member_id: 1, text: "Parent", created: 1, status: "done" }] });
  const view = await pane();
  try {
    api.core.mockResolvedValueOnce({ thread_id: 83 });
    view.el.querySelector<HTMLButtonElement>('[data-room-act="thread"]')!.click();
    view.find();
    await flush();
    expect(view.el.querySelector(".room-side-thread")).toBeNull();
    expect(document.activeElement).toBe(view.el.querySelector(".ra-find input"));
    const main = document.createElement("main");
    main.className = "main can-split-thread";
    document.body.append(main);
    main.append(view.el);
    api.core.mockResolvedValueOnce({ thread_id: 84 });
    view.el.querySelector<HTMLButtonElement>('[data-room-act="thread"]')!.click();
    view.find();
    await flush();
    expect(view.el.querySelector(".room-side-thread")).not.toBeNull();
    expect(document.activeElement).toBe(view.el.querySelector(".ra-find input"));
  } finally { view.close(); }
});

test("closing and reopening a room leaves only its current file drop target", async () => {
  const view = await pane();
  const stage = view.el.querySelector<HTMLElement>(".ra-stage")!;
  const enter = () => {
    const event = new Event("dragenter", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"] } });
    stage.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(enter()).toBe(true);
  view.close();
  expect(stage.querySelector(".attachment-drop")).toBeNull();
  expect(enter()).toBe(false);
  await view.open(1);
  expect(stage.querySelectorAll(".attachment-drop")).toHaveLength(1);
  expect(enter()).toBe(true);
  view.close();
});

test("group, responder and role dropdowns keep the current tip and field name", async () => {
  const pick = (selector: string, value: string, label: string) => {
    const button = document.querySelector<HTMLButtonElement>(selector)!;
    const field = button.getAttribute("aria-label");
    button.click();
    document.querySelector<HTMLElement>(`#app-popover [data-value="${value}"]`)!.click();
    expect([button.querySelector("span")!.textContent, button.title, button.getAttribute("aria-label")]).toEqual([label, label, field]);
    return button;
  };
  const list = await api.membersList();
  api.membersList.mockResolvedValueOnce({...list, groups: [{id: 7, name: "Design"}]});
  await openNewGroupChat();
  pick('[data-dlg="group"]', "7", "Design");
  document.querySelector<HTMLElement>('[data-dlg="member"][data-member="2"]')!.click();
  pick('[data-dlg="responder"]', "member:2", "Bob");
  document.querySelector<HTMLElement>('[data-dlg="cancel"]')!.click();
  await pane();
  document.querySelector<HTMLElement>('[data-room-menu]')!.click();
  document.querySelector<HTMLElement>('#app-popover [data-pick="roles"]')!.click();
  await flush();
  const first = pick('[data-dlg="role"][data-member="1"]', "moderator", t("rooms.moderator"));
  pick('[data-dlg="role"][data-member="2"]', "moderator", t("rooms.moderator"));
  expect(first.title).toBe(t("rooms.participant"));
  expect(first.querySelector("span")!.textContent).toBe(first.title);
});

test("updating a dropdown matches a fresh selection with a short name and a full tip", () => {
  const choices = [{value: "one", label: "First"}, {value: "two", label: "Second", short: "2", title: "Second choice"}];
  document.body.innerHTML = ui.sel(choices, "one", "Option");
  const button = document.querySelector("button")!;
  ui.setSelection(button, choices, "two", "Choice");
  const copy = document.createElement("div");
  copy.innerHTML = ui.sel(choices, "two", "Choice");
  expect(button.outerHTML).toBe(copy.firstElementChild!.outerHTML);
});

test("a split reply menu copies only the pointed bubble in a room and its side thread", async () => {
  const reply = { id: 12, member_id: 1, text: "First\n\n![Hill](https://example.com/hill.png)\n\nLast", created: 1, status: "done" };
  api.roomMessages.mockImplementation(async (_room: number, _before?: number, thread?: number) => thread === 4
    ? { parent: reply, messages: [{ ...reply, id: 13 }] } : { messages: [reply] });
  const rich = vi.spyOn(ui, "copyRich").mockResolvedValue(undefined);
  const view = await pane();
  const check = async (message: Element, shared: string[]) => {
    const open = (target: Element) => {
      target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
      return [...document.querySelectorAll<HTMLButtonElement>('.menu.mb-menu [role="menuitem"]')];
    };
    for (const bubble of [...message.querySelectorAll(".ans p")].reverse()) {
      const actions = open(bubble);
      expect(actions.map(item => item.textContent!.trim())).toEqual([t("chat.copy"), t("speech.read"), ...shared]);
      actions[0]!.click(); await flush();
      expect(rich.mock.lastCall![0]).toBe(bubble.textContent);
    }
    for (const target of [message, message.querySelector(".message-image")!]) {
      expect(open(target).map(item => item.textContent!.trim())).toEqual(shared);
      ui.closeMenu();
    }
  };
  try {
    await check(view.el.querySelector('[data-room-message="12"] .chat-message')!, [t("chat.react"), t("rooms.thread"), t("rooms.reply")]);
    api.core.mockResolvedValueOnce({ thread_id: 4 });
    view.el.querySelector<HTMLButtonElement>('[data-room-act="thread"]')!.click();
    await vi.waitFor(() => expect(view.el.querySelector('[data-side-message="13"]')).not.toBeNull());
    await check(view.el.querySelector('[data-side-message="13"] .chat-message')!, [t("chat.react")]);
    expect(rich.mock.calls.map(([text]) => text)).toEqual(["Last", "First", "Last", "First"]);
  } finally { ui.closeMenu(); rich.mockRestore(); api.roomMessages.mockReset(); view.close(); }
});

async function questionPane(side: boolean, threadId: number) {
  const page = { id: "pick", title: "Choose", rev: 1, height: 320, source: "html", server: null };
  api.pagesOpen.mockResolvedValue({ ...page, url: "http://127.0.0.1:9/pick" });
  api.roomMessages.mockResolvedValue({ messages: [{ id: 12, member_id: 1, text: "Choose", created: 1, status: "done", turn: {
    id: 12, pages: [page], owner_questions: [{ id: "project", member_id: 1, turn_id: 12, kind: "show_page",
      card_id: page.id, state: "asked", question: "Which project?", options: [], free_text: true }],
  } }] });
  const view = await pane();
  async function open() {
    if (!view.active) await view.open(1);
    if (side) {
      api.core.mockResolvedValueOnce({ thread_id: threadId });
      view.el.querySelector<HTMLButtonElement>('[data-room-act="thread"]')!.click();
    }
    await flush();
    const stage = view.el.querySelector<HTMLElement>(side ? ".room-side-thread" : ":scope > .ra-stage")!;
    const form = stage.querySelector<HTMLFormElement>(".composer")!;
    const input = form.querySelector<HTMLTextAreaElement>(".cmp-input")!;
    const type = (text: string) => { input.value = text; input.dispatchEvent(new Event("input", { bubbles: true })); };
    const expand = () => {
      stage.querySelector(".pg-frame")!.dispatchEvent(new Event("load"));
      stage.querySelector<HTMLButtonElement>('[data-page-act="expand"]')!.click();
    };
    const close = () => {
      const host = side ? stage : view.el;
      host.querySelector<HTMLButtonElement>("[data-page-back]")?.click();
      if (side) stage.querySelector<HTMLButtonElement>("[data-thread-close]")!.click();
      else view.close();
    };
    return { form, input, type, expand, close };
  }
  return { view, open };
}

test.each([
  ["closed thread", true, false], ["reopened thread", true, true],
  ["closed room", false, false], ["reopened room", false, true],
] as const)("acceptance clears just the submitted words and keeps a later file in a %s", async (_, side, reopen) => {
  const { view, open } = await questionPane(side, reopen ? 91 : 92);
  let accept!: () => void;
  api.ownerQuestionAnswer.mockReturnValueOnce(new Promise(resolve => { accept = () => resolve({ status: "answered", accepted: true }); }));
  try {
    const first = await open();
    first.expand();
    first.type("Project A");
    first.form.requestSubmit();
    expect(api.ownerQuestionAnswer).toHaveBeenCalledExactlyOnceWith("project", "Project A");
    const picker = first.form.querySelector<HTMLInputElement>(".cmp-picker")!;
    Object.defineProperty(picker, "files", { value: [new File(["notes"], "later.txt")] });
    picker.dispatchEvent(new Event("change"));
    await flush();
    first.close();
    const next = reopen ? await open() : undefined;
    next?.form.requestSubmit();
    expect(api.roomSend).not.toHaveBeenCalled();
    accept();
    await flush();
    const restored = next ?? await open();
    expect(restored.input.value).toBe("");
    expect(restored.form.querySelector(".cmp-chip")?.textContent).toContain("later.txt");
    expect(restored.form.querySelector<HTMLButtonElement>(".cmp-send")!.disabled).toBe(false);
  } finally { view.close(); }
});

test.each([
  ["thread before refusal", true, true], ["thread after refusal", true, false],
  ["room before refusal", false, true], ["room after refusal", false, false],
] as const)("Retry sends edited words to the original question after leaving a %s", async (_, side, before) => {
  const { view, open } = await questionPane(side, before ? 93 : 94);
  let refuse!: () => void;
  api.ownerQuestionAnswer.mockReturnValueOnce(new Promise((_, reject) => { refuse = () => reject(new Error("core is not running")); }))
    .mockResolvedValueOnce({ status: "answered", accepted: true });
  try {
    const first = await open();
    first.expand();
    first.type("First");
    first.form.requestSubmit();
    if (before) first.close();
    refuse(); await flush();
    if (!before) first.close();
    const next = await open();
    expect(next.form.querySelector(".composer-failure")?.textContent).toContain(t("format.010"));
    next.type("Second");
    next.form.querySelector<HTMLButtonElement>("[data-card-retry]")!.click();
    await flush();
    expect(api.ownerQuestionAnswer.mock.calls).toEqual([["project", "First"], ["project", "Second"]]);
    expect(api.roomSend).not.toHaveBeenCalled();
    expect(next.input.value).toBe("");
    expect(next.form.querySelector(".composer-failure")).toBeNull();
  } finally { view.close(); }
});

function slowFile(form: HTMLFormElement, name = "notes.txt") {
  let finish!: () => void, fail!: () => void;
  const file = new File(["notes"], name);
  Object.defineProperty(file, "arrayBuffer", { value: () => new Promise<ArrayBuffer>((resolve, reject) => {
    finish = () => resolve(new TextEncoder().encode("notes").buffer);
    fail = () => reject(new Error("unreadable"));
  }) });
  const picker = form.querySelector<HTMLInputElement>(".cmp-picker")!;
  Object.defineProperty(picker, "files", { value: [file], configurable: true });
  picker.dispatchEvent(new Event("change"));
  return { finish: () => finish(), fail: () => fail() };
}

test.each([true, false])("opening and closing a page cancels a waiting send at once (side %s)", async side => {
  const { view, open } = await questionPane(side, 95);
  try {
    const { form, expand, type, input } = await open();
    type("Unsent");
    const read = slowFile(form);
    await flush();
    form.requestSubmit();
    expect(form.querySelector(".cmp-send[aria-busy]")).not.toBeNull();
    expand();
    expect(form.querySelector(".cmp-send[aria-busy]")).toBeNull();
    form.requestSubmit();
    expect(form.querySelector(".cmp-send[aria-busy]")).not.toBeNull();
    (side ? form.closest(".room-side-thread")! : view.el).querySelector<HTMLButtonElement>("[data-page-back]")!.click();
    expect(form.querySelector(".cmp-send[aria-busy]")).toBeNull();
    read.finish(); await flush();
    expect(api.roomSend).not.toHaveBeenCalled();
    expect(input.value).toBe("Unsent");
    expect(form.querySelector(".cmp-chip")?.textContent).toContain("notes.txt");
  } finally { view.close(); }
});

test("a closed page question refreshes the thread and keeps its draft without Retry", async () => {
  const { view, open } = await questionPane(true, 96);
  try {
    const { type, expand, input, form } = await open();
    expand();
    type("Keep this");
    api.roomMessages.mockClear();
    api.ownerQuestionAnswer.mockResolvedValueOnce({ status: "answered", accepted: false });
    form.requestSubmit(); await flush();
    expect(api.roomMessages).toHaveBeenCalledWith(1, undefined, 96);
    expect(form.closest(".is-page")).not.toBeNull();
    expect(input.value).toBe("Keep this");
    expect(form.querySelector(".composer-failure")?.textContent).toContain(t("backend.questionGone"));
    expect(form.querySelector("[data-card-retry]")).toBeNull();
    form.querySelector<HTMLButtonElement>(".composer-failure .card-close")!.click();
    expect(form.querySelector(".composer-failure")).toBeNull();
    expect(input.value).toBe("Keep this");
    expect(api.roomSend).not.toHaveBeenCalled();
  } finally { view.close(); }
});

test.each([
  ["thread cross", true, false], ["room", false, false], ["room before completion", false, true],
  ["narrow Find", true, true], ["group", true, true],
] as const)("a file still being read stays with its draft through %s", async (how, side, reopen) => {
  const { view, open } = await questionPane(side, 97);
  const main = document.createElement("main");
  main.className = "main";
  document.body.append(main);
  main.append(view.el);
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  try {
    const first = await open();
    const read = slowFile(first.form, "cover.png");
    await flush();
    first.form.requestSubmit();
    const url = first.form.querySelector<HTMLImageElement>(".cmp-thumb")!.src;
    expect(url).toMatch(/^blob:/);
    if (how === "narrow Find") view.find();
    else if (how === "group") view.close();
    else first.close();
    expect(revoke.mock.calls.filter(([value]) => value === url)).toHaveLength(1);
    const next = reopen ? await open() : undefined;
    const chip = next?.form.querySelector(".cmp-chip");
    if (next) {
      expect(chip?.getAttribute("aria-busy")).toBe("true");
      expect(next.form.querySelector(".cmp-send[aria-busy]")).toBeNull();
      next.form.requestSubmit();
      expect(api.roomSend).not.toHaveBeenCalled();
    }
    read.finish(); await flush();
    if (!next) {
      expect(api.roomSend).not.toHaveBeenCalled();
      const back = await open();
      expect(back.form.querySelector(".cmp-chip")?.hasAttribute("aria-busy")).toBe(false);
      back.form.requestSubmit(); await flush();
    }
    expect(api.roomSend).toHaveBeenCalledTimes(1);
    expect(api.roomSend.mock.calls[0][4]).toEqual([{ name: "cover.png", mime: "image/png", data: btoa("notes") }]);
    expect(api.roomSend.mock.calls[0][6]).toBe(side ? 97 : undefined);
    expect(new Set(revoke.mock.calls.map(([url]) => url)).size).toBe(revoke.mock.calls.length);
    expect(revoke).toHaveBeenCalledTimes(reopen ? 2 : 1);
  } finally { view.close(); revoke.mockRestore(); main.remove(); }
});

test("a failed read in a closed thread tells the owner in the room and drops only that chip", async () => {
  const { view, open } = await questionPane(true, 98);
  try {
    const first = await open();
    first.type("Keep me");
    const read = slowFile(first.form, "unreadable.txt");
    await flush();
    first.close();
    read.fail(); await flush();
    expect(document.querySelector(".toast:not([hidden])")?.textContent).toContain("unreadable.txt");
    const next = await open();
    expect(next.input.value).toBe("Keep me");
    expect(next.form.querySelector(".cmp-chip")).toBeNull();
    expect(api.roomSend).not.toHaveBeenCalled();
  } finally { view.close(); }
});

test("a file removed after reopening a thread stays removed when its read finishes", async () => {
  const { view, open } = await questionPane(true, 99);
  try {
    const first = await open();
    const read = slowFile(first.form);
    await flush();
    first.close();
    const next = await open();
    next.form.querySelector<HTMLButtonElement>(".chip-x")!.click();
    next.close();
    read.finish(); await flush();
    const last = await open();
    expect(last.form.querySelector(".cmp-chip")).toBeNull();
    expect(api.roomSend).not.toHaveBeenCalled();
    expect(document.querySelector(".toast")).toBeNull();
  } finally { view.close(); }
});

async function finishRecording(form: HTMLFormElement) {
  const voice = recording();
  api.composerVoice.mockImplementationOnce(voice.open);
  const button = form.querySelector<HTMLButtonElement>(".cmp-voice")!;
  button.click(); voice.send({ phase: "listening" }); button.click();
  voice.send({ phase: "processing" }); await flush();
  expect(voice.edge.mock.calls.flat()).toEqual(["start", "up", "down", "up"]);
  return async () => { voice.send("spoken words"); await flush(); };
}

test.each([
  ["closed thread", true, false], ["reopened thread", true, true],
  ["closed room", false, false], ["reopened room", false, true],
] as const)("dictation joins the page draft without sending in a %s", async (_, side, reopen) => {
  const create = vi.spyOn(chatComposer, "createChatComposer");
  const { view, open } = await questionPane(side, 110);
  try {
    const first = await open();
    const composer = create.mock.results[create.mock.results.length - 1].value;
    expect(composer.placePageText("pick", "Page words")).toBe(true);
    const read = slowFile(first.form, "cover.png");
    const finish = await finishRecording(first.form);
    first.close();
    const next = reopen ? await open() : undefined;
    next?.type("Edited page words");
    await finish();
    read.finish(); await flush();
    const back = next ?? await open();
    expect(back.input.value).toBe(reopen ? "Edited page words spoken words" : "Page words spoken words");
    expect(back.form.querySelector<HTMLElement>(".cmp-page-note")!.hidden).toBe(false);
    expect(back.form.querySelectorAll(".cmp-chip")).toHaveLength(1);
    expect(api.roomSend).not.toHaveBeenCalled();
    expect(api.ownerQuestionAnswer).not.toHaveBeenCalled();
    back.form.requestSubmit(); await flush();
    expect(api.roomSend).toHaveBeenCalledTimes(1);
    expect(api.roomSend.mock.calls[0][4][0].data).toBe(btoa("notes"));
  } finally { view.close(); create.mockRestore(); vi.unstubAllGlobals(); }
});

test.each([true, false])("ordinary dictation still sends after leaving and waits for the file (side %s)", async side => {
  const { view, open } = await questionPane(side, 111);
  try {
    const first = await open();
    first.type("Owner words");
    const read = slowFile(first.form, "cover.png");
    const finish = await finishRecording(first.form);
    first.close();
    await finish();
    expect(api.roomSend).not.toHaveBeenCalled();
    read.finish(); await flush();
    expect(api.roomSend).toHaveBeenCalledTimes(1);
    expect(api.roomSend.mock.calls[0][1]).toBe("Owner words spoken words");
    expect(api.roomSend.mock.calls[0][4][0].data).toBe(btoa("notes"));
    expect(api.roomSend.mock.calls[0][6]).toBe(side ? 111 : undefined);
    expect((await open()).input.value).toBe("");
  } finally { view.close(); vi.unstubAllGlobals(); }
});

test("a failed read prevents an incomplete dictation from being sent after leaving", async () => {
  const { view, open } = await questionPane(true, 112);
  try {
    const first = await open();
    first.type("Typed");
    const read = slowFile(first.form);
    const finish = await finishRecording(first.form);
    first.close();
    read.fail(); await flush();
    await finish();
    expect(api.roomSend).not.toHaveBeenCalled();
    const back = await open();
    expect(back.input.value).toBe("Typed spoken words");
    expect(back.form.querySelector(".cmp-chip")).toBeNull();
  } finally { view.close(); vi.unstubAllGlobals(); }
});

test.each([false, true])("an answer that comes too late goes back to the message box it was typed beside (side %s)", async side => {
  api.roomMessages.mockResolvedValue({ messages: [{ id: 12, member_id: 1, text: "Choose", created: 1, status: "done", turn: {
    id: 12, owner_questions: [{ id: "late-" + side, member_id: 1, turn_id: 12, task_id: 3, kind: "ask_owner", card_id: "",
      state: "asked", question: "Which day?", options: [], free_text: true, result: null }],
  } }] });
  api.ownerQuestionAnswer.mockResolvedValueOnce({ status: "answered", accepted: false });
  const said = vi.spyOn(toaster, "info");
  const view = await pane();
  try {
    if (side) {
      api.core.mockResolvedValueOnce({ thread_id: 86 });
      view.el.querySelector<HTMLButtonElement>('[data-room-act="thread"]')!.click();
    }
    await flush();
    const stage = view.el.querySelector<HTMLElement>(side ? ".room-side-thread" : ":scope > .ra-stage")!;
    const field = stage.querySelector<HTMLTextAreaElement>("[data-owner-answer-input]")!;
    field.value = "Next Tuesday";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    stage.querySelector<HTMLButtonElement>('[data-owner-answer="text"]')!.click();
    await flush();
    const composer = stage.querySelector<HTMLFormElement>(".composer")!;
    expect(composer.querySelector<HTMLTextAreaElement>(".cmp-input")!.value).toBe("Next Tuesday");
    expect(composer.querySelector(".composer-failure")).toBeNull();
    expect(said).toHaveBeenCalledWith(t("backend.questionGone"), composer);
  } finally { said.mockRestore(); view.close(); }
});

test("a room opens a stored file as a page and closes it when leaving the room", async () => {
  const file = { id: "c".repeat(32) + ".txt", name: "log.txt", mime: "text/plain" };
  api.roomMessages.mockResolvedValue({ messages: [{ id: 24, text: "", member_id: null, created: 30, status: "done", attachments: [file] }] });
  const view = await pane();
  api.core.mockResolvedValueOnce({ kind: "text", name: file.name, text: "Room file" });
  view.el.querySelector<HTMLElement>(".attachment-file")!.click(); await flush();
  expect(view.el.querySelector(".is-page .pgv")?.textContent).toContain("Room file");
  expect(view.el.querySelector(".pgv-pill")?.textContent).toBe("log.txt");
  view.close();
  expect(view.el.querySelector(".is-page")).toBeNull();
});
