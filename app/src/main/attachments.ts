import { formatBytes } from "./format";
import { t } from "./i18n";
import type { TurnAttachment } from "./types";
import { esc, ico, iconButton, type IconName } from "./ui";
import * as api from "./api";
import { audioPlayerHTML, videoPlayerHTML } from "./media-player";
import { IS_MAC } from "../shared/platform";

export const ATTACH_MAX = 20;
export const FILE_MAX_BYTES = 250 * 1024 * 1024;
export const VIDEO_MAX_BYTES = 1024 * 1024 * 1024;
export const TOTAL_MAX_BYTES = ATTACH_MAX * VIDEO_MAX_BYTES;
export const attachmentLimit = (mime: string): number => mime.startsWith("video/") ? VIDEO_MAX_BYTES : FILE_MAX_BYTES;
export function attachRefusal(count: number, mime: string, size: number, total = 0): "count" | "size" | "total" | "empty" | null {
  if (count >= ATTACH_MAX) return "count";
  if (size <= 0) return "empty";
  if (size > attachmentLimit(mime)) return "size";
  if (size + total > TOTAL_MAX_BYTES) return "total";
  return null;
}

export async function readComposerFile(file: File, mime: string, current: () => boolean = () => true): Promise<import("./types").WireAttachment> {
  if (file.size <= 4 * 1024 * 1024) return { name: file.name, mime, data: base64Of(new Uint8Array(await file.arrayBuffer())) };
  return storeUpload(file, mime, current);
}

export async function storeUpload(file: File, mime: string, current: () => boolean = () => true): Promise<import("./types").WireAttachment> {
  const { token } = await api.core<{ token: string }>("attachments.upload", { action: "begin", name: file.name, mime, size: file.size });
  try {
    for (let offset = 0; offset < file.size; offset += 1024 * 1024) {
      if (!current()) throw new Error("cancelled");
      const data = base64Of(new Uint8Array(await file.slice(offset, offset + 1024 * 1024).arrayBuffer()));
      await api.core("attachments.upload", { action: "append", token, offset, data });
    }
    if (!current()) throw new Error("cancelled");
    return await api.core<import("./types").WireAttachment>("attachments.upload", { action: "finish", token });
  } catch (error) {
    await api.core("attachments.upload", { action: "abort", token }).catch(() => {});
    throw error;
  }
}

export function base64Of(bytes: Uint8Array): string {
  let binary = "";
  const SLICE = 0x8000;
  for (let at = 0; at < bytes.length; at += SLICE) binary += String.fromCharCode(...bytes.subarray(at, at + SLICE));
  return btoa(binary);
}

const EXTENSIONS: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", avif: "image/avif", bmp: "image/bmp",
  pdf: "application/pdf", txt: "text/plain", md: "text/markdown", html: "text/html", htm: "text/html", csv: "text/csv", json: "application/json",
  mp4: "video/mp4", mov: "video/quicktime", mkv: "video/x-matroska", webm: "video/webm",
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg", flac: "audio/flac",
};
export function fileMime(file: { name: string; type: string }): string {
  const type = file.type.trim().toLowerCase().split(";")[0];
  if (type === "image/jpg") return "image/jpeg";
  return type && type !== "application/octet-stream" ? type : EXTENSIONS[file.name.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";
}
function playable(mime: string, mac: boolean): boolean {
  if (!mac || typeof document === "undefined") return true;
  return document.createElement(mime.startsWith("audio/") ? "audio" : "video").canPlayType(mime) !== "";
}

export function fileKind(mime: string, mac = IS_MAC): "image" | "video" | "audio" | "file" {
  if (/^image\/(png|jpeg|webp|gif|avif|bmp)$/.test(mime)) return "image";
  if (mime.startsWith("video/")) return playable(mime, mac) ? "video" : "file";
  if (mime.startsWith("audio/")) return playable(mime, mac) ? "audio" : "file";
  return "file";
}
export function fileSize(size?: number): string {
  if (size === undefined) return "";
  return formatBytes(size >= 1024 * 1024 || size < 1024 ? size : Math.ceil(size / 1024) * 1024);
}
const fileExt = (name: string): string => name.includes(".") ? name.split(".").pop()!.toUpperCase() : "";
function fileMark(file: Pick<TurnAttachment, "name" | "mime">): IconName {
  const kind = fileKind(file.mime), ext = fileExt(file.name);
  if (kind !== "file") return kind === "audio" ? "voice" : kind === "video" ? "play" : "image";
  return /^(HTML?)$/.test(ext) || file.mime === "text/html" ? "report"
    : /^(PDF|DOCX?|XLSX?|PPTX?|ODT|ODS|ODP|RTF|TXT|MD|CSV|TSV|JSON)$/.test(ext) ? "fileText"
      : /^(ZIP|7Z|RAR|TAR|GZ|BZ2|XZ|TGZ)$/.test(ext) ? "fileArchive" : "file";
}
export function fileIcon(file: Pick<TurnAttachment, "name" | "mime">): string {
  const mark = fileMark(file);
  return fileKind(file.mime) !== "file" ? ico(mark)
    : `<span class="attachment-icon" data-mark="${mark}">${ico(mark)}<small>${esc(fileExt(file.name).slice(0, 6))}</small></span>`;
}
export const pageIcon = (mark: IconName): string => `<span class="attachment-icon" data-mark="${mark}">${ico(mark)}</span>`;
function fileNameHTML(name: string): string {
  const dot = name.lastIndexOf("."), split = dot > 0 && name.length - dot <= 8 ? dot : name.length;
  return `<span class="me-file-t"><span>${esc(name.slice(0, split))}</span><span>${esc(name.slice(split))}</span></span>`;
}
export function draftFileHTML(file: { name: string; mime: string; size?: number }, removeAttrs: string): string {
  const name = `<span class="cmp-chip-t">${esc(file.name)}</span>`, remove = `<button type="button" class="chip-x" ${removeAttrs}>${ico("x")}</button>`;
  const title = esc(`${file.name} · ${fileSize(file.size)}`);
  if (fileKind(file.mime) === "image") return `<button type="button" class="btn cmp-pic" data-act="attachment-image" aria-label="${esc(file.name)}" title="${title}">` +
    `<img class="cmp-thumb" alt=""></button>${remove}`;
  return `<span class="cmp-tile" title="${title}">${fileIcon(file)}</span>${name}${remove}`;
}
export function sentFileHTML(file: TurnAttachment, options: { open?: boolean } = {}): string {
  const kind = fileKind(file.mime);
  const id = typeof file.id === "string" && /^[a-f0-9]{32}\.[a-z0-9]{1,12}$/.test(file.id) ? file.id : "";
  const source = file.preview && /^data:(image\/(png|jpeg|webp|gif|avif|bmp)|audio\/[a-z0-9.+-]+|video\/[a-z0-9.+-]+);base64,[A-Za-z0-9+/=]*$/.test(file.preview) ? file.preview : "";
  const attrs = id ? ` data-attachment="${esc(id)}"${(file.size ?? 0) > 4 * 1024 * 1024 ? ' data-stream-file="true"' : ""}` : "";
  const src = source ? ` src="${esc(source)}"` : "";
  const original = id && file.original === true ? ' data-original="true"' : "";
  const open = id && options.open !== false ? iconButton("external", t("agent.openFile"), ` data-act="attachment-open" data-id="${esc(id)}"`, "attachment-open") : "";
  if ((id || source) && kind === "image") return `<div class="me-file attachment-image"><button type="button" class="btn attachment-picture" data-act="attachment-image"${attrs}${original} aria-label="${esc(file.name)}"><img${src} alt="${esc(file.name)}"${attrs}></button></div>`;
  if ((id || source) && kind === "video") return videoPlayerHTML(`${src}${attrs}`, file.name, open);
  if ((id || source) && kind === "audio") return audioPlayerHTML(`${src}${attrs}`, file.name, open);
  const details = [fileSize(file.size), fileExt(file.name)].filter(Boolean).join(" · ");
  return `<button type="button" class="btn me-file attachment-file"${id ? ` data-act="attachment-open" data-id="${esc(id)}"${original}` : " disabled"} aria-label="${esc(t("agent.openFile"))}: ${esc(file.name)}">${pageIcon(fileMark(file))}<span class="attachment-name">${fileNameHTML(file.name)}<small>${esc(details)}${id ? "" : ` · ${esc(t("missing.attachment"))}`}</small></span></button>`;
}

export function mountFileDrop(target: HTMLElement, overlay: HTMLElement, add: (files: File[]) => void) {
  let depth = 0;
  const reset = (): void => { depth = 0; overlay.hidden = true; };
  const hasFiles = (e: DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes("Files");
  const enter = (e: DragEvent): void => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth++;
    overlay.hidden = false;
  };
  const over = (e: DragEvent): void => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    overlay.hidden = false;
  };
  const leave = (e: DragEvent): void => {
    if (!hasFiles(e) && !depth) return;
    if (e.relatedTarget instanceof Node && target.contains(e.relatedTarget)) { depth = Math.max(0, depth - 1); return; }
    if (--depth <= 0) reset();
  };
  const drop = (e: DragEvent): void => {
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length) { e.preventDefault(); add(files); }
    reset();
  };
  target.addEventListener("dragenter", enter);
  target.addEventListener("dragover", over);
  target.addEventListener("dragleave", leave);
  target.addEventListener("drop", drop);
  window.addEventListener("dragend", reset);
  window.addEventListener("drop", reset);
  window.addEventListener("blur", reset);
  return {
    reset,
    dispose() {
      reset();
      target.removeEventListener("dragenter", enter);
      target.removeEventListener("dragover", over);
      target.removeEventListener("dragleave", leave);
      target.removeEventListener("drop", drop);
      window.removeEventListener("dragend", reset);
      window.removeEventListener("drop", reset);
      window.removeEventListener("blur", reset);
    },
  };
}

export const FRAME_DRAG = "frame-file-drag";
const FRAME_DRAG_WAIT_MS = 600;

export function mountStageDrop(stage: HTMLElement, control: () => HTMLElement, add: (files: File[]) => void) {
  const overlay = document.createElement("div");
  overlay.className = "attachment-drop";
  overlay.hidden = true;
  overlay.setAttribute("role", "status");
  overlay.innerHTML = `${ico("file")}<span></span>`;
  stage.append(overlay);
  const measure = (): void => {
    if (overlay.hidden) delete overlay.dataset.framed;
    const label = overlay.querySelector("span")!, words = t("agent.dropFiles");
    if (label.textContent !== words) label.textContent = words;
    const foot = `${Math.max(12, stage.getBoundingClientRect().bottom - control().getBoundingClientRect().top + 12)}px`;
    overlay.style.bottom = foot;
    overlay.style.setProperty("--drop-foot", foot);
  };
  stage.addEventListener("dragenter", measure, true);
  stage.addEventListener("dragover", measure, true);
  const drop = mountFileDrop(stage, overlay, add);
  let unmet: number | undefined;
  const met = (): void => window.clearTimeout(unmet);
  const framed = (event: Event): void => {
    event.stopPropagation();
    met();
    drop.reset();
    measure();
    overlay.dataset.framed = "";
    overlay.hidden = false;
    unmet = window.setTimeout(drop.reset, FRAME_DRAG_WAIT_MS);
  };
  stage.addEventListener(FRAME_DRAG, framed);
  stage.addEventListener("dragenter", met, true);
  stage.addEventListener("dragover", met, true);
  return {
    measure, reset: drop.reset,
    dispose() {
      met();
      stage.removeEventListener(FRAME_DRAG, framed);
      stage.removeEventListener("dragenter", met, true);
      stage.removeEventListener("dragover", met, true);
      stage.removeEventListener("dragenter", measure, true);
      stage.removeEventListener("dragover", measure, true);
      drop.dispose();
      overlay.remove();
    },
  };
}

export function bindFilePaste(input: HTMLTextAreaElement, add: (files: File[]) => void, fit: () => void, names: () => readonly string[] = () => []): void {
  const reserved = new Set<string>();
  input.addEventListener("composer-draft-restored", () => reserved.clear());
  input.addEventListener("paste", e => {
    const pasted = Array.from(e.clipboardData?.files ?? []);
    const words = e.clipboardData?.getData("text/plain") ?? "";
    const long = words.length >= 2000 || words.split(/\r\n?|\n/).length >= 40;
    if (!long && pasted.length === 0) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (long) {
      const base = t("agent.pastedText"), used = new Set([...names(), ...reserved]);
      let name = base;
      for (let number = 2; used.has(name); number++) name = base.replace(/\.txt$/, ` ${number}.txt`);
      reserved.add(name);
      pasted.push(new File([words], name, { type: "text/plain" }));
    } else if (words) {
      input.setRangeText(words, input.selectionStart ?? input.value.length, input.selectionEnd ?? input.value.length, "end");
      fit();
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    add(pasted);
  }, true);
}
