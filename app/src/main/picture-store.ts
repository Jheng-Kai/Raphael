export interface StoredPicture { rev: string; url: string }

export interface PictureStore {
  get(slot: string): Promise<StoredPicture | undefined>;
  put(slot: string, picture: StoredPicture): Promise<void>;
}

const NAME = "raphael-pictures";
const TABLE = "pictures";

const isPicture = (value: unknown): value is StoredPicture =>
  !!value && typeof value === "object" && typeof (value as StoredPicture).rev === "string" && typeof (value as StoredPicture).url === "string";

export function pictureStore(factory: IDBFactory | undefined = globalThis.indexedDB): PictureStore | null {
  if (!factory) return null;
  let opening: Promise<IDBDatabase> | null = null;
  const base = (): Promise<IDBDatabase> => opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(NAME, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore(TABLE); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("the picture store did not open"));
    request.onblocked = () => reject(new Error("the picture store is blocked"));
  }).catch((error: unknown) => { opening = null; throw error; });
  const run = <T>(mode: IDBTransactionMode, work: (table: IDBObjectStore) => IDBRequest<T>): Promise<T> =>
    base().then(db => new Promise<T>((resolve, reject) => {
      const request = work(db.transaction(TABLE, mode).objectStore(TABLE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("the picture store failed"));
    }));
  return {
    get: slot => run<unknown>("readonly", table => table.get(slot)).then(value => isPicture(value) ? value : undefined),
    put: (slot, picture) => run("readwrite", table => table.put({ rev: picture.rev, url: picture.url }, slot)).then(() => undefined),
  };
}
