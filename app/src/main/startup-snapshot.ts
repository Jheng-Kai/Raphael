import type { BrainSettings } from "./types";

export const SNAPSHOT_FORMAT = 1;
const FAMILY = "raphael.startup.";
const PREFIX = `${FAMILY}v${SNAPSHOT_FORMAT}.`;
const INDEX = `${PREFIX}index`;
export const DRAFT_STORAGE_KEY = "raphael.composer.drafts";
const removed = new Set<number>();
const draftOwner = (key: string): number => Number(/^member:(\d+):/.exec(key)?.[1]);
export const removedDraft = (key: string): boolean => removed.has(draftOwner(key));
const OWNER = "raphael.owner-profile";
export const SNAPSHOT_LIMIT = 800_000;
export const SNAPSHOT_KEEP = 24;
export const SNAPSHOT_TOTAL = 2_000_000;
const READS = new Set(["members.list", "rooms.list", "conversations.list", "agent.history.list"]);
const PAGED = ["after_id", "before_id", "around_id", "turn_ids"];

type Owner = Pick<BrainSettings, "owner_name" | "owner_photo">;

const VERSIONED = /^raphael\.startup\.\d[^ ]*?\.(?=(?:members\.list|rooms\.list|conversations\.list|agent\.history\.list) )/;
const VERSIONED_INDEX = /^raphael\.startup\.\d[^ ]*\.index$/;

let live = false;
let swept = false;
let adopted = false;

export const coreAnswered = (): void => { live = true; };
export const startupSnapshotsServed = (): boolean => !live;
export const resetStartupSnapshots = (): void => { live = false; swept = false; adopted = false; removed.clear(); };

function adoptVersioned(store: Storage): void {
  if (adopted) return;
  adopted = true;
  if (SNAPSHOT_FORMAT !== 1 || store.getItem(INDEX) !== null) return;
  const listed: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    const names = key && VERSIONED_INDEX.test(key) ? parse<unknown>(store.getItem(key)) : undefined;
    if (Array.isArray(names)) listed.push(...names.filter((name): name is string => typeof name === "string" && VERSIONED.test(name)));
  }
  const index: string[] = [];
  for (const key of listed) {
    const text = store.getItem(key), moved = key.replace(VERSIONED, PREFIX);
    store.removeItem(key);
    if (text !== null && index.length < SNAPSHOT_KEEP && !index.includes(moved) && put(store, moved, text)) index.push(moved);
  }
  put(store, INDEX, JSON.stringify(index));
}

function sweep(store: Storage): void {
  if (swept) return;
  swept = true;
  const stale: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (key?.startsWith(FAMILY) && !key.startsWith(PREFIX)) stale.push(key);
  }
  for (const key of stale) store.removeItem(key);
}

const kept = (method: string, params: object): boolean =>
  READS.has(method) && !(method === "agent.history.list" && PAGED.some(name => name in params));

const keyOf = (method: string, params: object): string => `${PREFIX}${method} ${JSON.stringify(params)}`;

function withoutPictures(this: unknown, key: string, value: unknown): unknown {
  if (key === "avatar_url") return undefined;
  if (key === "url" && this !== null && typeof this === "object" && "rev" in this && (this as { kind?: unknown }).kind === "image") return undefined;
  return value;
}

function storage(): Storage | null {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

function readIndex(store: Storage): string[] {
  try {
    const value: unknown = JSON.parse(store.getItem(INDEX) ?? "[]");
    return Array.isArray(value) ? value.filter((key): key is string => typeof key === "string" && key.startsWith(PREFIX)) : [];
  } catch { return []; }
}

function parse<T>(raw: string | null): T | undefined {
  if (!raw) return undefined;
  try { return JSON.parse(raw) as T; } catch { return undefined; }
}

function put(store: Storage, key: string, text: string): boolean {
  try { store.setItem(key, text); return true; } catch { return false; }
}

export function recall<T>(method: string, params: object): T | undefined {
  if (live || !kept(method, params)) return undefined;
  const store = storage();
  if (!store) return undefined;
  adoptVersioned(store);
  return parse<T>(store.getItem(keyOf(method, params)));
}

function newestTurnsThatFit(answer: unknown): string | undefined {
  const page = answer as { turns?: unknown } | null;
  if (!page || typeof page !== "object" || !Array.isArray(page.turns)) return undefined;
  const turns = page.turns as Array<{ id?: unknown }>;
  const id = (turn: { id?: unknown }): number => typeof turn.id === "number" ? turn.id : -Infinity;
  const trimmed = { ...page, trimmed: true };
  let room = SNAPSHOT_LIMIT - JSON.stringify({ ...trimmed, turns: [] }, withoutPictures).length + 1;
  const fit = new Set<object>();
  for (const turn of [...turns].sort((a, b) => id(b) - id(a))) {
    room -= JSON.stringify(turn, withoutPictures).length + 1;
    if (room < 0) break;
    fit.add(turn);
  }
  return fit.size ? JSON.stringify({ ...trimmed, turns: turns.filter(turn => fit.has(turn)) }, withoutPictures) : undefined;
}

function roster(answer: unknown): Set<number> | undefined {
  const members = (answer as { members?: unknown } | null)?.members;
  if (!Array.isArray(members) || !members.every(member => Number.isSafeInteger(member?.id))) return;
  const ids = new Set<number>(members.map(member => member.id));
  return ids.has(0) ? ids : undefined;
}

function pruneMembers(store: Storage, missing: (id: number) => boolean): void {
  const stale = new Set<string>();
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (!key?.startsWith(PREFIX)) continue;
    const space = key.indexOf(" ");
    const method = key.slice(PREFIX.length, space);
    if (method === "members.list") {
      const ids = roster(parse(store.getItem(key)));
      if (ids) for (const id of ids) if (missing(id)) stale.add(key);
    } else if (method === "agent.history.list" || method === "conversations.list") {
      const params = parse<{ member_id?: number }>(key.slice(space + 1));
      if (typeof params?.member_id === "number" && missing(params.member_id)) stale.add(key);
    }
  }
  for (const key of stale) store.removeItem(key);
  if (stale.size) put(store, INDEX, JSON.stringify(readIndex(store).filter(key => !stale.has(key))));
  const drafts = parse<Record<string, unknown>>(store.getItem(DRAFT_STORAGE_KEY));
  if (!drafts || typeof drafts !== "object" || Array.isArray(drafts)) return;
  const gone = Object.keys(drafts).filter(key => missing(draftOwner(key)));
  if (!gone.length) return;
  for (const key of gone) delete drafts[key];
  if (Object.keys(drafts).length) put(store, DRAFT_STORAGE_KEY, JSON.stringify(drafts));
  else store.removeItem(DRAFT_STORAGE_KEY);
}

export function remember(method: string, params: object, answer: unknown): void {
  const deleted = method === "members.delete" && (answer as { deleted?: boolean } | null)?.deleted === true
    && "id" in params && typeof params.id === "number" ? params.id : undefined;
  if (deleted === undefined && !kept(method, params)) return;
  if ("member_id" in params && typeof params.member_id === "number" && removed.has(params.member_id)) return;
  const store = storage();
  if (!store) return;
  adoptVersioned(store);
  sweep(store);
  if (deleted !== undefined) {
    removed.add(deleted);
    pruneMembers(store, id => id === deleted);
    return;
  }
  if (method === "members.list" && !("panel_member_id" in params)) {
    const ids = roster(answer);
    if (ids) {
      for (const id of ids) removed.delete(id);
      pruneMembers(store, id => {
        if (!Number.isSafeInteger(id) || ids.has(id)) return false;
        removed.add(id);
        return true;
      });
    }
  }
  const key = keyOf(method, params);
  let text: string | undefined;
  try { text = JSON.stringify(answer, withoutPictures); } catch { text = undefined; }
  if (text !== undefined && text.length > SNAPSHOT_LIMIT && method === "agent.history.list") {
    try { text = newestTurnsThatFit(answer); } catch { text = undefined; }
  }
  let index = readIndex(store).filter(other => other !== key);
  if (text === undefined || text.length > SNAPSHOT_LIMIT) {
    store.removeItem(key);
    put(store, INDEX, JSON.stringify(index));
    return;
  }
  let room = SNAPSHOT_TOTAL - text.length;
  index = [key, ...index.filter((other, place) => {
    const size = store.getItem(other)?.length ?? 0, stays = place + 1 < SNAPSHOT_KEEP && size <= room;
    if (stays) room -= size; else store.removeItem(other);
    return stays;
  })];
  while (!put(store, key, text)) {
    const old = index.length > 1 ? index.pop() : undefined;
    if (old === undefined) { index.shift(); break; }
    store.removeItem(old);
  }
  put(store, INDEX, JSON.stringify(index));
}

export function recallOwner(): Owner | undefined {
  const owner = parse<Owner>(storage()?.getItem(OWNER) ?? null);
  return owner && typeof owner === "object" ? owner : undefined;
}

export function rememberOwner(settings: Owner): void {
  const store = storage();
  if (!store) return;
  const text = JSON.stringify({ owner_name: settings.owner_name, owner_photo: settings.owner_photo });
  if (text.length > SNAPSHOT_LIMIT || !put(store, OWNER, text)) store.removeItem(OWNER);
}
