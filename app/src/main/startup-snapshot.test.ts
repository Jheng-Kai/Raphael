// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PictureStore, StoredPicture } from "./picture-store";

const { invoke, handlers } = vi.hoisted(() => ({ invoke: vi.fn(), handlers: [] as Array<(event: { type: string }) => void> }));
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: class { constructor(handler: (event: { type: string }) => void) { handlers.push(handler); } } }));

type Api = typeof import("./api");
type Snapshot = typeof import("./startup-snapshot");
let api: Api;
let snapshot: Snapshot;

const roster = () => ({ members: [
  { id: 1, name: "Moss", avatar_rev: "a1", cover: { kind: "image", rev: "c1", position: 40 } },
  { id: 2, name: "Fern", avatar: "slime:green" },
], groups: [] });

const asked = (method: string): number => invoke.mock.calls.filter(([command, args]) => command === "core_call" && args?.method === method).length;

function memoryPictures(entries: Record<string, StoredPicture> = {}): PictureStore {
  const kept = new Map(Object.entries(entries));
  return { get: async slot => kept.get(slot), put: async (slot, picture) => { kept.set(slot, picture); } };
}

async function newWindow(pictures: PictureStore | null = null): Promise<void> {
  vi.resetModules();
  handlers.length = 0;
  api = await import("./api");
  snapshot = await import("./startup-snapshot");
  (await import("./member-pictures")).usePictureStore(pictures);
}

beforeEach(async () => {
  localStorage.clear();
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args?: { method?: string; params?: { kind?: string } }) => {
    if (command !== "core_call") return undefined;
    if (args?.method === "members.list") return roster();
    if (args?.method === "members.picture") return args.params?.kind === "cover" ? { rev: "c1", url: "data:cover" } : { rev: "a1", url: "data:avatar" };
    if (args?.method === "rooms.list") return { rooms: [{ id: 3, name: "Desk" }] };
    if (args?.method === "agent.history.list") return { turns: [{ id: 9, text: "hello" }] };
    if (args?.method === "settings.get") return { settings: { owner_name: "Ann" } };
    return {};
  });
  await newWindow();
});

afterEach(() => { vi.useRealTimers(); });

test("the next window draws the roster, rooms and newest page it last read before the core answers, and asks the core for none of them", async () => {
  await api.membersList("en");
  await api.roomsList();
  await api.agentHistoryList({ limit: 50, member_id: 1 });
  const stored = memoryPictures({ "avatar:1": { rev: "a1", url: "data:avatar" }, "cover:1": { rev: "c1", url: "data:cover" } });
  await newWindow(stored);
  invoke.mockClear();

  const list = await api.membersList("en");
  expect(list.members.map(member => member.name)).toEqual(["Moss", "Fern"]);
  expect(list.members[0]!.avatar_url).toBe("data:avatar");
  expect(list.members[0]!.cover).toMatchObject({ kind: "image", url: "data:cover", position: 40 });
  expect((await api.roomsList()).rooms).toEqual([{ id: 3, name: "Desk" }]);
  expect((await api.agentHistoryList({ limit: 50, member_id: 1 })).turns).toEqual([{ id: 9, text: "hello" }]);
  expect(invoke).not.toHaveBeenCalled();
});

test("pictures are not kept in the snapshot, and a picture the store does not hold leaves the silhouette until the core answers", async () => {
  await api.membersList("en");
  const text = Object.keys(localStorage).map(key => localStorage.getItem(key)).join("");
  expect(text).not.toContain("data:avatar");
  expect(text).not.toContain("data:cover");
  await newWindow(memoryPictures());
  invoke.mockClear();
  const list = await api.membersList("en");
  expect(list.members[0]!.avatar_url).toBeUndefined();
  expect(list.members[0]!.cover).toMatchObject({ kind: "image", url: "" });
  expect(invoke).not.toHaveBeenCalled();
});

test("once the core has answered anything, or said it is ready, every read goes to the core again", async () => {
  await api.membersList("en");
  await newWindow();
  invoke.mockClear();
  await api.settingsGet();
  await api.membersList("en");
  expect(asked("members.list")).toBe(1);

  await newWindow();
  invoke.mockClear();
  await api.subscribeMainEvents(() => {});
  handlers[0]!({ type: "CoreReady" });
  await api.membersList("en");
  expect(asked("members.list")).toBe(1);
});

test("settings, other languages, other conversations and earlier or later pages are never answered from the snapshot", async () => {
  await api.membersList("en");
  await api.settingsGet();
  await api.agentHistoryList({ limit: 50, member_id: 1 });
  const reads: Array<[string, () => Promise<unknown>]> = [
    ["settings.get", () => api.settingsGet()],
    ["members.list", () => api.membersList("zh-TW")],
    ["agent.history.list", () => api.agentHistoryList({ limit: 50, member_id: 2 })],
    ["agent.history.list", () => api.agentHistoryList({ limit: 50, member_id: 1, before_id: 9 })],
    ["agent.history.list", () => api.agentHistoryList({ limit: 50, member_id: 1, around_id: 9 })],
    ["agent.history.list", () => api.agentHistoryList({ limit: 50, member_id: 1, after_id: 9, turn_ids: [] })],
  ];
  for (const [method, read] of reads) {
    await newWindow();
    invoke.mockClear();
    await read();
    expect(asked(method)).toBe(1);
  }
});

test("a window served from the snapshot hears that the core is ready even when the event never comes", async () => {
  await api.membersList("en");
  await newWindow();
  vi.useFakeTimers();
  const events: string[] = [];
  await api.subscribeMainEvents(event => events.push(event.type));
  await api.membersList("en");
  await api.settingsGet();
  expect(events).toEqual([]);
  await vi.advanceTimersByTimeAsync(api.READY_GRACE_MS);
  expect(events).toEqual(["CoreReady"]);
});

test("a ready event that comes in time is the only one the window hears", async () => {
  await api.membersList("en");
  await newWindow();
  vi.useFakeTimers();
  const events: string[] = [];
  await api.subscribeMainEvents(event => events.push(event.type));
  await api.membersList("en");
  await api.settingsGet();
  handlers[0]!({ type: "CoreReady" });
  await vi.advanceTimersByTimeAsync(api.READY_GRACE_MS * 2);
  expect(events).toEqual(["CoreReady"]);
});

test("an answer too large for the snapshot is not kept, and only the newest reads are kept", async () => {
  snapshot.remember("rooms.list", {}, { rooms: "x".repeat(snapshot.SNAPSHOT_LIMIT) });
  expect(snapshot.recall("rooms.list", {})).toBeUndefined();
  for (let id = 0; id < snapshot.SNAPSHOT_KEEP + 3; id++) snapshot.remember("conversations.list", { member_id: id }, { conversations: [id] });
  expect(snapshot.recall("conversations.list", { member_id: 0 })).toBeUndefined();
  expect(snapshot.recall("conversations.list", { member_id: snapshot.SNAPSHOT_KEEP + 2 })).toEqual({ conversations: [snapshot.SNAPSHOT_KEEP + 2] });
  expect(Object.keys(localStorage).filter(key => key.includes(".conversations.list "))).toHaveLength(snapshot.SNAPSHOT_KEEP);
});

test("the kept copies leave room for typed words: the newest pages that fit together stay, and the small lists with them", async () => {
  const store = quotaStorage(2_621_440);
  vi.stubGlobal("localStorage", store);
  try {
    await newWindow();
    const page = (id: number): object => ({ limit: 50, member_id: id });
    snapshot.remember("rooms.list", {}, { rooms: [{ id: 3 }] });
    for (const id of [1, 2, 3, 4]) snapshot.remember("agent.history.list", page(id), { turns: [{ id, text: "x".repeat(700_000) }] });
    expect([1, 2, 3, 4].filter(id => snapshot.recall("agent.history.list", page(id)))).toEqual([3, 4]);
    expect(snapshot.recall("rooms.list", {})).toEqual({ rooms: [{ id: 3 }] });
    const { readDraftWords, writeDraftWords } = await import("./composer-drafts");
    writeDraftWords("member:1:1", { text: "y".repeat(600_000) });
    expect(readDraftWords("member:1:1")?.text).toHaveLength(600_000);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("after an update the next window still draws what the last version kept, before the core answers", async () => {
  await api.membersList("en");
  await api.agentHistoryList({ limit: 50, member_id: 1 });
  vi.doMock("../../package.json", () => ({ version: "99.0.0", default: { version: "99.0.0" } }));
  try {
    await newWindow();
    invoke.mockClear();
    expect((await api.membersList("en")).members.map(member => member.name)).toEqual(["Moss", "Fern"]);
    expect((await api.agentHistoryList({ limit: 50, member_id: 1 })).turns).toEqual([{ id: 9, text: "hello" }]);
    expect(invoke).not.toHaveBeenCalled();
  } finally {
    vi.doUnmock("../../package.json");
  }
});

test("what the app kept under its version, before the snapshot had a format number, is drawn by the first window of this format and then moved", async () => {
  localStorage.setItem('raphael.startup.2.17.0.members.list {"ui_language":"en"}', JSON.stringify(roster()));
  localStorage.setItem("raphael.startup.2.17.0.index", JSON.stringify(['raphael.startup.2.17.0.members.list {"ui_language":"en"}']));
  await newWindow();
  invoke.mockClear();
  expect((await api.membersList("en")).members.map(member => member.name)).toEqual(["Moss", "Fern"]);
  expect(asked("members.list")).toBe(0);
  await api.settingsGet();
  await api.roomsList();
  const ours = `raphael.startup.v${snapshot.SNAPSHOT_FORMAT}.`;
  expect(Object.keys(localStorage).filter(key => key.startsWith("raphael.startup.2.17.0."))).toEqual([]);
  expect(Object.keys(localStorage).filter(key => key.startsWith(ours)).sort()).toEqual([`${ours}index`, `${ours}members.list {"ui_language":"en"}`, `${ours}rooms.list {}`]);
});

test("what was kept in another snapshot format is never drawn, and is removed once this format keeps its own", async () => {
  localStorage.setItem('raphael.startup.v0.members.list {"ui_language":"en"}', JSON.stringify(roster()));
  localStorage.setItem("raphael.startup.v0.index", "[]");
  await newWindow();
  const ours = `raphael.startup.v${snapshot.SNAPSHOT_FORMAT}.`;
  await api.membersList("en");
  expect(asked("members.list")).toBe(1);
  expect(Object.keys(localStorage).filter(key => key.startsWith("raphael.startup.v0."))).toEqual([]);
  expect(Object.keys(localStorage).some(key => key.startsWith(`${ours}members.list`))).toBe(true);
});

test("a newest page too large for the snapshot keeps its newest turns that fit, in their order, and a page whose newest turn alone is too large is not kept", () => {
  const big = (id: number) => ({ id, text: "x".repeat(Math.floor(snapshot.SNAPSHOT_LIMIT / 3)) });
  const page = { turns: [big(14), big(13), big(12), big(11)], pending_questions: [] };
  snapshot.remember("agent.history.list", { limit: 50, member_id: 1 }, page);
  const kept = snapshot.recall<typeof page>("agent.history.list", { limit: 50, member_id: 1 });
  expect(kept?.turns.map(turn => turn.id)).toEqual([14, 13]);
  expect(kept?.pending_questions).toEqual([]);
  const oldestFirst = { turns: [big(21), big(22), big(23)] };
  snapshot.remember("agent.history.list", { limit: 50, member_id: 2 }, oldestFirst);
  expect(snapshot.recall<typeof oldestFirst>("agent.history.list", { limit: 50, member_id: 2 })?.turns.map(turn => turn.id)).toEqual([22, 23]);
  for (const key of Object.keys(localStorage)) expect(localStorage.getItem(key)!.length).toBeLessThanOrEqual(snapshot.SNAPSHOT_LIMIT);
  snapshot.remember("agent.history.list", { limit: 50, member_id: 3 }, { turns: [{ id: 5, text: "x".repeat(snapshot.SNAPSHOT_LIMIT) }] });
  expect(snapshot.recall("agent.history.list", { limit: 50, member_id: 3 })).toBeUndefined();
});

test("a trimmed page says it was trimmed, and a newest turn that fills the limit exactly is kept", () => {
  const shell = JSON.stringify({ turns: [{ id: 2, text: "" }], trimmed: true }).length;
  const newest = { id: 2, text: "x".repeat(snapshot.SNAPSHOT_LIMIT - shell) };
  snapshot.remember("agent.history.list", { limit: 50, member_id: 4 }, { turns: [newest, { id: 1, text: "y" }] });
  const kept = snapshot.recall<{ turns: Array<{ id: number }>; trimmed?: boolean }>("agent.history.list", { limit: 50, member_id: 4 });
  expect(kept?.turns.map(turn => turn.id)).toEqual([2]);
  expect(kept?.trimmed).toBe(true);
  snapshot.remember("agent.history.list", { limit: 50, member_id: 5 }, { turns: [{ id: 3, text: "small" }] });
  expect(snapshot.recall("agent.history.list", { limit: 50, member_id: 5 })).toEqual({ turns: [{ id: 3, text: "small" }] });
});

function quotaStorage(limit: number): Storage {
  const items = new Map<string, string>();
  const used = (): number => [...items].reduce((sum, [key, value]) => sum + key.length + value.length, 0);
  return {
    get length() { return items.size; },
    key: index => [...items.keys()][index] ?? null,
    getItem: key => items.get(key) ?? null,
    setItem(key, value) {
      const before = items.get(key);
      items.set(key, String(value));
      if (used() <= limit) return;
      if (before === undefined) items.delete(key); else items.set(key, before);
      throw new DOMException("full", "QuotaExceededError");
    },
    removeItem: key => { items.delete(key); },
    clear: () => items.clear(),
  };
}

test("an update moves what the last version kept in its order, newest first, when the storage has no room for two copies", async () => {
  const old = "raphael.startup.2.17.0.";
  const page = `${old}agent.history.list {"limit":50,"member_id":1}`, people = `${old}members.list {"ui_language":"en"}`;
  const lists = Array.from({ length: snapshot.SNAPSHOT_KEEP - 2 }, (_, id) => `${old}conversations.list {"member_id":${id}}`);
  const store = quotaStorage(1_000_000);
  store.setItem(page, JSON.stringify({ turns: [{ id: 9, text: "x".repeat(700_000) }] }));
  store.setItem(people, JSON.stringify(roster()));
  for (const name of [...lists].reverse()) store.setItem(name, JSON.stringify({ conversations: [] }));
  store.setItem(`${old}index`, JSON.stringify([page, people, ...lists]));
  vi.stubGlobal("localStorage", store);
  try {
    await newWindow();
    invoke.mockClear();
    expect((await api.agentHistoryList({ limit: 50, member_id: 1 })).turns.map(turn => turn.id)).toEqual([9]);
    expect((await api.membersList("en")).members.map(member => member.name)).toEqual(["Moss", "Fern"]);
    expect(invoke).not.toHaveBeenCalled();
    await api.settingsGet();
    await api.roomsList();
    const ours = `raphael.startup.v${snapshot.SNAPSHOT_FORMAT}.`;
    const keys = Array.from({ length: store.length }, (_, index) => store.key(index)!);
    expect(keys.filter(key => key.startsWith(old))).toEqual([]);
    expect(store.getItem(`${ours}conversations.list {"member_id":0}`)).not.toBeNull();
    expect(store.getItem(`${ours}conversations.list {"member_id":${snapshot.SNAPSHOT_KEEP - 3}}`)).toBeNull();
    expect(store.getItem(`${ours}rooms.list {}`)).not.toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("the owner's name and photo are kept for the next window", () => {
  snapshot.rememberOwner({ owner_name: "Ann", owner_photo: "data:me" });
  expect(snapshot.recallOwner()).toEqual({ owner_name: "Ann", owner_photo: "data:me" });
});
