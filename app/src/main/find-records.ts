import { findTexts } from "./conversation-find-text";
import { getLocale } from "./i18n";
import type { MentionTarget } from "./mention-text";
import { ownerMessageHTML, replyContentHTML } from "./message-content";
import { roomMessageParts } from "./room-message";
import { ThreadRenderCache } from "./thread-render";
import { fileLinks, turnFindTexts, type TimelineState, type TurnLook } from "./timeline";
import type { AgentTurn, RoomMessage } from "./types";

export class FindRecords extends ThreadRenderCache<string[], number> {
  turns(turns: readonly AgentTurn[], state: TimelineState, look: TurnLook) {
    const shape = JSON.stringify([getLocale(), look.mentions, [...look.skills ?? []]]);
    return turns.map(turn => {
      const edit = state.bubbleEditing?.turnId === turn.id ? state.bubbleEditing.text : undefined;
      const texts = this.line(turn.id, turn, [shape, fileLinks(turn, state.files), edit], () => turnFindTexts(turn, state, look));
      return { key: `turn:${turn.id}`, texts };
    });
  }

  room(messages: readonly RoomMessage[], mentions: readonly MentionTarget[]) {
    const shape = JSON.stringify([getLocale(), mentions]);
    return messages.filter(message => !message.report).map(message => ({
      key: `message:${message.id}`,
      texts: this.line(message.id, message, [shape], () => findTexts(message.member_id === null
        ? `<div class="message-text">${ownerMessageHTML(message.text, "", mentions)}</div>`
        : roomMessageParts(message).map(part => replyContentHTML(part, "", undefined, undefined, "", "", mentions)).join(""))),
    }));
  }
}
