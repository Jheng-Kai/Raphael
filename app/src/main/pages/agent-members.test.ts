// @vitest-environment happy-dom
import { recording } from "../test-support/voice";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AgentTurn, AppContext, MainEvent, Member, MembersList, Routine } from "../types";

const voice = recording();
const api = vi.hoisted(() => ({ statusGet: vi.fn(async () => ({ openrouter: { state: "ok" }, spend: { month_usd: 0, limit_usd: 10 } })),
  agentHistoryList: vi.fn(),
  agentSent: vi.fn(async () => ["typed to this member"]),
  agentHistoryClear: vi.fn(),
  agentHistorySearch: vi.fn(),
  agentAskText: vi.fn(),
  agentRetract: vi.fn(),
  agentStop: vi.fn(),
  agentQuestionOpen: vi.fn(),
  agentQuestionAnswer: vi.fn(),
  ownerQuestionBring: vi.fn(async () => ({ turn_id: 2 })),
  composerVoice: vi.fn(),
  cancelSession: vi.fn(),
  workerCancel: vi.fn(),
  workerRerun: vi.fn(),
  membersList: vi.fn(),
  membersRead: vi.fn(),
  membersViewing: vi.fn(),
  membersToolChoices: vi.fn(),
  membersSkillsList: vi.fn(), membersCommandsList: vi.fn(),
  membersUpdate: vi.fn(), groupsUpdate: vi.fn(),
  membersCreate: vi.fn(),
  membersGreet: vi.fn(async () => ({ turn_id: 99 })),
  membersDelete: vi.fn(),
  settingsGet: vi.fn(async () => ({settings:{computer_ssh_alias:''}})),
  membersSetAvatar: vi.fn(),
  routinesCreate: vi.fn(),
  toolsetsList: vi.fn(),
  routinesList: vi.fn(),
  modelsCatalog: vi.fn(),
  providersList: vi.fn(),
  brainsCli: vi.fn(),
  core: vi.fn(),
  roomsList: vi.fn(),
  roomMessages: vi.fn(),
  desktopStatus: vi.fn(), desktopOpen: vi.fn(), desktopRenew: vi.fn(), desktopClose: vi.fn(), desktopControl: vi.fn(),
}));
vi.mock("../api", () => api);

import { Cleared } from "../cleared";
import { createAgent } from "./agent";
import { openDialog } from "../member-dialogs";
import { openGroupChat } from "../group-chats";
import { richFieldOf } from "../composer-rich-handle";
import { closeMenu } from "../ui";
import { resetAsks } from "../chat-ask";
import { describeError } from "../format";
import { t } from "../i18n";
import { clearLayerForward } from "../nav-history";
import { stepOpenLayer } from "../dismissals";
import { installNavInput } from "../nav-input";
import { layerMark } from "../nav-layers";
import { PlaceHistory, stepPlace } from "../place-history";
import { navInputs, sendNavInput } from "../test-support/nav-layer-input";

const member = (id: number, more: Partial<Member> = {}): Member => ({
  id, name: `成員${id}`, role: "", instructions: "", avatar: "", group_id: null, model: "", tools: null, position: id, created: 0, unread: false, waiting: false, preview: "", last_at: null, ...more,
});
const LIST: MembersList = {
  members: [
    member(0, { name: "拉斐爾" }),
    member(3, { name: "日文老師", role: "N2 嚴格版", preview: "今天的單字" }),
    member(4, { name: "行程管家", unread: true, preview: "明天 10:00 有會議" }),
  ],
  groups: [],
};
const withChief = (primary: number | null): MembersList => ({
  ...structuredClone(LIST),
  members: LIST.members.map(m => ({ ...m, ...(m.id === 0 ? { raphael: true as const } : {}), chief: m.id === primary })),
  team_context: { primary_id: primary, chief_id: primary, members: LIST.members.filter(m => m.id !== 0).map(m => ({ id: m.id, name: m.name, role: m.role, blurb: "" })) } as unknown as MembersList["team_context"],
});
const turn = (id: number, more: Partial<AgentTurn> = {}): AgentTurn => ({
  id, created_at_ms: Date.parse("2026-10-20T10:00:00+08:00") + id * 1000, question: `問題 ${id}`, route: "chat",
  prefix: "答", text: `回答 ${id}`, detail: null, status: "done", source: "app", ...more,
});
const THREADS: Record<number, AgentTurn[]> = {
  0: [turn(2, { source: "voice" }), turn(1, { source: "voice" })],
  3: [turn(31, { member_id: 3, text: "今天的單字" }), turn(30, { member_id: 3, source: "routine", route: "routine", prefix: "", question: "每天的單字", text: "10 題已送出" })],
  4: [turn(41, { member_id: 4, text: "明天 10:00 有會議" })],
};

let send: (event: MainEvent) => void = () => {};
const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

function mount(mode: "hold" | "toggle" = "hold", history?: PlaceHistory, cleared = new Cleared()) {
  const notePlace = (): void => { if (agent.placeKnown()) history?.arrive(agent.currentChatPlace(), layerMark()); };
  const app = {
    go: vi.fn((page: string, arg?: Parameters<ReturnType<typeof createAgent>["show"]>[0]) => {
      if (page === "agent" && (arg?.startsWith("member-settings:") || !arg && agent.settingsOf() !== null)) agent.show(arg);
      notePlace();
    }),
    device: () => ({ dictation_mode: mode }),
    onEvent(handler: (event: MainEvent) => void) {
      send = handler;
      return () => {};
    },
    undo: { begin: vi.fn() },
    cleared,
  } as unknown as AppContext;
  const agent = createAgent(app, { changed: notePlace, resolved: (member, conversation) => history?.resolveConversation(member, conversation) });
  document.body.append(agent.el);
  agent.el.hidden=false;
  agent.show();
  notePlace();
  opened = agent;
  return agent;
}
const $ = <T extends HTMLElement>(q: string) => document.querySelector<T>(q)!;
const pickMessage = (scope: string, pick: "edit" | "cancel"): void => { $(`${scope} [data-act="more-message"]`).click(); $(`#app-popover [data-pick="${pick}"]`).click(); };
let opened: ReturnType<typeof createAgent> | undefined;
const pick = async (id: number) => {
  if (id === 0) opened!.show("raphael"); else $(`.mb-col [data-member="${id}"]`).click();
  await flush();
};

test.each(["owner", "watching"])("outside presses in the conversation, sidebar and panel header preserve the enlarged computer (%s)", async mode => {
  const running = { state: "running", ready: true, control: "member", transport: "host", target: "tab" };
  api.desktopStatus.mockResolvedValue(running);
  api.desktopOpen.mockResolvedValue({ session: "outside", url: "http://127.0.0.1:5000/outside" });
  api.desktopRenew.mockResolvedValue(running);
  api.desktopControl.mockResolvedValue({ ...running, control: "owner" });
  const agent = mount();
  try {
    await flush();
    await pick(3);
    const trigger = $(".conversation-trigger");
    if (trigger.getAttribute("aria-expanded") !== "true") trigger.click();
    $('[data-det="tab"][data-tab="computer"]').click();
    await flush();
    const frame = $<HTMLIFrameElement>(".desktop-screen iframe");
    const signal = (state: string, held = false) => window.dispatchEvent(new MessageEvent("message", {
      source: frame.contentWindow, origin: "http://127.0.0.1:5000", data: { type: "raphael-desktop", state, held },
    }));
    signal("connected");
    $('[data-desktop="enlarge"]').click();
    if (mode === "owner") {
      $('[data-desktop="take"]').click();
      await flush();
      signal("interactive", true);
    }
    const closeCount = api.desktopClose.mock.calls.length;
    for (const selector of [".mb-det-scrim", ".composer", ".mb-col", ".conversation-trigger"]) {
      const target = $(selector);
      target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
      target.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
      target.click();
      await flush();
      expect(api.desktopClose.mock.calls.slice(closeCount), selector).toEqual([]);
      expect($(".desktop-panel").hasAttribute("data-expanded"), selector).toBe(true);
      expect($(".desktop-screen iframe"), selector).toBe(frame);
      expect($(".desktop-panel").dataset.interactive, selector).toBe(String(mode === "owner"));
    }
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    if (mode === "owner") {
      api.desktopControl.mockResolvedValue(running);
      $('[data-desktop="return"]').click();
      await flush();
    }
    $('[data-desktop="collapse"]').click();
  } finally {
    agent.hide();
  }
});

test.each(navInputs)("Back closes the open Computer panel and Forward restores its tab with %s", async input => {
  const agent = mount();
  const stop = installNavInput(window, stepOpenLayer);
  try {
    await flush(); await pick(3);
    const trigger = $(".conversation-trigger");
    if (trigger.getAttribute("aria-expanded") === "true") trigger.click();
    trigger.click();
    const panel = $("#member-details");
    $('[data-det="tab"][data-tab="computer"]').click();
    expect(panel.dataset.detailsTab).toBe("computer");
    sendNavInput(input, "back");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(agent.currentChatPlace().page).toBe("member");
    sendNavInput(input, "forward");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(panel.dataset.detailsTab).toBe("computer");
  } finally { stop(); clearLayerForward(); agent.hide(); }
});

test.each(navInputs)("Back closes member settings from Skills and Forward restores Skills with %s", async input => {
  const agent = mount();
  const stop = installNavInput(window, stepOpenLayer);
  try {
    await flush(); await pick(3);
    agent.show("member-settings:3");
    expect(agent.conversationShown()).toBe(false);
    $('[data-ms="cat"][data-cat="skills"]').click();
    expect($('[data-ms="cat"][data-cat="skills"]').getAttribute("aria-current")).toBe("page");
    sendNavInput(input, "back");
    expect(agent.settingsOf()).toBeNull();
    expect(agent.conversationShown()).toBe(true);
    sendNavInput(input, "forward");
    expect(agent.settingsOf()).toBe(3);
    expect(agent.conversationShown()).toBe(false);
    expect($('[data-ms="cat"][data-cat="skills"]').getAttribute("aria-current")).toBe("page");
  } finally { stop(); clearLayerForward(); agent.hide(); }
});

test("Back keeps a member's unsent composer draft in its conversation", async () => {
  const history = new PlaceHistory();
  const agent = mount("hold", history);
  const show = vi.fn();
  const stop = installNavInput(window, direction => stepPlace(direction, history, {
    layer: stepOpenLayer, leave: agent.keepNavigationPlace, exists: () => true, show,
  }));
  try {
    await flush(); await pick(3); await pick(4);
    const composer = $<HTMLTextAreaElement>(".page-agent .cmp-input");
    composer.value = "Keep this unsent";
    sendNavInput("mouse", "back");
    expect(show).not.toHaveBeenCalled();
    expect(composer.value).toBe("Keep this unsent");
    expect(document.activeElement).toBe(composer);
  } finally { stop(); agent.hide(); }
});

test("mouse Back closes the dialog over the current member before walking conversation history", async () => {
  const history = new PlaceHistory();
  const agent = mount("hold", history);
  const stop = installNavInput(window, direction => stepPlace(direction, history, {
    layer: stepOpenLayer,
    exists: place => place.page === "member" && agent.chatPlaceExists(place),
    show: place => { if (place.page === "member") agent.showChatPlace(place); },
  }));
  try {
    await flush();
    await pick(3);
    const first = agent.currentChatPlace();
    await pick(4);
    const current = agent.currentChatPlace();
    const dialog = openDialog({ title: "Review", body: '<textarea></textarea>', actions: {}, onAct() {} });
    try {
      const field = dialog.el.querySelector("textarea")!;
      field.value = "Keep these words";
      sendNavInput("mouse", "back");
      expect(dialog.el.isConnected).toBe(true);
      expect(field.value).toBe("Keep these words");
      field.value = "";
      sendNavInput("mouse", "back");
      expect(dialog.el.isConnected).toBe(false);
      expect(agent.currentChatPlace()).toEqual(current);
      sendNavInput("mouse", "forward");
      expect(dialog.el.isConnected).toBe(true);
      sendNavInput("mouse", "back");
      sendNavInput("mouse", "back");
      expect(agent.currentChatPlace()).toEqual(first);
    } finally { dialog.close(); clearLayerForward(); }
  } finally { stop(); agent.hide(); }
});

test("with the panel open, mouse Back returns to the member before the switch and closes the panel only after that", async () => {
  const history = new PlaceHistory();
  const agent = mount("hold", history);
  const stop = installNavInput(window, direction => stepPlace(direction, history, {
    layer: stepOpenLayer,
    exists: place => place.page === "member" && agent.chatPlaceExists(place),
    show: place => { if (place.page === "member") agent.showChatPlace(place); },
  }));
  const panelOpen = (): string | null => $(".conversation-trigger").getAttribute("aria-expanded");
  try {
    await flush();
    await pick(3);
    const first = agent.currentChatPlace();
    if (panelOpen() === "true") $(".conversation-trigger").click();
    $(".conversation-trigger").click();
    expect(panelOpen()).toBe("true");
    await pick(4);
    const second = agent.currentChatPlace();
    expect(second).not.toEqual(first);
    expect(panelOpen()).toBe("true");
    sendNavInput("mouse", "back");
    expect(agent.currentChatPlace()).toEqual(first);
    expect(panelOpen()).toBe("true");
    sendNavInput("mouse", "forward");
    expect(agent.currentChatPlace()).toEqual(second);
    expect(panelOpen()).toBe("true");
    sendNavInput("mouse", "back");
    sendNavInput("mouse", "back");
    expect(agent.currentChatPlace()).toEqual(first);
    expect(panelOpen()).toBe("false");
  } finally { stop(); clearLayerForward(); agent.hide(); }
});

test.each(["member", "page", "room"])("the first unseen turn has its own stable line until the thread is left (%s)", async leave => {
  vi.useFakeTimers();
  const roster = structuredClone(LIST);
  Object.assign(roster.members.find(m => m.id === 3)!, { unread: true, unread_from: 31 });
  api.membersList.mockImplementation(async () => structuredClone(roster));
  api.membersRead.mockImplementation(async (id: number) => {
    Object.assign(roster.members.find(m => m.id === id)!, { unread: false, unread_from: null });
    return {};
  });
  const agent = mount(); await flush(); await pick(3);
  const divider = $('.thread-new');
  expect(divider).not.toBeNull();
  expect(divider.nextElementSibling).toBe($('.tn[data-id="31"]'));
  const old = $('.tn[data-id="30"]'), unseen = $('.tn[data-id="31"]');
  const drawn = (line: Element): string => {
    const copy = line.cloneNode(true) as Element;
    copy.querySelectorAll('[data-act="edit-message"]').forEach(edit => edit.removeAttribute("hidden"));
    return copy.outerHTML;
  };
  const oldHTML = drawn(old), unseenHTML = drawn(unseen);
  expect(unseen.querySelector<HTMLElement>('[data-act="edit-message"]')!.hidden).toBe(false);
  api.agentHistoryList.mockResolvedValueOnce({ turns: [turn(32, { member_id: 3 }), ...THREADS[3]] });
  send({ type: 'AgentTurn', turn_id: 32, member_id: 3 });
  await vi.advanceTimersByTimeAsync(400); await flush();
  expect($('.thread-new')).toBe(divider);
  expect($('.tn[data-id="30"]')).toBe(old); expect(drawn(old)).toBe(oldHTML);
  expect($('.tn[data-id="31"]')).toBe(unseen); expect(drawn(unseen)).toBe(unseenHTML);
  expect(unseen.querySelector<HTMLElement>('[data-act="edit-message"]')!.hidden).toBe(true);
  expect(api.membersRead.mock.calls.filter(([id]) => id === 3)).toHaveLength(1);
  if (leave === "member") { await pick(0); await pick(3); }
  if (leave === "page") { agent.hide(); agent.show(); await flush(); }
  if (leave === "room") { await openGroupChat(1); await flush(); await pick(3); }
  expect(document.querySelector('.thread-new')).toBeNull();
  agent.hide();
});

test("share sits in a member's conversation header, opposite the status light, and asks the member to write its template there", async () => {
  resetAsks(); api.agentAskText.mockResolvedValue({});
  const agent = mount(); await flush();
  expect($('[data-act="share-member"]').hidden).toBe(true);
  await pick(3);
  const share = $('.mb-head .ra-tools [data-act="share-member"]');
  expect(share.hidden).toBe(false);
  expect($('.mb-head .mb-head-l [data-act="status"]')).not.toBeNull();
  expect($('.mb-head [data-act="search"]')).toBeNull();
  share.click();
  $('#app-popover [data-action="0"]').click(); await flush();
  expect(api.agentAskText).toHaveBeenCalledWith(expect.any(String), [], 3, { intent: "share-template" });
  closeMenu(); agent.hide();
});

test("an unread boundary before the newest history page loads its original turn", async () => {
  const roster = structuredClone(LIST);
  Object.assign(roster.members.find(m => m.id === 3)!, { unread: true, unread_from: 101 });
  api.membersList.mockResolvedValue(roster);
  const history = Array.from({length:61}, (_, i) => turn(100 + i, {member_id:3})).reverse();
  api.agentHistoryList.mockImplementation(async (q: {member_id?: number; before_id?: number; limit?: number}) => ({turns:
    q.member_id === 3 ? history.filter(t => q.before_id === undefined || t.id < q.before_id).slice(0,q.limit) : THREADS[0]}));
  const agent = mount(); await flush();
  Object.defineProperties($('.mb-chat .ra-scroll'), {scrollHeight:{configurable:true,value:5000},clientHeight:{configurable:true,value:500}});
  await pick(3);
  expect($('.thread-new').nextElementSibling).toBe($('.tn[data-id="101"]'));
  expect(api.agentHistoryList.mock.calls.some(([q]) => q.member_id === 3 && q.before_id === 111)).toBe(true);
  agent.hide();
});

test("a newest page the start-up snapshot kept trimmed still reads earlier turns up to the unread boundary", async () => {
  const roster = structuredClone(LIST);
  Object.assign(roster.members.find(m => m.id === 3)!, { unread: true, unread_from: 101 });
  api.membersList.mockResolvedValue(roster);
  const history = Array.from({length:61}, (_, i) => turn(100 + i, {member_id:3})).reverse();
  api.agentHistoryList.mockImplementation(async (q: {member_id?: number; before_id?: number; limit?: number}) =>
    q.member_id !== 3 ? {turns: THREADS[0]} : q.before_id === undefined ? {turns: history.slice(0, 2), trimmed: true} :
      {turns: history.filter(t => t.id < q.before_id!).slice(0, q.limit)});
  const agent = mount(); await flush();
  Object.defineProperties($('.mb-chat .ra-scroll'), {scrollHeight:{configurable:true,value:5000},clientHeight:{configurable:true,value:500}});
  await pick(3);
  expect(api.agentHistoryList.mock.calls.some(([q]) => q.member_id === 3 && q.before_id === 159)).toBe(true);
  expect($('.thread-new').nextElementSibling).toBe($('.tn[data-id="101"]'));
  agent.hide();
});

test("a page left before the roster arrives reads no thread for it", async () => {
  let deliver!: (list: MembersList) => void;
  api.membersList.mockImplementation(() => new Promise(resolve => { deliver = resolve; }));
  const agent = mount(); await flush();
  agent.hide();
  deliver(structuredClone(LIST)); await flush();
  expect(api.agentHistoryList).not.toHaveBeenCalled();
});

test("the initial chief thread snapshots news before viewing clears it", async () => {
  const roster = structuredClone(LIST);
  Object.assign(roster.members[0], {unread:true, unread_from:2});
  api.membersList.mockImplementation(async () => structuredClone(roster));
  api.membersViewing.mockImplementation(async (id: number) => {
    if (id === 0) Object.assign(roster.members[0], {unread:false, unread_from:null});
    return {};
  });
  const agent = mount(); await flush();
  expect($('.thread-new').nextElementSibling).toBe($('.tn[data-id="2"]'));
  agent.hide(); agent.show(); await flush();
  expect(document.querySelector('.thread-new')).toBeNull();
  agent.hide();
});

test("a delayed initial roster still opens at news before the newest history page", async () => {
  let deliver!: (list: MembersList) => void;
  const roster = structuredClone(LIST);
  Object.assign(roster.members[0], {unread:true, unread_from:101});
  api.membersList.mockImplementation(() => new Promise(resolve => { deliver = resolve; }));
  const history = Array.from({length:61}, (_, i) => turn(100 + i)).reverse();
  api.agentHistoryList.mockImplementation(async (q: {before_id?: number; limit?: number}) => ({turns:
    history.filter(t => q.before_id === undefined || t.id < q.before_id).slice(0,q.limit)}));
  const agent = mount();
  Object.defineProperties($('.mb-chat .ra-scroll'), {scrollHeight:{configurable:true,value:5000},clientHeight:{configurable:true,value:500}});
  await flush(); deliver(roster); await flush();
  expect($('.thread-new').nextElementSibling).toBe($('.tn[data-id="101"]'));
  agent.hide();
});

test("a thread whose boundary is still on its way waits unshown for the roster, then is shown at its place once", async () => {
  let deliver!: (list: MembersList) => void;
  const roster = structuredClone(LIST);
  Object.assign(roster.members[0], { unread: true, unread_from: 2 });
  api.membersList.mockImplementation(() => new Promise(resolve => { deliver = resolve; }));
  const agent = mount(); await flush();
  expect($('.mb-chat .tn[data-id="1"]')).toBeNull();
  expect(api.agentHistoryList).not.toHaveBeenCalled();
  deliver(roster); await flush();
  expect($('.mb-chat .ra-scroll').classList.contains("is-opening")).toBe(false);
  expect($('.thread-new').nextElementSibling).toBe($('.tn[data-id="2"]'));
  agent.hide();
});

test("a stale turn mark cannot reopen a reply already seen before leaving the page", async () => {
  const roster = structuredClone(LIST);
  api.membersList.mockImplementation(async () => structuredClone(roster));
  const agent = mount(); await flush();
  agent.hide();
  Object.assign(roster.members[0], { unread: true, unread_from: 2 });
  send({ type: "MembersChanged" } as MainEvent);
  await new Promise(resolve => setTimeout(resolve, 400)); await flush();
  let deliver!: (list: MembersList) => void;
  api.membersList.mockImplementation(() => new Promise(resolve => { deliver = resolve; }));
  agent.show(); await flush();
  const divider = document.querySelector('.thread-new');
  expect(divider).toBeNull();
  expect($('.mb-chat .ra-scroll').classList.contains("is-opening")).toBe(false);
  deliver(structuredClone(roster)); await flush();
  expect(document.querySelector('.thread-new')).toBe(divider);
  agent.hide();
});

test.each([false, true])("opening unread content follows its length (long: %s)", async long => {
  vi.stubGlobal("IntersectionObserver", undefined);
  const roster = structuredClone(LIST);
  Object.assign(roster.members.find(m => m.id === 3)!, { unread: true, unread_from: 31 });
  api.membersList.mockResolvedValue(roster);
  const agent = mount(); await flush();
  const scroller = $('.mb-chat .ra-scroll');
  Object.defineProperties(scroller, { scrollHeight: { configurable: true, get: () => 1500 }, clientHeight: { configurable: true, get: () => 500 } });
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function(this: HTMLElement) {
    return { top: this.classList.contains('thread-new') ? (long ? 200 : 1200) - scroller.scrollTop : 0 } as DOMRect;
  });
  await pick(3);
  expect(scroller.scrollTop).toBe(long ? 176 : 1500);
  api.agentHistoryList.mockResolvedValue({ turns: [turn(32, { member_id: 3 }), ...THREADS[3]] });
  send({ type: "AgentTurn", turn_id: 32, member_id: 3 });
  await new Promise(resolve => setTimeout(resolve, 800)); await flush();
  for (let frame = 0; frame < 3; frame++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  expect(document.querySelector('.tn[data-id="32"]')).not.toBeNull();
  if (long) expect(scroller.scrollTop).toBe(176);
  else expect(scroller.scrollTop).toBeGreaterThanOrEqual(1500);
  rect.mockRestore(); agent.hide(); vi.unstubAllGlobals();
});

test("member drafts follow the composer owner through switching and page return", async () => {
  const agent = mount(); await flush();
  const input = agent.el.querySelector<HTMLTextAreaElement>('.composer .cmp-input')!;
  input.value = 'Chief unfinished'; input.dispatchEvent(new Event('input'));
  await pick(3); expect(input.value).toBe('');
  input.value = 'Member unfinished'; input.dispatchEvent(new Event('input'));
  await pick(0); expect(input.value).toBe('Chief unfinished');
  await pick(3); expect(input.value).toBe('Member unfinished');
  agent.hide(); agent.show(); await flush();
  expect(input.value).toBe('Member unfinished');
  expect(input.selectionStart).toBe(input.value.length);
  agent.hide();
});

test("the up arrow in a member's composer asks only for what was typed to that member", async () => {
  api.membersList.mockResolvedValue({ ...LIST, members: [...LIST.members, member(5)] });
  api.agentHistoryList.mockResolvedValue({ turns: [] });
  const agent = mount(); await flush();
  await pick(4);
  const input = agent.el.querySelector<HTMLTextAreaElement>(".composer .cmp-input")!;
  input.value = ""; input.setSelectionRange(0, 0);
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true })); await flush();
  expect(api.agentSent).toHaveBeenLastCalledWith({ member_id: 4 });
  expect(input.value).toBe("typed to this member");
  agent.hide();
});

test("switching slime drafts leaves one caret at the end of the active draft", async () => {
  api.membersList.mockResolvedValue({ ...LIST, members: [...LIST.members, member(5)] });
  api.agentHistoryList.mockResolvedValue({ turns: [] });
  const agent = mount(); await flush();
  const input = agent.el.querySelector<HTMLTextAreaElement>(".composer .cmp-input")!;
  const view = richFieldOf(input)!.view;
  const drafts = [[3, "First line\nLast line"], [4, "One line"], [5, ""]] as const;
  for (const [id, words] of drafts) {
    await pick(id);
    input.value = words;
    input.dispatchEvent(new Event("input"));
  }
  for (let round = 0; round < 10; round++) {
    for (const [id, words] of drafts) {
      input.setSelectionRange(0, round % 2 ? Math.min(2, input.value.length) : 0);
      if (round % 2 === 0) $(`.mb-col [data-member="${id}"]`).focus();
      await pick(id);
      expect(document.activeElement).toBe(input);
      expect([...input.closest(".composer")!.querySelectorAll('[contenteditable="true"], textarea')]).toEqual([input]);
      expect(input.querySelector(".ProseMirror-widget, .ProseMirror-gapcursor, [mark-placeholder]")).toBeNull();
      expect(input.value).toBe(words);
      expect([input.selectionStart, input.selectionEnd]).toEqual([words.length, words.length]);
      const selection = document.getSelection()!;
      expect(selection.rangeCount).toBe(1);
      expect(selection.isCollapsed).toBe(true);
      expect(input.contains(selection.focusNode)).toBe(true);
      expect(view.posAtDOM(selection.focusNode!, selection.focusOffset)).toBe(view.state.selection.to);
    }
  }
  agent.hide();
});

test("a switch keeps the composer in its place and gives it the focus at once, which stays wherever it is moved while the messages are read", async () => {
  const agent = mount(); await flush();
  const input = agent.el.querySelector<HTMLTextAreaElement>(".composer .cmp-input")!;
  for (const id of [3, 4]) {
    let finish!: () => void;
    api.agentHistoryList.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ turns: [] }); }));
    const row = $(`.mb-col [data-member="${id}"]`);
    row.focus(); await pick(id);
    expect([$(".ra-wait").hidden, $(".ra-scroll").hidden, input.closest(".ra-dock")!.hasAttribute("hidden")]).toEqual([false, true, false]);
    expect(document.activeElement).toBe(input);
    const target = id === 3 ? input : $(".conversation-trigger");
    if (target !== input) target.focus();
    finish(); await flush();
    expect([$(".ra-wait").hidden, $(".ra-scroll").hidden]).toEqual([true, false]);
    expect(document.activeElement).toBe(target);
  }
  agent.hide();
});

const threadOf = (agent: ReturnType<typeof mount>) => [agent.el.querySelector<HTMLElement>(".ra-wait")!.hidden, agent.el.querySelector<HTMLElement>(".ra-scroll")!.hidden,
  [...agent.el.querySelectorAll<HTMLElement>(".thread .tn[data-id]")].map(row => row.dataset.id).join()];

test("a conversation read before is drawn at once when it opens again, with no waiting lines, and is then brought up to date", async () => {
  const agent = mount(); await flush(); await pick(3);
  expect(threadOf(agent)).toEqual([true, false, "30,31"]);
  await pick(4);
  let finish!: () => void;
  api.agentHistoryList.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ turns: [turn(33, { member_id: 3 }), ...THREADS[3]!] }); }));
  await pick(3);
  expect(threadOf(agent)).toEqual([true, false, "30,31"]);
  finish(); await flush();
  expect(threadOf(agent)).toEqual([true, false, "30,31,33"]);
  agent.hide();
});

test("clearing the conversations forgets what was remembered of them", async () => {
  const cleared = new Cleared(), agent = mount("hold", undefined, cleared); await flush(); await pick(3); await pick(4);
  cleared.say("conversation");
  let finish!: () => void;
  api.agentHistoryList.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ turns: [] }); }));
  await pick(3);
  expect(threadOf(agent).slice(0, 2)).toEqual([false, true]);
  finish(); await flush();
  expect(threadOf(agent)).toEqual([true, false, ""]);
  agent.hide();
});

test("Raphael's conversation keeps its draft through activity, sending and other members", async () => {
  const conversations = [{id:1,member_id:0,title:'First sample',kind:'standard',is_default:1,updated_at_ms:1}];
  api.core.mockImplementation(async (method:string)=>method==='conversations.list'?{conversations:structuredClone(conversations)}:{questions:[]});
  const agent=mount();await flush();
  const input=agent.el.querySelector<HTMLTextAreaElement>('.composer .cmp-input')!;
  input.value='First unfinished';input.dispatchEvent(new Event('input'));
  conversations[0]!.updated_at_ms=100;
  window.dispatchEvent(new CustomEvent('conversations-changed',{detail:0}));await flush();
  expect(input.value).toBe('First unfinished');
  await pick(3);input.value='Other member draft';input.dispatchEvent(new Event('input'));
  await pick(4);await pick(3);expect(input.value).toBe('Other member draft');
  await pick(0);expect(input.value).toBe('First unfinished');agent.hide();
});

test("typing defers storage work until the pause and a new page restores the saved words", async () => {
  vi.useFakeTimers();
  api.core.mockImplementation(async (method:string)=>method==='conversations.list'?{conversations:[{id:1,member_id:0,title:'Sample',kind:'standard',is_default:1,updated_at_ms:1}]}:{questions:[]});
  const agent=mount();await flush();
  const input=agent.el.querySelector<HTMLTextAreaElement>('.composer .cmp-input')!;
  const read=vi.spyOn(localStorage,'getItem'),write=vi.spyOn(localStorage,'setItem');
  input.value='Unfinished long sample '.repeat(5000);input.dispatchEvent(new Event('input'));
  input.value+='Last word';input.dispatchEvent(new Event('input'));
  expect(read.mock.calls.filter(([key])=>key==='raphael.composer.drafts')).toHaveLength(0);
  expect(write.mock.calls.filter(([key])=>key==='raphael.composer.drafts')).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(300);
  expect(write.mock.calls.filter(([key])=>key==='raphael.composer.drafts')).toHaveLength(1);
  const text=input.value;agent.hide();agent.el.remove();
  const next=mount();await flush();
  expect(next.el.querySelector<HTMLTextAreaElement>('.composer .cmp-input')!.value.length).toBe(text.length);
  next.hide();
});

test("a conversation the core folded into the member's one conversation drops its saved draft", async () => {
  let conversations = [
    {id:1,member_id:0,title:'First sample',kind:'standard',is_default:1,updated_at_ms:1},
    {id:2,member_id:0,title:'Recent sample',kind:'standard',is_default:0,updated_at_ms:20},
  ];
  api.core.mockImplementation(async (method:string)=>method==='conversations.list'?{conversations:structuredClone(conversations)}:{questions:[]});
  const agent=mount();await flush();
  const input=agent.el.querySelector<HTMLTextAreaElement>('.composer .cmp-input')!;
  input.value='Folded conversation draft';input.dispatchEvent(new Event('input'));agent.hide();agent.show();await flush();
  conversations=conversations.filter(item=>item.id!==2);
  window.dispatchEvent(new CustomEvent('conversations-changed',{detail:0}));await flush();
  expect(input.value).toBe('');
  expect(JSON.parse(localStorage.getItem('raphael.composer.drafts')??'{}')['member:0:2']).toBeUndefined();agent.hide();
});

test("a long draft keeps its words without repeated full-text height measurements", async () => {
 const agent=mount();await flush();
 const input=agent.el.querySelector<HTMLTextAreaElement>('.composer .cmp-input')!;
 const height=vi.fn(()=>100000);Object.defineProperty(input,'scrollHeight',{get:height,configurable:true});
 const text='Long sample draft '.repeat(10000);input.value=text;input.dispatchEvent(new Event('input'));
 expect(input.value).toBe(text);expect(height).not.toHaveBeenCalled();agent.hide();
});

test('work events refresh the visible preview without rereading skills or commands', async () => {
  vi.useFakeTimers();
  const agent=mount(); await flush(); await pick(3);
  api.core.mockClear();
  api.membersList.mockResolvedValue({...LIST,members:LIST.members.map(member => member.id===3 ? {...member,preview:'Updated sample progress'} : member)});
  send({type:'WorkerChanged',task_id:999,state:'done',running:false});
  await vi.advanceTimersByTimeAsync(1200); await flush();
  expect(document.querySelector('[data-member="3"] .mb-row-p')?.textContent).toContain('Updated sample progress');
  expect(api.core.mock.calls.map(call => call[0])).not.toContain('members.skills.list');
  expect(api.core.mock.calls.map(call => call[0])).not.toContain('members.commands.list');
  agent.hide();
});

test('hidden thread metadata waits until the thread is shown, and the header names only the member', async () => {
  vi.useFakeTimers();
  let title='Original sample';
  api.core.mockImplementation(async (method:string)=>method==='conversations.list' ? {conversations:[{id:701,member_id:0,is_default:1,kind:'standard',title,created_at_ms:1,updated_at_ms:1}]} : {questions:[]});
  const agent=mount(); await vi.waitFor(()=>expect(api.agentHistoryList).toHaveBeenCalled()); await flush(); agent.hide();
  api.core.mockClear(); title='Updated sample';
  send({type:'AgentTurn',turn_id:1,member_id:0});
  await vi.advanceTimersByTimeAsync(400); await flush();
  expect(api.core.mock.calls.filter(call=>call[0]==='conversations.list')).toHaveLength(0);
  agent.show(); await flush();
  expect(api.core.mock.calls.filter(call=>call[0]==='conversations.list').length).toBeGreaterThan(0);
  expect($('.conversation-trigger').textContent).toBe('拉斐爾');
  expect(document.querySelector('.conversation-caption')).toBeNull();
  agent.hide();
});

test("the sidebar opens its member's waiting card without clearing Raphael's conversation", async () => {
  const conversations = [
    { id: 701, member_id: 0, is_default: 1, kind: "standard" },
    { id: 702, member_id: 0, is_default: 0, kind: "task" },
    { id: 703, member_id: 3, is_default: 1, kind: "standard" },
  ];
  api.core.mockImplementation(async (method: string, params?: { member_id?: number }) => method === "conversations.list"
    ? { conversations: conversations.filter(item => item.member_id === (params?.member_id ?? 0)) }
    : { questions: [] });
  const roster: MembersList = {
    groups: [],
    members: [
      member(0, { main_conversation_id: 701, unread: true, unread_threads: [{ conversation_id: 702, from: 1, kind: "done" }] }),
      member(3, { main_conversation_id: 703, unread_threads: [], waiting: true, waiting_cards: [{ id: "sample", conversation_id: 703 }] }),
    ],
  };
  api.membersList.mockResolvedValue(roster);
  const agent = mount(); await flush();
  const status = $('.mb-head [data-act="status"]');
  expect(status.dataset.dot).toBe("needs");
  await pick(3);
  expect(status.dataset.dot).toBe("done");
  status.click();
  expect(status.dataset.dot).toBe("done");
  $('.menu-choice[data-value="0:702"]').click(); await flush();
  expect(agent.currentChatPlace()).toEqual({ page: "member", member: 0, conversation: 702 });
  expect(api.membersRead).toHaveBeenCalledWith(0, 702);
  expect(status.dataset.dot).toBeUndefined();
  agent.hide();
});

test("returning to an unchanged thread restores viewing once", async () => {
  const agent = mount(); await flush(); await pick(3);
  api.membersViewing.mockClear();
  agent.hide(); await flush();
  expect(api.membersViewing).toHaveBeenCalledExactlyOnceWith(null);
  api.membersViewing.mockClear();
  agent.show(); await flush();
  expect(api.membersViewing).toHaveBeenCalledExactlyOnceWith(3);
  agent.show(); await flush();
  expect(api.membersViewing).toHaveBeenCalledTimes(1);
  agent.hide();
});

test("show reads an unread thread already loaded while hidden", async () => {
  const agent = mount(); await flush(); await pick(3); agent.hide(); await flush();
  api.membersList.mockResolvedValue({ ...LIST, members: LIST.members.map(m => m.id === 3 ? { ...m, unread: true } : m) });
  await agent.loadSidebar(); await flush();
  expect(document.querySelector('[data-member="3"] .is-unread')).not.toBeNull();
  api.membersRead.mockClear();
  agent.show(); await flush();
  expect(api.membersRead).toHaveBeenCalledExactlyOnceWith(3);
  expect(document.querySelector('[data-member="3"] .is-unread')).toBeNull();
  agent.hide();
});

const openDetails = async (): Promise<void> => { if (document.querySelector<HTMLElement>(".mb-det")?.hidden) $(".conversation-trigger").click(); await flush(); };

test("the details panel has no fold button: its left edge drags it, narrower than it can be it closes, and it reopens at its width", async () => {
  localStorage.removeItem("raphael.panel.width");
  const agent = mount(); await flush(); await pick(3);
  await openDetails();
  const panel = document.querySelector<HTMLElement>(".mb-det")!, page = panel.parentElement!;
  const edge = panel.querySelector<HTMLElement>(":scope > .det-edge")!;
  expect(edge.getAttribute("role")).toBe("separator");
  panel.getBoundingClientRect = () => ({ left: 700, right: 1120, width: 420, top: 0, bottom: 900, height: 900, x: 700, y: 0, toJSON() {} }) as DOMRect;
  edge.setPointerCapture = vi.fn(); edge.hasPointerCapture = () => true; edge.releasePointerCapture = vi.fn();
  const drag = (...xs: number[]): void => {
    edge.dispatchEvent(new PointerEvent("pointerdown", { button: 0, pointerId: 1, clientX: xs[0], bubbles: true }));
    for (const x of xs.slice(1)) edge.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: x, bubbles: true }));
    edge.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, clientX: xs[xs.length - 1], bubbles: true }));
  };
  drag(700, 600);
  expect(page.style.getPropertyValue("--panel-live")).toBe("520px");
  expect(localStorage.getItem("raphael.panel.width")).toBe("520");
  drag(600, 1000);
  await vi.waitFor(() => expect(panel.hidden).toBe(true));
  await openDetails();
  expect(page.style.getPropertyValue("--panel-live")).toBe("520px");
  localStorage.removeItem("raphael.panel.width");
  agent.hide();
});

test("a member's computer that starts working while their settings page is open does not open the details panel", async () => {
  vi.useFakeTimers();
  const idle = { state: "running", ready: true, control: "member", works: [] };
  api.desktopStatus.mockResolvedValue(idle);
  const agent = mount(); await flush(); await pick(3);
  const trigger = $(".conversation-trigger");
  if (trigger.getAttribute("aria-expanded") === "true") trigger.click();
  agent.show("member-settings:3"); await flush();
  await vi.advanceTimersByTimeAsync(2500); await flush();
  api.desktopStatus.mockResolvedValue({ ...idle, works: [{ id: "work", state: "running" }] });
  await vi.advanceTimersByTimeAsync(12000); await flush();
  expect(api.desktopStatus.mock.calls.length).toBeGreaterThan(1);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  agent.hide();
  vi.useRealTimers();
});

test("the settings page lays itself over the conversation and the details panel at once, and leaving it shows both as they were, with nothing folding or sliding", async () => {
  const agent = mount(); await flush(); await pick(3);
  await openDetails();
  const panel = document.querySelector<HTMLElement>(".mb-det")!, page = panel.closest<HTMLElement>(".page-agent")!;
  const settings = document.querySelector<HTMLElement>("[data-member-settings]")!;
  expect(panel.hidden).toBe(false);
  agent.show("member-settings:3"); await flush();
  expect(settings.hidden).toBe(false);
  expect(page.hasAttribute("data-member-settings-open")).toBe(true);
  expect([panel.hidden, panel.classList.contains("leaving"), page.dataset.det]).toEqual([false, false, "open"]);
  expect($('.ms-nav [data-cat="computer"]').getAttribute("aria-current")).toBe("page");
  agent.show(); await flush();
  expect(settings.hidden).toBe(true);
  expect([panel.hidden, panel.classList.contains("leaving"), page.dataset.det]).toEqual([false, false, "open"]);
  $('[data-det="close"]').click(); await flush();
  await vi.waitFor(() => expect(panel.hidden).toBe(true));
  agent.show("member-settings:3"); await flush();
  agent.show(); await flush();
  expect(panel.hidden).toBe(true);
  agent.hide();
});

test.each(["details", "library", "computer"])("the panel gear opens Computer settings from the %s panel tab", async tab => {
  const agent = mount(); await flush(); await pick(3); await openDetails();
  $(`#member-tab-${tab}`).click();
  expect($("#member-details").dataset.detailsTab).toBe(tab);
  $('[data-det="gear"]').click();
  await flush();
  expect($('.ms-nav [data-cat="computer"]').getAttribute("aria-current")).toBe("page");
  expect($('.ms-content [data-computer-state-text]')).not.toBeNull();
  await vi.waitFor(() => expect($('.ms-content [data-computer-choice]')).not.toBeNull());
  agent.hide();
});

test("a closed details panel reads nothing while work runs, and the settings page reads its counts only once it is opened", async () => {
  const agent = mount(); await flush(); await pick(3);
  expect(document.querySelector<HTMLElement>(".mb-det")!.hidden).toBe(true);
  api.core.mockClear(); api.membersSkillsList.mockClear(); api.membersCommandsList.mockClear();
  send({ type: "CoreReady" } as unknown as MainEvent); await flush();
  const read = (): string[] => api.core.mock.calls.map(([method]) => method as string);
  expect(read()).not.toContain("memory.get");
  expect(api.membersSkillsList).not.toHaveBeenCalled(); expect(api.membersCommandsList).not.toHaveBeenCalled();
  await openDetails();
  expect(read()).not.toContain("memory.get"); expect(api.membersSkillsList).not.toHaveBeenCalled();
  agent.show("member-settings:3"); await flush();
  expect(read()).not.toContain("memory.get");
  expect(api.membersSkillsList).toHaveBeenCalledWith(3); expect(api.membersCommandsList).toHaveBeenCalledWith(3);
  agent.hide();
});

test("a restarted core receives the current viewing even with an unchanged roster", async () => {
  const agent = mount(); await flush(); await pick(3); await openDetails();
  api.membersViewing.mockClear(); api.membersList.mockClear();
  api.core.mockClear();
  send({ type: "CoreReady" } as unknown as MainEvent); await flush();
  expect(api.membersList).toHaveBeenCalledTimes(1);
  expect(api.membersViewing).toHaveBeenCalledExactlyOnceWith(3);
  agent.show("member-settings:3"); await flush();
  api.membersSkillsList.mockClear();
  send({ type: "CoreReady" } as unknown as MainEvent); await flush();
  await vi.waitFor(() => expect(api.membersSkillsList).toHaveBeenCalledWith(3));
  agent.hide();
});

test("an unchanged worker storm sends no additional viewing calls", async () => {
  vi.useFakeTimers();
  const agent = mount(); await flush(); await pick(3);
  api.membersViewing.mockClear();
  for (let i = 0; i < 20; i++) {
    send({ type: "WorkerChanged", task_id: 999, state: "running", running: true });
    await vi.advanceTimersByTimeAsync(200); await flush();
  }
  expect(api.membersViewing).not.toHaveBeenCalled();
  agent.hide();
});

test("returning from a room refreshes the same member without clearing retained turns", async () => {
  vi.useFakeTimers();
  const agent = mount(); await flush(); await pick(3);
  const old = $('.mb-chat .tn[data-id="30"]');
  await openGroupChat(1); await flush();
  send({ type: "AgentTurn", turn_id: 32, member_id: 3 });
  await vi.advanceTimersByTimeAsync(400); await flush();
  let finish!: (result: { turns: AgentTurn[] }) => void;
  api.agentHistoryList.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  $('[data-member="3"]').click(); await flush();
  expect($('.mb-chat').hidden).toBe(false);
  expect(document.querySelector('.mb-chat .tn[data-id="30"]')).toBe(old);
  finish({ turns: [turn(32, { member_id: 3, text: "Arrived while the room was open" }), ...THREADS[3]] });
  await flush();
  expect($('.mb-chat .thread').textContent).toContain("Arrived while the room was open");
  expect($('.mb-chat .tn[data-id="30"]')).toBe(old);
  agent.hide();
});

test("showing unchanged members restores the current destination without replacing faces", async () => {
  api.membersList.mockResolvedValue(withChief(3));
  const agent = mount(); await flush(); await pick(3);
  const row = $('.mb-chief'), face = row.querySelector('.av');
  agent.hide(); await agent.loadSidebar();
  expect(row.getAttribute('aria-current')).toBe('false');
  agent.show(); await flush();
  expect($('.mb-chief').getAttribute('aria-current')).toBe('true');
  expect($('.mb-chief .av')).toBe(face);
  expect(document.querySelector('[data-member="4"] .is-unread')).not.toBeNull();
  await openGroupChat(1); await flush();
  expect($('.mb-chief').getAttribute('aria-current')).toBe('false');
  await pick(4);
  expect($('[data-member="4"]').getAttribute('aria-current')).toBe('true');
  expect($('.mb-chief .av')).toBe(face);
  agent.hide();
});

test("sidebar pin and hide update only their target and hiding the open member opens the next slime", async () => {
  const agent = mount(); await flush(); await pick(3);
  api.membersUpdate.mockResolvedValue({});
  $('[data-member-more="3"]').click(); $('[data-pick="pin"]').click(); await flush();
  expect(api.membersUpdate).toHaveBeenCalledWith(3, {pinned: true});
  $('[data-member-more="3"]').click(); $('[data-pick="hide"]').click(); await flush();
  expect(api.membersUpdate).toHaveBeenCalledWith(3, {hidden: true});
  expect(document.querySelector('.mb-col [data-member="4"][aria-current="true"]')).not.toBeNull();
  agent.hide();
});

test("an unconfigured Raphael is immediately usable, and so is an empty member", async () => {
  api.membersList.mockResolvedValue({...LIST,members:LIST.members.map(m=>({...m,profile_ready:false}))});
  api.agentHistoryList.mockResolvedValue({turns:[]});
  const agent=mount(); await flush();
  for (const id of [0,3,0]) {
    await pick(id);
    expect(document.querySelector('.first-bot')).toBeNull();
    expect($('.composer').hidden).toBe(false);
    expect(document.querySelector('.ra-empty')).toBeNull();
    expect($('.ra-dock .composer')).toBe($('.composer'));
    expect($('.ra-scroll').hidden).toBe(false);
  }
  agent.hide();
});

test("a member's menu no longer clears its one conversation (one conversation per member, R-UI-103)", async () => {
  const agent = mount(); await flush(); await pick(3);
  $('[data-member-more="3"]').click();
  expect(document.querySelector('#app-popover [data-pick="clear"]')).toBeNull();
  expect(api.core).not.toHaveBeenCalledWith("agent.history.clear", expect.anything());
  agent.hide();
});

test("a fresh window opens the member's one conversation", async () => {
  const conversations = [{id:1,member_id:0,title:"Main sample",kind:"standard",is_default:1,updated_at_ms:1}];
  api.core.mockImplementation(async (method:string) => method === "conversations.list" ? {conversations:structuredClone(conversations)} : {questions:[]});
  const agent=mount();await flush();
  expect(api.agentHistoryList).toHaveBeenLastCalledWith(expect.objectContaining({conversation_id:1}));
  expect(document.querySelector(".conversation-caption")).toBeNull();agent.hide();
});

test("a member is deleted from its ⋯ menu only after the confirmation, and its open thread moves to the next slime", async () => {
  api.membersDelete.mockResolvedValue({ deleted: true });
  const agent = mount(); await flush(); await pick(3);
  $('[data-member-more="3"]').click(); $('[data-pick="delete"]').click(); await flush();
  expect(api.membersDelete).not.toHaveBeenCalled();
  $('[data-dlg="delete"]').click(); await flush();
  expect(api.membersDelete).toHaveBeenCalledWith(3);
  expect(document.querySelector('.mb-col [data-member="4"][aria-current="true"]')).not.toBeNull();
  agent.hide();
});

test("nobody makes a conversation: neither the sidebar's plus nor a member's details offers one", async () => {
  const conversations = [{ id: 31, member_id: 3, title: "Cobalt", is_default: 1, kind: "standard", created_at_ms: 1, updated_at_ms: 1 }];
  api.core.mockImplementation(async (method: string, params: { member_id?: number }) =>
    method === "conversations.list" ? { conversations: conversations.filter(c => c.member_id === params.member_id) } : undefined);
  const agent = mount(); await flush(); await pick(3); await openDetails();
  $('[data-col="add"]').click();
  expect(document.querySelector('#app-popover [data-pick="conversation"]')).toBeNull();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(document.querySelector(".mb-det [data-conversation-new], .mb-det [data-slot=\"conversations\"]")).toBeNull();
  expect(api.agentHistoryList).toHaveBeenLastCalledWith(expect.objectContaining({ member_id: 3, conversation_id: 31 }));
  expect(api.core).not.toHaveBeenCalledWith("conversations.create", expect.anything());
  agent.hide();
});

test.each([undefined, 0, 4])("primary %s: the member picker lists slimes only, the chief first, and the app opens on Raphael", async primary_id => {
  api.membersList.mockResolvedValue({ ...withChief(null), team_context: { primary_id, members: [] } as unknown as MembersList["team_context"] });
  const agent = mount(); await flush();
  const expected = primary_id === 4 ? ['4', '3'] : ['3', '4'];
  const historyCalls = api.agentHistoryList.mock.calls.length;
  $('.mb-pick').click();
  expect([...document.querySelectorAll<HTMLElement>('#app-popover [data-value]')].slice(0, 3).map(row => row.dataset.value)).toEqual(expected);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(api.agentHistoryList).toHaveBeenCalledTimes(historyCalls);
  expect(document.querySelector('.mb-col [aria-current="true"]')?.getAttribute('data-member') ?? null).toBeNull();
  expect($('.mb-pill-t').textContent).toBe('拉斐爾');
  agent.hide();
});


test("files dropped into a member's thread are sent only to that member", async () => {
  const agent = mount(); await flush(); await pick(3);
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files: [new File(["report"], "report.csv", { type: "text/csv" })] } });
  agent.el.querySelector(".ra-stage")!.dispatchEvent(event);
  await flush(); await new Promise(resolve => setTimeout(resolve, 0)); await flush();
  expect(agent.el.querySelector(".cmp-chip-t")?.textContent).toBe("report.csv");
  agent.el.querySelector<HTMLFormElement>(".composer")!.requestSubmit(); await flush();
  expect(api.agentAskText).toHaveBeenCalledWith("", [{ name: "report.csv", mime: "text/csv", data: btoa("report") }], 3, expect.objectContaining({ requestId: expect.any(String) }));
  agent.hide();
});

test("a routine run link selects its member and loads the linked older turn", async () => {
  const agent = mount(); await flush();
  api.agentHistoryList.mockImplementation(async (q: { member_id?: number; before_id?: number }) => ({ turns: q.before_id === 11 ? [turn(10, { member_id: 3, text: "Linked routine result" })] : THREADS[q.member_id ?? 0] }));
  window.dispatchEvent(new CustomEvent("raphael:open-member", { detail: { memberId: 3, turnId: 10 } }));
  await flush(); await flush();
  expect(api.agentHistoryList).toHaveBeenCalledWith(expect.objectContaining({ member_id: 3, before_id: 11 }));
  expect(agent.el.querySelector('.tn[data-id="10"]')?.textContent).toContain("Linked routine result");
  expect(agent.el.querySelector('.mb-col [data-member="3"]')?.getAttribute("aria-current")).toBe("true");
  agent.hide();
});

beforeEach(() => { localStorage.clear();
  document.body.innerHTML = "";
  for (const fn of Object.values(api)) fn.mockReset();
  api.core.mockResolvedValue({ questions: [] });
  api.roomsList.mockResolvedValue({rooms:[{id:1,name:"Launch",member_ids:[0,3],is_team:0}]});
  api.roomMessages.mockResolvedValue({messages:[{id:1,member_id:3,text:"Ready",created:1,status:"done",turn_id:31}]});
  api.brainsCli.mockResolvedValue({ clis: [] });
  api.providersList.mockResolvedValue({ providers: [] });
  api.agentQuestionOpen.mockResolvedValue(null);
  api.membersList.mockResolvedValue(structuredClone(LIST));
  api.membersRead.mockResolvedValue({});
  api.membersViewing.mockResolvedValue({});
  api.membersToolChoices.mockResolvedValue({ tools: ["web_search", "weather"], connections: [] });
  api.membersSkillsList.mockResolvedValue({ skills: [] }); api.membersCommandsList.mockResolvedValue({ commands: [] });
  api.toolsetsList.mockResolvedValue({ groups: [] });
  api.routinesList.mockResolvedValue({ routines: [] });
  api.modelsCatalog.mockResolvedValue(null);
  api.agentAskText.mockResolvedValue(undefined);
  api.agentRetract.mockResolvedValue(undefined);
  api.agentStop.mockResolvedValue(undefined);
  api.composerVoice.mockImplementation(voice.open);
  api.cancelSession.mockResolvedValue(undefined);
  api.core.mockResolvedValue({});
  api.agentHistoryList.mockImplementation(async (q: { member_id?: number; limit?: number }) => ({ turns: THREADS[q.member_id ?? 0].slice(0, q.limit) }));
});
afterEach(() => { voice.close(); opened?.hide(); opened = undefined; vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

test("pending owner questions can be cancelled into the same member's composer, without late delivery restoring them", async () => {
  let finish!: () => void;
  api.agentAskText.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; })); api.agentRetract.mockResolvedValue({ deleted: 1 });
  const agent = mount(); await flush(); await pick(3);
  const input = $<HTMLTextAreaElement>(".cmp-input");
  input.value = "fix this typo"; input.dispatchEvent(new Event("input"));
  $(".cmp-send").click(); await flush();
  const options = api.agentAskText.mock.calls[0][3];
  expect(options.requestId).toEqual(expect.any(String));
  pickMessage('.is-pending', 'cancel'); await flush();
  expect(api.agentRetract).toHaveBeenCalledWith(options.requestId, 3, undefined);
  expect(input.value).toBe("fix this typo");
  expect(document.activeElement).toBe(input);
  expect(document.querySelector(".is-pending")).toBeNull();
  finish(); await flush();
  expect(input.value).toBe("fix this typo");
  agent.hide();
});

const press = (target: HTMLElement, key: string, more: KeyboardEventInit = {}): KeyboardEvent => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more });
  target.dispatchEvent(event);
  return event;
};
const typeInto = (field: HTMLTextAreaElement, words: string): void => { field.value = words; field.dispatchEvent(new Event("input", { bubbles: true })); };

describe("a sent message is edited where it stands, never taken into the composer", () => {
  const SHOT = `${"c".repeat(32)}.png`, QUOTE = { text: "Saved passage", author: "You" };
  beforeEach(() => {
    api.agentHistoryList.mockImplementation(async (q: { member_id?: number; limit?: number }) => ({ turns: (q.member_id === 3
      ? [turn(31, { member_id: 3, status: "running", text: "" }), THREADS[3][1]!] : THREADS[q.member_id ?? 0]).slice(0, q.limit) }));
  });
  const withPicture = (): AgentTurn => {
    const original = turn(8, { member_id: 3, session_id: "saved", status: "running", text: "", attachments: [{ id: SHOT, name: "shot.png", mime: "image/png", size: 6 }], quote: QUOTE });
    api.agentHistoryList.mockImplementation(async ({ member_id }: { member_id?: number }) => ({ turns: member_id === 3 ? [original] : [] }));
    api.core.mockImplementation(async (method: string) => method === "attachments.get" ? { mime: "image/png", data: btoa("pixels") }
      : method === "conversations.list" ? { conversations: [{ id: 81, member_id: 3, is_default: 1, kind: "standard", title: "", created_at_ms: 1, updated_at_ms: 1 }] } : { questions: [] });
    return original;
  };
  const box = (): HTMLTextAreaElement => $<HTMLTextAreaElement>(".cmp-input");
  const field = (): HTMLTextAreaElement | null => document.querySelector<HTMLTextAreaElement>(".thread [data-edit-input]");

  test("編輯 on a message its member is still thinking about makes its bubble the editor, its picture and quote where they stand, and the composer untouched", async () => {
    const original = withPicture();
    const agent = mount(); await flush(); await pick(3);
    expect($('[data-id="8"] .owner-message .bubble').textContent).toContain("問題 8");
    pickMessage('[data-id="8"]', 'edit'); await flush();
    expect(field()!.value).toBe("問題 8");
    expect(document.activeElement).toBe(field());
    const message = $('[data-id="8"] .owner-message.is-editing');
    expect(message.querySelector(".me-files")).not.toBeNull();
    expect(message.querySelector(".quote-text")!.textContent).toBe("Saved passage");
    expect(box().value).toBe("");
    expect(document.querySelector(".composer .cmp-chip")).toBeNull();
    expect(document.querySelector(".cmp-quote .quote-text")).toBeNull();
    expect(document.querySelector('[data-id="8"] .live-presence')).not.toBeNull();
    expect(api.agentAskText).not.toHaveBeenCalled();
    expect(api.agentRetract).not.toHaveBeenCalled();
    expect(api.agentStop).not.toHaveBeenCalled();
    expect(original.attachments).toEqual([{ id: SHOT, name: "shot.png", mime: "image/png", size: 6 }]);
    agent.hide();
  });

  test("sending replaces the turn with the edited words, the same picture and the same quote, and the edit stands in its place", async () => {
    let finish!: () => void;
    api.agentAskText.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    withPicture();
    const agent = mount(); await flush(); await pick(3);
    pickMessage('[data-id="8"]', 'edit'); await flush();
    typeInto(field()!, "corrected");
    press(field()!, "Enter", { shiftKey: true });
    expect(api.agentAskText).not.toHaveBeenCalled();
    expect(press(field()!, "Enter").defaultPrevented).toBe(true); await flush();
    expect(api.agentAskText).toHaveBeenCalledTimes(1);
    expect(api.agentAskText).toHaveBeenCalledWith("corrected", [{ name: "shot.png", mime: "image/png", data: btoa("pixels") }], 3, expect.objectContaining({ replaceTurnId: 8, quote: QUOTE }));
    expect(api.agentRetract).not.toHaveBeenCalled();
    expect(document.querySelectorAll(".is-pending").length).toBe(1);
    expect($(".is-pending .message-text").textContent).toBe("corrected");
    expect(field()).toBeNull();
    expect(box().value).toBe("");
    expect(document.querySelector(".composer .cmp-chip")).toBeNull();
    finish(); await flush();
    agent.hide();
  });

  test("words emptied leave 送出 off, and a send that fails opens the editor again with the words as typed", async () => {
    const agent = mount(); await flush(); await pick(3);
    pickMessage('[data-id="31"]', 'edit'); await flush();
    typeInto(field()!, "  ");
    expect($<HTMLButtonElement>('[data-act="edit-send"]').disabled).toBe(true);
    api.agentAskText.mockRejectedValueOnce(new Error("offline"));
    typeInto(field()!, "kept words");
    press(field()!, "Enter"); await flush();
    expect(field()!.value).toBe("kept words");
    expect(box().value).toBe("");
    api.agentAskText.mockResolvedValue(undefined);
    press(field()!, "Enter"); await flush();
    expect(api.agentAskText).toHaveBeenLastCalledWith("kept words", [], 3, expect.objectContaining({ replaceTurnId: 31 }));
    agent.hide();
  });

  test("Escape on the words as 編輯 gave them leaves at once and the message is drawn as it was, and changed words need Escape twice", async () => {
    withPicture();
    const agent = mount(); await flush(); await pick(3);
    const before = $('[data-id="8"] .owner-message').outerHTML;
    pickMessage('[data-id="8"]', 'edit'); await flush();
    press(field()!, "Escape"); await flush();
    expect(field()).toBeNull();
    expect($('[data-id="8"] .owner-message').outerHTML).toBe(before);
    pickMessage('[data-id="8"]', 'edit'); await flush();
    typeInto(field()!, "changed");
    press(field()!, "Escape"); await flush();
    expect($('[data-act="edit-cancel"]').dataset.cancelArmed).toBe("true");
    expect(field()!.value).toBe("changed");
    press(field()!, "Escape"); await flush();
    expect(field()).toBeNull();
    expect($('[data-id="8"] .owner-message').outerHTML).toBe(before);
    expect(box().value).toBe("");
    expect(api.agentAskText).not.toHaveBeenCalled();
    expect(api.agentRetract).not.toHaveBeenCalled();
    expect(api.agentStop).not.toHaveBeenCalled();
    agent.hide();
  });

  test("words typed in the composer while the message's files are read stay there", async () => {
    withPicture();
    let give!: () => void;
    const read = api.core.getMockImplementation()!;
    api.core.mockImplementation((method: string, ...rest: unknown[]) => method === "attachments.get"
      ? new Promise(resolve => { give = () => resolve({ mime: "image/png", data: btoa("pixels") }); }) : read(method, ...rest));
    const agent = mount(); await flush(); await pick(3);
    pickMessage('[data-id="8"]', 'edit'); await flush();
    typeInto(box(), "something newer");
    give(); await flush();
    expect(box().value).toBe("something newer");
    expect(field()!.value).toBe("問題 8");
    agent.hide();
  });

  test("leaving the conversation closes the editor: the message is there as it was, and nothing of the edit comes back as a draft", async () => {
    const agent = mount(); await flush(); await pick(3);
    pickMessage('[data-id="31"]', 'edit'); await flush();
    typeInto(field()!, "half edited");
    await pick(4);
    expect(box().value).toBe("");
    await pick(3);
    expect(field()).toBeNull();
    expect(box().value).toBe("");
    expect($('[data-id="31"] .owner-message .bubble').textContent).toContain("問題 31");
    expect(api.agentAskText).not.toHaveBeenCalled();
    agent.hide();
  });

  test("a newer message of the owner's closes the editor of the one before, which is drawn as it was", async () => {
    const agent = mount(); await flush(); await pick(3);
    pickMessage('[data-id="31"]', 'edit'); await flush();
    api.agentHistoryList.mockResolvedValueOnce({ turns: [turn(32, { member_id: 3 }), turn(31, { member_id: 3, status: "running", text: "" }), THREADS[3][1]!] });
    send({ type: "AgentTurn", turn_id: 32, member_id: 3 });
    await new Promise(resolve => setTimeout(resolve, 450)); await flush();
    expect(field()).toBeNull();
    expect($('[data-id="31"] .owner-message .bubble').textContent).toContain("問題 31");
    expect($('[data-id="32"] .owner-message')).not.toBeNull();
    expect(box().value).toBe("");
    agent.hide();
  });
});

test("message actions show an app tooltip on keyboard focus, with no native title", async () => {
  const agent = mount(); await flush();
  const copy = $('[data-id="2"] .ra [data-act="copy-message"]');
  expect(copy.hasAttribute("title")).toBe(false);
  copy.focus();
  expect($('[role="tooltip"]').textContent).toBe("複製");
  expect($('[role="tooltip"]').hidden).toBe(false);
  $<HTMLTextAreaElement>(".cmp-input").focus();
  expect($('[role="tooltip"]').hidden).toBe(true);
  agent.hide();
});

test("Escape twice is Stop and a turn that showed a reply stays, the core takes back one that showed nothing (R-CHAT-STOP-02)", async () => {
  api.agentHistoryList.mockResolvedValue({ turns: [turn(8, { session_id: "running", status: "running", text: "Partial" })] });
  api.agentStop.mockResolvedValue({ stopped: true });
  const agent = mount(); await flush();
  const input = $<HTMLTextAreaElement>(".cmp-input");
  input.value = "new draft";
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await flush();
  expect(api.agentStop).not.toHaveBeenCalled();
  input.value = "";
  input.dispatchEvent(new Event("input", {bubbles:true}));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await flush();
  expect(api.agentStop).not.toHaveBeenCalled();
  expect($(".cmp-stop").dataset.cancelArmed).toBe("true");
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await flush();
  expect(api.agentStop).toHaveBeenCalledExactlyOnceWith("running", 0, 8);
  expect(api.agentRetract).not.toHaveBeenCalled();
  expect(input.value).toBe("");
  expect(document.querySelector('[data-id="8"]')).not.toBeNull();
  agent.hide();
});

test("Escape twice on a turn that showed nothing yet gives its words back to the composer, as the core answers", async () => {
  let rows = [turn(8, { session_id: "running", status: "running", text: "" })];
  api.agentHistoryList.mockImplementation(async () => ({ turns: rows }));
  api.agentStop.mockImplementation(async () => { rows = []; return { stopped: true, returned: [{ session_id: "running", text: "問題 8", attachments: [] }] }; });
  const agent = mount(); await flush();
  const input = $<HTMLTextAreaElement>(".cmp-input");
  for (let press = 0; press < 2; press++) input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await flush();
  expect(api.agentStop).toHaveBeenCalledExactlyOnceWith("running", 0, 8);
  expect(api.agentRetract).not.toHaveBeenCalled();
  expect(input.value).toBe("問題 8");
  expect(document.querySelector('[data-id="8"]')).toBeNull();
  agent.hide();
});

test("Escape twice returns a message when only a colleague was asked", async () => {
  const handoff = { task_id: 77, source_turn_id: 8, work_turn_id: 90, member_id: 4, member_name: "Writer", from_member_id: 0, stage_id: "check",
    mode: "consult" as const, state: "running", reason: null, created_at_ms: 1, ready_at_ms: 1, dispatch_policy: "immediate" as const, result: "", evidence: [] };
  api.agentHistoryList.mockResolvedValue({ turns: [turn(8, { session_id: "running", question: "Check the outline", status: "running", text: "", handoffs: [handoff] })] });
  api.agentStop.mockResolvedValue({ stopped: true, returned: [{ turn_id: 8, session_id: "running", text: "Check the outline" }] });
  const agent = mount(); await flush();
  const input = $<HTMLTextAreaElement>(".cmp-input");
  expect(document.querySelector('.tn[data-id="8"]')).not.toBeNull();
  api.agentHistoryList.mockReturnValue(new Promise(() => {}));
  for (let press = 0; press < 2; press++) input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await flush();
  expect(api.agentStop).toHaveBeenCalledExactlyOnceWith("running", 0, 8);
  expect(input.value).toBe("Check the outline");
  expect(document.querySelector('.tn[data-id="8"]')).toBeNull();
  agent.hide();
});

test("editing a legacy attachment without a stored copy requires reattachment, without mutating history", async () => {
  const original = turn(8, { session_id: "saved", status: "running", text: "", attachments: [{ name: "original.pdf", mime: "application/pdf" }], quote: { text: "Saved passage", author: "You" } });
  api.agentHistoryList.mockResolvedValue({ turns: [original] });
  const agent = mount(); await flush();
  pickMessage('[data-id="8"]', 'edit'); await flush();
  expect($('.thread [data-id="8"] .owner-message.is-editing .quote-text').textContent).toBe("Saved passage");
  expect($<HTMLButtonElement>('[data-act="edit-send"]').disabled).toBe(true);
  expect($(".thread [data-missing]").textContent).toContain("original.pdf");
  $('[data-act="drop-edit-missing"]').click(); await flush();
  expect($<HTMLButtonElement>('[data-act="edit-send"]').disabled).toBe(false);
  expect($<HTMLTextAreaElement>(".cmp-input").value).toBe("");
  expect(original.attachments).toEqual([{ name: "original.pdf", mime: "application/pdf" }]);
  expect(api.agentRetract).not.toHaveBeenCalled();
  agent.hide();
});

test.each(["edit", "cancel", "regenerate"])("%s after reload retrieves stored files and preserves the quote in its member thread", async action => {
  const id = `${"a".repeat(32)}.csv`;
  const quote = { text: "Saved passage", author: "You" };
  const original = turn(8, { member_id: 3, session_id: "saved", status: action === "regenerate" ? "done" : "running", ...(action === "regenerate" ? {} : { text: "" }),
    attachments: [{ id, name: "report.csv", mime: "text/csv", size: 6 }], quote });
  api.agentHistoryList.mockImplementation(async ({ member_id }: { member_id?: number }) => ({ turns: member_id === 3 ? [original] : [] }));
  api.core.mockImplementation(async (method: string) => method === "attachments.get" ? { mime: "text/csv", data: btoa("report") }
    : method === "attachments.info" ? { mime: "text/csv", size: 6 } : { questions: [] });
  const agent = mount(); await flush(); await pick(3);
  $(`[data-id="8"] ${action === "regenerate" ? ".ra" : ".me"} [data-act="more-message"]`).click(); await flush();
  $(`[data-pick="${action}"]`).click(); await flush();
  if (action === "regenerate") {
    expect(api.core).toHaveBeenCalledWith("attachments.info", { id });
    expect(api.core).not.toHaveBeenCalledWith("attachments.get", expect.anything());
    expect(api.agentAskText).toHaveBeenCalledWith("問題 8", [{ name: "report.csv", mime: "text/csv", data: "", stored_id: id }], 3, expect.objectContaining({ quote, replaceTurnId: 8 }));
    agent.hide();
    return;
  }
  expect(api.core).toHaveBeenCalledWith("attachments.get", { id });
  if (action === "edit") {
    expect($<HTMLTextAreaElement>(".thread [data-edit-input]").value).toBe("問題 8");
    expect(document.querySelector(".thread [data-missing]")).toBeNull();
    expect($('.thread [data-id="8"] .owner-message.is-editing .quote-text').textContent).toBe("Saved passage");
    expect($<HTMLTextAreaElement>(".cmp-input").value).toBe("");
    expect($<HTMLButtonElement>('[data-act="edit-send"]').disabled).toBe(false);
    $('[data-act="edit-send"]').click(); await flush();
  }
  if (action === "cancel") {
    expect($<HTMLTextAreaElement>(".cmp-input").value).toBe("問題 8");
    expect($(".cmp-chip-t").textContent).toBe("report.csv");
    expect(document.querySelector("[data-missing]")).toBeNull();
    expect($(".cmp-quote .quote-text").textContent).toBe("Saved passage");
    expect($<HTMLButtonElement>(".cmp-send").disabled).toBe(false);
    $(".composer").dispatchEvent(new Event("submit", { cancelable: true })); await flush();
  }
  expect(api.agentAskText).toHaveBeenCalledWith("問題 8", [{ name: "report.csv", mime: "text/csv", data: btoa("report") }], 3,
    expect.objectContaining({ quote, ...(action === "edit" ? { replaceTurnId: 8 } : {}) }));
  expect(original.attachments).toEqual([{ id, name: "report.csv", mime: "text/csv", size: 6 }]);
  agent.hide();
});

test("an unavailable stored copy falls back to reattachment", async () => {
  const id = `${"b".repeat(32)}.pdf`;
  api.agentHistoryList.mockResolvedValue({ turns: [turn(8, { attachments: [{ id, name: "lost.pdf", mime: "application/pdf" }] })] });
  api.core.mockImplementation(async (method: string) => { if (method === "attachments.get") throw new Error("unavailable"); return { questions: [] }; });
  const agent = mount(); await flush();
  pickMessage('[data-id="8"]', 'edit'); await flush();
  expect(api.core).toHaveBeenCalledWith("attachments.get", { id });
  expect($("[data-missing]").textContent).toContain("lost.pdf");
  expect($<HTMLButtonElement>(".cmp-send").disabled).toBe(true);
  agent.hide();
});

test("a stored-file read finishing after a thread switch cannot fill the new composer", async () => {
  let finish!: (file: { mime: string; data: string }) => void;
  api.agentHistoryList.mockResolvedValue({ turns: [turn(8, { attachments: [{ id: `${"c".repeat(32)}.csv`, name: "old.csv", mime: "text/csv" }] })] });
  api.core.mockImplementation((method: string) => method === "attachments.get" ? new Promise(resolve => { finish = resolve; }) : Promise.resolve({ questions: [] }));
  const agent = mount(); await flush();
  pickMessage('[data-id="8"]', 'edit'); await flush();
  await pick(3);
  finish({ mime: "text/csv", data: btoa("old") }); await flush();
  expect($<HTMLTextAreaElement>(".cmp-input").value).toBe("");
  expect(document.querySelector(".cmp-chip")).toBeNull();
  agent.hide();
});

test("a selected member reply travels separately, renders on the pending bubble, and returns on cancel", async () => {
  api.agentAskText.mockImplementation(() => new Promise<void>(() => {}));
  const agent = mount(); await flush(); await pick(3);
  const message = $('[data-id="31"] .ra .message-text');
  const range = document.createRange(); range.selectNodeContents(message);
  range.getClientRects = () => [{ left: 100, right: 200, top: 100, bottom: 120, width: 100, height: 20 }] as unknown as DOMRectList;
  (document.activeElement as HTMLElement | null)?.blur();
  const selection = document.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
  $('[data-quote-action="quote"]').click();
  expect($(".cmp-quote").textContent).toBe("「今天的單字」");
  const input = $<HTMLTextAreaElement>(".cmp-input");
  expect(document.activeElement).toBe(input);
  input.value = "Explain"; $(".composer").dispatchEvent(new Event("submit", { cancelable: true })); await flush();
  expect(api.agentAskText).toHaveBeenCalledWith("Explain", [], 3, expect.objectContaining({ quote: { text: "今天的單字", author: "日文老師" } }));
  expect($(".is-pending .quote-text").textContent).toBe("今天的單字");
  expect($(".cmp-quote").hidden).toBe(true);
  pickMessage('.is-pending', 'cancel'); await flush();
  expect($(".cmp-quote .quote-text").textContent).toBe("今天的單字");
  $('[data-act="remove-quote"]').click();
  expect($(".cmp-quote").hidden).toBe(true);
  agent.hide();
});

test("all newly delivered messages appear together on the next paint", async () => {
  vi.useFakeTimers();
  let running = true;
  api.agentHistoryList.mockImplementation(async (query: { member_id?: number }) => ({ turns: query.member_id === 3 ? [turn(50, {
    member_id: 3, session_id: "burst", status: running ? "running" : "done", text: running ? "" : "All replies",
    messages: running ? [] : ["First", "Second", "Third"].map((text, index) => ({ seq: index + 1, kind: "reply", text, at_ms: Date.now() })),
  })] : [] }));
  const agent = mount(); await flush(); await pick(3);
  running = false; send({ type: "AgentTurn", turn_id: 50, member_id: 3 });
  await vi.advanceTimersByTimeAsync(150); await flush();
  const replies = () => [...document.querySelectorAll('[data-id="50"] .ra .message-text')].map(element => element.textContent);
  expect(replies()).toEqual(["First", "Second", "Third"]);
  expect(document.querySelector('[data-id="50"] .thinking')).toBeNull();
  agent.hide();
});

test("rerunning an older failed reply asks its original question in the same member thread", async () => {
  api.agentHistoryList.mockResolvedValue({turns:[turn(33,{member_id:3}),turn(32,{member_id:3,status:"error",text:"CLI stopped"})]});
  const agent = mount(); await flush(); await pick(3);
  $('[data-id="32"] .message-actions .rerun').click(); await flush();
  expect(api.agentAskText).toHaveBeenCalledExactlyOnceWith("問題 32", [], 3, expect.objectContaining({requestId:expect.any(String)}));
  agent.hide();
});

test("a member whose conversation is empty is asked once to greet; Raphael and a member with words are not", async () => {
  api.agentHistoryList.mockResolvedValue({ turns: [] });
  const agent = mount(); await flush();
  expect(api.membersGreet).not.toHaveBeenCalled();
  await pick(3);
  expect(api.membersGreet).toHaveBeenCalledExactlyOnceWith(3);
  await pick(0); await pick(3);
  expect(api.membersGreet).toHaveBeenCalledTimes(1);
  api.agentHistoryList.mockResolvedValue({ turns: [turn(35, { member_id: 4 })] });
  await pick(4);
  expect(api.membersGreet).toHaveBeenCalledTimes(1);
  agent.hide();
});

test("a member whose messages are all deleted is the ordinary layout, and is greeted again instead of leaving a blank page", async () => {
  vi.useFakeTimers();
  let rows = [turn(35, { member_id: 3 })];
  api.agentHistoryList.mockImplementation(async (q: { member_id?: number; after_id?: number; turn_ids?: number[] }) => q.member_id !== 3 ? { turns: THREADS[q.member_id ?? 0] }
    : q.after_id === undefined ? { turns: rows } : { turns: rows.filter(row => row.id > q.after_id!), delta: true, removed_ids: (q.turn_ids ?? []).filter(id => !rows.some(row => row.id === id)), next_after_id: q.after_id });
  const agent = mount(); await flush(); await pick(3);
  expect(document.querySelector('.tn[data-id="35"]')).not.toBeNull();
  expect(api.membersGreet).not.toHaveBeenCalled();
  rows = [];
  send({ type: "AgentTurn", turn_id: 35, member_id: 3 });
  await vi.advanceTimersByTimeAsync(600); await flush();
  expect(document.querySelector('.tn[data-id="35"]')).toBeNull();
  expect(document.querySelector(".ra-empty")).toBeNull();
  expect($(".ra-scroll").hidden).toBe(false);
  expect($(".ra-dock").contains($(".composer"))).toBe(true);
  expect(api.membersGreet).toHaveBeenCalledExactlyOnceWith(3);
  send({ type: "AgentTurn", turn_id: 0, member_id: 3 });
  await vi.advanceTimersByTimeAsync(600); await flush();
  expect(api.membersGreet).toHaveBeenCalledTimes(1);
  agent.hide();
});

test("a failed greeting is written again by the member's own model, and a greeting that came through is never written twice", async () => {
  const greeting = (status: string, text: string) => turn(34, { member_id: 3, question: "", route: "greeting", source: "greeting", prefix: "", status, text });
  api.agentHistoryList.mockResolvedValue({ turns: [greeting("error", "CLI stopped")] });
  const agent = mount(); await flush(); await pick(3);
  $('[data-id="34"] .rerun').click(); await flush();
  expect(api.membersGreet).toHaveBeenCalledExactlyOnceWith(3);
  expect(api.agentAskText).not.toHaveBeenCalled();
  api.agentHistoryList.mockResolvedValue({ turns: [greeting("done", "嗨，我是日文老師。想讓我幫你分擔什麼？")] });
  await pick(0); await pick(3);
  document.querySelector<HTMLButtonElement>('.tn[data-id="34"] .ra [data-act="more-message"]')!.click(); await flush();
  expect([...document.querySelectorAll<HTMLElement>("#app-popover [data-pick]")].map(item => item.dataset.pick)).toEqual(["reply", "copy"]);
  agent.hide();
});

test("a step of a task in its member's conversation is named as the task's and opens the task", async () => {
  for (const [status, text] of [["running", ""], ["done", "Drafted."]] as const) {
    api.agentHistoryList.mockResolvedValue({ turns: [
      turn(32, { member_id: 3, source: "routine", route: "routine", question: "Draft the sample text", status, text, task_step: { task_id: 5, conversation_id: 40 } }),
    ] });
    const agent = mount(); await flush(); await pick(3);
    expect([...document.querySelectorAll(".routine-origin")].map(line => line.textContent)).toEqual(["來自拉斐爾的任務 · Draft the sample text"]);
    $(".routine-origin button").click(); await flush();
    expect(api.agentHistoryList).toHaveBeenLastCalledWith({ limit: 50, conversation_id: 40 });
    agent.hide(); agent.el.remove();
  }
});

const sentOut = (more: object = {}) => {
  const task = { id: 5, title: "Sample plan", goal: "", state: "running", conversation_id: 40, proposal_id: null, plan_turn_id: null, run_turn_id: null,
    created_at_ms: 1, started_at_ms: 1, finished_at_ms: null, done: 0, total: 1, members: [], out: 3 as number | null, ...more };
  const read = api.core.getMockImplementation();
  api.core.mockImplementation(async (method: string, ...rest: unknown[]) => method === "proactive.overview"
    ? { proposals: [], active: [structuredClone(task)], ended: [], counts: { proposals: 0, active: 1, waiting: 0 }, builtin: [] } : read?.(method, ...rest));
  return task;
};
const outLine = () => document.querySelector<HTMLElement>(".rz-out");

test("a member at work in a task says so over its closed composer and opens the task, where its computer is the one shown, and is free again with its draft once the step ends", async () => {
  const task = sentOut();
  api.desktopStatus.mockResolvedValue({ state: "running", ready: true, control: "member", works: [] });
  const agent = mount(); await flush(); await pick(3);
  const composer = $(".composer"), input = $<HTMLTextAreaElement>(".cmp-input");
  input.value = "Later";
  expect(outLine()!.querySelector("span")!.textContent).toBe("正在做任務：Sample plan");
  expect(outLine()!.parentElement!.nextElementSibling).toBe(composer);
  expect(composer.inert).toBe(true);
  task.state = "needs";
  send({ type: "ProactiveChanged", task_id: 5, conversation_id: 40 }); await flush();
  expect(outLine()!.querySelector("span")!.textContent).toBe("在任務裡等你：Sample plan");
  await openDetails();
  $('[data-det="tab"][data-tab="computer"]').click(); await flush();
  api.desktopStatus.mockClear();
  outLine()!.querySelector("button")!.click(); await flush();
  expect(api.agentHistoryList).toHaveBeenLastCalledWith({ limit: 50, conversation_id: 40 });
  expect([outLine(), composer.inert]).toEqual([null, false]);
  send({ type: "AgentTurn", turn_id: 50, member_id: 0 }); await flush();
  expect(api.desktopStatus.mock.calls.length).toBeGreaterThan(0);
  expect(api.desktopStatus.mock.calls.every(([member, conversation]) => member === 3 && conversation === 40)).toBe(true);
  await pick(3);
  expect(composer.inert).toBe(true);
  task.out = null;
  send({ type: "ProactiveChanged", task_id: 5, conversation_id: 40 }); await flush();
  expect([outLine(), composer.inert, input.value]).toEqual([null, false, "Later"]);
  agent.hide();
});

test("a member whose own reply still runs keeps its composer, with its Stop, until that reply ends", async () => {
  sentOut();
  api.agentHistoryList.mockResolvedValue({ turns: [turn(33, { member_id: 3, session_id: "own", status: "running", text: "" })] });
  const agent = mount(); await flush(); await pick(3);
  expect([outLine(), $(".composer").inert]).toEqual([null, false]);
  api.agentHistoryList.mockResolvedValue({ turns: [turn(33, { member_id: 3, session_id: "own", text: "Done." })] });
  send({ type: "AgentTurn", turn_id: 33, member_id: 3 });
  await vi.waitFor(() => expect($(".composer").inert).toBe(true));
  expect(outLine()).not.toBeNull();
  agent.hide();
});

test("a question of its own that still waits does not keep the composer of a member that is out open", async () => {
  sentOut();
  api.agentHistoryList.mockResolvedValue({ turns: [turn(33, { member_id: 3, session_id: "own", text: "Which one first?", task: { id: 9, state: "waiting", started_at_ms: 1, finished_at_ms: null } })] });
  const agent = mount(); await flush(); await pick(3);
  expect(outLine()).not.toBeNull();
  expect($(".composer").inert).toBe(true);
  agent.hide();
});

test("own work that waits for a member that is out leaves its composer at rest", async () => {
  sentOut();
  api.agentHistoryList.mockResolvedValue({ turns: [turn(33, { member_id: 3, session_id: "own", text: "Which one first?", task: { id: 9, state: "queued", started_at_ms: 1, finished_at_ms: null } })] });
  const agent = mount(); await flush(); await pick(3);
  expect(outLine()).not.toBeNull();
  expect($(".composer").inert).toBe(true);
  agent.hide();
});

test("a reply under way is never said to wait for an answer because its member waits for one elsewhere", async () => {
  api.membersList.mockResolvedValue({ ...LIST, members: LIST.members.map(m => m.id === 3 ? { ...m, waiting: true, activity: "blocked", activity_label: "等你回答" } : m) });
  api.agentHistoryList.mockResolvedValue({ turns: [turn(33, { member_id: 3, session_id: "own", status: "running", text: "" })] });
  const agent = mount(); await flush(); await pick(3);
  expect($(".live-action").textContent).toBe("正在思考");
  agent.hide();
});

test("a new member that is out greets once it is back", async () => {
  const task = sentOut();
  api.agentHistoryList.mockResolvedValue({ turns: [] });
  const agent = mount(); await flush(); await pick(3);
  expect(outLine()).not.toBeNull();
  expect(api.membersGreet).not.toHaveBeenCalled();
  task.out = null;
  send({ type: "ProactiveChanged", task_id: 5, conversation_id: 40 }); await flush();
  expect(api.membersGreet).toHaveBeenCalledExactlyOnceWith(3);
  agent.hide();
});

test("regenerating the latest member reply asks the same question in that member's thread", async () => {
  const agent = mount(); await flush(); await pick(3);
  document.querySelector<HTMLButtonElement>('.tn[data-id="30"] .ra [data-act="more-message"]')!.click();
  await flush(); expect(document.querySelector('[data-pick="regenerate"]')).toBeNull();
  document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}));
  document.querySelector<HTMLButtonElement>('.tn[data-id="31"] .ra [data-act="more-message"]')!.click();
  await flush(); document.querySelector<HTMLButtonElement>('[data-pick="regenerate"]')!.click();
  await flush();
  expect(api.agentAskText).toHaveBeenCalledExactlyOnceWith("問題 31", [], 3, expect.objectContaining({ requestId: expect.any(String), replaceTurnId: 31 }));
  agent.hide();
});

test("routine notifications refresh the open panel immediately and keep the routine being read", async () => {
  mount();
  await flush();
  await pick(3);
  $(".conversation-trigger").click();
  const routine: Routine = { id: 9, member_id: 3, title: "Daily review", prompt: "Review", schedule: { kind: "daily", time: "09:00" }, enabled: true, next_run: null, last_run: null };
  api.routinesList.mockResolvedValue({ routines: [routine] });
  send({ type: "RoutinesChanged", member_id: 3 });
  await flush();
  expect($(".mb-rts").textContent).toContain("Daily review");
  $('[data-det="routine-open"]').click();
  const scroll = $(".mb-det-scroll");
  scroll.scrollTop = 84;
  api.routinesList.mockResolvedValue({ routines: [routine, { ...routine, id: 10, title: "New routine" }] });
  send({ type: "RoutinesChanged", member_id: 3 });
  await flush();
  expect($(".mb-rts").textContent).toContain("New routine");
  expect(document.querySelector(".mb-dialog.rv-dialog .rv-prompt")!.textContent).toBe("Review");
  expect(scroll.scrollTop).toBe(84);
});

test("a removed routine leaves its report and receipts as plain words and disappears from the open panel", async () => {
  const routine: Routine = { id: 9, member_id: 3, title: "Check reminder", prompt: "Review", schedule: { kind: "once", start_date: "2026-12-20", time: "09:00" }, enabled: true, next_run: null, last_run: null };
  const receipt = (action: string) => JSON.stringify({ type: "routine", action, id: routine.id, name: routine.title, member_id: routine.member_id });
  const messages = ["created", "updated"].map((action, seq) => ({ seq, kind: "event" as const, at_ms: 1, text: receipt(action) }));
  api.routinesList.mockResolvedValue({ routines: [routine] });
  api.agentHistoryList.mockResolvedValue({ turns: [
    turn(32, { member_id: 3, source: "routine", route: "routine", question: routine.title, text: "Checked.", routine }),
    turn(31, { member_id: 3, messages }),
  ] });
  const agent = mount(); await flush(); await pick(3);
  $(".conversation-trigger").click(); await flush();
  expect($(".mb-rts").textContent).toContain(routine.title);
  expect(document.querySelectorAll('[data-act="open-routine"][data-routine="9"]')).toHaveLength(3);
  $(".routine-origin button").click(); await flush();
  expect($(".rv-prompt").textContent).toBe("Review");
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  api.routinesList.mockResolvedValue({ routines: [] });
  send({ type: "RoutinesChanged", member_id: 3 }); await flush();
  expect(document.querySelector('[data-det="routine-open"][data-id="9"]')).toBeNull();
  expect($(".routine-origin").textContent).toContain(routine.title);
  expect($(".thread").textContent).toContain("Checked.");
  const events = [t("event.routine.created", { p0: routine.title }), t("event.routine.updated", { p0: routine.title })];
  expect([...document.querySelectorAll(".timeline-event")].map(line => line.textContent)).toEqual([events.join(" · ")]);
  expect(document.querySelector('.routine-origin button, .timeline-event button, [data-act="open-routine"]')).toBeNull();
  agent.hide();
});

test("a chat event refreshes routines even when its explicit change notification was missed", async () => {
  vi.useFakeTimers();
  mount();
  await flush();
  await pick(3);
  $(".conversation-trigger").click();
  const routine = { id: 9, member_id: 3, title: "Created from chat", prompt: "Review", schedule: { kind: "daily", time: "09:00" }, enabled: true, next_run: null, last_run: null };
  api.routinesList.mockResolvedValue({ routines: [routine] });
  api.agentHistoryList.mockResolvedValue({ turns: [turn(99, { member_id: 3, messages: [{ seq: 1, kind: "event", text: "Routine created", at_ms: 1 }] })] });
  send({ type: "AgentTurn", turn_id: 99, member_id: 3 });
  await vi.advanceTimersByTimeAsync(350);
  await flush();
  expect($(".mb-rts").textContent).toContain("Created from chat");
});

test("member notifications refresh names, groups, unread dots and the open header", async () => {
  const agent = mount();
  await flush();
  await pick(3);
  await openDetails();
  agent.show("member-settings:3");
  const next = structuredClone(LIST);
  next.members[1] = { ...next.members[1], name: "Updated name", role: "Updated role", group_id: 5 };
  next.members[2] = { ...next.members[2], waiting: true, unread: true, preview: "New preview" };
  next.groups = [{ id: 5, name: "New group", position: 0, sources: [] }];
  api.membersList.mockResolvedValue(next);
  send({ type: "MembersChanged" });
  await flush();
  expect($(".mb-pill-t").textContent).toBe("Updated name");
  expect($<HTMLInputElement>("#ms-name").value).toBe("Updated name");
  expect($(".mb-col").textContent).toContain("New group");
  expect($('.mb-col [data-member="4"]').textContent).toContain("New preview");
  expect($('.mb-col [data-member="4"] .mb-dot')).not.toBeNull();
});

test("a memory change reads nothing and shows nothing on the member's page", async () => {
  api.core.mockImplementation(async () => ({ questions: [] }));
  const agent = mount();
  await flush();
  await pick(3);
  $(".conversation-trigger").click();
  agent.show("member-settings:3"); await flush();
  api.core.mockClear(); api.membersSkillsList.mockClear();
  for (const event of [{ member_id: 4, space: "own" }, { member_id: 3, space: "own" }, { member_id: 0, space: "shared" }] as const) {
    send({ type: "MemoryChanged", ...event });
    await flush();
  }
  expect(api.core).not.toHaveBeenCalled();
  expect(api.membersSkillsList).not.toHaveBeenCalled();
  expect(globalThis.document.querySelector('.ms-pane [data-mem-space], .ms-pane [data-mem-section], .ms-pane [data-cat="memory"]')).toBeNull();
});


test("a roster that moves only a last line, a step or an unread mark starts no Library read and leaves the panel alone, and a renamed member reads and shows", async () => {
  vi.useFakeTimers();
  const agent = mount(); await flush(); await pick(3); await openDetails();
  await vi.advanceTimersByTimeAsync(1000); await flush();
  const panel = $(".mb-det");
  const library = (): number => api.core.mock.calls.filter(([method]) => method === "members.library").length;
  const touched: MutationRecord[] = [];
  const watch = new MutationObserver(records => touched.push(...records));
  api.core.mockClear(); api.membersSkillsList.mockClear(); api.membersCommandsList.mockClear();
  watch.observe(panel, { subtree: true, childList: true, attributes: true, characterData: true });
  for (let step = 1; step <= 5; step++) {
    api.membersList.mockResolvedValue({ ...LIST, members: LIST.members.map(m => m.id === 3 ? { ...m, preview: `Checking ${step}`, activity: "searching", activity_label: `Step ${step}`, last_at: Date.now() - 1000 + step, unread: step % 2 === 0 } : m) });
    send({ type: "MembersChanged" }); await vi.advanceTimersByTimeAsync(400); await flush();
  }
  expect(library()).toBe(0);
  expect(api.membersSkillsList).not.toHaveBeenCalled(); expect(api.membersCommandsList).not.toHaveBeenCalled();
  expect(touched.map(record => record.target.nodeName + ":" + record.attributeName)).toEqual(Array(5).fill("SPAN:data-tooltip"));
  expect($('.mb-col [data-member="3"]').textContent).toContain("Checking 5");
  api.membersList.mockResolvedValue({ ...LIST, members: LIST.members.map(m => m.id === 3 ? { ...m, name: "Renamed" } : m) });
  send({ type: "MembersChanged" }); await vi.advanceTimersByTimeAsync(400); await flush();
  expect($(".mb-who b").textContent).toBe("Renamed");
  expect(library()).toBe(1);
  watch.disconnect(); agent.hide();
});
describe("Raphael's thread", () => {
  test("reads plainly: its answers without 《》, 傳訊息給 and its name as every member's, its voice button, asked with no member", async () => {
    mount();
    await flush();
    expect(api.agentHistoryList).toHaveBeenCalledWith({ limit: 50 });
    expect($(".thread").textContent).toContain("回答 2");
    expect($(".thread").textContent).not.toContain("《");
    expect($<HTMLTextAreaElement>(".cmp-input").placeholder).toBe("傳訊息給拉斐爾");
    expect($(".cmp-voice").hidden).toBe(false);
    expect($(".mb-pill-t").textContent).toBe("拉斐爾");
    $<HTMLTextAreaElement>(".cmp-input").value = "你好";
    $<HTMLFormElement>(".composer").requestSubmit();
    await flush();
    expect(api.agentAskText).toHaveBeenCalledWith("你好", [], 0, expect.objectContaining({ requestId: expect.any(String) }));
  });

  test("the member column lists the members, each with the last line of its thread from the list", async () => {
    mount();
    await flush();
    expect([...document.querySelectorAll(".mb-col .mb-list .mb-row b")].map((b) => b.textContent)).toEqual(["日文老師", "行程管家"]);
    expect($('.mb-col [data-member="3"] .mb-row-p').textContent).toBe("今天的單字");
    expect(api.agentHistoryList.mock.calls.every(([q]) => q.member_id === undefined)).toBe(true);
  });
});

describe("a member's thread", () => {
  test("every private composer shows Send beside the microphone for a draft", async () => {
    const agent = mount(); await flush();
    for (const id of [0, 3, 4]) {
      await pick(id);
      const sendButton = $<HTMLButtonElement>(".cmp-send"), input = $<HTMLTextAreaElement>(".cmp-input");
      expect(sendButton.previousElementSibling).toBe($(".cmp-voice"));
      expect(sendButton.disabled).toBe(true);
      input.value = "Send this"; input.dispatchEvent(new Event("input"));
      expect(sendButton.disabled).toBe(false);
      sendButton.click(); await flush();
      expect(api.agentAskText.mock.calls[api.agentAskText.mock.calls.length - 1]?.[0]).toBe("Send this");
      expect(sendButton.disabled).toBe(true);
    }
    agent.hide();
  });
  test("loads that member's turns alone, plain, with the routine's line", async () => {
    mount();
    await flush();
    await pick(3);
    expect(api.agentHistoryList).toHaveBeenLastCalledWith({ limit: 50, member_id: 3 });
    const thread = $(".thread");
    expect(thread.textContent).not.toContain("回答 2");
    expect(thread.textContent).toContain("今天的單字");
    expect(thread.textContent).not.toContain("《");
    expect(thread.querySelector(".tn .ans")!.textContent).toBe("10 題已送出");
    expect(thread.querySelector(".chat-message .routine-origin")!.textContent).toBe("例行任務 · 每天的單字");
    expect(thread.querySelector('[data-id="30"] .bubble')).toBeNull();
    expect($('.mb-col [data-member="3"]').getAttribute("aria-current")).toBe("true");
  });

  test("its composer says 傳訊息給 and the name, has the voice button, and asks that member", async () => {
    mount();
    await flush();
    await pick(3);
    expect($<HTMLTextAreaElement>(".cmp-input").placeholder).toBe("傳訊息給日文老師");
    expect($(".cmp-voice").hidden).toBe(false);
    expect($(".mb-pill-t").textContent).toContain("日文老師");
    expect(document.querySelector('[data-act="clear"]')).toBeNull();
    expect(document.querySelector('[data-act="settings"]')).toBeNull();
    $<HTMLTextAreaElement>(".cmp-input").value = "考我";
    $<HTMLFormElement>(".composer").requestSubmit();
    await flush();
    expect(api.agentAskText).toHaveBeenCalledWith("考我", [], 3, expect.objectContaining({ requestId: expect.any(String) }));
  });

  const privateVoiceThread = async (method: string, q: { member_id?: number }) => method === "conversations.list" ? { conversations: [{ id: q.member_id ? 31 : 1, member_id: q.member_id ?? 0, is_default: 1, kind: "main" }] } : null;
  test("a member's voice button sends its thread and keeps the pending voice bubble there", async () => {
    vi.useFakeTimers();
    api.core.mockImplementation(privateVoiceThread);
    const agent = mount(); await flush(); await pick(3);
    const button = $(".cmp-voice"), mic = button.innerHTML;
    button.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(api.composerVoice).toHaveBeenCalledExactlyOnceWith(expect.any(Function), {memberId:3, conversationId:31});
    voice.send({ phase: "listening" });
    await pick(4);
    document.body.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    expect(voice.edge).toHaveBeenLastCalledWith("up");
    voice.send({ phase: "pasted" });
    expect(document.querySelector('[data-key="hearing"]')).toBeNull();
    await pick(0);
    expect($(".cmp-voice").innerHTML).toBe(mic);
    expect(document.querySelector('[data-key="hearing"]')).toBeNull();
    await pick(3);
    expect(document.querySelector('[data-key="hearing"]')).not.toBeNull();
    api.agentHistoryList.mockImplementation(async (q: { member_id?: number }) => ({ turns: q.member_id === 3
      ? [turn(50, { member_id: 3, conversation_id: 31, source: "voice", question: "My spoken question", text: "My member reply" }), ...THREADS[3]]
      : THREADS[q.member_id ?? 0] }));
    send({ type: "AgentTurn", turn_id: 50, member_id: 3 });
    await vi.advanceTimersByTimeAsync(200); await flush();
    expect(document.querySelector('[data-key="hearing"]')).toBeNull();
    expect($('[data-id="50"] .bubble').textContent).toContain("My spoken question");
    expect(document.querySelector('[data-id="50"] .me-src')).toBeNull();
    expect($('.thread').textContent).toContain("My member reply");
    await pick(0);
    expect($('.thread').textContent).not.toContain("My spoken question");
    agent.hide();
  });

  test.each([0,3])("clicking the recording's send button for member %s ends capture and sends it instead of cancelling it", async id => {
    api.core.mockImplementation(privateVoiceThread);
    api.agentHistoryList.mockResolvedValue({turns:[]});
    const agent=mount("toggle");await flush();if(id)await pick(id);
    const button=$(".cmp-voice");
    button.click();
    voice.send({phase:"listening"});
    expect($(".composer").dataset.taskState).toBe("recording");
    voice.edge.mockClear();
    button.dispatchEvent(new MouseEvent("pointerdown",{button:0,bubbles:true}));
    button.dispatchEvent(new MouseEvent("pointerup",{button:0,bubbles:true}));
    await flush();
    expect(voice.edge).not.toHaveBeenCalled();
    button.click();
    await flush();
    expect(voice.edge.mock.calls.map(call=>call[0])).toEqual(["down","up"]);
    expect(api.cancelSession).not.toHaveBeenCalled();
    agent.hide();
  });

  test("a restored member voice confirmation stays in its own thread", async () => {
    api.agentQuestionOpen.mockResolvedValue({ id: "voice-confirm", member_id: 3, prefix: "問", text: "Send it?", tier: "T2", timeout_ms: 60_000 });
    const agent = mount(); await flush();
    expect($(".ask-card-host").hidden).toBe(true);
    await pick(3);
    expect($(".ask-card-host").hidden).toBe(false);
    expect($(".ask-card .approval-value").textContent).toBe("Send it?");
    await pick(4);
    expect($(".ask-card-host").hidden).toBe(true);
    agent.hide();
  });

  test.each(["hold", "toggle"] as const)("a member has an accessible send button and a single Escape cancels %s recording", async mode => {
    api.core.mockImplementation(privateVoiceThread);
    const agent=mount(mode);await flush();await pick(3);
    const button=$(".cmp-voice");
    button.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true })); voice.send({ phase: "listening" });
    expect(button.getAttribute("aria-label")).toBe("送出");expect(button.querySelector(".cmp-plane")).not.toBeNull();expect(button.querySelector("svg.i")).toBeNull();expect($(".composer").dataset.taskState).toBe("recording");
    expect(button.tagName).toBe("BUTTON");expect((button as HTMLButtonElement).disabled).toBe(false);
    send({type:"Hotkey",kind:"cancel_key"});
    expect(button.dataset.cancelArmed).toBeUndefined();
    await flush();
    expect(voice.edge).toHaveBeenLastCalledWith("cancel");
    expect(button.dataset.cancelArmed).toBeUndefined();agent.hide();
  });

  test("processing first seen after reopening does not settle against an older voice turn", async () => {
    api.agentHistoryList.mockImplementation(async (q: { member_id?: number }) => ({ turns: q.member_id === 3
      ? [turn(31, { member_id: 3, source: "voice" })] : THREADS[q.member_id ?? 0] }));
    const agent = mount(); await flush(); await pick(3);
    send({ type: "Dictation", phase: "processing", agent: true, member_id: 3 });
    await pick(4); await pick(3);
    expect(document.querySelector('[data-key="hearing"]')).not.toBeNull();
    agent.hide();
  });

  test("one Escape cancels voice transcription before an agent turn exists", async () => {
    api.agentHistoryList.mockResolvedValue({turns:[]});
    const agent=mount();await flush();await pick(3);
    send({type:"Dictation",phase:"processing",agent:true,member_id:3});
    expect(document.querySelector('[data-key="hearing"]')).not.toBeNull();
    $(".cmp-input").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));
    await flush();
    expect(api.cancelSession).toHaveBeenCalledOnce();
    expect($(".cmp-stop").dataset.cancelArmed).toBeUndefined();
    expect(api.workerCancel).not.toHaveBeenCalled();agent.hide();
  });

  test("the search looks through the open thread alone", async () => {
    vi.useFakeTimers();
    mount();
    await vi.runOnlyPendingTimersAsync();
    $(".mb-col [data-member=\"3\"]").click();
    await vi.runOnlyPendingTimersAsync();
    window.dispatchEvent(new CustomEvent("raphael:conversation-shortcut", { detail: "find" }));
    const input = $<HTMLInputElement>(".ra-find-input");
    input.value = "單字";
    input.dispatchEvent(new Event("input"));
    await vi.advanceTimersByTimeAsync(250);
    expect(api.agentHistoryList).toHaveBeenCalledWith(expect.objectContaining({limit:200,member_id:3}));
    const count = document.querySelector('.ra-find-count')!.textContent;
    expect(count).toMatch(/^\d+\/\d+$/);
    expect(document.querySelectorAll('mark.is-current')).toHaveLength(1);
    expect(document.querySelector('.thread')!.textContent).not.toContain('回答 2');
    await pick(4);
    expect(document.querySelector('mark')).toBeNull();
    expect(document.querySelector<HTMLElement>('.ra-find')!.hidden).toBe(true);
  });

  test("back to Raphael: its own thread again, and its composer", async () => {
    mount();
    await flush();
    await pick(3);
    await pick(0);
    expect(api.agentHistoryList).toHaveBeenLastCalledWith({ limit: 50 });
    expect($(".thread").textContent).toContain("回答 2");
    expect($(".thread").textContent).not.toContain("今天的單字");
    expect($<HTMLTextAreaElement>(".cmp-input").placeholder).toBe("傳訊息給拉斐爾");
  });

  test("an unread thread opened is told to the core, and its dot goes", async () => {
    mount();
    await flush();
    expect($('.mb-col [data-member="4"] .mb-dot.is-unread')).not.toBeNull();
    await pick(4);
    expect(api.membersRead).toHaveBeenCalledWith(4);
    expect(document.querySelector('.mb-col [data-member="4"] .mb-dot')).toBeNull();
  });

  test("the gold card shows in the thread whose member asked, and only there", async () => {
    vi.useFakeTimers();
    let answered: () => void = () => {};
    api.agentAskText.mockImplementation(() => new Promise<void>((resolve) => (answered = resolve)));
    mount(); await flush(); await pick(3);
    $<HTMLTextAreaElement>(".cmp-input").value = "幫我寄信";
    $<HTMLFormElement>(".composer").requestSubmit();
    await flush();
    send({ type: "AgentQuestion", id: "c-1", prefix: "問", text: "寄出這封信？", tier: "T2", timeout_ms: 60_000 });
    await flush();
    expect($(".ask-card-host").hidden).toBe(false);
    expect($(".ask-card .approval-value").textContent).toBe("寄出這封信？");
    await pick(4);
    expect($(".ask-card-host").hidden).toBe(true);
    await pick(0);
    expect($(".ask-card-host").hidden).toBe(true);
    await pick(3);
    expect($(".ask-card-host").hidden).toBe(false);
    answered();
    await flush();
    await vi.runOnlyPendingTimersAsync();
  });

  test("a question without a composer request belongs to Raphael's global hotkey", async () => {
    mount();
    await flush();
    await pick(3);
    send({ type: "AgentQuestion", id: "c-2", prefix: "問", text: "要關燈嗎", tier: "T2", timeout_ms: 60_000 });
    expect($(".ask-card-host").hidden).toBe(true);
    await pick(0);
    expect($(".ask-card-host").hidden).toBe(false);
    expect($(".ask-card .approval-value").textContent).toBe("要關燈嗎");
    api.agentAskText.mockImplementation(() => new Promise<void>(() => {}));
    await pick(3);
    $<HTMLTextAreaElement>(".cmp-input").value = "考我";
    $<HTMLFormElement>(".composer").requestSubmit();
    await flush();
    expect($(".ask-card-host").hidden).toBe(true);
    await pick(0);
    expect($(".ask-card-host").hidden).toBe(false);
  });

  test("concurrent members keep their own approval cards and closed questions stay closed", async () => {
    const agent = mount(); await flush();
    send({ type: "AgentQuestion", id: "raphael", member_id: 0, prefix: "問", text: "儲存摘要？", tier: "T2", timeout_ms: 60_000 });
    send({ type: "AgentQuestion", id: "teacher", member_id: 3, prefix: "問", text: "開始練習？", tier: "T2", timeout_ms: 60_000 });
    await flush();
    expect($(".ask-card .approval-value").textContent).toContain("儲存摘要？");
    await pick(3);
    expect($(".ask-card .approval-value").textContent).toBe("開始練習？");
    await pick(4);
    expect($(".ask-card-host").hidden).toBe(true);
    send({ type: "AgentQuestionClosed", id: "teacher" });
    await pick(0);
    expect($(".ask-card-host").hidden).toBe(false);
    expect($(".ask-card .approval-value").textContent).toContain("儲存摘要？");
    agent.hide(); agent.show(); await flush();
    expect($(".ask-card-host").hidden).toBe(false);
    await pick(3);
    expect($(".ask-card-host").hidden).toBe(true);
    agent.hide();
  });

  test("a turn of another thread reads the list again, not the open thread", async () => {
    vi.useFakeTimers();
    mount();
    await vi.runOnlyPendingTimersAsync();
    $('.mb-col [data-member="3"]').click();
    await vi.runOnlyPendingTimersAsync();
    api.agentHistoryList.mockClear();
    api.membersList.mockClear();
    send({ type: "AgentTurn", turn_id: 50, member_id: 4 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.agentHistoryList).not.toHaveBeenCalled();
    expect(api.membersList).toHaveBeenCalled();
    send({ type: "AgentTurn", turn_id: 51, member_id: 3 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.agentHistoryList).toHaveBeenCalledWith(expect.objectContaining({ member_id: 3 }));
  });

  test("a routine's unfinished run shows only live work until its reply arrives", async () => {
    THREADS[3] = [turn(32, { member_id: 3, source: "routine", route: "routine", prefix: "", question: "每天的單字", text: "", status: "running" })];
    mount();
    await flush();
    await pick(3);
    const run = $('.tn[data-id="32"]');
    expect(run.querySelector(".sys,.routine-origin")).toBeNull();
    expect(run.querySelector(".live-presence")).not.toBeNull();
    expect(run.querySelector(".me")).toBeNull();
    THREADS[3] = [turn(31, { member_id: 3, text: "今天的單字" })];
  });

  test("the slot of the questions from the background sits above the composer, in every thread", async () => {
    mount();
    await flush();
    const slot = $('[data-mount="background-questions"]');
    expect(slot.nextElementSibling).toBe($(".composer"));
    await pick(3);
    expect($('[data-mount="background-questions"]').nextElementSibling).toBe($(".composer"));
    expect(document.querySelectorAll('[data-mount="background-questions"]')).toHaveLength(1);
  });

  test("the gold card shows in the thread of its member only: their name there, Raphael's emblem in its own, plain words in both", async () => {
    const asked = (member_id: number, text: string) => ({ id: `q-${member_id}`, task_id: 10 + member_id, member_id, prefix: "問", text, tier: null, created_at_ms: 1, expires_at_ms: 2 });
    const waiting: Record<number, ReturnType<typeof asked>[]> = { 0: [asked(0, "要付款嗎？")], 3: [asked(3, "要寄出信件嗎？")] };
    api.core.mockImplementation(async (method: string, params?: { member_id?: number }) =>
      method === "background.questions.list" ? { questions: waiting[params?.member_id ?? 0] ?? [] } : {},
    );
    mount();
    await flush();
    const slot = (): HTMLElement => $('[data-mount="background-questions"]');
    expect(slot().querySelector(".bgq-card")!.textContent).toContain("要付款嗎？");
    expect(slot().querySelector(".bgq-card")!.textContent).not.toContain("《");
    expect(slot().querySelector(".bgq-name")).toBeNull();
    expect(slot().querySelector(".bgq-card img,.bgq-card .av")).toBeNull();
    await pick(3);
    await flush();
    expect(api.core).toHaveBeenCalledWith("background.questions.list", { member_id: 3 });
    const cards = slot().querySelectorAll(".bgq-card");
    expect(cards).toHaveLength(1);
    expect(cards[0].querySelector(".card-title")!.textContent).toContain("日文老師");
    expect(cards[0].textContent).toContain("要寄出信件嗎？");
    expect(cards[0].textContent).not.toContain("《");
    expect(cards[0].querySelector("img")).toBeNull();
    await pick(0);
    await flush();
    expect(slot().querySelector(".bgq-card")!.textContent).toContain("要付款嗎？");
    api.core.mockReset();
  });

  test("what a colleague asked a member is one line in its chat that opens the two members' conversation", async () => {
    THREADS[4] = [turn(42, { member_id: 4, peer_id: 0, route: "exchange", source: "member", scope: "exchange", question: "主人明天幾點有空？", text: "下午兩點以後" })];
    mount();
    await flush();
    await pick(4);
    const line = $<HTMLElement>('.exchange-event[data-exchange="42"]');
    expect(line.textContent!.replace(/\s+/g, " ").trim()).toBe("與 拉斐爾 的 2 則訊息");
    expect(document.querySelector('.tn[data-id="42"] .me')).toBeNull();
    expect(document.querySelector('.tn[data-id="42"]')!.textContent).not.toContain("下午兩點以後");
    line.querySelector<HTMLElement>(".event-count")!.click();
    await flush();
    const view = $<HTMLElement>(".peer-chat");
    expect(view.querySelector(".peer-pill")!.getAttribute("aria-label")).toContain("⇄");
    expect([...view.querySelectorAll(".peer-line .message-text")].map((text) => text.textContent)).toEqual(["主人明天幾點有空？", "下午兩點以後"]);
    view.querySelector<HTMLButtonElement>('[data-peer="close"]')!.click();
    expect(document.querySelector(".peer-chat")).toBeNull();
  });

  test("the core is told which thread is on screen, and none once the page goes", async () => {
    const agent = mount();
    await flush();
    expect(api.membersViewing).toHaveBeenLastCalledWith(0);
    await pick(3);
    expect(api.membersViewing).toHaveBeenLastCalledWith(3);
    agent.hide();
    await flush();
    expect(api.membersViewing).toHaveBeenLastCalledWith(null);
  });

  test("switching threads shows their own drafts, and a failed earlier ask does not overwrite the new thread's composer", async () => {
    let failAsk!: (err: Error) => void;
    api.agentAskText.mockImplementationOnce(() => new Promise<void>((_, rej) => (failAsk = rej)));
    mount();
    await flush();
    await pick(3);
    const input = $<HTMLTextAreaElement>(".cmp-input");
    input.value = "給日文老師的草稿";
    await pick(4);
    expect(input.value).toBe("");

    await pick(3);
    input.value = "考我單字";
    $<HTMLFormElement>(".composer").requestSubmit();
    await pick(4);
    input.value = "給管家的話";
    failAsk(new Error("network down"));
    await flush();
    expect(input.value).toBe("給管家的話");
  });

  test("refocusing the window while scrolled up in a thread does not jump scroll to the bottom", async () => {
    const agent = mount();
    await flush();
    const scroller = $<HTMLElement>(".ra-scroll");
    Object.defineProperty(scroller, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(scroller, "clientHeight", { value: 200, configurable: true });
    scroller.scrollTop = 100;
    agent.show();
    await flush();
    expect(scroller.scrollTop).toBe(100);
  });
});

describe("a new member", () => {
  const OFFER = { title: "每天早上的進度", prompt: "看進度", schedule: { kind: "daily" as const, time: "09:00" } };

  async function create(offer: typeof OFFER | null): Promise<void> {
    const made = member(7, { name: "進度官", group_id: null });
    api.membersCreate.mockResolvedValue({ member: made, routine_offer: offer });
    api.routinesCreate.mockResolvedValue({ routine: {} });
    api.membersList.mockResolvedValue(structuredClone(LIST));
    mount();
    await flush();
    api.membersList.mockResolvedValue({ ...structuredClone(LIST), members: [...structuredClone(LIST).members, made] });
    $('[data-col="add"]').click();
    $('#app-popover [data-pick="member"]').click();
    const name = $<HTMLInputElement>("#mb-new-name");
    name.value = "進度官";
    name.dispatchEvent(new Event("input"));
    $('[data-dlg="create"]').click();
    await flush();
  }

  test("is made in the language of the window and opened; the routine the core offers is asked, 加入 makes it", async () => {
    vi.useFakeTimers();
    await create(OFFER);
    expect(api.membersCreate).toHaveBeenCalledWith(expect.objectContaining({ name: "進度官", group_id: null, ui_language: "zh-TW", greet: true, avatar: expect.stringMatching(/^slime:/) }));
    expect($(".mb-pill-t").textContent).toBe("進度官");
    expect(api.routinesCreate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10);
    expect($(".mb-dialog h2").textContent).toBe("加入例行任務？");
    $('[data-dlg="yes"]').click();
    await vi.advanceTimersByTimeAsync(10);
    expect(api.routinesCreate).toHaveBeenCalledWith({ member_id: 7, ...OFFER });
  });

  test("不用 leaves the routine out, and no offer asks nothing", async () => {
    vi.useFakeTimers();
    await create(OFFER);
    await vi.advanceTimersByTimeAsync(10);
    $('[data-dlg="no"]').click();
    await vi.advanceTimersByTimeAsync(10);
    expect(api.routinesCreate).not.toHaveBeenCalled();
    document.body.innerHTML = "";
    await create(null);
    await vi.advanceTimersByTimeAsync(10);
    expect(document.querySelector(".mb-dialog")).toBeNull();
  });

  test("opened from the narrow-window picker closes the menu first and returns focus to the picker on Escape", async () => {
    mount();
    await flush();
    const picker = $<HTMLButtonElement>(".mb-pick");
    picker.click();
    expect(document.getElementById("app-popover")).not.toBeNull();
    $<HTMLElement>('#app-popover [data-action="2"]').click();
    expect(document.getElementById("app-popover")).toBeNull();
    expect(document.querySelector(".mb-dialog")).not.toBeNull();
    expect(document.activeElement?.id).toBe("mb-new-name");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.querySelector(".mb-scrim")).toBeNull();
    expect(document.activeElement).toBe(picker);
  });
});

describe("the details panel", () => {
  test("its × gives the conversation its room at once while the panel leaves, and the pill brings it back", async () => {
    vi.useFakeTimers();
    mount();
    await vi.runOnlyPendingTimersAsync();
    const panel = $(".mb-det");
    const open = panel.hidden === false;
    if (!open) $(".conversation-trigger").click();
    expect($(".mb-det").hidden).toBe(false);
    expect($(".page-agent").dataset.det).toBe("open");
    $('[data-det="close"]').click(); expect([$(".page-agent").dataset.det, $(".mb-det").hidden, $(".mb-det").classList.contains("leaving"), $(".mb-det").style.width !== ""]).toEqual([undefined, false, true, true]);
    await vi.advanceTimersByTimeAsync(320);
    expect([$(".mb-det").hidden, $(".mb-det").style.width]).toEqual([true, ""]);
    expect($(".page-agent").dataset.det).toBeUndefined();
    await pick(0);
    expect($(".mb-det").hidden).toBe(true);
    $(".conversation-trigger").click();
    expect($(".mb-det").hidden).toBe(false);
  });

  test("renaming the open member on its settings page updates the composer placeholder and thread faces", async () => {
    const agent = mount();
    await flush();
    await pick(3);
    if ($(".mb-det").hidden) $(".conversation-trigger").click();
    agent.show("member-settings:3");
    api.membersUpdate.mockResolvedValue({ member: { ...LIST.members[1], name: "嚴格老師" } });
    api.membersList.mockResolvedValue({
      ...structuredClone(LIST),
      members: LIST.members.map((m) => (m.id === 3 ? { ...m, name: "嚴格老師" } : m)),
    });
    const name = $<HTMLInputElement>("#ms-name");
    name.focus();
    name.value = "嚴格老師";
    name.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await flush();
    expect($<HTMLTextAreaElement>(".cmp-input").placeholder).toBe("傳訊息給嚴格老師");
    expect($(".mb-pill-face svg.slime")).not.toBeNull();
    expect($(".thread .ra-face")).toBeNull();
  });
});

test("a core without the members: Raphael's conversation alone, and the page works as before", async () => {
  api.membersList.mockRejectedValue("mock: members.list");
  mount();
  await flush();
  expect(document.querySelectorAll(".mb-col .mb-list .mb-row")).toHaveLength(0);
  expect(document.querySelector<HTMLElement>(".conversation-head")!.hidden).toBe(false);
  expect($(".mb-pill-t").textContent).toBe("拉斐爾");
  expect($(".thread").textContent).toContain("回答 2");
});

test("a changed roster preview retains the prompt face", async () => {
  mount(); await flush();
  const prompt = $(".ask-face .av");
  api.membersList.mockResolvedValue({ ...LIST, members: LIST.members.map(member => member.id === 3 ? { ...member, preview: "A new preview" } : member) });
  send({ type: "MembersChanged" }); await flush();
  expect($(".ask-face .av")).toBe(prompt);
  expect(document.querySelector('[data-member="3"] .mb-row-p')?.textContent).toContain("A new preview");
});


test("rooms replace the main conversation pane and member selection returns to its thread", async()=>{
 const agent=mount();await flush();const original=agent.el.querySelector<HTMLElement>(".mb-chat")!;
 window.dispatchEvent(new CustomEvent("raphael:open-room",{detail:{roomId:1}}));await flush();
 expect(original.hidden).toBe(true);expect(agent.el.querySelector<HTMLElement>(".au-room-pane")!.hidden).toBe(false);expect(agent.el.querySelector(".au-room-heading")!.textContent).toContain("Launch");expect(document.querySelector('[role="dialog"]')).toBeNull();
 await pick(3);expect(original.hidden).toBe(false);expect(agent.el.querySelector<HTMLElement>(".au-room-pane")!.hidden).toBe(true);expect(agent.el.querySelector(".thread")!.textContent).toContain("10");
});

test("switching between the member and room drops empty composer formatting in both", async () => {
  mount(); await flush(); await pick(3);
  const memberField = richFieldOf($(".mb-chat .cmp-input"))!;
  memberField.editor.commands.setHeading({ level: 2 });
  memberField.editor.commands.toggleBold();

  await openGroupChat(1); await flush();
  const roomField = richFieldOf($(".au-room-pane .cmp-input"))!;
  roomField.editor.commands.setHeading({ level: 2 });
  roomField.editor.commands.toggleBold();

  await pick(3);
  expect(memberField.view.state.doc.toJSON()).toEqual({ type: "doc", content: [{ type: "paragraph" }] });
  expect(memberField.view.state.storedMarks).toBeNull();
  await openGroupChat(1); await flush();
  expect(roomField.view.state.doc.toJSON()).toEqual({ type: "doc", content: [{ type: "paragraph" }] });
  expect(roomField.view.state.storedMarks).toBeNull();
});

test.each(['room','hidden'])("opening member details in a %s page never polls or opens a computer stream", async scope=>{
 api.desktopStatus.mockResolvedValue({state:'running',ready:true,control:'member'});
 api.desktopOpen.mockResolvedValue({session:'sample',url:'http://127.0.0.1:9/sample'});
 const agent=mount(); await flush();
 if(scope==='room') window.dispatchEvent(new CustomEvent('raphael:open-room',{detail:{roomId:1}}));
 else agent.hide();
 await flush();
 api.desktopOpen.mockClear(); api.desktopStatus.mockClear();
 agent.el.querySelector<HTMLButtonElement>('#member-tab-computer')?.click(); await flush();
 expect(api.desktopStatus).not.toHaveBeenCalled(); expect(api.desktopOpen).not.toHaveBeenCalled();
 agent.hide();
});


test("an approval retry never answers a replacement question", async () => {
 mount(); await flush();
 const ask=(id:string)=>({type:"AgentQuestion",id,prefix:"",text:"Review the sample note?",tier:"T2",timeout_ms:30000} as const);
 send(ask("old")); await flush(); api.agentQuestionAnswer.mockRejectedValueOnce(new Error("synthetic failure"));
 $(".ask-yes").click(); await flush();
 const retry=document.querySelector<HTMLButtonElement>('[data-card-retry]')!;expect(retry).not.toBeNull();
 send({type:"AgentQuestionClosed",id:"old"}); send(ask("replacement")); await flush();
 retry.click(); await flush();
 expect(api.agentQuestionAnswer).toHaveBeenCalledTimes(1);
 expect(document.querySelector('.ask-card-host [data-card-retry]')).toBeNull();
});


test("a burst of turn events while typing makes one history request and preserves the draft and nodes", async () => {
  vi.useFakeTimers();
  const agent = mount(); await flush(); await pick(3);
  const input = agent.el.querySelector<HTMLTextAreaElement>(".composer .cmp-input")!;
  input.value = "Keep typing this draft"; input.dispatchEvent(new Event("input"));
  const node = $('.tn[data-id="31"]');
  api.agentHistoryList.mockClear();
  for (let i = 0; i < 5; i++) {
    send({ type: "AgentTurn", turn_id: 31, member_id: 3 });
    await vi.advanceTimersByTimeAsync(20);
  }
  expect(api.agentHistoryList).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(500); await flush();
  expect(api.agentHistoryList).toHaveBeenCalledTimes(1);
  expect(api.agentHistoryList.mock.calls[0]![0]).toMatchObject({after_id:expect.any(Number),turn_ids:[31]});
  expect(input.value).toBe("Keep typing this draft");
  expect($('.tn[data-id="31"]')).toBe(node);
  agent.hide();
});

test("an empty conversation keeps its ordinary layout while an event refreshes it", async () => {
  vi.useFakeTimers();
  api.agentHistoryList.mockImplementation(async () => ({ turns: [] }));
  const agent = mount(); await flush(); await pick(3);
  const scroll = $(".ra-scroll"), dock = $(".ra-dock");
  const ordinary = (): void => {
    expect(document.querySelector(".ra-empty")).toBeNull();
    expect(scroll.hidden).toBe(false);
    expect(dock.hidden).toBe(false);
    expect(dock.contains($(".composer"))).toBe(true);
    expect(scroll.querySelector(".thread")!.children).toHaveLength(0);
  };
  ordinary();
  let answer!: (value: { turns: never[] }) => void;
  api.agentHistoryList.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
  send({ type: "AgentTurn", turn_id: 0, member_id: 3 });
  await vi.advanceTimersByTimeAsync(500); await flush();
  expect(api.agentHistoryList).toHaveBeenCalled();
  ordinary();
  answer({ turns: [] }); await flush();
  ordinary();
  agent.hide();
});

test("a cleared conversation reads its history whole, so its old turns leave the screen", async () => {
  vi.useFakeTimers();
  const agent = mount(); await flush(); await pick(3);
  expect(document.querySelector('.tn[data-id="31"]')).not.toBeNull();
  const fresh = { ...structuredClone(THREADS[3]![0]!), id: 40 };
  const last = () => api.agentHistoryList.mock.calls[api.agentHistoryList.mock.calls.length - 1]![0];
  api.agentHistoryList.mockClear();
  api.agentHistoryList.mockImplementation(async (q: { after_id?: number }) => q.after_id === undefined ? { turns: [structuredClone(fresh)] } : { turns: [], delta: true, removed_ids: [] });
  send({ type: "ConversationsChanged", member_id: 3 });
  send({ type: "AgentTurn", turn_id: 0, member_id: 3 });
  await vi.advanceTimersByTimeAsync(500); await flush();
  expect(api.agentHistoryList.mock.calls.some(([q]) => !("after_id" in q))).toBe(true);
  expect(document.querySelector('.tn[data-id="31"]')).toBeNull();
  expect(document.querySelector('.tn[data-id="40"]')).not.toBeNull();
  send({ type: "AgentTurn", turn_id: 40, member_id: 3 });
  await vi.advanceTimersByTimeAsync(500); await flush();
  expect(last()).toMatchObject({ after_id: 40 });
  agent.hide();
});

test("a finished turn reads its colleagues' receipts again while they work and when one ends", async () => {
  vi.useFakeTimers();
  const handoff = { task_id: 77, source_turn_id: 31, work_turn_id: 90, member_id: 4, member_name: "Sample colleague", from_member_id: 3, stage_id: "check",
    mode: "work" as const, state: "running", reason: null, created_at_ms: 1, ready_at_ms: 1, dispatch_policy: "immediate" as const, result: "", evidence: [] };
  const history = structuredClone(THREADS[3]!); history[0]!.handoffs = [handoff];
  api.agentHistoryList.mockImplementation(async (q: { member_id?: number }) => ({ turns: q.member_id === 3 ? structuredClone(history) : THREADS[0] }));
  const agent = mount(); await flush(); await pick(3);
  const lastAsked = () => { const reads = api.agentHistoryList.mock.calls.filter(([q]) => "after_id" in q); return reads[reads.length - 1]?.[0].turn_ids; };
  const read = async (q: { after_id?: number; turn_ids?: number[] }) => q.after_id === undefined ? { turns: structuredClone(history) }
    : { turns: structuredClone(history).filter(item => q.turn_ids?.includes(item.id)), delta: true, removed_ids: [] };
  api.agentHistoryList.mockClear();
  api.agentHistoryList.mockImplementation(read);
  send({ type: "WorkerChanged", task_id: 88, state: "running", running: true });
  await vi.advanceTimersByTimeAsync(3000); await flush();
  expect(lastAsked()).toContain(31);
  history[0]!.handoffs = [{ ...handoff, state: "done" }];
  send({ type: "AgentTurn", turn_id: 0, member_id: 3 });
  await vi.advanceTimersByTimeAsync(3000); await flush();
  expect(lastAsked()).toContain(31);
  send({ type: "AgentTurn", turn_id: 0, member_id: 3 });
  await vi.advanceTimersByTimeAsync(3000); await flush();
  expect(lastAsked()).not.toContain(31);
  send({ type: "WorkerChanged", task_id: 77, state: "failed", running: false });
  await vi.advanceTimersByTimeAsync(3000); await flush();
  expect(lastAsked()).toContain(31);
  agent.hide();
});

test("finding a folded work receipt preserves the reply and its match through a roster refresh", async () => {
  vi.useFakeTimers();
  const history = structuredClone(THREADS[3]!);
  history[0]!.messages = [{ seq: 1, kind: "event", text: "Sample briefing ready", at_ms: history[0]!.created_at_ms }, { seq: 2, kind: "reply", text: history[0]!.text, at_ms: history[0]!.created_at_ms }];
  api.agentHistoryList.mockImplementation(async (q: {member_id?: number}) => ({ turns: q.member_id === 3 ? structuredClone(history) : THREADS[0] }));
  const agent = mount(); await flush(); await pick(3);
  window.dispatchEvent(new CustomEvent("raphael:conversation-shortcut", { detail: "find" }));
  const input = $<HTMLInputElement>('.ra-find-input');
  input.value = "Sample briefing"; input.dispatchEvent(new Event("input"));
  await vi.advanceTimersByTimeAsync(250); await flush();
  const node = $('.tn[data-id="31"]'), mark = $('mark.is-current');
  expect(mark.textContent).toBe("Sample briefing");
  expect(node.querySelector<HTMLElement>('.work-body')!.hidden).toBe(false);
  send({ type: "MembersChanged" });
  await vi.advanceTimersByTimeAsync(500); await flush();
  expect($('.tn[data-id="31"]')).toBe(node);
  expect($('mark.is-current')).toBe(mark);
  agent.hide();
});

test("a same-length reply edit still refreshes without serializing the full history", async () => {
  vi.useFakeTimers();
  const agent = mount(); await flush(); await pick(3);
  const changed = structuredClone(THREADS[3]!);
  const edited = "X".repeat(changed[0]!.text.length);
  changed[0]!.text = edited;
  api.agentHistoryList.mockResolvedValueOnce({ turns: changed });
  send({ type: "AgentTurn", turn_id: 31, member_id: 3 });
  await vi.advanceTimersByTimeAsync(500); await flush();
  expect($('.tn[data-id="31"]').textContent).toContain(edited);
  agent.hide();
});


test("computer search navigation leaves a room and restores the computer landing panel", async () => {
  api.settingsGet.mockResolvedValue({settings:{computer_ssh_alias:""}});
  api.desktopStatus.mockResolvedValue({transport:"idle", state:"absent", ready:false, control:"member"});
  const agent = mount(); await flush();
  window.dispatchEvent(new CustomEvent("raphael:open-room", {detail:{roomId:1}})); await flush();
  agent.show("computer"); await flush();
  expect(agent.el.querySelector<HTMLElement>(".au-room-pane")!.hidden).toBe(true);
  expect(agent.el.querySelector<HTMLElement>(".mb-det")!.hidden).toBe(false);
  expect(agent.el.querySelector<HTMLElement>(".mb-det")!.dataset.detailsTab).toBe("computer");
  expect(agent.el.querySelector(".mb-det [data-computer-choice]")).toBeNull();
  agent.el.querySelector<HTMLButtonElement>('[data-det="gear"]')!.click();
  await flush();
  expect(agent.el.querySelector('.ms-content[data-cat="computer"] [data-computer-choice]')).not.toBeNull();
  agent.show("computer"); await flush();
  expect(agent.el.querySelector<HTMLElement>(".mb-det")!.dataset.detailsTab).toBe("computer");
  agent.hide();
});

test("a metadata-only reply update does not force latest again", async () => {
  vi.useFakeTimers();
  const agent = mount(); await flush(); await pick(3);
  await vi.advanceTimersByTimeAsync(100); await flush();
  const scroll = $('.mb-chat .ra-scroll'), write = vi.fn();
  Object.defineProperty(scroll, 'scrollTop', { get: () => 0, set: write });
  const node = $('.tn[data-id="31"]');
  const changed = structuredClone(THREADS[3]!);
  changed[0]!.session_id = 'updated-session';
  api.agentHistoryList.mockResolvedValueOnce({ turns: changed });
  send({ type: "AgentTurn", turn_id: 31, member_id: 3 });
  await vi.advanceTimersByTimeAsync(500); await flush();
  expect($('.tn[data-id="31"]')).toBe(node);
  expect(write).not.toHaveBeenCalled();
  agent.hide();
});

function editingCore(initial: AgentTurn[], where: "in place" | "at the end") {
  let rows = [...initial], newest = Math.max(...rows.map(item => item.id)), release!: () => void;
  api.agentHistoryList.mockImplementation(async (q: { member_id?: number; limit?: number; after_id?: number; turn_ids?: number[] }) => {
    if (q.member_id !== 3) return { turns: THREADS[q.member_id ?? 0] };
    const sorted = [...rows].sort((a, b) => b.id - a.id);
    if (q.after_id === undefined) return { turns: sorted.slice(0, q.limit) };
    const ids = q.turn_ids ?? [], changed = sorted.filter(item => item.id > q.after_id! || ids.includes(item.id));
    return { turns: changed, delta: true, removed_ids: ids.filter(id => !rows.some(item => item.id === id)), has_more: false, next_after_id: changed.length ? Math.max(...changed.map(item => item.id)) : q.after_id };
  });
  api.agentAskText.mockImplementation(async (text: string, _files: unknown, member: number, options: { requestId: string; replaceTurnId?: number }) => {
    const old = rows.find(item => item.id === options.replaceTurnId);
    if (old) { rows = rows.filter(item => item !== old); send({ type: "AgentTurn", turn_id: old.id, member_id: member }); }
    const id = old && where === "in place" ? old.id : ++newest;
    rows.push(turn(id, { member_id: member, question: text, session_id: options.requestId, status: "running", text: "", created_at_ms: old && where === "in place" ? old.created_at_ms : Date.now() }));
    send({ type: "AgentTurn", turn_id: id, member_id: member });
    await new Promise<void>(resolve => { release = resolve; });
    Object.assign(rows.find(item => item.id === id)!, { status: "done", text: "new answer" });
    send({ type: "AgentTurn", turn_id: id, member_id: member });
  });
  return { answer: () => release() };
}
const routineTurn = (id: number, question: string): AgentTurn => turn(id, { member_id: 3, source: "routine", route: "routine", prefix: "", question, text: `${question} done` });
const lineIds = (): string[] => [...document.querySelectorAll<HTMLElement>(".thread > .tn:not(.tn-presence)")].map(line => line.classList.contains("is-pending") ? "pending" : line.dataset.id ?? "?");
const settle = async (): Promise<void> => { await new Promise(resolve => setTimeout(resolve, 600)); await flush(); };

type Flow = "still thinking" | "answered";
const FLOWS: Flow[] = ["still thinking", "answered"];
const message31 = (flow: Flow): AgentTurn => flow === "still thinking" ? turn(31, { member_id: 3, status: "running", text: "" }) : turn(31, { member_id: 3, text: "ans 31" });
async function editAndSend(id: number, words: string): Promise<void> {
  pickMessage(`[data-id="${id}"]`, 'edit'); await flush();
  const field = $<HTMLTextAreaElement>(`[data-id="${id}"] [data-edit-input]`);
  typeInto(field, words); $(`[data-id="${id}"] [data-act="edit-send"]`).click();
  await flush();
}

describe("an edited message stands where its message stood", () => {
  test.each(FLOWS.flatMap(flow => (["in place", "at the end"] as const).map(where => [flow, where] as const)))("edited in its bubble while %s, a message with routine turns after it, against a core that writes %s: it never leaves its place before the edit is written, and never shows twice", async (flow, where) => {
    const core = editingCore([routineTurn(30, "daily"), message31(flow), routineTurn(32, "7am"), routineTurn(33, "8am")], where);
    const agent = mount(); await flush(); await pick(3);
    expect(lineIds()).toEqual(["30", "31", "32", "33"]);
    await editAndSend(31, "corrected");
    expect(lineIds()).toEqual(["30", "pending", "32", "33"]);
    expect($(".tn.is-pending .message-text").textContent).toBe("corrected");
    await settle();
    expect(lineIds()).toEqual(where === "in place" ? ["30", "31", "32", "33"] : ["30", "32", "33", "34"]);
    expect(document.querySelectorAll(".is-pending").length).toBe(0);
    expect([...document.querySelectorAll(".thread .owner-message .message-text")].filter(node => node.textContent === "corrected")).toHaveLength(1);
    core.answer(); await flush(); await settle();
    expect(document.querySelectorAll(".is-pending").length).toBe(0);
    expect([...document.querySelectorAll(".thread .owner-message .message-text")].filter(node => node.textContent === "corrected")).toHaveLength(1);
    expect(lineIds()).toEqual(where === "in place" ? ["30", "31", "32", "33"] : ["30", "32", "33", "34"]);
    agent.hide();
  });

  test.each(FLOWS)("the newest message, edited in its bubble while %s: its edit has its id and does not vanish while the member answers", async flow => {
    const core = editingCore([routineTurn(30, "daily"), message31(flow)], "in place");
    const agent = mount(); await flush(); await pick(3);
    await editAndSend(31, "corrected");
    await settle();
    expect(lineIds()).toEqual(["30", "31"]);
    expect($('[data-id="31"] .owner-message .message-text').textContent).toBe("corrected");
    core.answer(); await flush(); await settle();
    expect($('[data-id="31"]').textContent).toContain("new answer");
    agent.hide();
  });

  test.each(FLOWS)("the reader stays where they are while an edit of an earlier message is on its way (%s)", async flow => {
    editingCore([routineTurn(30, "daily"), message31(flow), routineTurn(32, "7am")], "in place");
    const agent = mount(); await flush(); await pick(3);
    const scroller = $(".ra-scroll");
    Object.defineProperties(scroller, { clientHeight: { value: 400 }, scrollHeight: { value: 2000 } });
    scroller.scrollTop = 17;
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -1 }));
    await editAndSend(31, "corrected");
    await new Promise(requestAnimationFrame);
    expect(scroller.scrollTop).toBe(17);
    agent.hide();
  });
});

describe("a row or a folder dropped on the sidebar", () => {
  const FOLDERS: MembersList = {
    members: [member(0, { name: "拉斐爾" }), member(3, { group_id: 1, position: 0 }), member(4, { group_id: 1, position: 1 }), member(5, { group_id: 1, position: 2 }), member(6, { group_id: 2, position: 2 }), member(7, { position: 4 })],
    groups: [{ id: 1, name: "學習", position: 0, sources: [] }, { id: 2, name: "工作", position: 1, sources: [] }],
  };
  let core: MembersList;
  const order = (folder: number): number[] => [...document.querySelectorAll<HTMLElement>(`.mb-col .mb-sec[data-group="${folder}"] [data-member-item]`)].map(row => Number(row.dataset.memberItem));
  const folders = (): string[] => [...document.querySelectorAll<HTMLElement>('.mb-col .mb-sec[data-group]:not([data-group="none"]):not([data-group="hidden"])')].map(section => section.dataset.group!);
  const move = <T extends { id: number; position: number }>(items: T[], id: number, position: number): void => {
    const rest = items.filter(item => item.id !== id).sort((a, b) => a.position - b.position || a.id - b.id);
    rest.splice(Math.min(position, rest.length), 0, items.find(item => item.id === id)!);
    rest.forEach((item, place) => { item.position = place; });
  };
  const place = (element: Element, top: number, height: number): void => {
    (element as HTMLElement).getBoundingClientRect = () => ({ top, bottom: top + height, height, left: 0, right: 240, width: 240, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
  };
  const lay = (): Map<Element, number> => {
    const tops = new Map<Element, number>();
    let top = 100;
    for (const section of document.querySelectorAll('.mb-col .mb-sec[data-group]')) {
      const rows = [...section.querySelectorAll('[data-member-item]')];
      place(section, top, 30 + 40 * rows.length);
      tops.set(section, top);
      for (const [index, row] of rows.entries()) { place(row, top + 30 + 40 * index, 40); tops.set(row, top + 30 + 40 * index); }
      top += 30 + 40 * rows.length + 10;
    }
    return tops;
  };
  const drop = (source: string, destination: string): void => {
    const tops = lay(), target = $(destination);
    $(source).dispatchEvent(new Event("dragstart", { bubbles: true, cancelable: true }));
    const clientY = tops.get(target)! + 3;
    target.dispatchEvent(new MouseEvent("dragover", { bubbles: true, cancelable: true, clientY }));
    target.dispatchEvent(new MouseEvent("drop", { bubbles: true, cancelable: true, clientY }));
  };
  const asked = (method: string): number => api.core.mock.calls.filter(([name]) => name === method).length;

  beforeEach(() => {
    core = structuredClone(FOLDERS);
    api.membersList.mockImplementation(async () => structuredClone(core));
    api.membersUpdate.mockImplementation(async (id: number, patch: { group_id?: number | null; position?: number }) => {
      const found = core.members.find(item => item.id === id)!;
      if (patch.group_id !== undefined) found.group_id = patch.group_id;
      if (patch.position !== undefined) move(core.members.filter(item => item.id !== 0), id, patch.position);
      core.members.sort((a, b) => a.id === 0 ? -1 : b.id === 0 ? 1 : a.position - b.position || a.id - b.id);
      return { member: found };
    });
    api.groupsUpdate.mockImplementation(async (id: number, patch: { position: number }) => {
      move(core.groups, id, patch.position);
      core.groups.sort((a, b) => a.position - b.position);
      return { group: core.groups.find(group => group.id === id) };
    });
  });

  test("stands where it was dropped at once, is saved with one request, and the answer that confirms it draws nothing", async () => {
    let answer!: () => void;
    const held = api.membersUpdate.getMockImplementation()! as (...args: unknown[]) => Promise<unknown>;
    api.membersUpdate.mockImplementation((...args: unknown[]) => new Promise(resolve => { answer = () => resolve(held(...args)); }));
    const agent = mount(); await flush();
    const rows = Object.fromEntries([3, 4, 5, 6].map(id => [id, $(`.mb-col [data-member-item="${id}"]`)]));
    const faces = Object.fromEntries([3, 4, 5].map(id => [id, $(`.mb-col [data-member-item="${id}"] svg.slime`)]));
    const listReads = api.membersList.mock.calls.length, libraryReads = asked("members.library");
    drop('.mb-col [data-member-item="3"]', '.mb-col [data-group="1"] [data-member-item="5"]');
    expect(order(1)).toEqual([4, 3, 5]);
    await flush();
    expect(api.membersUpdate).toHaveBeenCalledTimes(1);
    expect(api.membersUpdate).toHaveBeenCalledWith(3, { position: 1 });
    for (const id of [4, 5]) expect($(`.mb-col [data-member-item="${id}"]`)).toBe(rows[id]);
    send({ type: "MembersChanged" }); await flush();
    expect(api.membersList.mock.calls.length).toBe(listReads + 1);
    expect(order(1)).toEqual([4, 3, 5]);
    answer(); await flush();
    expect(api.membersList.mock.calls.length).toBe(listReads + 2);
    send({ type: "MembersChanged" }); await flush();
    expect(order(1)).toEqual([4, 3, 5]);
    for (const id of [3, 4, 5, 6]) expect($(`.mb-col [data-member-item="${id}"]`)).toBe(rows[id]);
    for (const id of [3, 4, 5]) expect($(`.mb-col [data-member-item="${id}"] svg.slime`)).toBe(faces[id]);
    expect(asked("members.library")).toBe(libraryReads);
    expect(api.membersUpdate).toHaveBeenCalledTimes(1);
    agent.hide();
  });

  test("a place still being saved holds its row, and never the words that change meanwhile", async () => {
    let refuse!: (why: Error) => void;
    api.membersUpdate.mockImplementation(() => new Promise((_resolve, reject) => { refuse = reject; }));
    const agent = mount(); await flush(); await pick(3);
    agent.show("member-settings:3"); await flush();
    $('.ms-nav [data-cat="soul"]').click(); await flush();
    drop('.mb-col [data-member-item="3"]', '.mb-col [data-group="2"] [data-member-item="6"]');
    await flush();
    core.members.find(item => item.id === 3)!.instructions = "second version";
    core.members.find(item => item.id === 4)!.name = "Renamed";
    send({ type: "MembersChanged" }); await flush();
    expect($('[data-ms="edit"][data-field="instructions"] .ms-label').textContent).toBe("second version");
    expect($('.mb-col [data-member-item="4"]').textContent).toContain("Renamed");
    expect([order(1), order(2)]).toEqual([[4, 5], [3, 6]]);

    refuse(new Error("the core is busy")); await flush();
    expect([order(1), order(2)]).toEqual([[3, 4, 5], [6]]);
    expect($('[data-ms="edit"][data-field="instructions"] .ms-label').textContent).toBe("second version");
    expect($('.mb-col [data-member-item="4"]').textContent).toContain("Renamed");
    agent.hide();
  });

  test.each([true, false])("words changed elsewhere are replaced only when the dialog says so (%s)", async replace => {
    const wrote: Record<string, unknown>[] = [];
    api.membersUpdate.mockImplementation(async (_id: number, patch: Record<string, unknown>) => {
      wrote.push(patch);
      if (patch.expected) throw "[-32602] Invalid params: the member changed; read it again before writing";
      core.members.find(item => item.id === 3)!.instructions = String(patch.instructions);
      return {};
    });
    core.members.find(item => item.id === 3)!.instructions = "first";
    const agent = mount(); await flush(); await pick(3);
    agent.show("member-settings:3"); await flush();
    $('.ms-nav [data-cat="soul"]').click(); await flush();
    $('[data-ms="edit"][data-field="instructions"]').click(); await flush();
    const box = $("#ms-instructions") as HTMLTextAreaElement;
    box.value = "mine"; box.dispatchEvent(new Event("input", { bubbles: true }));
    core.members.find(item => item.id === 3)!.instructions = "theirs";
    box.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); await flush();
    expect(wrote).toEqual([{ instructions: "mine", expected: { instructions: "first" } }]);
    const dialog = $(".mb-dialog.mb-ask");
    expect(dialog.textContent).toContain(t("memberSettings.changedHint"));
    expect(document.querySelector(".toast")).toBeNull();
    dialog.querySelector<HTMLElement>(`[data-dlg="${replace ? "delete" : "cancel"}"]`)!.click(); await flush();
    expect(wrote.slice(1)).toEqual(replace ? [{ instructions: "mine" }] : []);
    expect(core.members.find(item => item.id === 3)!.instructions).toBe(replace ? "mine" : "theirs");
    if (replace) expect($('[data-ms="edit"][data-field="instructions"] .ms-label').textContent).toBe("mine");
    else expect(($("#ms-instructions") as HTMLTextAreaElement).value).toBe("mine");
    agent.hide();
  });

  test("into another folder keeps its face and every other row, and sends its folder and place together", async () => {
    const agent = mount(); await flush();
    const others = Object.fromEntries([3, 4, 6].map(id => [id, $(`.mb-col [data-member-item="${id}"]`)]));
    const face = $(`.mb-col [data-member-item="5"] svg.slime`);
    drop('.mb-col [data-member-item="5"]', '.mb-col [data-group="2"] [data-member-item="6"]');
    expect(order(1)).toEqual([3, 4]);
    expect(order(2)).toEqual([5, 6]);
    expect($(`.mb-col [data-group="2"] [data-member-item="5"] svg.slime`)).toBe(face);
    await flush();
    expect(api.membersUpdate).toHaveBeenCalledTimes(1);
    expect(api.membersUpdate).toHaveBeenCalledWith(5, { group_id: 2, position: 2 });
    for (const id of [3, 4, 6]) expect($(`.mb-col [data-member-item="${id}"]`)).toBe(others[id]);
    expect(order(2)).toEqual([5, 6]);
    agent.hide();
  });

  test("a save that fails puts the row back, says why, and reads the core again", async () => {
    api.membersUpdate.mockRejectedValue(new Error("the core is busy"));
    const agent = mount(); await flush();
    const reads = api.membersList.mock.calls.length;
    drop('.mb-col [data-member-item="3"]', '.mb-col [data-group="1"] [data-member-item="5"]');
    expect(order(1)).toEqual([4, 3, 5]);
    await flush();
    expect(order(1)).toEqual([3, 4, 5]);
    expect(document.body.textContent).toContain(describeError(new Error("the core is busy")));
    expect(api.membersList.mock.calls.length).toBe(reads + 1);
    agent.hide();
  });

  test("a folder dropped before another stands there at once and is saved with one request", async () => {
    const agent = mount(); await flush();
    const rows = [3, 4, 5, 6].map(id => $(`.mb-col [data-member-item="${id}"]`));
    drop('.mb-col [data-group="2"] .mb-gname', '.mb-col [data-group="1"]');
    expect(folders()).toEqual(["2", "1"]);
    await flush();
    expect(api.groupsUpdate).toHaveBeenCalledTimes(1);
    expect(api.groupsUpdate).toHaveBeenCalledWith(2, { position: 0 });
    expect(folders()).toEqual(["2", "1"]);
    expect([3, 4, 5, 6].map(id => $(`.mb-col [data-member-item="${id}"]`))).toEqual(rows);
    agent.hide();
  });

  test("a row let go where it stands asks nothing", async () => {
    const agent = mount(); await flush();
    drop('.mb-col [data-member-item="3"]', '.mb-col [data-group="1"] [data-member-item="4"]');
    await flush();
    expect(api.membersUpdate).not.toHaveBeenCalled();
    expect(order(1)).toEqual([3, 4, 5]);
    agent.hide();
  });
});

describe("Raphael apart from the slimes", () => {
  const roster = (primary: number | null, slimes = [3, 4]): MembersList => ({
    members: [member(0, { name: "拉斐爾", raphael: true } as Partial<Member>), ...LIST.members.filter(m => slimes.includes(m.id)).map(m => ({ ...m, chief: m.id === primary }))],
    groups: [], team_context: { primary_id: primary, chief_id: primary, members: slimes.map(id => ({ id, name: `成員${id}`, role: "", blurb: "" })) } as unknown as MembersList["team_context"],
  });
  const mainConversation = [{ id: 1, member_id: 0, title: "Main", kind: "standard", is_default: 1, updated_at_ms: 1 }];
  const readConversations = (): void => {
    api.core.mockImplementation(async (method: string, params: { member_id?: number }) =>
      method === "conversations.list" ? { conversations: [...mainConversation, { id: 31, member_id: 3, title: "Cobalt", is_default: 1, kind: "standard", updated_at_ms: 1 }].filter(c => c.member_id === (params.member_id ?? 0)) } : { questions: [] });
  };
  const pillName = (): string => $(".mb-pill-t").textContent!;
  const listed = (): string[] => [...document.querySelectorAll<HTMLElement>(".mb-col [data-member]")].map(row => row.dataset.member!);

  test("with a chief the sidebar lists slimes only and the app opens on Raphael, and the chief's panel lists no conversations", async () => {
    api.membersList.mockResolvedValue(roster(3)); readConversations();
    const agent = mount(); await flush();
    expect(listed()).toEqual(["3", "4"]);
    expect(document.querySelector('.mb-col [data-member][aria-current="true"]')).toBeNull();
    expect($(".mb-col .rz-entry").getAttribute("aria-current")).toBe("true");
    expect(pillName()).toBe("拉斐爾");
    expect(api.agentHistoryList).toHaveBeenLastCalledWith(expect.not.objectContaining({ member_id: expect.anything() }));
    await pick(3);
    expect(pillName()).toBe("日文老師");
    await openDetails();
    expect(document.querySelector('.mb-det [data-slot="conversations"]')).toBeNull();
    agent.hide();
  });

  test("before the roster is read the app names and reads nobody, then opens on Raphael", async () => {
    let arrive!: (list: MembersList) => void;
    api.membersList.mockImplementation(() => new Promise<MembersList>(resolve => { arrive = resolve; })); readConversations();
    const agent = mount(); await flush();
    expect(api.agentHistoryList).not.toHaveBeenCalled();
    expect(api.core.mock.calls.filter(([method, params]) => method === "conversations.list" && !(params as { member_id?: number } | undefined)?.member_id)).toEqual([]);
    expect(document.querySelector<HTMLElement>(".conversation-head")!.hidden).toBe(true);
    expect($(".mb-pill-t")?.textContent ?? "").not.toContain("拉斐爾");
    expect($<HTMLTextAreaElement>(".cmp-input").placeholder).toBe("");
    const naming = [...document.querySelectorAll<HTMLElement>('[data-placeholder*="拉斐爾"], [aria-label*="拉斐爾"]')].filter(found => !found.closest("[hidden]"));
    expect(naming).toEqual([]);
    for (const place of [".mb-chat", ".mb-det"]) {
      const shown = document.querySelector(place)!.cloneNode(true) as HTMLElement;
      for (const unseen of shown.querySelectorAll(".mb-h1, [hidden]")) unseen.remove();
      expect(shown.textContent).not.toContain("拉斐爾");
    }
    const input = $<HTMLTextAreaElement>(".cmp-input");
    input.value = "早安"; input.dispatchEvent(new Event("input"));
    $(".cmp-send").click(); await flush();
    expect(api.agentAskText).not.toHaveBeenCalled();
    arrive(roster(3)); await flush();
    expect(api.agentAskText).toHaveBeenCalledTimes(1);
    expect(api.agentAskText).toHaveBeenCalledWith("早安", [], 0, expect.objectContaining({ requestId: expect.any(String) }));
    expect($<HTMLTextAreaElement>(".cmp-input").placeholder).toBe("傳訊息給拉斐爾");
    expect(document.querySelector<HTMLElement>(".conversation-head")!.hidden).toBe(false);
    expect(pillName()).toBe("拉斐爾");
    expect(api.agentHistoryList).toHaveBeenCalled();
    expect(api.agentHistoryList.mock.calls.every(([params]) => (params as { member_id?: number }).member_id === undefined)).toBe(true);
    agent.hide();
  });

  test.each(["conversation", "settings", "room"] as const)("a %s opened before the roster arrives stays open once it does", async opened => {
    let arrive!: (list: MembersList) => void;
    api.membersList.mockImplementation(() => new Promise<MembersList>(resolve => { arrive = resolve; })); readConversations();
    const agent = mount(); await flush();
    if (opened === "conversation") agent.showChatPlace({ page: "member", member: 0, conversation: 1 });
    if (opened === "settings") agent.show("member-settings:0");
    if (opened === "room") await openGroupChat(1);
    await flush();
    arrive(roster(3)); await flush();
    if (opened === "conversation") expect(agent.currentChatPlace()).toEqual({ page: "member", member: 0, conversation: 1 });
    if (opened === "settings") expect(agent.settingsOf()).toBe(0);
    if (opened === "room") expect(agent.currentChatPlace()).toEqual({ page: "room", room: 1 });
    expect(api.agentHistoryList.mock.calls.some(([params]) => (params as { member_id?: number }).member_id === 3)).toBe(false);
    if (opened === "room") await pick(3);
    agent.hide();
  });

  test("the first place in the navigation history is the one the roster opens, and Back leads nowhere from it", async () => {
    let arrive!: (list: MembersList) => void;
    api.membersList.mockImplementation(() => new Promise<MembersList>(resolve => { arrive = resolve; })); readConversations();
    const history = new PlaceHistory();
    const agent = mount("hold", history); await flush();
    expect(agent.placeKnown()).toBe(false);
    expect(history.currentVisit()).toBeUndefined();
    arrive(roster(3)); await flush();
    expect(agent.placeKnown()).toBe(true);
    expect(history.currentVisit()).toMatchObject({ page: "member", member: 0 });
    expect(history.step("back", () => true)).toBeUndefined();
    agent.hide();
  });

  test("with no slime at all the app opens on Raphael's conversation, the sidebar is empty and nothing fails", async () => {
    api.membersList.mockResolvedValue(roster(null, [])); readConversations();
    const agent = mount(); await flush();
    expect(listed()).toEqual([]);
    expect(pillName()).toBe("拉斐爾");
    expect(api.agentHistoryList).toHaveBeenLastCalledWith(expect.not.objectContaining({ member_id: expect.anything() }));
    expect($('[data-col="add"]')).not.toBeNull();
    await openDetails();
    expect(document.querySelector('.mb-det [data-slot="conversations"]')).toBeNull();
    agent.hide();
  });

  test("a roster whose chief is null opens on Raphael too, and the slimes stay listed", async () => {
    api.membersList.mockResolvedValue(roster(null)); readConversations();
    const agent = mount(); await flush();
    expect(listed()).toEqual(["3", "4"]);
    expect(pillName()).toBe("拉斐爾");
    expect(document.querySelector('.mb-col [data-member][aria-current="true"]')).toBeNull();
    expect($(".mb-col .rz-entry").getAttribute("aria-current")).toBe("true");
    agent.hide();
  });

  test("the route to Raphael shows its space in the same chat view, with no share button and no ⋯, and a slime row leaves it", async () => {
    api.membersList.mockResolvedValue(roster(3)); readConversations();
    const agent = mount(); await flush();
    agent.show("raphael"); await flush();
    expect(pillName()).toBe("拉斐爾");
    expect(listed()).toEqual(["3", "4"]);
    expect(document.querySelector('.mb-col [data-member][aria-current="true"]')).toBeNull();
    expect($(".mb-col .rz-entry").getAttribute("aria-current")).toBe("true");
    expect(api.agentHistoryList).toHaveBeenLastCalledWith(expect.not.objectContaining({ member_id: expect.anything() }));
    expect($('[data-act="share-member"]').hidden).toBe(true);
    expect(document.querySelector('[data-act="raphael-more"]')).toBeNull();
    await openDetails();
    expect(document.querySelector('.mb-det [data-slot="conversations"]')).toBeNull();
    expect(document.querySelector(".mb-det .mb-face-edit")).toBeNull();
    await pick(4);
    expect(pillName()).toBe("行程管家");
    expect($('[data-act="share-member"]').hidden).toBe(false);
    agent.hide();
  });

  test("a waiting question's button on Ideas and Tasks leads back to the conversation that holds it", async () => {
    api.membersList.mockResolvedValue(roster(3)); readConversations();
    api.agentHistoryList.mockResolvedValue({ turns: [], pending_questions: [{ id: "first", task_id: 7, turn_id: 2, member_id: 0, kind: "ask_owner", card_id: "",
      question: "先做哪一件事？", options: [], free_text: true, state: "asked", result: null }] });
    const agent = mount(); await flush();
    for (const view of ["ideas", "tasks"]) {
      $(`[data-rz="view"][data-view="${view}"]`).click();
      expect($('.mb-chat').dataset.rzView).toBe(view);
      await vi.waitFor(() => expect($(".waiting-cards:not([hidden]):not(:disabled)")).not.toBeNull());
      $(".waiting-cards").click();
      await vi.waitFor(() => expect($('.mb-chat').dataset.rzView).toBeUndefined());
      expect(api.ownerQuestionBring).toHaveBeenLastCalledWith("first");
    }
    agent.hide();
  });

  test("Raphael's space is a place of the navigation history: Back returns to the slime that was open, Forward to Raphael", async () => {
    api.membersList.mockResolvedValue(roster(3)); readConversations();
    const history = new PlaceHistory();
    const agent = mount("hold", history);
    const stop = installNavInput(window, direction => stepPlace(direction, history, {
      layer: stepOpenLayer,
      exists: place => place.page === "member" && agent.chatPlaceExists(place),
      show: place => { if (place.page === "member") agent.showChatPlace(place); },
    }));
    try {
      await flush(); await pick(3);
      const chief = agent.currentChatPlace();
      await pick(0);
      const raphael = agent.currentChatPlace();
      expect(raphael).toMatchObject({ page: "member", member: 0 });
      expect(raphael).not.toEqual(chief);
      sendNavInput("mouse", "back"); await flush();
      expect(agent.currentChatPlace()).toEqual(chief);
      expect(pillName()).toBe("日文老師");
      sendNavInput("mouse", "forward"); await flush();
      expect(agent.currentChatPlace()).toEqual(raphael);
      expect(pillName()).toBe("拉斐爾");
    } finally { stop(); agent.hide(); }
  });

  test("a roster that no longer has the open slime moves to the chief, or Raphael when no slime is left", async () => {
    api.membersList.mockResolvedValue(roster(3)); readConversations();
    const agent = mount(); await flush(); await pick(4);
    api.membersList.mockResolvedValue(roster(3, [3]));
    send({ type: "MembersChanged" } as MainEvent); await flush(); await flush();
    expect(pillName()).toBe("日文老師");
    await new Promise(resolve => setTimeout(resolve, 350));
    api.membersList.mockResolvedValue(roster(null, []));
    send({ type: "MembersChanged" } as MainEvent); await flush(); await flush();
    expect(pillName()).toBe("拉斐爾");
    agent.hide();
  });
});
