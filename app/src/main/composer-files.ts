import { ATTACH_MAX, TOTAL_MAX_BYTES, attachmentLimit, attachRefusal, fileKind, fileMime, readComposerFile } from "./attachments";
import type { WireAttachment } from "./types";
import { getLocale, t } from "./i18n";
import { toaster } from "./ui";

const counted = (names: string[]): string => names.length === 1 ? names[0] : `${names[0]} (+${names.length - 1})`;

function chooseFiles(list: readonly File[], current: readonly { data: string; size?: number }[], composer: HTMLElement) {
  const accepted: { file: File; name: string; mime: string; failed(): void }[] = [];
  const oversized = new Map<number, string[]>(), failures: string[] = [];
  let total = current.reduce((sum, item) => sum + (item.size ?? item.data.length * 0.75), 0);
  let overTotal = false;
  for (const [index, file] of list.entries()) {
    const mime = fileMime(file), name = file.name.trim() || `image.${mime.slice(mime.indexOf("/") + 1)}`;
    const refusal = attachRefusal(current.length + accepted.length, mime, file.size, total);
    if (refusal === "count") { toaster.info(t("agent.attachTooMany", { p0: ATTACH_MAX }), composer); break; }
    if (refusal === "total") { overTotal = true; continue; }
    if (refusal === "size") {
      const limit = attachmentLimit(mime);
      const names = oversized.get(limit) ?? [];
      names.push(name);
      oversized.set(limit, names);
      continue;
    }
    if (refusal === "empty") { failures[index] = name; continue; }
    total += file.size;
    accepted.push({ file, name, mime, failed() { failures[index] = name; } });
  }
  if (overTotal) toaster.info(t("agent.attachTotal", { p0: TOTAL_MAX_BYTES / 1024 / 1024 }), composer);
  for (const [limit, names] of oversized) toaster.info(t("agent.attachTooBig", { p0: counted(names), p1: limit / 1024 / 1024 }), composer);
  const report = (origin?: HTMLElement): void => {
    const unreadable = failures.filter(Boolean);
    if (!unreadable.length) return;
    const names = unreadable.length === 2 ? () => new Intl.ListFormat(getLocale()).format(unreadable) : counted(unreadable);
    toaster.info(t("agent.attachUnreadable", { p0: names }), origin);
  };
  if (!accepted.length) report(composer);
  return { accepted, report };
}

export interface DraftAttachment extends WireAttachment { pending?: boolean }

interface FileRead {
  source: File;
  done: Promise<void>;
  live?: { composer: HTMLElement; changed(file: DraftAttachment, failed: boolean): void };
  removeFromDraft?: () => void;
}

const reads = new WeakMap<DraftAttachment, FileRead>();

export function filePreview(file: DraftAttachment): string | undefined {
  const read = reads.get(file);
  if (read && fileKind(file.mime) === "image") return URL.createObjectURL(read.source);
}

export function cancelFile(file: DraftAttachment): void {
  reads.delete(file);
}

export function filesReady(files: readonly DraftAttachment[]): Promise<void> {
  return Promise.all(files.map(file => reads.get(file)?.done)).then(() => {});
}

export function keepFileReads<T extends DraftAttachment>(draft: { files: T[] }, save: () => void): void {
  for (const file of draft.files) {
    const read = reads.get(file);
    if (read) read.removeFromDraft = () => {
      draft.files = draft.files.filter(item => item !== file);
      save();
    };
  }
}

export function composerFiles(composer: HTMLElement, changed: (file: DraftAttachment, failed: boolean) => void) {
  const live = { composer, changed };
  let watched: FileRead[] = [];
  function watch(files: readonly DraftAttachment[]): void {
    for (const read of watched) if (read.live === live) delete read.live;
    watched = [];
    for (const file of files) {
      const read = reads.get(file);
      if (!read) continue;
      read.live = live;
      watched.push(read);
    }
    if (watched.length) composer.setAttribute("aria-busy", "true");
    else composer.removeAttribute("aria-busy");
  }
  function add<T extends DraftAttachment>(list: readonly File[], files: readonly DraftAttachment[], create: (file: DraftAttachment) => T, keepSize = false): T[] {
    const choice = chooseFiles(list, files, composer);
    const placed = choice.accepted.map(({ file, name, mime, failed }) => {
      const draft = create({ name, mime, size: file.size, data: "", pending: true });
      const read: FileRead = { source: file, done: Promise.resolve() };
      reads.set(draft, read);
      return { draft, read, failed };
    });
    if (!placed.length) return [];
    const done = filesReady(files).then(async () => {
      let origin: HTMLElement | undefined;
      for (const { draft, read, failed } of placed) {
        const kept = () => reads.has(draft);
        if (!kept()) continue;
        let attached: WireAttachment | undefined;
        try { attached = await readComposerFile(read.source, draft.mime, kept); }
        catch { if (kept()) failed(); }
        if (!kept()) continue;
        reads.delete(draft);
        delete draft.pending;
        if (attached) {
          if (!keepSize) delete draft.size;
          Object.assign(draft, attached, { name: draft.name, mime: draft.mime });
        } else read.removeFromDraft?.();
        origin = read.live?.composer;
        read.live?.changed(draft, !attached);
      }
      choice.report(origin?.isConnected && !origin.closest("[hidden]") ? origin : undefined);
    });
    for (const { read } of placed) read.done = done;
    return placed.map(({ draft }) => draft);
  }
  return { add, watch };
}
