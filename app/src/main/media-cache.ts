import { attachmentSource } from "./api";

export const STORED_ID = /^[a-f0-9]{32}\.[a-z0-9]{1,12}$/;

export type ReadStored = (id: string) => Promise<{ mime: string; data: string }>;

const MAX_URLS = 4096;
const MAX_KEPT = 120;
const MAX_KEPT_BYTES = 192 * 1024 * 1024;
const MAX_BLOB_BYTES = 96 * 1024 * 1024;

const urls = new Map<string, string>();
const asking = new Map<string, Promise<string>>();
const blobs = new Map<string, number>();
const kept = new Map<string, { image: HTMLImageElement; bytes: number }>();
let keptBytes = 0;

const remember = (id: string, url: string): void => {
  urls.delete(id);
  urls.set(id, url);
  if (urls.size > MAX_URLS) {
    const [oldest, old] = urls.entries().next().value!;
    urls.delete(oldest);
    forgetBlob(oldest, old);
  }
};
function forgetBlob(id: string, url: string): void {
  if (!blobs.has(id)) return;
  blobs.delete(id);
  URL.revokeObjectURL(url);
}

export function knownMediaUrl(id: string): string | undefined {
  return urls.get(id);
}

export function mediaUrl(id: string, read?: ReadStored): Promise<string> {
  if (!STORED_ID.test(id)) return Promise.reject(new Error("invalid attachment id"));
  const known = urls.get(id);
  if (known) return Promise.resolve(known);
  const pending = asking.get(id);
  if (pending) return pending;
  const asked = (async () => {
    try { return await attachmentSource(id); }
    catch (error) {
      if (!read) throw error;
      const file = await read(id);
      const bytes = Uint8Array.from(atob(file.data), c => c.charCodeAt(0));
      let held = [...blobs.values()].reduce((sum, size) => sum + size, 0);
      for (const [old] of blobs) {
        if (held + bytes.length <= MAX_BLOB_BYTES) break;
        held -= blobs.get(old) ?? 0;
        forgetBlob(old, urls.get(old) ?? "");
        urls.delete(old);
      }
      const url = URL.createObjectURL(new Blob([bytes], { type: file.mime }));
      blobs.set(id, bytes.length);
      return url;
    }
  })().then(url => { remember(id, url); return url; }).finally(() => asking.delete(id));
  asking.set(id, asked);
  return asked;
}

export const isKept = (id: string): boolean => kept.has(id);

export function keepDecoded(id: string, image: HTMLImageElement): void {
  if (!image.naturalWidth || !STORED_ID.test(id)) return;
  const old = kept.get(id);
  if (old) { kept.delete(id); keptBytes -= old.bytes; }
  const bytes = image.naturalWidth * image.naturalHeight * 4;
  kept.set(id, { image, bytes });
  keptBytes += bytes;
  while (kept.size > MAX_KEPT || (keptBytes > MAX_KEPT_BYTES && kept.size > 1)) {
    const [oldest, entry] = kept.entries().next().value!;
    kept.delete(oldest);
    keptBytes -= entry.bytes;
  }
}

const MAX_ADOPTED_CHARS = 48 * 1024 * 1024;
const adopted = new Map<string, string>();
let adoptedChars = 0;

export function forgetPicture(id: string, url: string): void {
  if (urls.get(id) !== url) return;
  urls.delete(id);
  forgetBlob(id, url);
  const entry = kept.get(id);
  if (entry) { kept.delete(id); keptBytes -= entry.bytes; }
  const copy = adopted.get(id);
  if (copy) { adopted.delete(id); adoptedChars -= copy.length; }
}

export function adoptPicture(id: string, url: string, image: HTMLImageElement): void {
  if (!STORED_ID.test(id) || urls.has(id) || !image.naturalWidth) return;
  remember(id, url);
  keepDecoded(id, image);
  adopted.set(id, url);
  adoptedChars += url.length;
  while (adoptedChars > MAX_ADOPTED_CHARS && adopted.size > 1) {
    const [oldest, old] = adopted.entries().next().value!;
    adopted.delete(oldest);
    adoptedChars -= old.length;
    forgetPicture(oldest, old);
  }
}

export function resetMediaCache(): void {
  for (const [id, url] of urls) forgetBlob(id, url);
  urls.clear(); asking.clear(); blobs.clear(); kept.clear(); keptBytes = 0; adopted.clear(); adoptedChars = 0;
}
