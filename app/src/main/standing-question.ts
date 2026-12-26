import { t } from "./i18n";
import { esc } from "./ui";
import { waitingTurn, type ThreadItem } from "./conversation";
import { ownerQuestionHTML, standsLast } from "./permission-card";
import type { ThreadLine } from "./thread-diff";
import type { WaitingCommand } from "./waiting-commands";
import type { AgentTurn, OwnerQuestion } from "./types";

export function standingQuestions(turns: readonly AgentTurn[], pending: readonly OwnerQuestion[]): OwnerQuestion[] {
  const known = new Map(pending.map(question => [question.id, question]));
  for (const turn of turns) for (const question of turn.owner_questions ?? []) known.set(question.id, question);
  return [...known.values()].filter(standsLast);
}

const row = (kind: string, body: string): string => `<li class="tn ${kind}"><div class="ra"><div class="ra-body">${body}</div></div></li>`;

export function endThread(out: ThreadLine[], end: {
  commands?: readonly WaitingCommand[];
  plan?: { key: string; body: string };
  presence: { key: string; live?: string; after?: string; under?: string };
  cards: readonly OwnerQuestion[];
  items: readonly ThreadItem[];
  sent: readonly { key: string }[];
}): void {
  const { plan, presence, cards } = end;
  if (plan) out.push({ key: plan.key, html: row("tn-plan", plan.body) });
  if (presence.live) {
    const at = presence.after === undefined ? out.length : out.findIndex(line => line.key === presence.after) + 1;
    out.splice(at, 0, { key: presence.key, html: row("tn-presence", presence.live) });
  }
  const waiting = end.commands?.length ?? 0;
  if (waiting) {
    const count = waiting > 1 ? ` · ${waiting}` : "";
    out.push({ key: "commands", html: row("tn-command", `<button type="button" class="btn event-count" data-act="waiting-commands" data-k="waiting-commands" aria-haspopup="dialog">${esc(t("chat.waitingCommand"))}${count}</button>`) });
  }
  if (!cards.length) return;
  const unread = new Set(["hearing", ...end.sent.map(sent => sent.key), ...end.items.flatMap(item => item.kind === "turn" && waitingTurn(item.turn) ? [item.key] : [])]);
  let at = out.length;
  while (at && (unread.has(out[at - 1]!.key) || out[at - 1]!.key.startsWith("time:pending:"))) at--;
  out.splice(at, 0, ...cards.map(question => ({ key: `asked:${question.id}`, html: row("tn-asked", ownerQuestionHTML({ ...question, turn_id: 0 })), turnId: question.turn_id, stays: true })),
    ...(presence.under ? [{ key: presence.key, html: row("tn-presence tn-under", presence.under) }] : []));
}
