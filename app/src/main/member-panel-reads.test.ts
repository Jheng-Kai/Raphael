// @vitest-environment happy-dom
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import type { AppContext, Member } from "./types";
import { createMembers } from "./members-shell";
import { setLocale } from "./i18n";
import { clearRoomSelection, openGroupChat } from "./group-chats";
import { closeMenu } from "./ui";

const api = vi.hoisted(() => ({
  membersList: vi.fn(), membersViewing: vi.fn(), memberMessagingStatus: vi.fn(), memberMessagingSetEnabled: vi.fn(), telegramStatus: vi.fn(),
  membersSkillsList: vi.fn(), membersCommandsList: vi.fn(), membersToolChoices: vi.fn(),
  messagingCall: vi.fn(), core: vi.fn(), routinesList: vi.fn(),
}));
vi.mock("./api", async original => ({...await original<typeof import("./api")>(), ...api}));

function mount(width: number, onSelect = vi.fn()) {
  vi.stubGlobal("innerWidth", width);
  const members = [0, 1, 2].map(id => ({id, name: "Member " + id, role: "", instructions: "", avatar: "", group_id: null,
    model: "", tools: null, position: id, created: 0, unread: false, waiting: false, preview: "", last_at: null} as Member));
  api.membersList.mockResolvedValue({members, groups: []});
  api.memberMessagingStatus.mockResolvedValue({connected: false, pending: []});
  api.routinesList.mockResolvedValue({routines: []});
  api.core.mockResolvedValue({files: [], has_more: false});
  const app = {onEvent: () => () => {}, go: vi.fn(), device: () => ({})} as unknown as AppContext;
  let visible = true;
  const listen = vi.spyOn(window, "addEventListener");
  const shell = createMembers({app, onSelect, visible: () => visible});
  const keys = listen.mock.calls.filter(([type]) => type === "keydown");
  listen.mockRestore();
  onTestFinished(() => { for (const [type, handler, options] of keys) window.removeEventListener(type, handler, options); });
  document.body.append(shell.details, shell.settings.el);
  return {shell, hide() { visible = false; shell.hide(); }, show() { visible = true; shell.show(); }};
}

const library = () => api.core.mock.calls.filter(([method]) => method === "members.library").map(([, params]) => params.member_id);

afterEach(() => {
  closeMenu();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
});

test("a closed panel reads nothing across member changes and refreshes and opens once for the current member", async () => {
  vi.useFakeTimers();
  const {shell} = mount(1120);
  await shell.load();
  shell.select(1);
  shell.follow({type: "ConnectionsChanged"});
  shell.follow({type: "CoreReady"});
  shell.select(2);
  shell.refreshRoutines(2);
  await vi.advanceTimersByTimeAsync(2000);
  expect(library()).toEqual([]);
  expect(api.memberMessagingStatus).not.toHaveBeenCalled();
  expect(api.telegramStatus).not.toHaveBeenCalled();
  expect(api.messagingCall).not.toHaveBeenCalled();
  expect(api.routinesList).not.toHaveBeenCalled();
  shell.setDetails(true);
  shell.setDetails(true);
  await vi.advanceTimersByTimeAsync(500);
  expect(library()).toEqual([2]);
  expect(api.routinesList).toHaveBeenCalledExactlyOnceWith(2);
  expect(api.memberMessagingStatus.mock.calls).toEqual([[2, undefined], [2, "slack"], [2, "discord"]]);
  expect(shell.details.querySelectorAll('[data-det="setup"]')).toHaveLength(3);
  shell.follow({type: "ConnectionsChanged"});
  shell.setDetails(false);
  shell.select(1);
  await vi.advanceTimersByTimeAsync(2000);
  expect(library()).toEqual([2]);
  shell.setDetails(true);
  await vi.advanceTimersByTimeAsync(500);
  expect(library()).toEqual([2, 1]);
  expect(api.memberMessagingStatus).toHaveBeenCalledTimes(6);
});

test("a wide panel reads once on first display and defers hidden refreshes until it returns", async () => {
  const {shell, hide, show} = mount(1600);
  hide();
  await shell.load();
  expect(library()).toEqual([]);
  show();
  await shell.load();
  expect(library()).toEqual([0]);
  expect(api.telegramStatus).toHaveBeenCalledOnce();
  expect(api.messagingCall).toHaveBeenCalledTimes(2);
  hide();
  api.core.mockClear();
  setLocale("en");
  setLocale("zh-TW");
  expect(api.core.mock.calls.some(([method]) => method === "proactive.overview")).toBe(false);
  shell.select(2);
  expect(library()).toEqual([]);
  show();
  expect(library()).toEqual([2]);
  expect(api.memberMessagingStatus).toHaveBeenCalledTimes(3);
});

test("a late chat switch cannot restart polling for a member the panel left", async () => {
  vi.useFakeTimers();
  const {shell} = mount(1120);
  await shell.load();
  shell.select(1);
  const connected = {connected: true, enabled: false, running: false, bot: {username: "sample"}, allowed: [], pending: []};
  api.memberMessagingStatus.mockResolvedValueOnce(connected);
  let finish!: (value: unknown) => void;
  api.memberMessagingSetEnabled.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  shell.setDetails(true);
  await vi.advanceTimersByTimeAsync(0);
  shell.details.querySelector<HTMLButtonElement>('[data-msg="enable"]')!.click();
  expect(api.memberMessagingSetEnabled).toHaveBeenCalledOnce();
  shell.setDetails(false);
  shell.select(2);
  shell.setDetails(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(shell.details.querySelectorAll('[data-det="setup"]')).toHaveLength(3);
  api.memberMessagingStatus.mockClear();
  finish({...connected, enabled: true, running: true});
  await vi.advanceTimersByTimeAsync(6000);
  expect(api.memberMessagingStatus).not.toHaveBeenCalled();
});

test("leaving Library stops watching thumbnails and returning keeps the selected filter", async () => {
  vi.useFakeTimers();
  const watched = new Set<Element>();
  vi.stubGlobal("IntersectionObserver", class {
    observe(node: Element) { watched.add(node); }
    unobserve(node: Element) { watched.delete(node); }
    disconnect() { watched.clear(); }
  });
  const {shell, hide, show} = mount(1120);
  const files = [{id: "p", title: "Sketch", kind: "image", attachment_id: "a".repeat(32) + ".png", at_ms: Date.now()}];
  api.core.mockResolvedValue({files, has_more: false});
  await shell.load();
  shell.select(1);
  shell.setDetails(true);
  const click = (selector: string) => shell.details.querySelector<HTMLButtonElement>(selector)!.click();
  click('[data-tab="library"]');
  await vi.advanceTimersByTimeAsync(0);
  click('[data-lib-filter="media"]');
  const picture = () => shell.details.querySelector<HTMLImageElement>('[data-attachment]')!;
  expect(watched.has(picture())).toBe(true);
  hide();
  expect(watched.size).toBe(0);
  api.core.mockClear();
  show();
  await vi.advanceTimersByTimeAsync(0);
  expect(library()).toEqual([1]);
  expect(shell.details.querySelector('[data-lib-filter="media"]')?.getAttribute("aria-pressed")).toBe("true");
  expect(watched.has(picture())).toBe(true);
  click('[data-tab="details"]');
  expect(watched.size).toBe(0);
  click('[data-tab="library"]');
  await vi.advanceTimersByTimeAsync(0);
  expect(watched.has(picture())).toBe(true);
  shell.setDetails(false);
  expect(watched.size).toBe(0);
});

test("a group closing during selection restores the tab only for the same member", async () => {
  const onSelect = vi.fn();
  const {shell, hide, show} = mount(1600, onSelect);
  await shell.load();
  shell.select(1);
  for (const tab of ["library", "computer"]) {
    shell.details.querySelector<HTMLButtonElement>(`[data-tab="${tab}"]`)!.click();
    hide(); show();
    expect(shell.details.dataset.detailsTab).toBe(tab);
    hide();
    onSelect.mockImplementationOnce(show);
    shell.select(shell.current() === 1 ? 2 : 1);
    expect(shell.details.dataset.detailsTab).toBe("details");
  }
  shell.computer();
  shell.select(2, true);
  expect(shell.details.dataset.detailsTab).toBe("details");
  shell.computer();
  shell.foldForPage();
  shell.select(1);
  shell.unfoldAfterPage();
  expect(shell.details.dataset.detailsTab).toBe("details");
});

test("covering the panel with settings stops polling and refreshes and resumes each read once", async () => {
  vi.useFakeTimers();
  const {shell} = mount(1120);
  await shell.load();
  shell.select(1);
  api.memberMessagingStatus.mockResolvedValueOnce({connected: true, enabled: true, running: true, bot: {username: "sample"}, allowed: [], pending: []});
  shell.setDetails(true);
  await vi.advanceTimersByTimeAsync(0);
  shell.openSettings();
  api.memberMessagingStatus.mockClear();
  api.routinesList.mockClear();
  api.core.mockClear();
  shell.follow({type: "ConnectionsChanged"});
  shell.refreshRoutines(1);
  shell.follow({type: "MemberActivity", member_id: 1, state: "idle"});
  await vi.advanceTimersByTimeAsync(6500);
  expect(library()).toEqual([]);
  expect(api.memberMessagingStatus).not.toHaveBeenCalled();
  expect(api.routinesList).not.toHaveBeenCalled();
  shell.closeSettings();
  shell.closeSettings();
  await vi.advanceTimersByTimeAsync(0);
  expect(library()).toEqual([1]);
  expect(api.memberMessagingStatus).toHaveBeenCalledTimes(3);
  expect(api.routinesList).toHaveBeenCalledExactlyOnceWith(1);
  expect(shell.details.dataset.detailsTab).toBe("details");
});

test("settings pause Library thumbnails and restore the same filter without a second read", async () => {
  vi.useFakeTimers();
  const watched = new Set<Element>();
  let deliver!: (entries: Partial<IntersectionObserverEntry>[]) => void;
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: typeof deliver) { deliver = callback; }
    observe(node: Element) { watched.add(node); }
    unobserve(node: Element) { watched.delete(node); }
    disconnect() { watched.clear(); }
  });
  const {shell} = mount(1120);
  api.core.mockResolvedValue({files: [{id: "p", title: "Sky", kind: "image", attachment_id: "b".repeat(32) + ".png", at_ms: Date.now()}]});
  await shell.load();
  shell.select(1);
  shell.setDetails(true);
  shell.details.querySelector<HTMLButtonElement>('[data-tab="library"]')!.click();
  await vi.advanceTimersByTimeAsync(0);
  shell.details.querySelector<HTMLButtonElement>('[data-lib-filter="media"]')!.click();
  expect(watched.size).toBe(1);
  const [target] = watched;
  shell.openSettings();
  expect(watched.size).toBe(0);
  api.core.mockClear();
  deliver([{ target, isIntersecting: true }]);
  await vi.advanceTimersByTimeAsync(0);
  expect(api.core).not.toHaveBeenCalledWith("attachments.get", expect.anything());
  shell.closeSettings();
  await vi.advanceTimersByTimeAsync(0);
  expect(library()).toEqual([1]);
  expect(shell.details.dataset.detailsTab).toBe("library");
  expect(shell.details.querySelector('[data-lib-filter="media"]')?.getAttribute("aria-pressed")).toBe("true");
  expect(watched.size).toBe(1);
});

test("a panel folded away for a page comes back to the place its tab was read to", async () => {
  const {shell} = mount(1600);
  await shell.load();
  shell.select(1);
  shell.setDetails(true);
  shell.details.querySelector<HTMLButtonElement>('[data-tab="library"]')!.click();
  const scroll = shell.details.querySelector<HTMLElement>(".mb-det-scroll")!;
  let top = 0;
  Object.defineProperty(scroll, "scrollTop", { configurable: true, get: () => shell.details.hidden ? 0 : top, set: value => { if (!shell.details.hidden) top = value; } });
  scroll.scrollTop = 125;
  shell.foldForPage();
  expect(scroll.scrollTop).toBe(0);
  shell.unfoldAfterPage();
  expect(shell.details.dataset.detailsTab).toBe("library");
  expect(scroll.scrollTop).toBe(125);
});

test("choosing a Library chip keeps the arrow of a row that does not fit", async () => {
  const {shell} = mount(1120);
  await shell.load();
  shell.select(1);
  shell.setDetails(true);
  shell.details.querySelector<HTMLButtonElement>('[data-tab="library"]')!.click();
  await vi.waitFor(() => expect(shell.details.querySelector(".lib-filters")).not.toBeNull());
  const chips = shell.details.querySelector<HTMLElement>(".lib-filters > [data-chip-scroll]")!;
  Object.defineProperties(chips, { scrollWidth: { value: 280 }, clientWidth: { value: 270 } });
  shell.details.querySelector<HTMLButtonElement>('[data-lib-filter="media"]')!.click();
  expect(shell.details.querySelector(".lib-filters")!.hasAttribute("data-more-after")).toBe(true);
});

test("the palette lists the people before the commands", async () => {
  const {shell} = mount(1120);
  await shell.load();
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, metaKey: false, cancelable: true }));
  const rows = [...document.querySelectorAll<HTMLElement>("#app-popover [data-command]")].map(row => row.dataset.command!);
  expect(rows.slice(0, 3)).toEqual(["person:1", "person:2", "find"]);
  expect(rows).toContain("side-chat");
  expect(document.querySelector('[data-command="side-chat"]')?.textContent).toContain(";");
  expect([...document.querySelectorAll("#app-popover .side-search-label")].map(label => label.textContent)).toEqual(["團隊", "指令"]);
});

test("a group offers no side command and the built-in member has its own side chats", async () => {
  const { shell, hide } = mount(1120);
  await shell.load();
  const press = (key: string) => window.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true, cancelable: true }));
  await openGroupChat(17);
  try {
    expect(press(";")).toBe(true);
    expect(document.querySelector(".side-chat")).toBeNull();
    press("k");
    expect(document.querySelector('[data-command="find"]')).toBeTruthy();
    expect(document.querySelector('[data-command="side-chat"]')).toBeNull();
    closeMenu();
  } finally {
    clearRoomSelection();
  }
  shell.select(0);
  expect(press(";")).toBe(false);
  expect(document.activeElement).toBe(shell.details.querySelector(".side-chat .cmp-input"));
  expect(api.core).toHaveBeenCalledWith("agent.history.side.list", expect.objectContaining({ member_id: 0 }));
  hide();
});
