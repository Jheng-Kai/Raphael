// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { openRoomThread } from "./room-thread";
import { richFieldOf } from "./composer-rich-field";
import { mountPages } from "./page-card";
import * as locale from "./i18n";
import * as avatar from "./avatar";
import { cancelGesture } from "../shared/cancel-gesture";
import type { AppContext, MembersList } from "./types";

const api = vi.hoisted(() => ({ core: vi.fn(), roomMessages: vi.fn(), roomSend: vi.fn(), connectorsToolkit: vi.fn() }));
vi.mock("./api", () => api);
afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); });

test("closing a side thread releases its theme, composer, questions and page listeners and preserves its draft", async () => {
  const observe = vi.spyOn(MutationObserver.prototype, "observe");
  const disconnect = vi.spyOn(MutationObserver.prototype, "disconnect");
  const release = vi.fn();
  const track = (subscribe: (fn: () => void) => () => void) => (fn: () => void) => {
    const stop = subscribe(fn);
    return () => { release(fn); stop(); };
  };
  const subscribeLocale = track(locale.onLocaleChange);
  const watchLocale = vi.spyOn(locale, "onLocaleChange").mockImplementation(subscribeLocale);
  const watchAvatar = vi.spyOn(avatar, "onAvatarChange");
  const cancel = cancelGesture(), register = cancel.register.bind(cancel);
  const unregister = vi.fn();
  vi.spyOn(cancel, "register").mockImplementation(target => {
    const stop = register(target);
    return () => { unregister(); stop(); };
  });
  const host = document.body.appendChild(document.createElement("section"));
  const unsubscribe = vi.fn();
  const app = { onEvent: () => unsubscribe } as unknown as AppContext;
  const people = { members: [], groups: [] } as unknown as MembersList;
  api.core.mockImplementation(async method => method === "rooms.thread_open" ? { thread_id: 7 } : { questions: [] });
  api.roomMessages.mockResolvedValue({ messages: [] });
  for (const round of [1, 2]) {
    const close = await openRoomThread(host, app, 3, 4, people, vi.fn());
    const input = host.querySelector<HTMLTextAreaElement>(".cmp-input")!;
    const field = richFieldOf(input)!;
    if (round === 1) input.value = "Draft"; else expect(input.value).toBe("Draft");
    close(); close();
    expect(field.editor.isDestroyed).toBe(true);
    expect(unsubscribe).toHaveBeenCalledTimes(round);
    expect(unregister).toHaveBeenCalledTimes(round);
    expect(host.querySelector(".room-side-thread")).toBeNull();
  }
  const themes = observe.mock.contexts.filter((_, i) => observe.mock.calls[i]![0] === document.documentElement);
  expect(themes.length).toBeGreaterThanOrEqual(4);
  for (const theme of themes) expect(disconnect.mock.contexts).toContain(theme);
  expect(watchLocale).toHaveBeenCalled();
  expect(watchAvatar).not.toHaveBeenCalled();
  for (const [callback] of watchLocale.mock.calls) expect(release).toHaveBeenCalledWith(callback);
  api.core.mockClear();
  window.dispatchEvent(new Event("raphael:action-mode"));
  expect(api.core).not.toHaveBeenCalled();
});

test("disposing a page host ends a pending card wait and removes the window message listener", async () => {
  const stage = document.body.appendChild(document.createElement("main"));
  const thread = stage.appendChild(document.createElement("ol"));
  thread.className = "thread";
  const listen = vi.spyOn(window, "addEventListener");
  const host = mountPages(thread, { place: () => false });
  const message = listen.mock.calls.find(([type]) => type === "message");
  const done = vi.fn(), shown = host.show("pending", "Pending", done);
  host.dispose(); host.dispose();
  expect(await shown).toBe(false);
  expect(done).toHaveBeenCalledOnce();
  expect((message?.[2] as AddEventListenerOptions).signal?.aborted).toBe(true);
  expect(host.shown()).toBeNull();
});

test("dropping files on a side thread adds them only there and closing releases the drop target", async () => {
  const host = document.body.appendChild(document.createElement("section"));
  host.innerHTML = '<div class="ra-stage"><form class="composer"></form></div>';
  api.core.mockImplementation(async method => method === "rooms.thread_open" ? { thread_id: 72 } : { questions: [] });
  api.roomMessages.mockResolvedValue({ messages: [] });
  const app = { onEvent: () => vi.fn() } as unknown as AppContext;
  const added = vi.spyOn(window, "addEventListener"), removed = vi.spyOn(window, "removeEventListener");
  const close = await openRoomThread(host, app, 3, 4, { members: [], groups: [] } as unknown as MembersList, vi.fn());
  const pane = host.querySelector<HTMLElement>(".room-side-thread")!, target = pane.querySelector(".room-side-scroll")!;
  const drag = (type: string, file?: File) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { files: file ? [file] : [], types: [file ? "Files" : "text/plain"] } });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const file = new File(["Draft"], "thread.txt", { type: "text/plain" });
  expect(drag("dragenter")).toBe(false);
  expect(drag("dragenter", file)).toBe(true);
  expect(pane.querySelector<HTMLElement>(".attachment-drop")!.hidden).toBe(false);
  window.dispatchEvent(new Event("blur"));
  expect(pane.querySelector<HTMLElement>(".attachment-drop")!.hidden).toBe(true);
  expect(drag("drop", file)).toBe(true);
  expect(pane.querySelector(".cmp-chip-t")?.textContent).toBe("thread.txt");
  expect(host.querySelector(".ra-stage .cmp-chip")).toBeNull();
  await vi.waitFor(() => expect(pane.querySelector('.cmp-chip[aria-busy="true"]')).toBeNull());
  const reset = added.mock.calls.find(([type]) => type === "dragend")![1];
  close();
  for (const event of ["dragend", "blur", "drop"]) expect(removed).toHaveBeenCalledWith(event, reset);
  expect(pane.querySelector(".attachment-drop")).toBeNull();
  expect(drag("dragenter", file)).toBe(false);
  expect(drag("drop", file)).toBe(false);
});

test("scrolling a side thread draws distant code and keeps the reply being read when the origin grows", async () => {
  const host = document.body.appendChild(document.createElement("section"));
  let refresh!: () => void;
  const app = { onEvent: (listen: (event: unknown) => void) => {
    refresh = () => listen({ type: "RoomsChanged", room_id: 3 });
    return vi.fn();
  } } as unknown as AppContext;
  const parent = { id: 4, member_id: 1, text: "Start", created: 1, status: "done" };
  const messages = [{ ...parent, id: 5, text: "Read here" }, { ...parent, id: 6, text: "```js\nconst answer = 42;\n```" }];
  api.core.mockImplementation(async method => method === "rooms.thread_open" ? { thread_id: 17 } : { questions: [] });
  api.roomMessages.mockResolvedValue({ parent, messages });
  const close = await openRoomThread(host, app, 3, 4, { members: [], groups: [] } as unknown as MembersList, vi.fn());
  try {
    const scroll = host.querySelector<HTMLElement>(".room-side-scroll")!;
    const code = scroll.querySelector<HTMLElement>(".message-code")!;
    const reply = scroll.querySelector<HTMLElement>('[data-side-message="5"]')!;
    expect(reply.querySelector('.ra[data-reply="true"]')).not.toBeNull();
    expect(scroll.querySelector(".room-thread-origin [data-reply]")).toBeNull();
    const shift = () => scroll.querySelector(".room-thread-origin p")?.textContent === "Longer" ? 26.5 : 0;
    Object.defineProperties(scroll, { clientHeight: { value: 400 }, scrollHeight: { value: 1800 } });
    vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 400));
    vi.spyOn(reply, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 900 + shift() - scroll.scrollTop, 400, 120));
    vi.spyOn(reply.querySelector("p")!, "getBoundingClientRect").mockImplementation(() => reply.getBoundingClientRect());
    vi.spyOn(code.closest(".tn")!, "getBoundingClientRect").mockImplementation(() => code.getBoundingClientRect());
    vi.spyOn(code, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 1100 + shift() - scroll.scrollTop, 400, 100));
    scroll.scrollTop = 0;
    await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame);
    expect(code.dataset.highlighted).toBeUndefined();
    scroll.scrollTop = 910;
    scroll.dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(code.dataset.highlighted).toBe("true"));
    api.roomMessages.mockResolvedValue({ parent: { ...parent, text: "Longer" }, messages });
    refresh();
    await vi.waitFor(() => expect(scroll.scrollTop).toBe(936.5));
    expect(reply.getBoundingClientRect().top).toBe(-10);
  } finally { close(); }
});

test("an open side thread redraws a grouped result in the new language without losing its draft", async () => {
  const host = document.body.appendChild(document.createElement("section"));
  const original = locale.getLocale();
  locale.setLocale("en");
  api.core.mockImplementation(async method => method === "rooms.thread_open" ? { thread_id: 91 } : { questions: [] });
  const text = JSON.stringify({ successful: true, data: { subject: "Orchard" } });
  api.roomMessages.mockResolvedValue({ messages: [
    { id: 1, member_id: 1, text: "First", created: 1, status: "done" },
    { id: 2, member_id: 1, text, created: 2, status: "done" },
  ] });
  const close = await openRoomThread(host, { onEvent: () => vi.fn() } as unknown as AppContext, 3, 4, { members: [], groups: [] }, vi.fn());
  try {
    const words = () => host.querySelector('[data-side-message="2"] .message-text')!.textContent;
    const input = host.querySelector<HTMLTextAreaElement>(".cmp-input")!;
    input.value = "Keep this";
    const before = words();
    expect(before).toContain(locale.t("composio.resultDone"));
    locale.setLocale("ja");
    expect(words()).toContain(locale.t("composio.resultDone"));
    expect(words()).not.toBe(before);
    expect(input.value).toBe("Keep this");
    expect(input.isConnected).toBe(true);
  } finally { close(); locale.setLocale(original); }
});

test("a side thread names both askers and keeps approvals scrollable above its composer with or without a page", async () => {
  const host = document.body.appendChild(document.createElement("section"));
  const app = { onEvent: () => vi.fn() } as unknown as AppContext;
  const people = { members: [{ id: 1, name: "Pat" }, { id: 2, name: "Sam" }], groups: [] } as unknown as MembersList;
  const questions = [{ id: "q", task_id: 1, member_id: 1, text: "Allow?" },
    { id: "p", task_id: 2, member_id: 2, permission: { id: "p", kind: "tool", source: "background", tool: "write", service: "Notes", summary: "Write", state: "pending" } }];
  api.core.mockImplementation(async method => method === "rooms.thread_open" ? { thread_id: 15 } : { questions });
  api.roomMessages.mockResolvedValue({ messages: [] });
  const close = await openRoomThread(host, app, 3, 4, people, vi.fn());
  const pane = host.querySelector<HTMLElement>(".room-side-thread")!, dock = pane.querySelector<HTMLElement>(".room-thread-dock")!;
  const slot = dock.querySelector<HTMLElement>(":scope > .ra-bgq")!, list = slot.querySelector<HTMLElement>(":scope > .bgq-list")!;
  expect(slot.nextElementSibling?.matches(".composer")).toBe(true);
  expect(list.querySelector(".bgq-card .card-title")?.textContent).toContain("Pat");
  expect(list.querySelector(".permission-card .card-title")?.textContent).toContain("Sam");
  const css = readFileSync("src/main/background-questions.css", "utf8").replace(/\r\n/g, "\n");
  const applied = (node: Element) => [...css.matchAll(/([^{}]+)\{([^{}]+)\}/g)].filter(match =>
    !match[1]!.includes("@") && node.matches(match[1]!.trim())).map(match => match[2]).join(" ");
  expect(applied(dock)).toContain("max-height: calc(100% - var(--row-lead");
  expect(applied(dock)).toContain("min-height: 0");
  expect(applied(slot)).toContain("flex: 0 1 auto");
  expect(applied(list)).toContain("overflow-y: auto");
  pane.classList.add("ra-stage", "is-page");
  dock.classList.add("ra-dock");
  expect(applied(list)).toContain("max-height: 50vh");
  expect(applied(slot)).toContain("isolation: isolate");
  expect(applied(dock)).toContain("var(--pa-dock-bottom) var(--side-lead)");
  close();
});

test("only completed member messages in the reply list count as new side replies", async () => {
  const host = document.body.appendChild(document.createElement("section"));
  const app = { onEvent: () => vi.fn() } as unknown as AppContext;
  const parent = { id: 1, member_id: 2, text: "Origin", created: 1, status: "done" };
  api.core.mockImplementation(async method => method === "rooms.thread_open" ? { thread_id: 51 } : { questions: [] });
  api.roomMessages.mockResolvedValue({ parent, messages: [
    { ...parent, id: 2, member_id: null, text: "Question" },
    { ...parent, id: 3, text: "", status: "running" },
    { ...parent, id: 4, text: "", status: "queued" },
    { ...parent, id: 5, text: "Answer" },
  ] });
  const close = await openRoomThread(host, app, 3, 1, { members: [], groups: [] } as unknown as MembersList, vi.fn());
  try {
    const replies = [...host.querySelectorAll('[data-reply="true"]')];
    expect(replies.map(reply => reply.closest<HTMLElement>(".tn")!.dataset.sideMessage)).toEqual(["5"]);
  } finally { close(); }
});

test("a side thread drawn again keeps the words typed into a connection form", async () => {
  const host = document.body.appendChild(document.createElement("section"));
  let refresh!: () => void;
  const app = { onEvent: (listen: (event: unknown) => void) => {
    refresh = () => listen({ type: "RoomsChanged", room_id: 3 });
    return vi.fn();
  } } as unknown as AppContext;
  const card = { id: "setup-1", app: "notes", name: "Notes", state: "pending", error: null, reconnect: false, tool_count: null, expires_at_ms: 0, resumed: false, needs: "key", toolkit: "notes" };
  const reply = { id: 5, member_id: 1, text: "Connect it", created: 1, status: "done", turn: { id: 9, member_id: 1, status: "done", steps: [], connectors: [card] } };
  api.core.mockImplementation(async method => method === "rooms.thread_open" ? { thread_id: 17 } : { questions: [] });
  api.connectorsToolkit.mockResolvedValue({ slug: "notes", name: "Notes", needs: "key", scheme: "api_key", redirect_url: null, guide_url: null, app_url: null,
    fields: [{ name: "token", label: "Token", description: "", required: true, secret: true, default: null }] });
  api.roomMessages.mockResolvedValue({ parent: { ...reply, id: 4, text: "Start", turn: undefined }, messages: [reply] });
  const close = await openRoomThread(host, app, 3, 4, { members: [], groups: [] } as unknown as MembersList, vi.fn());
  try {
    await vi.waitFor(() => expect(host.querySelector("[data-setup-field]")).not.toBeNull());
    host.querySelector<HTMLInputElement>("[data-setup-field]")!.value = "typed-words";
    api.roomMessages.mockResolvedValue({ parent: { ...reply, id: 4, text: "Start", turn: undefined }, messages: [{ ...reply, text: "Connect it now" }] });
    refresh();
    await vi.waitFor(() => expect(host.textContent).toContain("Connect it now"));
    expect(host.querySelector<HTMLInputElement>("[data-setup-field]")?.value).toBe("typed-words");
  } finally { close(); }
});

test("a side thread keeps the boundary of each sent message while work continues", async () => {
  const host = document.body.appendChild(document.createElement("section"));
  const app = { onEvent: () => vi.fn() } as unknown as AppContext;
  const turn = { id: 44, messages: ["First.", "Second."].map((text, seq) => ({ kind: "reply", seq, text, at_ms: seq + 1 })) };
  api.core.mockImplementation(async method => method === "rooms.thread_open" ? { thread_id: 17 } : { questions: [] });
  api.roomMessages.mockResolvedValue({ messages: [{ id: 5, member_id: 1, text: "", status: "running", turn, created: 1 }] });
  const close = await openRoomThread(host, app, 3, 4, { members: [], groups: [] } as unknown as MembersList, vi.fn());
  try {
    expect([...host.querySelectorAll("[data-room-part] .ans")].map(node => node.textContent)).toEqual(["First.", "Second."]);
  } finally { close(); }
});

test("a room thread reopened on a reply that went on shows no line and no count for what already fits", async () => {
  const host = document.body.appendChild(document.createElement("section"));
  const app = { onEvent: () => vi.fn() } as unknown as AppContext;
  const open = () => openRoomThread(host, app, 3, 4, { members: [], groups: [] } as unknown as MembersList, vi.fn());
  api.core.mockImplementation(async method => method === "rooms.thread_open" ? { thread_id: 21 } : { questions: [] });
  const answers = (...parts: string[]) => ({ messages: [{ id: 7, member_id: 1, text: "", status: "running", created: 1,
    turn: { id: 3, messages: parts.map((text, seq) => ({ kind: "reply", seq, text, at_ms: seq + 1 })) } }] });
  api.roomMessages.mockResolvedValue(answers("One"));
  const close = await open();
  close();
  api.roomMessages.mockResolvedValue(answers("One", "Two"));
  const again = await open();
  try {
    expect(host.querySelector('[data-room-part="1"]')).not.toBeNull();
    expect(host.querySelector(".thread-new")).toBeNull();
    expect(host.querySelector(".conversation-latest")?.hasAttribute("data-news")).toBe(false);
  } finally { again(); }
});

test("a room thread reads its stored file beside its own composer and returns to the same messages", async () => {
  const host = document.body.appendChild(document.createElement("section"));
  const attachment = { id: "d".repeat(32) + ".txt", name: "log.txt", mime: "text/plain" };
  api.core.mockImplementation(async method => method === "rooms.thread_open" ? { thread_id: 28 } : method === "attachments.read"
    ? { kind: "text", name: attachment.name, text: "Thread file" } : { questions: [] });
  api.roomMessages.mockResolvedValue({ messages: [{ id: 31, text: "", member_id: null, created: 10, status: "done", attachments: [attachment] }] });
  const close = await openRoomThread(host, { onEvent: () => vi.fn() } as unknown as AppContext, 3, 4, { members: [], groups: [] } as unknown as MembersList, vi.fn());
  const button = host.querySelector<HTMLButtonElement>(".attachment-file")!;
  button.click();
  await vi.waitFor(() => expect(host.querySelector(".room-side-thread.is-page .pgv")?.textContent).toContain("Thread file"));
  expect(host.querySelector(".pgv-pill")?.textContent).toBe("log.txt");
  expect(host.querySelector(".is-page .ra-dock .composer")).not.toBeNull();
  host.querySelector<HTMLButtonElement>("[data-page-back]")!.click();
  expect(host.querySelector(".is-page")).toBeNull();
  expect(host.querySelector(".attachment-file")).toBe(button);
  close();
});

test("a thread can quote a passage of its parent with one action and jump back inside the thread", async () => {
  locale.setLocale("en");
  const host = document.body.appendChild(document.createElement("div"));
  const app = { onEvent: () => vi.fn(), device: () => ({}) } as unknown as AppContext;
  const people = { members: [], groups: [] } as unknown as MembersList;
  const parent = { id: 15, member_id: null, text: "An earlier passage", created: 1, status: "done" };
  const passage = { text: "earlier", author: "You" };
  api.core.mockImplementation(async method => method === "rooms.thread_open" ? { thread_id: 51 } : { questions: [] });
  api.roomMessages.mockResolvedValue({ parent, messages: [] });
  const close = await openRoomThread(host, app, 8, 15, people, vi.fn());
  try {
    const item = host.querySelector<HTMLElement>('[data-side-message="15"]')!, input = host.querySelector<HTMLTextAreaElement>(".cmp-input")!;
    input.blur();
    const range = document.createRange();
    range.selectNodeContents(item.querySelector(".message-text")!);
    range.getClientRects = () => [new DOMRect(130, 130, 80, 18)] as unknown as DOMRectList;
    const selection = document.getSelection()!;
    selection.removeAllRanges(); selection.addRange(range);
    vi.spyOn(selection, "toString").mockReturnValue("earlier");
    document.dispatchEvent(new Event("selectionchange"));
    const buttons = host.querySelectorAll<HTMLButtonElement>(".quote-pill:not([hidden]) button");
    expect(buttons).toHaveLength(1);
    buttons[0]!.click();
    expect(host.querySelector(".cmp-quote")?.textContent).toBe("You “earlier”");
    api.roomMessages.mockResolvedValue({ parent, messages: [{ ...parent, id: 16, text: "Here", reply_reference: { message_id: 15, passage } }] });
    input.value = "Here"; input.dispatchEvent(new Event("input")); input.closest("form")!.requestSubmit();
    await vi.waitFor(() => expect(host.querySelector('[data-side-message="16"] .bubble .quote-text')?.textContent).toBe("earlier"));
    expect(api.roomSend).toHaveBeenCalledWith(8, "Here", expect.any(String), "en", [], { message_id: 15, ...passage }, 51);
    const jump = vi.spyOn(item, "scrollIntoView");
    host.querySelector<HTMLButtonElement>(".room-quote")!.click();
    expect(jump).toHaveBeenCalledTimes(1);
    expect(host.querySelector<HTMLElement>(".cmp-quote")!.hidden).toBe(true);
  } finally { close(); }
});
