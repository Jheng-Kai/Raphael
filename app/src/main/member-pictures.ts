import type { Member } from "./types";
import { pictureStore, type PictureStore } from "./picture-store";

type Kind = "avatar" | "cover";
type Read = (method: string, params: object) => Promise<unknown>;
type Find = (kind: Kind, id: number, rev: string) => Promise<string | null>;

const shown = new Map<string, string>();
const reading = new Map<string, Promise<string | null>>();
const latest = new Map<string, string>();
let store: PictureStore | null = pictureStore();

const STORE_WAIT_MS = 2_000;
const PICTURE_WAIT_MS = 4_000;

const slot = (kind: Kind, id: number): string => `${kind}:${id}`;

function within<T>(ms: number, work: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export function usePictureStore(next: PictureStore | null): void {
  store = next;
}

function keep(kind: Kind, id: number, rev: string, url: string): void {
  shown.set(`${slot(kind, id)}:${rev}`, url);
  const before = latest.get(slot(kind, id));
  if (before && before !== rev) shown.delete(`${slot(kind, id)}:${before}`);
  latest.set(slot(kind, id), rev);
}

async function stored(kind: Kind, id: number, rev: string): Promise<string | null> {
  const known = shown.get(`${slot(kind, id)}:${rev}`);
  if (known !== undefined) return known;
  try {
    const picture = store && await within(STORE_WAIT_MS, store.get(slot(kind, id)));
    if (!picture || picture.rev !== rev || !picture.url) return null;
    keep(kind, id, rev, picture.url);
    return picture.url;
  } catch {
    return null;
  }
}

async function pictureOf(read: Read, kind: Kind, id: number, rev: string): Promise<string | null> {
  const key = `${slot(kind, id)}:${rev}`;
  const known = shown.get(key);
  if (known !== undefined) return known;
  const under = reading.get(key);
  if (under) return under;
  const task = (async (): Promise<string | null> => {
    try {
      const kept = await stored(kind, id, rev);
      if (kept !== null) return kept;
      const answer = await read("members.picture", { id, kind }) as { rev: string | null; url: string | null };
      if (!answer?.url || !answer.rev) return null;
      keep(kind, id, answer.rev, answer.url);
      void store?.put(slot(kind, id), { rev: answer.rev, url: answer.url }).catch(() => undefined);
      return answer.url;
    } catch {
      return null;
    } finally {
      reading.delete(key);
    }
  })();
  const answer = within(PICTURE_WAIT_MS, task);
  reading.set(key, answer);
  return answer;
}

async function fillWith(find: Find, answer: unknown): Promise<void> {
  const holder = answer as { members?: unknown; member?: unknown } | null;
  if (!holder || typeof holder !== "object") return;
  const members = [...(Array.isArray(holder.members) ? holder.members : []), ...(holder.member ? [holder.member] : [])] as Member[];
  const work: Promise<void>[] = [];
  for (const member of members) {
    if (!member || typeof member.id !== "number") continue;
    if (member.avatar_rev) {
      const rev = member.avatar_rev;
      work.push(find("avatar", member.id, rev).then(url => { if (url) member.avatar_url = url; else delete member.avatar_url; }));
    }
    const cover = member.cover;
    if (cover?.kind === "image" && cover.rev) {
      work.push(find("cover", member.id, cover.rev).then(url => { cover.url = url ?? ""; }));
    }
  }
  await Promise.all(work);
}

export function fillPictures(read: Read, answer: unknown): Promise<void> {
  return fillWith((kind, id, rev) => pictureOf(read, kind, id, rev), answer);
}

export function fillPicturesFromStore(answer: unknown): Promise<void> {
  return fillWith(stored, answer);
}

export function forgetPictures(): void {
  shown.clear(); reading.clear(); latest.clear();
}
