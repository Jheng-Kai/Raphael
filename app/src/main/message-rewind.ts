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

const target = (turn: AgentTurn, last: number) =>
  ({ member_id: turn.member_id ?? 0, conversation_id: turn.conversation_id, turn_id: turn.id, expected_last_turn_id: last });

export async function rewindAction(turn: AgentTurn, last: number, starting: boolean): Promise<ActionItem | undefined> {
  const { blocker: reason } = await api.core<{ blocker: string | null }>("agent.history.rewind", { ...target(turn, last), preview: true });
  if (reason === "messaging") return;
  return {
    id: "rewind", icon: "arrowLeft", label: t("chat.rewind"),
    disabled: reason === "reminder" ? t("chat.rewindReminder") : starting || reason ? t("chat.rewindBusy") : undefined,
    ask: { title: t("chat.rewind"), hint: t("chat.rewindConfirm"), action: t("chat.rewindGo") },
  };
}

export async function rewindMessage(turn: AgentTurn, last: number) {
  type Draft = Pick<AgentTurn, "attachments" | "quote"> & { text: string };
  const { draft } = await api.core<{ draft: Draft }>("agent.history.rewind", target(turn, last));
  return { question: draft.text, attachments: draft.attachments, quote: draft.quote };
}

export function showReadNotice(turn: AgentTurn, turns: AgentTurn[], name: string): void {
  const action = t(earlierMessage(turn, turns) ? "chat.rewind" : "chat.edit");
  toaster.info(turn.route === "owner_input" ? t("agent.readCannotCancelSteered", { name }) : t("agent.readCannotCancel", { name, action }));
}
