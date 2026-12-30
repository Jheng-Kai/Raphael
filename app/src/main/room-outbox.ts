import * as api from "./api";
import { getLocale } from "./i18n";
import type { RoomPassage, WireAttachment } from "./types";

interface RoomWords { room: number; thread?: number; text: string; files: WireAttachment[]; quote?: number | RoomPassage }

const refused = new Map<string, string>(), lines = new Map<string, Promise<void>>();

export function sendToRoom({ room, thread, text, files, quote }: RoomWords, after?: () => Promise<void>): Promise<void> {
  const same = JSON.stringify([room, thread, text, files, quote]), request = refused.get(same) ?? crypto.randomUUID(), line = `${room}:${thread ?? ""}`;
  refused.delete(same);
  const sent = (lines.get(line) ?? Promise.resolve()).catch(() => {}).then(async () => {
    try { await api.roomSend(room, text, request, getLocale(), files, quote, ...(thread === undefined ? [] : [thread])); }
    catch (error) { refused.set(same, request); throw error; }
    await after?.();
  });
  lines.set(line, sent);
  void sent.catch(() => {}).then(() => { if (lines.get(line) === sent) lines.delete(line); });
  return sent;
}
