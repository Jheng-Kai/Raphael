import { exchangeTurn, passedOnTurn, sourceOf } from "./conversation";
import { COUNT, eventPeopleHTML } from "./event-line";
import { peerCountLink } from "./handoff-line";
import { t } from "./i18n";
import { peerCount, peerKey, peerStateWords } from "./peer-chat";
import { isLive, waitsAtCard, type TurnLook } from "./timeline";
import type { AgentTurn, HandoffView } from "./types";
import { esc } from "./ui";

export const SIDE_CHAT = -1, MAIN_CHAT = -2;

export const partyName = (id: number): string => id === SIDE_CHAT ? t("chat.side") : id === MAIN_CHAT ? t("chat.main") : "";

const partiesOf = (turn: AgentTurn): [from: number, to: number] =>
  sourceOf(turn) === "side" ? [SIDE_CHAT, MAIN_CHAT] : sourceOf(turn) === "main" ? [MAIN_CHAT, SIDE_CHAT] : [turn.peer_id ?? 0, turn.member_id ?? 0];

export function exchangeView(turn: AgentTurn): HandoffView {
  const replies = (turn.messages ?? []).filter((message) => message.kind === "reply" && message.text.trim()).map((message) => message.text.trim());
  const answer = replies.length ? replies.join("\n\n") : turn.text.trim();
  const waiting = turn.status === "confirm" || waitsAtCard(turn);
  const queued = turn.status === "queued";
  const running = !waiting && (queued || turn.status === "running" || isLive(turn.task));
  const inform_only = turn.route === "note" || turn.route === "note_read";
  const state = inform_only ? "done" : waiting ? "waiting" : queued ? "queued" : running ? "running" : answer ? "done" : "failed";
  const [from, to] = partiesOf(turn);
  const last = turn.messages?.length ? turn.messages[turn.messages.length - 1]!.at_ms : turn.created_at_ms;
  return {
    ...(inform_only ? { inform_only } : {}), task_id: null, source_turn_id: turn.id, work_turn_id: turn.id, member_id: to, member_name: "",
    from_member_id: from, stage_id: "", mode: "consult", state, reason: state === "failed" && turn.status === "cancelled" ? "cancelled" : null,
    created_at_ms: turn.created_at_ms, ready_at_ms: turn.created_at_ms, started_at_ms: turn.created_at_ms,
    finished_at_ms: running ? null : last, dispatch_policy: "immediate", result: answer, request: turn.question.trim(), evidence: [],
  };
}

export const exchangesOf = (turns: readonly AgentTurn[]): HandoffView[] =>
  turns.flatMap(turn => [...(turn.handoffs ?? []), ...(exchangeTurn(turn) || passedOnTurn(turn) ? [exchangeView(turn)] : [])]);

export function receivedLineHTML(turn: AgentTurn, look: TurnLook): string {
  const views = [...(look.exchangeTogether ?? []), turn].map(exchangeView), view = views[views.length - 1]!, peer = view.from_member_id;
  const person = { name: look.memberName?.(peer) ?? "", face: look.memberFace?.(peer) ?? "", accent: look.memberAccent?.(peer) };
  const count = peerCount(views);
  const state = view.state === "done" ? "" : peerStateWords(view);
  const keys = [...new Set(views.map(peerKey))].join(" ");
  return `<div class="handoff-event exchange-event" data-exchange="${esc(turn.id)}" data-state="${esc(view.state)}">` +
    eventPeopleHTML(t("handoff.group", { p0: COUNT, p1: "\u00000\u0000" }), [person], state, peerCountLink(count, keys)) + `</div>`;
}
