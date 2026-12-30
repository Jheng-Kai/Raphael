// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Mock, beforeEach, describe, expect, test, vi } from "vitest";
import type { AppContext, DeviceSettings, Member, MemberPatch, MembersList, Routine } from "./types";
import type { ContextRequest } from "./usage-analytics-types";

const api = vi.hoisted(() => ({
  core: vi.fn(), attachmentSource: vi.fn(), openAttachment: vi.fn(),
  workerCancel: vi.fn().mockResolvedValue({}),
  workerRerun: vi.fn().mockResolvedValue({}),
  openTeamFile: vi.fn().mockResolvedValue(undefined),
  routinesList: vi.fn(),
  routinesCreate: vi.fn(),
  routinesUpdate: vi.fn(),
  routinesDelete: vi.fn(),
  avatarPick: vi.fn(),
  avatarSave: vi.fn(),
  avatarClear: vi.fn(),
  avatarGet: vi.fn(),
  memberMessagingStatus: vi.fn(),
  memberMessagingSetEnabled: vi.fn(),
  memberMessagingConnect: vi.fn(),
  telegramStatus: vi.fn(),
  messagingCall: vi.fn(),
  agentAskText: vi.fn().mockResolvedValue(undefined),
  openExternalUrl: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("./api", () => api);

import { resetMediaCache } from "./media-cache";
import { createDetails } from "./member-details";
import { setAvatar } from "./avatar";
import { setLocale, t } from "./i18n";

const member = (id: number, more: Partial<Member> = {}): Member => ({
  id, name: `成員${id}`, role: "", instructions: "", avatar: "", group_id: null, model: "", tools: null, position: id, created: 0, unread: false, waiting: false, preview: "", last_at: null, ...more,
});
const LIST: MembersList = {
  members: [member(0, { name: "拉斐爾" }), member(3, { name: "日文老師", role: "N2 嚴格版", group_id: 20, instructions: "每天出 10 題" }), member(4, { name: "行程管家" })],
  groups: [{ id: 20, name: "學習", position: 0, sources: [{ kind: "github", ref: "example/app" }] }, { id: 21, name: "專案", position: 1, sources: [] }],
};
const ROUTINE: Routine = { id: 9, member_id: 3, title: "每天的單字", prompt: "出題", schedule: { kind: "daily", time: "08:00" }, enabled: true, last_run: null, next_run: null };
const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

let current = 3;
let device: Partial<DeviceSettings> = {};
let host: Parameters<typeof createDetails>[0] & { update: Mock<(id: number, patch: MemberPatch) => Promise<boolean>>; close: Mock<() => void>; openSettings: Mock<() => void> };

function mount() {
  host = {
    app: { undo: { begin: vi.fn() }, device: () => device } as unknown as AppContext,
    member: () => LIST.members.find((m) => m.id === current)!,
    people: { nameOf: () => "", faceOf: () => "", accentOf: () => "", personOf: (_id, name) => ({ name, face: "", accent: "" }) },
    list: () => LIST,
    update: vi.fn(async (_id: number, _patch: MemberPatch) => true),
    close: vi.fn<() => void>(),
    openSettings: vi.fn<() => void>(),
  };
  const panel = createDetails(host);
  document.body.append(panel.el);
  panel.showMember();
  return panel;
}


beforeEach(() => {
  document.body.innerHTML = "";
  setAvatar(null);
  setLocale('zh-TW');
  current = 3;
  device = {};
  for (const fn of Object.values(api)) fn.mockReset();
  api.routinesList.mockResolvedValue({ routines: [ROUTINE] });
  api.routinesCreate.mockResolvedValue({});
  api.routinesUpdate.mockResolvedValue({});
  api.core.mockImplementation(async () => ({}));
});

describe("a member's panel", () => {
  test('Details has no list of what the member did: its routines come first', async () => {
    api.core.mockImplementation(async method => method === 'members.list' ? {files:[],has_more:false} : {});
    const panel = mount(); await flush();
    expect(panel.el.querySelector('.mb-panel-tasks, .mb-task-list, [data-panel-task]')).toBeNull();
    expect(panel.el.querySelector('.mb-tab-body > :first-child')?.matches('.mb-panel-routines')).toBe(true);
  });
  test("Details puts saved side chats after routines and messaging and leaves no empty section", async () => {
    api.core.mockImplementation(async method => method === "agent.history.side.list"
      ? { chats: [{ chat_id: "one", question: "Which day?", at_ms: Date.now() }] } : {});
    const panel = mount(); await flush();
    const sections = () => [...panel.el.querySelectorAll(".mb-tab-body > section")].map(el => el.className);
    expect(sections()).toEqual(["mb-panel-routines", "mb-panel-suggest", "side-chat-list"]);
    api.core.mockResolvedValue({ chats: [] });
    current = 4;
    panel.showMember(); await flush();
    expect(sections()).toEqual(["mb-panel-routines", "mb-panel-suggest"]);
  });

  test("a saved side chat shows the first question above a relative day or date in a routine row", async () => {
    const time = (day: number, hour: number) => new Date(2026, 4, day, hour, 20).getTime();
    const clock = vi.spyOn(Date, "now").mockReturnValue(time(6, 15));
    try {
      const chats = [time(6, 15) - 10_000, time(6, 14), time(5, 15), time(3, 14)]
        .map((at_ms, i) => ({ chat_id: String(i), question: `What happened ${i}?`, at_ms }));
      api.core.mockImplementation(async method => method === "agent.history.side.list" ? { chats } : { messages: [] });
      const panel = mount(); await flush();
      const rows = [...panel.el.querySelectorAll(".side-chat-list .mb-routine-row > .mb-rt > .mb-rt-main")];
      expect(rows.map(row => row.querySelector("b")?.textContent)).toEqual(chats.map(chat => chat.question));
      expect(rows.map(row => row.querySelector("b + span > time")?.textContent)).toEqual(["剛剛", "今天 14:20", "昨天", "5 月 3 日"]);
      panel.el.querySelector<HTMLButtonElement>("[data-side-open]")!.click(); await flush();
      clock.mockReturnValue(time(6, 15) + 60_000);
      panel.el.querySelector<HTMLButtonElement>(".side-chat .back-button")!.click();
      expect(panel.el.querySelector("[data-side-open] time")?.textContent).toBe("今天 15:19");
    } finally {
      clock.mockRestore();
    }
  });

  test("Details scopes the two-line side rows and the bin to the current member", async () => {
    let resolve!: (value: unknown) => void;
    const first = "First question ".repeat(20);
    api.core.mockImplementation(async (method, params) => method !== "agent.history.side.list" ? { files: [] }
      : params.member_id === 3 ? new Promise(done => { resolve = done; })
      : { chats: [{ chat_id: "b", question: first, at_ms: Date.now() }, { chat_id: "a", question: "Before", at_ms: 1 }] });
    const panel = mount(); await flush();
    current = 4;
    panel.showMember(); await flush();
    resolve({ chats: [{ chat_id: "wrong", question: "Other", at_ms: 1 }] }); await flush();
    const section = panel.el.querySelector(".mb-tab-body > .side-chat-list")!;
    expect(section.querySelector(".mb-dh")?.textContent).toBe("側邊對話");
    const rows = [...section.querySelectorAll(".mb-card > .side-chat-row")];
    expect(rows.map(row => row.querySelector(".mb-rt-main > b")?.textContent)).toEqual([first, "Before"]);
    for (const row of rows) {
      expect(row.querySelectorAll(".side-chat-link > svg > path")).toHaveLength(2);
      expect(row.querySelector("time")?.textContent).toBeTruthy();
      expect(row.querySelector<HTMLButtonElement>("[data-side-delete]")?.tabIndex).toBe(0);
    }
    const css = readFileSync(join(__dirname, "side-chat.css"), "utf8");
    expect(css).toMatch(/\.side-chat-row \.side-chat-delete \{[^}]*opacity: 0; pointer-events: none/);
    expect(css).toContain(".side-chat-row:is(:hover, :focus-within) .side-chat-delete { opacity: 1; pointer-events: auto;");
    panel.select("library"); await flush();
    expect(panel.el.querySelector(".side-chat-list")).toBeNull();
    expect(panel.el.querySelector("[data-det=close]")).toBeTruthy();
    panel.select("computer");
    expect(panel.el.querySelector("[data-det=close]")).toBeTruthy();
  });

  test('the shared three tabs support arrow navigation and reset for another member', async () => {
    const panel = mount(); await flush();
    const selected = () => panel.el.querySelector<HTMLElement>('.mb-tabs [aria-selected="true"]')!;
    expect(selected().dataset.tab).toBe('details');
    selected().focus(); selected().dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowRight',bubbles:true}));
    expect(selected().dataset.tab).toBe('library');
    expect(document.activeElement).toBe(selected());
    selected().dispatchEvent(new KeyboardEvent('keydown', {key:'End',bubbles:true}));
    expect(selected().dataset.tab).toBe('computer');
    current = 4; panel.showMember(); await flush();
    expect(selected().dataset.tab).toBe('details');
  });
  test('a late library read cannot put another member files into the selected panel', async () => {
    let resolve!: (value: unknown) => void;
    api.core.mockImplementation(async (method, params) => method === 'members.library'
      ? params.member_id === 3 ? new Promise(done => {resolve = done;}) : {files:[],has_more:false}
      : {});
    const panel = mount(); await flush();
    current = 4; panel.showMember(); panel.select('library'); await flush();
    resolve({files:[{id:'stale',title:'Stale file',name:'Stale file',kind:'file',at_ms:1,day:'1970-01-01'}],has_more:false}); await flush();
    expect(panel.el.textContent).not.toContain('Stale file');
    expect(panel.el.querySelector('.mb-tab-body .mp-empty')?.textContent).toBe(t('members.panelNoFiles'));
  });
  test('a press on a page of the Library opens the page itself, whole, by its id and in its own conversation, and only a host that cannot goes to its reply', async () => {
    const files = [
      { id: 'page:abc', title: 'Tokyo list', name: 'Tokyo list', kind: 'page', at_ms: Date.now(), day: '2026-11-14', turn_id: 41, conversation_id: 12 },
      { id: 'page:def', title: 'No conversation', name: 'No conversation', kind: 'page', at_ms: Date.now() - 1000, day: '2026-11-14', turn_id: 42 },
      { id: 'page:ghi', title: 'Made in a task', name: 'Made in a task', kind: 'page', at_ms: Date.now() - 2000, day: '2026-11-14', turn_id: null, conversation_id: null },
    ];
    api.core.mockImplementation(async method => method === 'members.library' ? { files, has_more: false } : {});
    const panel = mount(); await flush();
    const openPage = vi.fn(), openTurn = vi.fn();
    host.openPage = openPage; host.openTurn = openTurn;
    panel.select('library'); await flush();
    panel.el.querySelector<HTMLElement>('[data-panel-file="page:abc"]')!.click();
    panel.el.querySelector<HTMLElement>('[data-panel-file="page:def"]')!.click();
    panel.el.querySelector<HTMLElement>('[data-panel-file="page:ghi"]')!.click();
    expect(openPage.mock.calls).toEqual([[{ id: 'abc', title: 'Tokyo list', conversation: 12, turn: 41 }], [{ id: 'def', title: 'No conversation', conversation: undefined, turn: 42 }],
      [{ id: 'ghi', title: 'Made in a task', conversation: undefined, turn: undefined }]]);
    expect(openTurn).not.toHaveBeenCalled();
    host.openPage = undefined;
    panel.el.querySelector<HTMLElement>('[data-panel-file="page:abc"]')!.click();
    expect(openTurn).toHaveBeenCalledExactlyOnceWith(3, 12, 41);
  });
  test("Raphael's face is the first blue slime, whatever picture the owner has for the voice", async () => {
    current=0; const panel=mount(); await flush();
    setAvatar({url:'data:image/png;base64,c2FtcGxl',crop:{x:.5,y:.5,zoom:1}}); panel.draw();
    expect(panel.el.querySelector('.mb-who img')).toBeNull();
    expect(panel.el.querySelector('.mb-who .mb-av-slime svg.slime')).not.toBeNull();
    setAvatar(null); panel.draw();
    expect(panel.el.querySelector('.mb-who .mb-av-slime svg.slime')).not.toBeNull();
  });

  test("Details shows routines before messaging and keeps the three main tabs", async () => {
    const panel = mount(); await flush();
    expect(panel.el.querySelector('[data-det="tab"][data-tab="routines"]')).toBeNull();
    expect(panel.el.querySelector('button.mb-rt[data-det="routine-open"]')?.textContent).toContain(ROUTINE.title);
    expect(panel.el.querySelector('.mb-rt [role="switch"]')).toBeNull();
    expect(panel.el.querySelector(".mb-panel-routines + .mb-panel-suggest .member-msg")).not.toBeNull();
    expect(panel.el.querySelector<HTMLElement>('.mb-who')!.hidden).toBe(false);
    expect(panel.el.querySelectorAll('.mb-tabs [role="tab"]')).toHaveLength(3);
  });

  test("an unchanged routine refresh keeps every node, focus and scroll untouched", async () => {
    const panel = mount(); await flush();
    const writes: MutationRecord[] = [];
    const observer = new MutationObserver(records => writes.push(...records));
    observer.observe(panel.el, { subtree: true, childList: true, attributes: true, characterData: true });
    panel.refreshRoutines(); await flush();
    expect([...writes, ...observer.takeRecords()]).toHaveLength(0);
    observer.disconnect();
  });
  test("no panel lists conversations: a member and Raphael each have the one, which the header opens", async () => {
    const panel = mount();
    const original = api.core.getMockImplementation()!;
    api.core.mockImplementation(async (method, params) => method === "conversations.list"
      ? { conversations: [{ id: 1, member_id: params.member_id, title: "Weekly plan", updated_at_ms: Date.now(), is_default: 1 }] }
      : original(method, params));
    for (const member of [4, 0]) {
      current = member; panel.showMember(); await flush();
      expect(panel.el.querySelector('[data-slot="conversations"]'), `member ${member}`).toBeNull();
      expect(panel.el.querySelector('[data-conversation-open], [data-conversation-more], [data-conversation-new]')).toBeNull();
      expect(panel.el.textContent).not.toContain("Weekly plan");
      expect(panel.el.querySelector('.mb-panel-routines')).not.toBeNull();
    }
    expect(api.core).not.toHaveBeenCalledWith("conversations.list", expect.anything());
  });

  test("the head is the gear on the left, apart from the × on the right, and share and hide are not here", async () => {
    const panel = mount(); await flush();
    expect([...panel.el.querySelectorAll<HTMLElement>('.mb-det-head button')].map(button => button.dataset.det)).toEqual(["gear", "close"]);
    expect(panel.el.querySelector('.mb-det-head > :first-child')?.getAttribute('data-det')).toBe('gear');
    expect(panel.el.querySelector<HTMLElement>('[data-det="gear"]')!.getAttribute('aria-label')).toBe(t('computer.settings'));
    for (const gone of ['share', 'back', 'edit', 'hide', 'draft']) expect(panel.el.querySelector(`[data-det="${gone}"]`), gone).toBeNull();
    expect(panel.el.querySelector('input, textarea, [data-tab="settings"], [data-tab="memory"], [data-tab="skills"], [data-tab="commands"], [data-tab="voice"], [data-det="group"]')).toBeNull();
    expect(panel.el.dataset.detailsTab).toBe('details');
  });

  test("the gear asks the shell for the settings page, for a member and for Raphael; the × closes the panel", async () => {
    for (const id of [3, 0]) {
      current = id; document.body.innerHTML = "";
      const panel = mount(); await flush();
      panel.el.querySelector<HTMLButtonElement>('[data-det="gear"]')!.click();
      expect(host.openSettings).toHaveBeenCalledTimes(1);
      panel.el.querySelector<HTMLElement>('[data-det="close"]')!.click();
      expect(host.close).toHaveBeenCalled();
    }
  });

  test("the gear's label follows a locale change", async () => {
    const panel = mount(); await flush(); setLocale('en'); panel.draw();
    expect(panel.el.querySelector('[data-det="gear"]')?.getAttribute('aria-label')).toBe(t('computer.settings'));
    expect(panel.el.querySelector('[data-det="close"]')?.getAttribute('aria-label')).toBe(t('members.close'));
  });

  test("its routine row opens the routine to read, with nothing to type, save or delete, and no plus to add one", async () => {
    const panel = mount();
    await flush();
    expect(api.routinesList).toHaveBeenCalledWith(3);
    expect(panel.el.querySelector('[data-det="routine-add"]')).toBeNull();
    const row = panel.el.querySelector<HTMLElement>('[data-routine="9"]')!;
    expect(row.textContent).toContain("每天的單字");
    expect(row.textContent).toContain("每天 08:00");
    expect(row.querySelector('[role="switch"]')).toBeNull();
    row.click();
    const dialog = document.querySelector<HTMLElement>(".mb-dialog.rv-dialog")!;
    expect(dialog.querySelector("h2")!.textContent).toBe("每天的單字");
    expect(dialog.querySelector(".rv-prompt")!.textContent).toBe("出題");
    expect(dialog.textContent).toContain("每天 08:00");
    expect(dialog.querySelector("input, textarea, select, [role='switch'], [data-dlg='save'], [data-dlg='delete'], .mb-dlg-act")).toBeNull();
    expect(api.routinesUpdate).not.toHaveBeenCalled();
  });




});

describe("Raphael's panel", () => {
  test("its picture and its name only, and its routines", async () => {
    current = 0;
    const panel = mount();
    await flush();
    expect(panel.el.querySelector("input, textarea")).toBeNull();
    expect(panel.el.querySelector(".mb-panel-identity > b")!.textContent).toBe("拉斐爾");
    expect(panel.el.querySelector(".mb-panel-identity > .av.mb-av-slime svg.slime")).not.toBeNull();
    expect(panel.el.querySelector(".mb-face-edit")).toBeNull();
    expect(panel.el.querySelector('[data-det="group"]')).toBeNull();
    expect(api.routinesList).toHaveBeenCalledWith(0);
  });

  test("its picture is not changed here: no picker opens, and a slime's still does", async () => {
    current = 0;
    let panel = mount();
    await flush();
    expect(panel.el.querySelector('[data-det="avatar"]')).toBeNull();
    expect(document.getElementById("app-popover")).toBeNull();
    expect(host.update).not.toHaveBeenCalled();
    document.body.innerHTML = "";
    current = 3;
    panel = mount();
    await flush();
    panel.el.querySelector<HTMLElement>('[data-det="avatar"]')!.click();
    document.querySelector<HTMLElement>('#app-popover [data-slime-character="horns-red"]')!.click();
    await flush();
    expect(host.update).toHaveBeenCalledWith(3, { avatar: "slime:horns-red" });
    expect([...document.querySelectorAll("#app-popover .menu-action")].map((b) => b.textContent)).toEqual([]);
  });
});

test("a member's face is the button of its picture picker, with a pencil under the pointer", async () => {
  const panel = mount(); await flush();
  const face = panel.el.querySelector<HTMLButtonElement>(".mb-panel-identity .mb-face-edit")!;
  expect(face.querySelector('.mb-face-pencil[aria-hidden="true"] svg.i')).not.toBeNull();
  expect(face.dataset.det).toBe("avatar");
  expect(face.getAttribute("aria-haspopup")).toBe("menu");
  expect(panel.el.querySelector(".mb-panel-identity > b")!.textContent).toBe("日文老師");
  expect(panel.el.querySelector(".mb-panel-identity > small")!.textContent).toBe("N2 嚴格版");
});

test("a member's face picker offers the slimes alone, under a swatch for each colour, with no tab that draws a picture", async () => {
  const panel = mount(); await flush();
  panel.el.querySelector<HTMLElement>('[data-det="avatar"]')!.click();
  const picker = document.querySelector<HTMLElement>("#app-popover")!;
  expect(picker.classList.contains("mb-avpop")).toBe(true);
  expect(picker.querySelectorAll("[data-slime-character], [data-slime-color]").length).toBeGreaterThan(0);
  expect(picker.querySelector("[data-avp-tab], [data-avp-pane], textarea, input")).toBeNull();
  const tabs = [...picker.querySelectorAll<HTMLElement>('[role="tab"]')];
  expect(tabs.map(tab => tab.dataset.slimeTab)).toEqual(["black", "brown", "red", "orange", "yellow", "green", "teal", "blue", "purple", "pink", "gray"]);
  expect(picker.querySelector("[data-slime-color]")).toBeNull();
  expect(tabs.filter(tab => tab.getAttribute("aria-selected") === "true")).toHaveLength(1);
});

test("a late routine response cannot replace the newly selected member's routines", async () => {
  const panel = mount();
  await flush();
  let resolve!: (value: { routines: Routine[] }) => void;
  api.routinesList.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  panel.refreshRoutines();
  current = 4;
  api.routinesList.mockResolvedValue({ routines: [{ ...ROUTINE, id: 10, member_id: 4, title: "Other member" }] });
  panel.showMember();
  await flush();
  resolve({ routines: [ROUTINE] });
  await flush();
  expect(panel.el.querySelector(".mb-rts")!.textContent).toContain("Other member");
  expect(panel.el.querySelector('[data-routine="9"]')).toBeNull();
});

test("a routine being read stays open when the list refreshes, and a failed refresh keeps the rows", async () => {
  const panel = mount();
  await flush();
  panel.el.querySelector<HTMLElement>('[data-det="routine-open"]')!.click();
  api.routinesList.mockResolvedValue({ routines: [] });
  panel.refreshRoutines();
  await flush();
  expect(document.querySelector(".mb-dialog.rv-dialog .rv-prompt")!.textContent).toBe(ROUTINE.prompt);
  document.querySelector<HTMLElement>('.rv-dialog [data-dlg="close"]')!.click();
  api.routinesList.mockResolvedValue({ routines: [ROUTINE] });
  panel.refreshRoutines();
  await flush();
  api.routinesList.mockRejectedValue(new Error("offline"));
  panel.refreshRoutines();
  await flush();
  expect(panel.el.querySelector('[data-routine="9"]')).not.toBeNull();
});

test("routines show their own switches, on for the active one only, and no ⋯ menu", async () => {
  api.routinesList.mockResolvedValue({ routines: [ROUTINE, { ...ROUTINE, id: 10, enabled: false }] });
  const panel = mount(); await flush();
  expect([...panel.el.querySelectorAll('[data-det="routine-toggle"]')].map(toggle => toggle.getAttribute("aria-checked"))).toEqual(["true", "false"]);
  expect(panel.el.querySelector('[data-det="routine-menu"]')).toBeNull();
});

test("訊息平台: a bot not set up is one row whose 設定 asks the member in its conversation; a connected one is its card; Raphael's too", async () => {
  const off = { connected: false, enabled: false, running: false, error: null, bot: null, allowed: [], pending: [], member_id: current, kind: "telegram", paired: false };
  api.memberMessagingStatus.mockImplementation(async (_id: number, platform?: string) => platform === "slack" ? { ...off, connected: true, enabled: true, running: true, bot: { username: "ada_slack" } } : off);
  const panel = mount(); await flush();
  expect(api.memberMessagingStatus).toHaveBeenCalledWith(current, undefined);
  expect(api.memberMessagingStatus).toHaveBeenCalledWith(current, "slack");
  const suggest = panel.el.querySelector<HTMLElement>(".mb-panel-suggest")!;
  expect(suggest.querySelector(".mb-dh")!.textContent).toBe("訊息平台");
  expect(suggest.querySelectorAll(".mb-dh")).toHaveLength(1);
  expect(suggest.querySelector("input")).toBeNull();
  expect(suggest.textContent).toContain("@ada_slack");
  expect([...suggest.querySelectorAll<HTMLElement>('[data-det="setup"]')].map((button) => button.dataset.intent)).toEqual(["setup-telegram", "setup-discord"]);
  suggest.querySelector<HTMLButtonElement>('[data-intent="setup-telegram"]')!.click(); await flush();
  expect(api.agentAskText).toHaveBeenCalledWith("幫我設定 Telegram", [], current, { intent: "setup-telegram" });
  api.telegramStatus.mockResolvedValue(off);
  api.messagingCall.mockResolvedValue(off);
  current = 0; panel.showMember(); await flush();
  expect(panel.el.querySelectorAll('.mb-panel-suggest [data-det="setup"]')).toHaveLength(3);
});

test("a routine's switch turns it on or off from the row without opening the editor", async () => {
  api.routinesList.mockResolvedValue({ routines: [{ ...ROUTINE, enabled: true }] });
  const panel = mount(); await flush();
  const toggle = panel.el.querySelector<HTMLButtonElement>('[data-det="routine-toggle"]')!;
  toggle.click();
  expect(api.routinesUpdate).toHaveBeenCalledWith(ROUTINE.id, { enabled: false });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(document.querySelector(".au-routine-dialog")).toBeNull();
});

describe("primary changes do not add face badges", () => {
  const withPrimary = (primary_id: number | null): MembersList => ({ ...LIST, team_context: { primary_id } as MembersList["team_context"] });
  test.each([0, 3])("member %s keeps its picture without a primary star", async id => {
    current = id;
    const panel = mount(); await flush();
    for (const primary of [id, 4, null]) {
      host.list = () => withPrimary(primary); panel.draw();
      expect(panel.el.querySelector('.mb-star')).toBeNull();
      expect(panel.el.querySelector(id === 0 ? '.mb-panel-identity > .av' : '.mb-panel-identity .mb-face-edit .av')).not.toBeNull();
    }
    if (id === 0) expect(panel.el.querySelector('.mb-panel-identity .mb-av-slime svg.slime')).not.toBeNull();
  });
});

describe("the computer lives in its own tab only", () => {
  test("Details has no computer row, heading or press, for any member", async () => {
    for (const id of [3, 0]) {
      current = id; const panel = mount(); await flush();
      const sections = [...panel.el.querySelectorAll('.mb-tab-body > section')].map(section => section.className);
      expect(sections).toEqual(['mb-panel-routines', 'mb-panel-suggest']);
      const body = panel.el.querySelector('.mb-tab-body')!;
      expect(body.querySelector('[class*="computer"], [data-det^="computer"], [data-k*="computer"], [data-computer-thumb]')).toBeNull();
      expect([...body.querySelectorAll('.mb-dh')].map(head => head.textContent)).not.toContain(t('members.panelTab.computer'));
      document.body.innerHTML = "";
    }
  });
  test("the third tab still opens the computer", async () => {
    const panel = mount(); await flush();
    expect([...panel.el.querySelectorAll<HTMLElement>('[data-det="tab"]')].map(tab => tab.dataset.tab)).toEqual(['details', 'library', 'computer']);
    panel.el.querySelector<HTMLElement>('[data-det="tab"][data-tab="computer"]')!.click();
    expect(panel.el.dataset.detailsTab).toBe('computer');
  });
});

describe("分析, the fourth tab 詳細分析 adds", () => {
  const REQUEST: ContextRequest = {
    at_ms: 1, model: "openai/gpt-6-luna", turn_id: 4, prompt: 60000, used: 62000,
    window: 200000, window_default: false, limit_share: 0.75, limit: 143856, conversation_limit: 24000, compactions: [],
    input: 5000, cache_read: 54000, cache_write: 1000, cache_write_long: 0, output: 2000, reasoning: 300,
    makeup: { estimated: true, system: 9000, tools: { builtin: 12000, connected: 3000 }, memory: 800, messages: 30000, tool_results: { web_search: 4000 } },
    history: [{ at_ms: 0, turn_id: 3, used: 30000, cache_read: 0 }, { at_ms: 1, turn_id: 4, used: 62000, cache_read: 54000 }],
  };
  const tabIds = (panel: ReturnType<typeof mount>): (string | undefined)[] => [...panel.el.querySelectorAll<HTMLElement>('[data-det="tab"]')].map(tab => tab.dataset.tab);
  const sectionShape = (panel: ReturnType<typeof mount>): string[] =>
    [...panel.el.querySelectorAll<HTMLElement>(".mb-tab-body > section")].map(section => [...section.children].map(node => node.matches(".mb-dh") ? "label" : node.matches(".mb-card") ? "card" : "other").join("+"));

  test("three tabs until 詳細分析 is on, then 分析 last at once, which the arrows and End reach, and off again Details", async () => {
    const panel = mount(); await flush();
    expect(tabIds(panel)).toEqual(['details', 'library', 'computer']);
    device = { detailed_analysis: true };
    window.dispatchEvent(new Event("raphael:device"));
    expect([...panel.el.querySelectorAll('[data-det="tab"]')].map(tab => tab.textContent)).toEqual(
      [t('members.panelTab.details'), t('members.panelTab.library'), t('members.panelTab.computer'), '分析']);
    const selected = () => panel.el.querySelector<HTMLElement>('.mb-tabs [aria-selected="true"]')!;
    selected().focus(); selected().dispatchEvent(new KeyboardEvent('keydown', {key:'End',bubbles:true}));
    expect([selected().dataset.tab, panel.el.dataset.detailsTab]).toEqual(['analysis', 'analysis']);
    selected().dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowRight',bubbles:true}));
    expect(selected().dataset.tab).toBe('details');
    selected().dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowLeft',bubbles:true}));
    expect(selected().dataset.tab).toBe('analysis');
    device = { detailed_analysis: false };
    window.dispatchEvent(new Event("raphael:device"));
    expect([tabIds(panel), selected().dataset.tab, panel.el.dataset.detailsTab]).toEqual([['details', 'library', 'computer'], 'details', 'details']);
  });

  test("分析 draws the context of the open conversation's last request: a wait, then none, then the reading, each a label over a card", async () => {
    device = { detailed_analysis: true };
    let reading: ContextRequest | null | undefined;
    const panel = mount(); await flush();
    host.context = () => reading;
    panel.select('analysis');
    expect(panel.el.querySelector('.mb-tab-body .mb-card-wait .spin')).not.toBeNull();
    reading = null; panel.refreshContext();
    expect(panel.el.querySelector('.mb-tab-body .mp-empty')!.textContent).toBe('這段對話還沒有請求紀錄');
    reading = REQUEST; panel.refreshContext();
    expect(panel.el.querySelector('.cx-sum')!.textContent).toBe('43%已用 6.2萬，上限 14.4萬 tokens');
    expect([...panel.el.querySelectorAll('.mb-tab-body .mb-dh')].map(head => head.textContent)).toEqual(['上下文', '上下文走勢', '這次請求']);
    expect(sectionShape(panel)).toEqual(['label+card', 'label+card', 'label+card']);
    expect(panel.el.querySelector('[data-det="cx-tools"], .cx-items')).toBeNull();
    expect(api.core.mock.calls.filter(([method]) => method === 'members.library')).toHaveLength(1);
  });

  test("the trend answers the pointer with the request under it", async () => {
    device = { detailed_analysis: true };
    const panel = mount(); await flush();
    host.context = () => REQUEST;
    panel.select('analysis');
    const chart = panel.el.querySelector<HTMLElement>('[data-k="cx-read-trend"]')!;
    chart.getBoundingClientRect = () => ({ left: 0, top: 0, width: 300, height: 160, right: 300, bottom: 160, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    chart.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 0, clientY: 80 }));
    const tip = panel.el.querySelector<HTMLElement>('.ua-tip')!;
    expect(tip.hidden).toBe(false);
    expect([...tip.querySelectorAll('li')].map(row => [row.getAttribute('data-s'), ...[...row.querySelectorAll('span, strong')].map(cell => cell.textContent)]))
      .toEqual([['1', '上下文', '30,000 · 21%'], ['3', '快取讀取', '0 · 0%'], ['limit', '上限', '143,856']]);
    expect(chart.getAttribute('aria-describedby')).toBe(tip.id);
  });
});

describe("Raphael's panel and the chief's", () => {
  const asChief = (): void => { host.list = () => ({ ...LIST, members: LIST.members.map(m => m.id === 3 ? { ...m, chief: true } : m), team_context: { primary_id: 3 } as MembersList["team_context"] }); };

  test("neither Raphael's panel nor the chief's lists conversations: each has the one, which the header opens", async () => {
    current = 3;
    const panel = mount(); await flush();
    asChief(); panel.draw(); await flush();
    expect(panel.el.querySelector('[data-slot="conversations"]')).toBeNull();
    current = 0; panel.showMember(); panel.draw(); await flush();
    expect(panel.el.querySelector('[data-slot="conversations"]')).toBeNull();
  });

  test("Raphael's face is only a face: no picture to change, no role, and a slime's panel keeps its picker", async () => {
    current = 0;
    let panel = mount(); await flush();
    expect(panel.el.querySelector('[data-det="avatar"], .mb-face-edit, .mb-face-pencil')).toBeNull();
    expect(panel.el.querySelector(".mb-panel-identity .mb-av-slime svg.slime")).not.toBeNull();
    expect(panel.el.querySelector(".mb-panel-identity small")).toBeNull();
    document.body.innerHTML = "";
    current = 3;
    panel = mount(); await flush();
    expect(panel.el.querySelector('[data-det="avatar"]')).not.toBeNull();
  });
});

describe("the panel's sections share one card pattern", () => {
  const sectionShape = (el: HTMLElement): string[] =>
    [...el.querySelectorAll<HTMLElement>(".mb-tab-body > section")].map(section => [...section.children].map(node => node.matches(".mb-dh") ? "label" : node.matches(".mb-card") ? "card" : `other:${node.className}`).join("+"));

  test("Details is a label over one card for the routines and one for the chat platforms", async () => {
    api.telegramStatus.mockResolvedValue({ connected: false });
    const panel = mount(); await flush();
    expect(sectionShape(panel.el)).toEqual(["label+card", "label+card"]);
    expect(panel.el.querySelector(".mb-panel-routines > .mb-card.mb-rts .mb-routine-row")).not.toBeNull();
    expect(panel.el.querySelector(".mb-panel-suggest > .mb-card.member-msg .sgroup")).not.toBeNull();
    expect(panel.el.querySelectorAll(".mb-tab-body > section > .sgroup, .mb-tab-body > section > .slist")).toHaveLength(0);
  });

  test("a failed routine's row keeps the check times on their own lines and gives its error at most two", async () => {
    const when = { app: "Gmail", event: { tool: "mcp:Gmail/messages", arguments: {}, items: "messages", id: "id" }, filter: { field: "sender", equals: "a@example.com" } };
    api.routinesList.mockResolvedValue({ routines: [{ ...ROUTINE, when, schedule: null, last_checked: 1, last_run: 1, last_error: "A long sentence about what failed" }] });
    const panel = mount(); await flush();
    const [, , times, error] = panel.el.querySelector(".mb-routine-row .mb-rt-main")!.children;
    expect([times.textContent!.split("\n").length, error.className, error.textContent]).toEqual([2, "mb-rt-error", "A long sentence about what failed"]);
    const css = readFileSync(join(__dirname, "member-panel.css"), "utf8").replace(/\r\n/g, "\n");
    expect(css).toContain(".mb-routine-row .mb-rt-main span { white-space: pre-line; overflow-wrap: anywhere; }");
    expect(css).toContain(".mb-routine-row .mb-rt-main > .mb-rt-error { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }");
  });

  test("an empty list, a failed read and a waiting read keep the card, so the section never changes shape", async () => {
    api.routinesList.mockResolvedValue({ routines: [] });
    let panel = mount(); await flush();
    expect(sectionShape(panel.el)[0]).toBe("label+card");
    expect(panel.el.querySelector(".mb-panel-routines > .mb-card.mp-empty")?.textContent).toBe(t("members.profile.noRoutines"));
    document.body.innerHTML = "";
    api.routinesList.mockRejectedValue(new Error("down"));
    panel = mount(); await flush();
    expect(sectionShape(panel.el)[0]).toBe("label+card");
    document.body.innerHTML = "";
    api.routinesList.mockReturnValue(new Promise(() => {}));
    panel = mount(); await flush();
    expect(sectionShape(panel.el)[0]).toBe("label+card");
    expect(panel.el.querySelector(".mb-panel-routines > .mb-card .spin")).not.toBeNull();
  });

  test("the Library's groups are the same label over the same card", async () => {
    const files = [{ id: "f1", title: "Notes.md", name: "Notes.md", kind: "document", at_ms: Date.now(), day: "2026-11-14" }];
    api.core.mockImplementation(async method => method === "members.library" ? { files, has_more: false } : {});
    const panel = mount(); await flush();
    panel.select("library"); await flush();
    const groups = [...panel.el.querySelectorAll<HTMLElement>(".lib-group")];
    expect(groups.length).toBeGreaterThan(0);
    for (const group of groups) expect([...group.children].map(node => node.matches(".mb-dh") ? "label" : node.matches(".mb-card.lib-card") ? "card" : "other")).toEqual(["label", "card"]);
  });

  test("the stylesheet gives every card one hairline frame, one side inset for its rows and its label, and each kind of row its height, and keeps no second list style", () => {
    const css = readFileSync(join(__dirname, "member-panel.css"), "utf8");
    const card = css.split(/\r?\n/).find(line => line.startsWith(".mb-det .mb-card {"))!;
    expect(card).toMatch(/overflow: hidden; border: var\(--hair\) solid var\(--mb-hair\); border-radius: var\(--r-lg\); background: var\(--rise\); \}$/);
    expect(card).not.toContain("padding");
    expect(css).toMatch(/^\.mb-det \{ --mb-row-pad: var\(--sp-3\); --mb-row-h: 38px; --mb-hair: var\(--row-line\);/m);
    expect(css).toMatch(/^\.mb-det \.lib-card\.mb-card \{ padding: var\(--sp-1\); \}$/m);
    const line = (selector: string) => css.split("\n").find(row => row.startsWith(selector + " {")) ?? "";
    expect(line(".mb-det")).toContain("--mb-mark-col: 22px; --mb-mark-gap: var(--sp-2); --mb-mark-inset: calc(11px - var(--hair)); --mb-word-inset: calc(var(--mb-mark-inset) + var(--mb-mark-col) + var(--mb-mark-gap));");
    expect(line(".mb-det .mb-rt.btn")).toContain("var(--mb-word-inset); text-align: left;");
    expect(line(".mb-det .mb-rt .routine-sentence > .i")).toContain("left: calc(var(--mb-mark-inset) + (var(--mb-mark-col) - 20px) / 2);");
    expect(line(".mb-det .member-msg .slist > .row")).toContain("var(--mb-word-inset); }");
    expect(line(".mb-det .member-msg .slist > .row:is(.msg-head, .msg-person)")).toContain("padding-left: var(--mb-mark-inset);");
    expect(line(".mb-det .member-msg :is(.msg-name, .msg-pair)")).toContain("gap: var(--mb-mark-gap);");
    for (const selector of [".mb-det .member-msg .slist > .note", ".mb-det .member-msg .sgroup > .foot"]) expect(line(selector), selector).toContain("var(--mb-word-inset)");
    expect(line(".lib-row.btn")).toContain("grid-template-columns: var(--mb-mark-col) minmax(0, 1fr); align-items: center; gap: var(--mb-mark-gap);");
    expect(line(".lib-row.btn")).toContain("padding: 0 var(--sp-2) 0 calc(var(--mb-mark-inset) - var(--sp-1));");
    expect(line(".lib-icon")).toContain("justify-self: center;");
    expect(css.split("\n").find(row => row.startsWith(".mb-det .mb-tab-body :is(section, .lib-group) > .mb-dh {"))).toContain("padding-inline: var(--mb-mark-inset); border-inline: var(--hair) solid transparent;");
    for (const selector of [".mb-routine-row", ".mb-det .member-msg .slist > .row"]) {
      const rule = css.split("\n").find(line => line.startsWith(selector + " {"));
      expect(rule, selector).toMatch(/--mb-row-pad/);
    }
    for (const [selector, height] of [[".mb-det .mb-card:is(.mp-empty, .mb-card-wait)", "57px"], [".mb-det .member-msg .slist > .row", "40px"], [".lib-row.btn", "36px"]] as const) {
      expect(css.split("\n").find(line => line.startsWith(selector + " {")), selector).toContain(`min-height: ${height};`);
    }
    expect(css.split("\n").find(line => line.startsWith(".mb-det .mb-rt.btn {"))).toMatch(/padding: calc\(var\(--sp-2\) \+ 2px\) [^;]*;[^}]*line-height: 18px;/);
    expect(css).not.toMatch(/\.mb-rts \{[^}]*color-mix/);
    expect(css).not.toMatch(/\.mp-empty \{[^}]*color-mix/);
    expect(css).not.toMatch(/\.lib-card \{/);
  });
});

describe("Raphael's panel", () => {
  test("keeps its Library tab, and lists its built-in routines with their switches, once and apart from its other routines, which no slime's panel has", async () => {
    let builtin: object[] = [
      { key: "brief", title: "今天的重點", schedule: { kind: "daily", time: "08:30" }, enabled: false, routine_id: 900 },
      { key: "patrol", title: "巡查", schedule: { kind: "every", hours: 3, from: "09:00", to: "22:00" }, enabled: true, routine_id: ROUTINE.id },
    ];
    api.core.mockImplementation(async (method: string) => {
      if (method === "proactive.builtin_set") builtin = [builtin[0]!, { ...builtin[1], enabled: false }];
      return method.startsWith("proactive.") ? { builtin } : {};
    });
    current = 0;
    const panel = mount(); await flush();
    const tabs = (): (string | undefined)[] => [...panel.el.querySelectorAll<HTMLElement>(".mb-tabs [data-tab]")].map(tab => tab.dataset.tab);
    expect(tabs()).toContain("details");
    expect(tabs()).toContain("library");
    const section = (): HTMLElement => panel.el.querySelector<HTMLElement>(".mb-panel-routines + .mb-panel-proactive")!;
    expect([...section().querySelectorAll("[data-rz-builtin]")].map(toggle => toggle.getAttribute("aria-checked"))).toEqual(["false", "true"]);
    expect(panel.el.querySelector(".mb-panel-limits, .rz-limit, input[type=\"number\"]")).toBeNull();
    expect([...panel.el.querySelectorAll(".mb-panel-proactive")].map(part => [...part.children].map(child => child.classList[0]))).toEqual([["mb-dh", "mb-rts"]]);
    expect(panel.el.querySelector(".mb-panel-routines")?.textContent).not.toContain(ROUTINE.title);
    section().querySelector<HTMLElement>('[data-rz-builtin="patrol"]')!.click(); await flush();
    expect(api.core).toHaveBeenCalledWith("proactive.builtin_set", { key: "patrol", enabled: false });
    expect(section().querySelector('[data-rz-builtin="patrol"]')?.getAttribute("aria-checked")).toBe("false");
    expect(panel.el.querySelector(".mb-panel-routines")?.textContent).not.toContain(ROUTINE.title);
    current = 3; panel.showMember(); await flush();
    expect(panel.el.querySelector(".mb-panel-proactive")).toBeNull();
    expect(tabs()).toContain("library");
  });
});

test("refused routine switches recover even when the confirmed panel is unchanged", async () => {
  const builtin = {key: "brief", title: "Brief", schedule: ROUTINE.schedule, prompt: "Read", enabled: true, routine_id: 12};
  current = 0;
  let refuse!: (error: Error) => void;
  const pending = () => new Promise((_, reject) => { refuse = reject; });
  api.core.mockImplementation(async method => method === "proactive.overview" ? {builtin: [builtin]} : method === "proactive.builtin_set" ? pending() : {});
  api.routinesUpdate.mockImplementation(pending);
  const panel = mount();
  await flush();
  for (const selector of ['[data-det="routine-toggle"]', '[data-rz-builtin="brief"]']) {
    const toggle = () => panel.el.querySelector<HTMLButtonElement>(selector)!;
    toggle().click();
    expect(toggle().disabled).toBe(true);
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    toggle().click();
    refuse(new Error("offline"));
    await flush();
    expect(toggle().disabled).toBe(false);
    expect(toggle().getAttribute("aria-checked")).toBe("true");
  }
  expect(api.routinesUpdate).toHaveBeenCalledOnce();
  expect(api.core.mock.calls.filter(([method]) => method === "proactive.builtin_set")).toHaveLength(1);
});

function libraryPicture(decode: () => Promise<void>) {
  const title = 'Sketch "A" & B.png', attachment_id = "a".repeat(32) + ".png";
  const files = [{id: "p", title, kind: "image", attachment_id, at_ms: Date.now(), day: "2026-12-24"}];
  resetMediaCache();
  vi.stubGlobal("IntersectionObserver", undefined);
  vi.stubGlobal("Image", class { naturalWidth = 20; naturalHeight = 10; decode = decode; });
  api.attachmentSource.mockResolvedValue("data:image/png;base64,AA==");
  api.core.mockImplementation(async method => method === "members.library" ? {files, has_more: false} : {});
  const panel = mount();
  panel.select("library");
  return {title, row: () => panel.el.querySelector<HTMLButtonElement>('[data-panel-file="p"]')!};
}

test("opening a Library picture gives the viewer and its image the file title", async () => {
  try {
    const {title, row} = libraryPicture(async () => {});
    await vi.waitFor(() => expect(row().querySelector("img")?.src).toBe("data:image/png;base64,AA=="));
    row().click();
    const viewer = document.querySelector(".media-lightbox")!;
    expect(viewer.getAttribute("aria-label")).toBe(title);
    expect(viewer.querySelector<HTMLImageElement>(".lb-img")!.alt).toBe(title);
    expect(api.attachmentSource).toHaveBeenCalledOnce();
  } finally {
    document.querySelector<HTMLButtonElement>(".lb-close")?.click();
    vi.unstubAllGlobals();
  }
});

test("a failed Library thumbnail shows its picture mark and Retry restores both pictures", async () => {
  try {
    const decode = vi.fn().mockRejectedValueOnce(Error()).mockRejectedValueOnce(Error()).mockResolvedValue(undefined);
    const {row} = libraryPicture(decode);
    await vi.waitFor(() => expect(row().querySelector(".lib-icon:not(.lib-thumb) .i")).toBeTruthy());
    expect(row().querySelector("img")?.hidden).toBe(true);
    row().click();
    const retry = document.querySelector<HTMLButtonElement>('[data-lb="retry"]')!;
    expect(retry.getAttribute("aria-busy")).toBe("true");
    await vi.waitFor(() => expect(retry.textContent).toContain(t("members.panelReadFailed")));
    retry.click();
    await vi.waitFor(() => expect(retry.isConnected).toBe(false));
    expect(document.querySelector(".lb-img")?.getAttribute("src")).toBe("data:image/png;base64,AA==");
    expect(row().querySelector(".lib-thumb img:not([hidden])")?.getAttribute("src")).toBe("data:image/png;base64,AA==");
    expect(row().querySelector(".lib-icon .i")).toBeNull();
    expect(api.openAttachment).not.toHaveBeenCalled();
    expect(decode).toHaveBeenCalledTimes(3);
  } finally {
    document.querySelector<HTMLButtonElement>(".lb-close")?.click();
    vi.unstubAllGlobals();
  }
});

test("each platform keeps the disclosure focused and its own switch never opens it", async () => {
  const linked = { connected: true, enabled: true, bot: { username: "sample" }, allowed: [{ user_id: "1", name: "A" }], pending: [] };
  api.memberMessagingStatus.mockResolvedValue(linked);
  api.memberMessagingSetEnabled.mockResolvedValue({ ...linked, enabled: false });
  const panel = mount();
  await flush();
  for (const kind of ["telegram", "slack", "discord"]) {
    const find = (selector: string) => panel.el.querySelector<HTMLButtonElement>(`[data-msg-kind="${kind}"] ${selector}`)!;
    const head = () => find('button[data-msg="expand"]');
    expect(head().getAttribute("aria-expanded")).toBe("false");
    head().focus();
    head().click();
    expect(document.activeElement).toBe(head());
    expect(head().getAttribute("aria-expanded")).toBe("true");
    expect(find('.msg-person [data-msg="disconnect"]')).not.toBeNull();
    expect(panel.el.querySelectorAll(".msg-person")).toHaveLength(1);
    find(".msg-head").click();
    expect(head().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(head());
    find('[role="switch"]').click();
    await flush();
    expect(api.memberMessagingSetEnabled).toHaveBeenLastCalledWith(current, false, kind === "telegram" ? undefined : kind);
    expect(head().getAttribute("aria-expanded")).toBe("false");
    expect(find('[role="switch"]').getAttribute("aria-checked")).toBe("false");
  }
});

test("an unknown first chat status offers Retry until the platform confirms setup is needed", async () => {
  api.memberMessagingStatus.mockImplementation(async (_id, kind) => {
    if (kind === "discord") throw new Error("offline");
    return kind === "slack" ? {} : null;
  });
  const panel = mount();
  await flush();
  const platforms = panel.el.querySelector(".member-msg")!;
  expect(platforms.querySelectorAll('[data-msg="retry"]')).toHaveLength(3);
  expect(platforms.querySelectorAll('[role="alert"]')).toHaveLength(3);
  expect(platforms.querySelector('[data-det="setup"], [role="switch"]')).toBeNull();
  api.memberMessagingStatus.mockResolvedValueOnce({connected: false, pending: []});
  platforms.querySelector<HTMLButtonElement>('[data-msg-kind="discord"] [data-msg="retry"]')!.click();
  await flush();
  expect(platforms.querySelectorAll('[data-msg="retry"]')).toHaveLength(2);
  expect(platforms.querySelector('[data-intent="setup-discord"]')).not.toBeNull();
});

test("a failed messaging read replaces stale setup or connection state and retries that platform alone", async () => {
  const off = {connected: false, enabled: false, bot: null, allowed: [], pending: []};
  const linked = {...off, connected: true, bot: {username: "sample"}};
  api.memberMessagingStatus.mockImplementation(async (_id, kind) => kind === "slack" ? linked : off);
  const panel = mount();
  await flush();
  expect(panel.el.textContent).toContain("@sample");
  api.memberMessagingStatus.mockImplementation(async (_id, kind) => {
    if (kind === "slack") throw new Error("offline");
    return off;
  });
  panel.refreshChannels();
  await flush();
  const slack = () => panel.el.querySelector<HTMLElement>('[data-msg-kind="slack"]')!;
  expect(slack().querySelector('[role="alert"]')!.textContent).toBe(t("msg.loadFailed", {p0: "Slack"}));
  expect(slack().querySelector('[data-det="setup"], [role="switch"]')).toBeNull();
  expect(panel.el.querySelectorAll('[data-det="setup"]')).toHaveLength(2);
  api.memberMessagingStatus.mockClear().mockResolvedValueOnce(linked);
  const retry = slack().querySelector<HTMLButtonElement>('[data-msg="retry"]')!;
  retry.click();
  retry.click();
  expect(slack().querySelector(".spin")).not.toBeNull();
  await flush();
  expect(api.memberMessagingStatus).toHaveBeenCalledExactlyOnceWith(3, "slack");
  expect(slack().textContent).toContain("@sample");
  expect(slack().querySelector("[role=alert]")).toBeNull();
});

test("returning after Analysis is turned off reads all three Details channels once", async () => {
  device = {detailed_analysis: true};
  api.memberMessagingStatus.mockResolvedValue({connected: false, pending: []});
  const panel = mount();
  await flush();
  panel.select("analysis");
  panel.el.hidden = true;
  panel.suspend();
  api.memberMessagingStatus.mockClear();
  device = {detailed_analysis: false};
  panel.draw();
  expect(api.memberMessagingStatus).not.toHaveBeenCalled();
  panel.el.hidden = false;
  panel.showMember(true);
  await flush();
  expect(panel.el.dataset.detailsTab).toBe("details");
  expect(api.memberMessagingStatus.mock.calls).toEqual([[3, undefined], [3, "slack"], [3, "discord"]]);
  expect(panel.el.querySelectorAll('[data-det="setup"]')).toHaveLength(3);
});
