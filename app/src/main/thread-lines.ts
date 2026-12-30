import { appCommandOf } from "./app-commands";
import { delegatedTurn, lastSpokenAt, newestMatch, sourceOf, startedTurns, startsAnew, threadOrder, visibleTurn, waitingTurn, TYPED, VOICE, type ThreadItem } from "./conversation";
import { dayNumber, momentLabel } from "./format";
import { t } from "./i18n";
import { cardTurns } from "./proactive-cards";
import { endThread, standingQuestions } from "./standing-question";
import type { Outgoing, ThreadActions } from "./thread-actions";
import { dayHTML, isLive, latestProgress, livePresenceHTML, parkedQuestion, pendingTurnHTML, presenceWant, standingPresence, stoppableWork, type TimelineState, type TurnLook } from "./timeline";
import type { AgentTurn, OwnerQuestion } from "./types";

export function arrangeThread(actions: ThreadActions, turns: readonly AgentTurn[], pending: OwnerQuestion[]) {
  const shown = startedTurns(turns);
  const active = newestMatch(shown, turn => stoppableWork(turn, pending));
  const here = actions.here();
  const placed = new Map(here.filter(sent => sent.replaces).map(sent => [sent.replaces!.id, sent]));
  const sentHere = here.filter(sent => !placed.has(sent.replaces?.id ?? -1));
  const held = [...placed.values()].map(sent => sent.replaces!).filter(old => !turns.some(turn => turn.id === old.id));
  return { active, placed, sentHere, chronological: threadOrder([...shown, ...held]) };
}

export interface TurnLineContext {
  key: string;
  item: Extract<ThreadItem, { kind: "turn" }>;
  view: AgentTurn;
  look: TurnLook;
  cardTurn: ReturnType<typeof cardTurns> | undefined;
  stamp: unknown[];
}

export interface ThreadLineInput {
  actions: ThreadActions;
  state: TimelineState;
  shape: TurnLook;
  turns: readonly AgentTurn[];
  arranged: ReturnType<typeof arrangeThread>;
  mounted: readonly AgentTurn[];
  items: readonly ThreadItem[];
  pending: OwnerQuestion[];
  hearing?: number;
  plan?: { key: number | string; body: string };
  proposalOf?: Parameters<typeof cardTurns>[1];
  nextStepTurnId?: number;
  signinTurnId?: number;
  presenceKey: string;
  commands?: number;
  compacts?: boolean;
  later?: boolean;
  line(context: TurnLineContext): string;
}

export function threadLines(input: ThreadLineInput): { key: string; html: string; turnId?: number }[] {
  const { actions, state, shape, turns, mounted, items, pending, hearing } = input;
  const { active, placed, sentHere, chronological } = input.arranged;
  const hearingHere = hearing !== undefined;
  const last = newestMatch(items, item => item.kind === "turn" && !waitingTurn(item.turn));
  const standing = standingPresence(chronological.filter(turn => !parkedQuestion(turn, pending)), shape);
  const standingWants = standing ? presenceWant(standing, shape) : null;
  const plan = input.plan;
  const additions = sentHere.length > 1 || !!active && sentHere.length > 0 || !!plan && (sentHere.length > 0 || hearingHere);
  const tailPresence = additions || !!standing && (!!plan || !sentHere.length && !hearingHere && last?.kind === "turn" && last.turn.id !== standing.id &&
    standingWants === "words" && mounted.some(turn => turn.id === standing.id));
  const tail = tailPresence || sentHere.length > 0 || hearingHere;
  const cardTurn = input.proposalOf ? cardTurns(turns as AgentTurn[], input.proposalOf) : undefined;
  const cards = input.later ? [] : standingQuestions(turns, pending), under = cards.length > 0 && !tail && standingWants !== "words";
  const turnLook: TurnLook = { ...shape, ...(cardTurn ? { cardTurn } : {}), cardsStand: true, delegatesStand: true, deferPresence: tailPresence, presenceTurnId: tail ? null : under ? -1 : standing?.id ?? null };
  const compacting = input.compacts !== false && sentHere.some(sent => appCommandOf(sent.text) === "compact");
  const tailWords = { progress: compacting ? t("work.compacting") : standing ? latestProgress(standing) : undefined, words: compacting || !standing || standingWants === "words", doer: standing?.task_step?.member_id };
  const latestFailedTurnId = newestMatch(chronological, turn => turn.status === "error" || !!turn.task && ["failed", "interrupted", "cancelled", "limit"].includes(turn.task.state))?.id;
  const signinTurnId = input.signinTurnId;
  const pendingLine = (sent: Outgoing, expandedKey: boolean, showPresence: boolean): string =>
    pendingTurnHTML(sent.text, TYPED, shape, sent.files, { id: sent.requestId, time: sent.sentAt, quote: sent.quote }, state.nowMs, expandedKey, showPresence, tailWords);
  const expandedSent = (sent: Outgoing): boolean => state.expandedMessages.has(`pending:${sent.requestId}:question`);
  const out: { key: string; html: string; turnId?: number }[] = items.map(item => {
    if (item.kind === "day") return { key: item.key, html: dayHTML(item.label) };
    const turn = item.turn, waiting = placed.get(turn.id);
    const stored = waiting && (turn.session_id === waiting.requestId || turn.session_id?.endsWith(":" + waiting.requestId));
    if (waiting && !stored) {
      if (item.key !== `turn:${turn.id}`) return { key: item.key, html: "", turnId: turn.id };
      return { key: item.key, html: pendingLine(waiting, expandedSent(waiting), !tail && turnLook.presenceTurnId === null), turnId: turn.id };
    }
    const view = actions.shownTurn(turn), task = turn.task?.id;
    const nextStep = view === turn && turn.id === input.nextStepTurnId;
    const editing = state.bubbleEditing?.turnId === turn.id ? `${state.bubbleEditing.missing.length}:${state.bubbleEditing.sendable}:${state.bubbleEditing.text}` : "";
    const expanded = [...state.expandedMessages].filter(key => key.startsWith(`${turn.id}:`)).join("\0");
    const stamp = [actions.details.has(turn.id), state.open.get(turn.id), state.thinkingOpen.get(turn.id), expanded, task !== undefined && state.stopping.has(task), state.sendingNow.has(turn.id),
      task !== undefined && state.rerunning.has(task), state.workStartedAt.get(turn.id), state.signin.get(turn.id), view.messages?.length, turnLook.presenceTurnId === turn.id,
      turn.id === latestFailedTurnId, turn.id === signinTurnId, turn.id === shape.unfinishedTurnId, turn.id === shape.unfinishedTurnId && shape.unfinishedError,
      item.together?.map(earlier => `${earlier.id}:${earlier.status}:${earlier.messages?.length ?? 0}`).join(",") ?? "",
      editing, view.version ?? 0, nextStep, item.part ? `${item.part.from ?? ""}-${item.part.until ?? ""}-${item.part.owner ?? ""}` : "", tailPresence, dayNumber(state.nowMs)];
    return { key: item.key, turnId: turn.id, html: input.line({ key: item.key, item, view, stamp, cardTurn,
      look: { ...turnLook, regenerateTurnId: turn.id, latestFailedTurnId, signinTurnId, nextStepTurnId: nextStep ? turn.id : undefined, exchangeTogether: item.together, part: item.part } }) };
  }).filter(line => line.html !== "");
  const pendingAt = sentHere[0]?.sentAt ?? hearing;
  const newest = newestMatch(chronological, visibleTurn);
  if (pendingAt !== undefined && startsAnew(pendingAt, newest && lastSpokenAt(newest))) out.push({ key: `time:pending:${pendingAt}`, html: dayHTML(momentLabel(pendingAt, state.nowMs)) });
  for (const sent of sentHere) out.push({ key: sent.key, html: pendingLine(sent, expandedSent(sent), !additions && !hearingHere) });
  if (hearingHere) out.push({ key: "hearing", html: pendingTurnHTML(null, VOICE, shape, [], { time: hearing }, state.nowMs, false, !additions, tailWords) });
  endThread(out, { turns: input.later ? undefined : chronological, commands: input.later ? undefined : input.commands, cards, items, sent: sentHere,
    plan: plan ? { key: `plan:${plan.key}`, body: plan.body } : undefined,
    presence: { key: input.presenceKey, live: tailPresence ? livePresenceHTML(shape, tailWords.progress, tailWords.words, tailWords.doer) : undefined,
      after: !plan && mounted.some(waitingTurn) ? last?.key : undefined, under: under ? livePresenceHTML(shape, undefined, false, tailWords.doer) : undefined } });
  return out;
}

export const latestAnsweredId = (turns: readonly AgentTurn[]): number => turns.filter(turn => (turn.question.trim() || sourceOf(turn) === "continuation") && sourceOf(turn) !== "routine" && sourceOf(turn) !== "member" && turn.route !== "exchange" && !delegatedTurn(turn) && (turn.text.trim() || turn.messages?.some(m => m.kind === "reply"))).reduce((id, turn) => Math.max(id, turn.id), 0);

export const stillWorking = (turn: AgentTurn): boolean => turn.status === "running" || isLive(turn.task);
