import * as api from "./api";
import { newestMatch } from "./conversation";
import { t } from "./i18n";
import type { ActionItem } from "./member-column";
import { earlierVersion } from "./message-edit";
import type { AgentTurn } from "./types";
import { toaster } from "./ui";

export function earlierMessage(turn: AgentTurn, turns: AgentTurn[]): boolean {
  return !!turn.rewind_candidate && !earlierVersion(turn) && newestMatch(turns, item => !!item.rewind_candidate)?.id !== turn.id;
}

const target = (turn: AgentTurn, last: AgentTurn) => ({
  member_id: turn.member_id ?? 0, conversation_id: turn.conversation_id, turn_id: turn.id,
  expected_last_turn_id: last.id, expected_last_position: last.read_id ?? last.id,
});

export const rewindItem = (busy: boolean): ActionItem => ({
  id: "rewind", icon: "arrowLeft", label: t("chat.rewind"), danger: true, disabled: busy ? t("chat.rewindBusy") : undefined,
  ask: { title: t("chat.rewind"), hint: t("chat.rewindConfirm"), action: t("chat.rewindGo") },
});

export function rewindRefusal(error: unknown): string | undefined {
  const reason = /^\[1003\] (\w+)/.exec(error instanceof Error ? error.message : String(error))?.[1];
  if (!reason) return undefined;
  return t(reason === "reminder" ? "chat.rewindReminder" : reason === "shared" ? "chat.rewindShared" : reason === "changed" ? "chat.rewindChanged" : "chat.rewindBusy");
}

export async function rewindMessage(turn: AgentTurn, last: AgentTurn) {
  type Draft = Pick<AgentTurn, "attachments" | "quote"> & { text: string };
  const { draft } = await api.core<{ draft: Draft }>("agent.history.rewind", target(turn, last));
  return { question: draft.text, attachments: draft.attachments, quote: draft.quote };
}

export const showReadNotice = (name: string): void => toaster.info(t("agent.readCannotCancel", { name }));
