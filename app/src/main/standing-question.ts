import { t } from "./i18n";
import { esc } from "./ui";
import { waitingTurn, type ThreadItem } from "./conversation";
import { ownerQuestionHTML, standsLast } from "./permission-card";
import type { ThreadLine } from "./thread-diff";
import { delegateGroupHTML } from "./delegate-line";
import type { AgentTurn, OwnerQuestion } from "./types";

export function standingQuestions(turns: readonly AgentTurn[], pending: readonly OwnerQuestion[]): OwnerQuestion[] {
  const known = new Map(pending.map(question => [question.id, question]));
  for (const turn of turns) for (const question of turn.owner_questions ?? []) known.set(question.id, question);
  return [...known.values()].filter(standsLast);
}

const row = (kind: string, body: string): string => `<li class="tn ${kind}"><div class="ra"><div class="ra-body">${body}</div></div></li>`;

export function endThread(out: ThreadLine[], end: {
  turns?: readonly AgentTurn[];
  commands?: number;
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
  for (const turn of end.turns ?? []) {
    const body = delegateGroupHTML(turn, "bottom");
    if (body) out.push({ key: `delegates:${turn.id}`, html: row("tn-delegates", body) });
  }
  if (end.commands) {
    const words = end.commands === 1 ? t("chat.commandRunning") : t("chat.commandsRunning", { p0: end.commands });
    out.push({ key: "commands", html: row("tn-command", `<span>${esc(words)}</span>`) });
  }
  if (!cards.length) return;
  const unread = new Set(["hearing", ...end.sent.map(sent => sent.key), ...end.items.flatMap(item => item.kind === "turn" && waitingTurn(item.turn) ? [item.key] : [])]);
  let at = out.length;
  while (at && (unread.has(out[at - 1]!.key) || out[at - 1]!.key.startsWith("time:pending:"))) at--;
  out.splice(at, 0, ...cards.map(question => ({ key: `asked:${question.id}`, html: row("tn-asked", ownerQuestionHTML({ ...question, turn_id: 0 })), turnId: question.turn_id, stays: true })),
    ...(presence.under ? [{ key: presence.key, html: row("tn-presence tn-under", presence.under) }] : []));
}
