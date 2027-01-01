import { esc } from "./ui";
import { dayNumber, momentLabel } from "./format";
import type { AgentTurn, OwnerQuestion } from "./types";
import { publicEventText } from "./public-event";

export const VOICE = "voice";
export const TYPED = "app";

export const sourceOf = (turn: AgentTurn): string => turn.source || VOICE;

type Arrival = Pick<AgentTurn, "id" | "read_id" | "queue_seq">;

export const waitingTurn = (turn: AgentTurn | Arrival): boolean =>
  "status" in turn && (turn.status === "queued" || !!turn.steering) && !exchangeTurn(turn);

const arrival = (turn: Arrival): number => turn.read_id ?? turn.id;
const queuePlace = (turn: Arrival): number => turn.queue_seq ?? turn.id;

export function threadOrder<T extends Arrival>(turns: readonly T[]): T[] {
  return [...turns].sort((a, b) => {
    const left = waitingTurn(a), right = waitingTurn(b);
    if (left !== right) return left ? 1 : -1;
    return left ? queuePlace(a) - queuePlace(b) : arrival(a) - arrival(b);
  });
}

export function newestMatch<T>(ordered: readonly T[], matches: (item: T) => boolean): T | undefined {
  for (let index = ordered.length - 1; index >= 0; index--) {
    const item = ordered[index]!;
    if (matches(item)) return item;
  }
  return undefined;
}

type MessageSource = Pick<AgentTurn, "messages"> & Partial<Pick<AgentTurn, "status">>;

export function sentMessages(turn: MessageSource): NonNullable<AgentTurn["messages"]> {
  const messages = turn.messages ?? [];
  if (!messages.some(m => m.kind === "media")) return messages;
  const running = ["running", "queued", "confirm"].includes(turn.status ?? "");
  const replaced = new Set<string>();
  const drafts = new Map<number, string>();
  let reply = -1;
  for (const message of messages) {
    if (message.kind === "reply" && message.text.trim()) reply = Math.max(reply, message.seq);
    if (message.kind !== "media") continue;
    try {
      const data = JSON.parse(message.text);
      if (data?.draft !== true || typeof data.attachment?.id !== "string") continue;
      drafts.set(message.seq, data.attachment.id);
      if (Array.isArray(data.replaces)) for (const id of data.replaces) replaced.add(id);
    } catch { }
  }
  return messages.filter(m => !drafts.has(m.seq) || (!replaced.has(drafts.get(m.seq)!) && (!running || m.seq < reply)));
}

export function turnMessageOrder(turn: MessageSource): NonNullable<AgentTurn["messages"]> {
  return [...sentMessages(turn)].sort((a, b) => a.seq - b.seq);
}

export function turnQuestionOrder(questions: readonly OwnerQuestion[], replies: readonly { seq: number; at_ms: number }[]) {
  return questions.map(question => {
    if (question.after_message_seq !== undefined) return { question, before: question.after_message_seq + 1, at: 0 };
    const at = question.created_at_ms ?? -Infinity;
    const before = at === -Infinity ? -Infinity : replies.find(reply => reply.at_ms > at)?.seq ?? Infinity;
    return { question, before, at };
  }).sort((a, b) => (a.before === b.before ? a.at - b.at : a.before - b.before));
}

export interface TurnPart {
  from?: number;
  until?: number;
  after?: number;
  owner?: "question" | "answer";
  since?: number;
}

const PAUSE_MS = 15 * 60_000;

export const startsAnew = (at: number, before: number | null | undefined): boolean =>
  !before || at > before && (at - before >= PAUSE_MS || dayNumber(at) !== dayNumber(before));

export const turnLineArrival = (turn: AgentTurn, line: { after_turn_id?: number }): number => line.after_turn_id ?? turn.id;

export type ThreadItem =
  | { kind: "day"; key: string; label: string }
  | { kind: "turn"; key: string; turn: AgentTurn; together?: AgentTurn[]; part?: TurnPart };

const bareExchange = (turn: AgentTurn): boolean => exchangeTurn(turn) && turn.status !== "confirm" &&
  !turn.permissions?.length && !turn.connectors?.length && !turn.secrets?.length && !turn.computers?.length;

export const exchangeTurn = (turn: AgentTurn): boolean =>
  turn.scope === "exchange" || turn.route === "exchange" || sourceOf(turn) === "member" || sourceOf(turn) === "main";

export function startedTurns(turns: readonly AgentTurn[]): readonly AgentTurn[] {
  let first: AgentTurn | undefined;
  for (const turn of turns) {
    if (exchangeTurn(turn)) continue;
    if (working(turn) || turn.steering) return turns;
    if (turn.status === "queued" && (!first || queuePlace(turn) < queuePlace(first))) first = turn;
  }
  return first ? turns.map(turn => turn === first ? { ...turn, status: "running", read_id: Number.MAX_SAFE_INTEGER } : turn) : turns;
}

export const passedOnTurn = (turn: AgentTurn): boolean => sourceOf(turn) === "side" && !exchangeTurn(turn);

export const delegatedTurn = (turn: AgentTurn): boolean => passedOnTurn(turn) ||
  (turn.route === "worker" || turn.route === "delegate") && turn.peer_id != null && turn.peer_id !== turn.member_id;

export const ownerTurn = (turn: AgentTurn): boolean =>
  sourceOf(turn) !== "routine" && sourceOf(turn) !== "member" && turn.route !== "exchange" && !delegatedTurn(turn);

const TASK_START = /^proactive:\d+:run$/;

export function visibleTurn(turn: AgentTurn): boolean {
  if (turn.scope === "room" || turn.scope === "quarantine" || TASK_START.test(turn.session_id ?? "")) return false;
  if (exchangeTurn(turn)) return !!(turn.question.trim() ||
    (turn.status !== "running" && turn.status !== "confirm" && (turn.detail || turn.text).trim()));
  return !!(turn.question.trim() || turn.text.trim() || turn.detail?.trim() ||
    sentMessages(turn).some(message => message.text.trim()) || turn.attachments?.length || turn.handoffs?.length ||
    turn.connectors?.length || turn.secrets?.length || turn.computers?.length || turn.permissions?.length || turn.drafts?.length || turn.pages?.length ||
    turn.pairings?.length || turn.templates?.length ||
    turn.status === "running" || turn.status === "confirm" || (turn.task && !stoppedQuietly(turn)) || turn.steps?.length);
}

const stoppedQuietly = (turn: AgentTurn): boolean => turn.task?.state === "cancelled" && !turn.steps?.length;

const shownSince = (work: AgentTurn, from: number): boolean => {
  const over = work.status !== "running" && work.status !== "confirm";
  return sentMessages(work).some(message => turnLineArrival(work, message) >= from && (over || message.kind === "reply" || message.kind === "media"));
};

const working = (turn: AgentTurn): boolean => turn.status === "running" || turn.status === "confirm" ||
  turn.task?.state === "running" || turn.task?.state === "queued" || turn.task?.state === "waiting";

function joinedWork(oldestFirst: readonly AgentTurn[]): Map<number, AgentTurn[]> {
  const joined = new Map<number, AgentTurn[]>();
  oldestFirst.forEach((turn, index) => {
    if (waitingTurn(turn)) return;
    const from = arrival(turn);
    const exchange = exchangeTurn(turn);
    const ownAnswer = turn.route !== "owner_input" && !exchange;
    if (ownAnswer && (!ownerTurn(turn) || turn.setup || sourceOf(turn) === "connector" ||
      !(turn.question.trim() || turn.attachments?.length))) return;
    for (let earlier = index - 1; earlier >= 0; earlier--) {
      const work = oldestFirst[earlier]!;
      if (work.route === "owner_input" || exchangeTurn(work)) continue;
      if (!exchange && ((work.member_id ?? 0) !== (turn.member_id ?? 0) || work.conversation_id !== turn.conversation_id)) continue;
      const joins = exchange ? working(work) || shownSince(work, from)
        : stretchShows(work, { from }) || (ownAnswer
          ? work.messages?.some(message => message.kind === "progress" && turnLineArrival(work, message) >= from && message.text.trim())
          : shownSince(work, from));
      if (!joins) continue;
      const inputs = joined.get(work.id);
      if (inputs) inputs.push(turn);
      else joined.set(work.id, [turn]);
      if (exchange) return;
    }
  });
  return joined;
}

const inlineEvent = (text: string): boolean => {
  try { return ["job_set", "renamed", "meeting", "skill_learned", "computer_woke", "context_compacted"].includes(JSON.parse(text)?.type); } catch { return false; }
};

function stretchShows(turn: AgentTurn, part: TurnPart): boolean {
  const inside = (line: { after_turn_id?: number }): boolean => {
    const arrival = turnLineArrival(turn, line);
    return (part.from === undefined || arrival >= part.from) && (part.until === undefined || arrival < part.until);
  };
  if (part.from === undefined && (turn.question.trim() || turn.attachments?.length || turn.handoffs?.length || turn.drafts?.length ||
    turn.permissions?.length || turn.resumed_apps?.length || turn.resumed_secrets?.length || turn.resumed_computers?.length)) return true;
  return sentMessages(turn).some(message => inside(message) && message.text.trim() !== "" &&
      (message.kind === "reply" || message.kind === "media" || (message.kind === "event" && inlineEvent(message.text)))) ||
    (turn.owner_questions ?? []).some(question => question.state !== "asked" && inside(question));
}

const spokenAt = (turn: AgentTurn, part: TurnPart = {}): number[] => sentMessages(turn).filter(message => {
  const arrived = turnLineArrival(turn, message);
  return message.at_ms && message.text.trim() && (message.kind === "reply" || message.kind === "media") &&
    (part.from === undefined || arrived >= part.from) && (part.until === undefined || arrived < part.until);
}).map(message => message.at_ms);

export const turnOpenedAt = (turn: AgentTurn): number =>
  turn.question.trim() || turn.quote || turn.attachments?.length ? turn.created_at_ms : spokenAt(turn)[0] ?? turn.created_at_ms;

export const lastSpokenAt = (turn: AgentTurn, part?: TurnPart): number => Math.max(turnOpenedAt(turn), ...spokenAt(turn, part));

export function threadItems(turns: readonly AgentTurn[], nowMs: number): ThreadItem[] {
  const oldestFirst = threadOrder(turns).filter(visibleTurn);
  const joined = joinedWork(oldestFirst);
  const workOf = new Map<number, { work: AgentTurn; until?: number }[]>();
  for (const work of oldestFirst) {
    joined.get(work.id)?.forEach((input, index, inputs) => {
      const stretches = workOf.get(input.id) ?? [];
      const next = inputs[index + 1];
      stretches.push({ work, until: next && arrival(next) });
      workOf.set(input.id, stretches);
    });
  }
  const items: ThreadItem[] = [];
  let previous: number | null = null;
  const dated = (turn: AgentTurn): void => {
    const at = turnOpenedAt(turn), input = joined.get(turn.id)?.[0];
    if (startsAnew(at, previous)) items.push({ kind: "day", key: `time:${turn.id}`, label: momentLabel(at, nowMs) });
    previous = Math.max(previous ?? 0, lastSpokenAt(turn, { until: input && arrival(input) }));
  };
  const stretchAfter = (turn: AgentTurn, from: number | undefined): void => {
    for (const { work, until } of workOf.get(turn.id) ?? []) {
      const part: TurnPart = { ...(from === undefined ? {} : { from }), ...(until === undefined ? {} : { until }), after: turn.id, since: turn.created_at_ms };
      items.push({ kind: "turn", key: `turn:${work.id}:after:${turn.id}`, turn: work, part });
      previous = Math.max(previous ?? 0, ...spokenAt(work, part));
    }
  };
  for (const turn of oldestFirst) {
    dated(turn);
    const last = items[items.length - 1];
    const quiet = last?.kind === "turn" && last.part?.until !== undefined && workOf.get(turn.id)?.[0].work === last.turn &&
      !stretchShows(last.turn, last.part) ? last : undefined;
    const line = quiet ? items[items.length - 2] : last;
    if (line?.kind === "turn" && bareExchange(turn) && bareExchange(line.turn) && (line.turn.peer_id ?? 0) === (turn.peer_id ?? 0)) {
      if (quiet) items.pop();
      items[items.length - 1] = { kind: "turn", key: `turn:${turn.id}`, turn, together: [...(line.together ?? []), line.turn] };
      stretchAfter(turn, quiet ? quiet.part?.from : arrival(turn));
      continue;
    }
    const input = joined.get(turn.id)?.[0];
    const until = input && arrival(input);
    if (workOf.has(turn.id) && turn.route !== "owner_input" && !exchangeTurn(turn)) {
      items.push({ kind: "turn", key: `turn:${turn.id}`, turn, part: { owner: "question" } });
      stretchAfter(turn, arrival(turn));
      items.push({ kind: "turn", key: `turn:${turn.id}:answer`, turn, part: { owner: "answer", until } });
    } else {
      items.push({ kind: "turn", key: `turn:${turn.id}`, turn, part: until === undefined ? undefined : { until } });
      stretchAfter(turn, arrival(turn));
    }
  }
  return items;
}

const fold = (text: string): string => text.normalize("NFKC").toLocaleLowerCase();

export function turnMatches(turn: AgentTurn, query: string): boolean {
  const q = fold(query.trim());
  if (q === "") return true;
  return [turn.question, turn.text, turn.detail ?? "", ...sentMessages(turn).map(publicEventText)].some((text) => fold(text).includes(q));
}

export function highlightHTML(text: string, query: string): string {
  const q = fold(query.trim());
  if (q === "") return esc(text);
  const folded = fold(text);
  if (folded.length !== text.length) return esc(text);
  let html = "";
  let from = 0;
  for (let at = folded.indexOf(q); at !== -1; at = folded.indexOf(q, at + q.length)) {
    html += esc(text.slice(from, at)) + `<mark>${esc(text.slice(at, at + q.length))}</mark>`;
    from = at + q.length;
  }
  return html + esc(text.slice(from));
}

export function hasDetail(turn: AgentTurn): turn is AgentTurn & { detail: string } {
  return typeof turn.detail === "string" && turn.detail.trim() !== "" && turn.detail.trim() !== turn.text.trim();
}

export function mergeTurns(loaded: readonly AgentTurn[], page: readonly AgentTurn[]): AgentTurn[] {
  const known = new Set(loaded.map((turn) => turn.id));
  return threadOrder([...loaded, ...page.filter((turn) => !known.has(turn.id))]);
}

export function refreshTurns(
  loaded: readonly AgentTurn[],
  newest: readonly AgentTurn[],
  pageSize: number,
): { turns: AgentTurn[]; keptOlder: boolean } {
  const floor = oldestId(newest);
  const older = floor === undefined ? [] : loaded.filter((turn) => turn.id < floor);
  const joins = floor !== undefined && newest.length >= pageSize && loaded.some((turn) => turn.id >= floor);
  if (older.length === 0 || !joins) return { turns: mergeTurns(newest, []), keptOlder: false };
  return { turns: mergeTurns(newest, older), keptOlder: true };
}

export function oldestId(turns: readonly AgentTurn[]): number | undefined {
  return turns.length === 0 ? undefined : Math.min(...turns.map((turn) => turn.id));
}
