import { plainReplies, replyMessages } from "../shared/anime";
import { composioAction, composioText } from "./composio-result";
import { getLocale } from "./i18n";
import { replyBubbleEdges } from "./message-content";
import { hasConversationCards } from "./timeline";
import type { RoomMessage } from "./types";

const projected = new WeakMap<RoomMessage, { locale: string; text: string; parts: string[] }>();

export function roomMessageParts(message: RoomMessage): string[] {
  const known = projected.get(message), locale = getLocale();
  if (known?.locale === locale && known.text === message.text) return known.parts;
  const parts = message.member_id === null ? [message.text]
    : plainReplies(replyMessages(message.text)).map(text => composioText(text, composioAction(message.turn)));
  projected.set(message, { locale, text: message.text, parts });
  return parts;
}

function touchesBubble(message: RoomMessage, edge: "first" | "last", side: boolean): boolean {
  if (edge === "first" && message.attachments?.length) return false;
  if (message.member_id === null) return !!message.text.trim();
  const parts = (side ? [message.text] : roomMessageParts(message)).filter(text => text.trim());
  const part = parts[edge === "first" ? 0 : parts.length - 1];
  return !!part && replyBubbleEdges(part)[edge];
}

export function continuesRoomMessage(before: RoomMessage | undefined, after: RoomMessage | undefined, side = false): boolean {
  return !!before && !!after && before.member_id === after.member_id && before.kind === after.kind &&
    !before.report && !after.report && !after.reply_reference && !before.reply_count &&
    !(before.turn && hasConversationCards(before.turn)) &&
    touchesBubble(before, "last", side) && touchesBubble(after, "first", side);
}
