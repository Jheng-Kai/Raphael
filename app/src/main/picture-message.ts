import { copyAttachment, core } from "./api";
import { fileKind, fileMime } from "./attachments";
import type { TurnAttachment } from "./types";

const STORED_ID = /^[a-f0-9]{32}\.[a-z0-9]{1,12}$/;

export function mediaAttachment(text: string): TurnAttachment | null {
  try {
    const file = JSON.parse(text)?.attachment;
    if (!file || typeof file.id !== "string" || !STORED_ID.test(file.id) || typeof file.name !== "string" || typeof file.mime !== "string") return null;
    return { id: file.id, name: file.name, mime: file.mime, ...(typeof file.size === "number" && Number.isFinite(file.size) && file.size >= 0 ? { size: file.size } : {}), ...(file.original === true ? { original: true } : {}) };
  } catch { return null; }
}

function mediaFile(text: string, kind: "image" | "video"): TurnAttachment | null {
  const file = mediaAttachment(text);
  return file && fileKind(file.mime) === kind ? file : null;
}

export const mediaPicture = (text: string): TurnAttachment | null => mediaFile(text, "image");

export const mediaVideo = (text: string): TurnAttachment | null => mediaFile(text, "video");

export const pictureQuote = (file: Pick<TurnAttachment, "id" | "name">): string => `[${file.name.replace(/[[\]\n]/g, "")}](attachment:${file.id})`;

function quotedFile(text: string, kind: "image" | "video"): { id: string; name: string } | null {
  const match = /^\[([^\]\n]*)\]\(attachment:([a-f0-9]{32}\.[a-z0-9]{1,12})\)$/.exec(text.trim());
  return match && fileKind(fileMime({ name: match[2]!, type: "" })) === kind ? { id: match[2]!, name: match[1]! } : null;
}
export const quotedPicture = (text: string): { id: string; name: string } | null => quotedFile(text, "image");
export const quotedVideo = (text: string): { id: string; name: string } | null => quotedFile(text, "video");

export const pictureIdAt = (control: HTMLElement): string | undefined =>
  control.closest(".chat-message")?.querySelector<HTMLElement>(".attachment-picture[data-attachment]")?.dataset.attachment;

export async function copyStoredPicture(id: string, name?: string): Promise<void> {
  try {
    await copyPicture(() => core<{ mime: string; data: string }>("attachments.get", { id }));
  } catch {
    await copyAttachment(id, name);
  }
}

export async function copyPicture(read: () => Promise<{ mime: string; data: string }>): Promise<void> {
  if (typeof ClipboardItem !== "function" || typeof navigator.clipboard?.write !== "function") throw new Error("no image clipboard");
  const png = read().then(file => pngOf(new Blob([Uint8Array.from(atob(file.data), c => c.charCodeAt(0))], { type: file.mime })));
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

async function pngOf(picture: Blob): Promise<Blob> {
  if (picture.type === "image/png") return picture;
  const bitmap = await createImageBitmap(picture);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width; canvas.height = bitmap.height;
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
  bitmap.close();
  return await new Promise<Blob>((resolve, reject) => canvas.toBlob(png => png ? resolve(png) : reject(new Error("no png")), "image/png"));
}
