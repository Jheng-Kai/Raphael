import { plainReplies, replyMessages } from "../shared/anime";
import { composioAction, composioText } from "./composio-result";
import { startsAnew } from "./conversation";
import { momentLabel } from "./format";
import { getLocale, t } from "./i18n";
import { messagePlainText, replyBubbleEdges, replyContentHTML, withSharedActions } from "./message-content";
import { quoteHTML, selectionQuote } from "./message-quote";
import { mediaPicture, mediaVideo, pictureQuote } from "./picture-message";
import { withReactions } from "./message-metadata";
import type { MentionTarget } from "./mention-text";
import { copyActionHTML, dayHTML, hasConversationCards, partActionsHTML } from "./timeline";
import type { RoomMessage, MessageQuote, RoomPassage } from "./types";

const projected = new WeakMap<RoomMessage, { locale: string; text: string; parts: string[] }>();

export function roomMessageParts(message: RoomMessage): string[] {
  const known = projected.get(message), locale = getLocale();
  if (known?.locale === locale && known.text === message.text) return known.parts;
  const sent = message.turn?.messages?.filter(row => row.kind === "reply").map(row => row.text);
  const parts = message.member_id === null ? [message.text]
    : plainReplies(sent?.length ? sent : replyMessages(message.text)).map(text => composioText(text, composioAction(message.turn)));
  projected.set(message, { locale, text: message.text, parts });
  return parts;
}

export function roomQuote(message: RoomMessage, author: string): MessageQuote {
  const text = roomMessageParts(message).map(part => messagePlainText(part, true, undefined, true)).join("\n").trim();
  if (text) return { author, text };
  const media = message.turn?.messages?.find(row => row.kind === "media");
  const file = media && (mediaPicture(media.text) ?? mediaVideo(media.text)) || message.attachments?.[0];
  return { author, text: file ? pictureQuote(file) : "" };
}

export function roomSelection(host: HTMLElement, thread: HTMLElement, active: () => boolean,
  rows: () => RoomMessage[], name: (id: number) => string | undefined, choose: (message: RoomMessage, quote: RoomPassage) => void) {
  const source = (target: HTMLElement) => {
    const at = target.closest<HTMLElement>("[data-room-message], [data-side-message]")?.dataset;
    return rows().find(item => item.id === Number(at?.roomMessage ?? at?.sideMessage));
  };
  return selectionQuote({ host, thread, active, author(target) {
    const id = source(target)?.member_id;
    return id == null ? t("rooms.owner") : name(id) ?? t("members.title");
  }, onQuote(quote, target) {
    const message = source(target);
    if (message) choose(message, { ...quote, message_id: message.id });
  } });
}

export function roomReplyHTML(source: RoomMessage["reply_reference"], messages: readonly RoomMessage[], name: (id: number) => string | undefined): string {
  if (!source) return "";
  if (source.unavailable) return quoteHTML({ author: "", text: t("rooms.sourceMissing") }, false, source);
  if (source.passage) return quoteHTML(source.passage, true, source);
  const author = source.author_kind === "owner" ? t("rooms.owner") : name(source.author_member_id!) ?? t("rooms.sourceMissing");
  const original = messages.find(item => item.id === source.message_id);
  return quoteHTML(original ? roomQuote(original, author) : { author, text: t("rooms.sourceEarlier") }, true, source);
}

export function roomBubbles(message: RoomMessage, actions: string, mentions: readonly MentionTarget[], quote = "", after = "", empty = "", files = ""): string {
  const parts = roomMessageParts(message), drawn = parts.some(part => part.trim());
  const perBubble = drawn ? partActionsHTML(message.status !== "running") : "";
  const shared = drawn ? actions.replace(copyActionHTML(), "") : actions;
  const path = message.status === "running" ? "" : ` data-path-member="${message.member_id}"`;
  return (drawn ? parts : [empty]).map((part, index) => {
    const said = replyContentHTML(part, "", undefined, undefined, perBubble, perBubble, mentions, index ? "" : quote);
    const last = !drawn || index === parts.length - 1;
    const content = last ? withSharedActions(said, perBubble, shared) : said;
    return `<div class="chat-message" data-room-part="${index}"${drawn ? "" : " data-room-placeholder"}${path}>${index ? content : withReactions(files + content, message.reactions)}${last ? after : ""}</div>`;
  }).join("");
}

function touchesBubble(message: RoomMessage, edge: "first" | "last"): boolean {
  if (edge === "first" && message.attachments?.length) return false;
  if (message.member_id === null) return !!message.text.trim();
  const parts = roomMessageParts(message).filter(text => text.trim());
  const part = parts[edge === "first" ? 0 : parts.length - 1];
  return !!part && replyBubbleEdges(part)[edge];
}

export const roomDay = (message: RoomMessage, before?: RoomMessage): { key: string; html: string }[] =>
  startsAnew(message.created, before?.created) ? [{ key: `time:${message.id}`, html: dayHTML(momentLabel(message.created, Date.now())) }] : [];

export function continuesRoomMessage(before: RoomMessage | undefined, after: RoomMessage | undefined): boolean {
  return !!before && !!after && !startsAnew(after.created, before.created) && before.member_id === after.member_id && before.kind === after.kind &&
    !before.report && !after.report && !after.reply_reference && !before.reply_count &&
    !(before.turn && hasConversationCards(before.turn)) &&
    touchesBubble(before, "last") && touchesBubble(after, "first");
}
