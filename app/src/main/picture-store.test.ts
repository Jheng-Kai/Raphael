import { expect, test } from "vitest";
import { pictureStore } from "./picture-store";

type Handler = (() => void) | null;
interface FakeRequest<T> { result: T; error: Error | null; onsuccess: Handler; onerror: Handler; onupgradeneeded?: Handler; onblocked?: Handler }

function request<T>(work: () => T, fail = false): FakeRequest<T> {
  const asked: FakeRequest<T> = { result: undefined as T, error: null, onsuccess: null, onerror: null };
  queueMicrotask(() => {
    if (fail) { asked.error = new Error("no"); asked.onerror?.(); return; }
    asked.result = work();
    asked.onsuccess?.();
  });
  return asked;
}

function fakeFactory(options: { failOpen?: boolean } = {}): { factory: IDBFactory; tables: Map<string, Map<string, unknown>>; opened: () => number } {
  const tables = new Map<string, Map<string, unknown>>();
  let opens = 0;
  const db = {
    createObjectStore(name: string) { tables.set(name, new Map()); },
    transaction(name: string) {
      const table = tables.get(name)!;
      return { objectStore: () => ({
        get: (key: string) => request(() => table.get(key)),
        put: (value: unknown, key: string) => request(() => { table.set(key, value); return key; }),
      }) };
    },
  };
  const factory = {
    open() {
      opens++;
      const opening = request(() => db, options.failOpen) as FakeRequest<typeof db>;
      queueMicrotask(() => { if (!options.failOpen && !tables.size) { opening.result = db; opening.onupgradeneeded?.(); } });
      return opening;
    },
  } as unknown as IDBFactory;
  return { factory, tables, opened: () => opens };
}

test("no browser database: no store, and the pictures come from the core as before", () => {
  expect(pictureStore(undefined)).toBeNull();
});

test("a picture put under its slot is read back with its revision, and a newer one replaces it", async () => {
  const { factory, tables, opened } = fakeFactory();
  const store = pictureStore(factory)!;
  expect(await store.get("avatar:1")).toBeUndefined();
  await store.put("avatar:1", { rev: "a1", url: "data:one" });
  expect(await store.get("avatar:1")).toEqual({ rev: "a1", url: "data:one" });
  await store.put("avatar:1", { rev: "a2", url: "data:two" });
  expect(await store.get("avatar:1")).toEqual({ rev: "a2", url: "data:two" });
  expect(tables.get("pictures")!.size).toBe(1);
  expect(opened()).toBe(1);
});

test("a database that does not open fails each read, and the next read tries to open it again", async () => {
  const { factory, opened } = fakeFactory({ failOpen: true });
  const store = pictureStore(factory)!;
  await expect(store.get("avatar:1")).rejects.toThrow();
  await expect(store.get("avatar:1")).rejects.toThrow();
  expect(opened()).toBe(2);
});
