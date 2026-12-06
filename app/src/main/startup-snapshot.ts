import type { BrainSettings } from "./types";

export const SNAPSHOT_FORMAT = 1;
const FAMILY = "raphael.startup.";
const PREFIX = `${FAMILY}v${SNAPSHOT_FORMAT}.`;
const INDEX = `${PREFIX}index`;
const OWNER = "raphael.owner-profile";
export const SNAPSHOT_LIMIT = 800_000;
export const SNAPSHOT_KEEP = 24;
const READS = new Set(["members.list", "rooms.list", "conversations.list", "agent.history.list"]);
const PAGED = ["after_id", "before_id", "around_id", "turn_ids"];

type Owner = Pick<BrainSettings, "owner_name" | "owner_photo">;

const VERSIONED = /^raphael\.startup\.\d[^ ]*?\.(?=(?:members\.list|rooms\.list|conversations\.list|agent\.history\.list) )/;

let live = false;
let swept = false;
let adopted = false;

export const coreAnswered = (): void => { live = true; };
export const startupSnapshotsServed = (): boolean => !live;
export const resetStartupSnapshots = (): void => { live = false; swept = false; adopted = false; };

function adoptVersioned(store: Storage): void {
  if (adopted) return;
  adopted = true;
  if (store.getItem(INDEX) !== null) return;
  const moved: Array<[string, string]> = [];
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    const text = key && VERSIONED.test(key) ? store.getItem(key) : null;
    if (key && text !== null) moved.push([key.replace(VERSIONED, PREFIX), text]);
  }
  const index = moved.slice(0, SNAPSHOT_KEEP).filter(([key, text]) => put(store, key, text)).map(([key]) => key);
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
  let room = SNAPSHOT_LIMIT - JSON.stringify({ ...page, turns: [] }, withoutPictures).length;
  const fit = new Set<object>();
  for (const turn of [...turns].sort((a, b) => id(b) - id(a))) {
    room -= JSON.stringify(turn, withoutPictures).length + 1;
    if (room < 0) break;
    fit.add(turn);
  }
  return fit.size ? JSON.stringify({ ...page, turns: turns.filter(turn => fit.has(turn)) }, withoutPictures) : undefined;
}

export function remember(method: string, params: object, answer: unknown): void {
  if (!kept(method, params)) return;
  const store = storage();
  if (!store) return;
  adoptVersioned(store);
  sweep(store);
  const key = keyOf(method, params);
  let text: string | undefined;
  try { text = JSON.stringify(answer, withoutPictures); } catch { text = undefined; }
  if (text !== undefined && text.length > SNAPSHOT_LIMIT && method === "agent.history.list") {
    try { text = newestTurnsThatFit(answer); } catch { text = undefined; }
  }
  const index = readIndex(store).filter(other => other !== key);
  if (text === undefined || text.length > SNAPSHOT_LIMIT) {
    store.removeItem(key);
    put(store, INDEX, JSON.stringify(index));
    return;
  }
  index.unshift(key);
  for (const old of index.splice(SNAPSHOT_KEEP)) store.removeItem(old);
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
