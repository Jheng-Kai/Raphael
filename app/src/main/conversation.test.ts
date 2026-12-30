import { afterEach, describe, expect, test } from "vitest";
import { momentLabel } from "./format";
import { setLocale } from "./i18n";
import {
  TYPED,
  VOICE,
  hasDetail,
  highlightHTML,
  lastSpokenAt,
  mergeTurns,
  oldestId,
  refreshTurns,
  sourceOf,
  startedTurns,
  startsAnew,
  threadItems,
  threadOrder,
  turnMatches,
  type TurnPart,
} from "./conversation";
import type { AgentTurn } from "./types";

afterEach(() => setLocale("zh-TW"));

const at = (iso: string): number => Date.parse(iso);
const now = at("2026-10-20T10:00:00+08:00");

function turn(id: number, when: string, more: Partial<AgentTurn> = {}): AgentTurn {
  return {
    id,
    created_at_ms: at(when),
    question: `問題 ${id}`,
    route: "chat",
    prefix: "答",
    text: `回答 ${id}`,
    detail: null,
    status: "done",
    session_id: `press-${id}`,
    source: "voice",
    ...more,
  };
}

const NEWEST_FIRST = [
  turn(5, "2026-10-20T09:12:00+08:00"),
  turn(4, "2026-10-19T23:58:00+08:00"),
  turn(3, "2026-10-19T09:00:00+08:00"),
  turn(2, "2026-10-17T12:00:00+08:00"),
  turn(1, "2025-12-31T12:00:00+08:00"),
];

const placed = (part?: TurnPart): TurnPart | null => {
  if (!part) return null;
  const { since: _, ...rest } = part;
  return rest;
};

describe("one thread", () => {
  test("a Telegram message received after app messages stays at the bottom despite its older timestamp", () => {
    const first = turn(1, "2026-10-20T09:00:00+08:00", { source: "app", member_id: 2 });
    const second = turn(2, "2026-10-20T09:02:00+08:00", { source: "app", member_id: 2 });
    const latest = turn(3, "2026-10-20T09:01:00+08:00", { source: "telegram", member_id: 2 });
    const shown = (turns: AgentTurn[]): number[] => threadItems(turns, now).flatMap(item => item.kind === "turn" ? [item.turn.id] : []);
    expect(shown([second, first])).toEqual([1, 2]);
    expect(shown([latest, second, first])).toEqual([1, 2, 3]);
  });

  test("thread order is stable through refreshes and pages with overlapping history", () => {
    const rows = [
      turn(1, "2026-10-20T09:04:00+08:00"),
      turn(2, "2026-10-20T09:03:00+08:00", { source: "app" }),
      turn(3, "2026-10-19T09:02:00+08:00", { source: "telegram" }),
      turn(4, "2026-10-18T09:01:00+08:00", { source: "routine" }),
    ];
    const ids = (turns: readonly AgentTurn[]) => turns.map(turn => turn.id);
    const shown = threadOrder([rows[2], rows[1]]);
    expect(ids(shown)).toEqual([2, 3]);
    const updated = { ...rows[2], text: "A reply", created_at_ms: now };
    const refreshed = refreshTurns(shown, [rows[3], updated, rows[1]], 3).turns;
    expect(ids(refreshed)).toEqual([2, 3, 4]);
    expect(refreshed[1]).toBe(updated);
    expect(ids(mergeTurns(refreshed, [rows[1], rows[0]]))).toEqual([1, 2, 3, 4]);
    expect(ids(shown)).toEqual([2, 3]);
  });

  test("the same colleague several times in a row on one day is one line; another colleague, the owner or a new day starts a new one", () => {
    const ask = (id: number, when: string, peer: number, more: Partial<AgentTurn> = {}) => turn(id, when, { source: "member", scope: "exchange", peer_id: peer, ...more });
    const items = threadItems([
      ask(1, "2026-10-20T08:00:00+08:00", 0), ask(2, "2026-10-20T08:05:00+08:00", 0), ask(3, "2026-10-20T08:06:00+08:00", 0),
      ask(4, "2026-10-20T08:07:00+08:00", 2),
      turn(5, "2026-10-20T08:08:00+08:00"),
      ask(6, "2026-10-20T08:09:00+08:00", 2),
      ask(7, "2026-10-20T08:10:00+08:00", 2, { status: "confirm" }),
    ], now).filter(item => item.kind === "turn");
    expect(items.map(item => item.kind === "turn" ? [item.key, (item.together ?? []).map(t => t.id)] : [])).toEqual([
      ["turn:3", [1, 2]], ["turn:4", []], ["turn:5", []], ["turn:6", []], ["turn:7", []]]);
  });
  test("empty exchanges and empty finished turns leave neither event lines nor date separators", () => {
    const empty = { question: " ", text: "", detail: null, messages: [] };
    expect(threadItems([
      turn(1, "2026-10-19T09:00:00+08:00", { ...empty, source: "member", scope: "exchange", peer_id: 3 }),
      turn(2, "2026-10-20T09:00:00+08:00", empty),
      turn(4, "2026-10-21T09:00:00+08:00", { ...empty, source: "member", scope: "exchange", peer_id: 3, text: "Unpublished partial answer", status: "running" }),
    ], now)).toEqual([]);
    expect(threadItems([turn(3, "2026-10-20T09:00:00+08:00", { ...empty, status: "running" })], now)).toHaveLength(2);
  });
  test("a task that was stopped before it did anything leaves no line, and one stopped after some work keeps its steps (R-STOP-01)", () => {
    const stopped = { question: "", text: "", detail: null, messages: [], route: "worker", source: "worker", status: "cancelled" as const };
    const task = { id: 7, state: "cancelled", started_at_ms: null, finished_at_ms: 2 };
    expect(threadItems([turn(1, "2026-10-20T09:00:00+08:00", { ...stopped, task })], now)).toEqual([]);
    const step = { kind: "tool", name: "local_time", server: "Raphael", outcome: "ok", ms: 20, at_ms: 1 } as unknown as NonNullable<AgentTurn["steps"]>[number];
    expect(threadItems([turn(2, "2026-10-20T09:00:00+08:00", { ...stopped, task, steps: [step] })], now).filter(item => item.kind === "turn")).toHaveLength(1);
  });
  test("every turn in one thread, oldest first, whatever its source; each day and each pause under its date and time", () => {
    const items = threadItems(
      [
        turn(4, "2026-10-19T23:58:00+08:00", { source: "telegram", session_id: "chat-7" }),
        ...NEWEST_FIRST.filter((t) => t.id !== 4),
        turn(6, "2026-10-20T09:30:00+08:00", { source: "app" }),
      ],
      now,
    );
    const said = (iso: string): string => momentLabel(at(iso), now);
    expect(items.map((item) => (item.kind === "day" ? item.label : item.turn.id))).toEqual([
      said("2025-12-31T12:00:00+08:00"), 1, said("2026-10-17T12:00:00+08:00"), 2, said("2026-10-19T09:00:00+08:00"), 3, said("2026-10-19T23:58:00+08:00"), 4, said("2026-10-20T09:12:00+08:00"), 5, said("2026-10-20T09:30:00+08:00"), 6,
    ]);
    expect(items.filter((item) => item.kind === "turn").map((item) => item.key)).toEqual(["turn:1", "turn:2", "turn:3", "turn:4", "turn:5", "turn:6"]);
    expect(items[0].key).toBe("time:1");
  });

  test("turns of the same moment keep the order they were written in, and the list given is not changed", () => {
    const copy = [...NEWEST_FIRST];
    const same = threadItems([turn(9, "2026-10-20T09:00:00+08:00"), turn(8, "2026-10-20T09:00:00+08:00")], now);
    expect(same.flatMap((item) => (item.kind === "turn" ? [item.turn.id] : []))).toEqual([8, 9]);
    threadItems(NEWEST_FIRST, now);
    expect(NEWEST_FIRST).toEqual(copy);
    expect(threadItems([], now)).toEqual([]);
  });

  test("work a colleague handed over twice in a row is one line in this member's chat, counting both", () => {
    const handed = (id: number, when: string) => turn(id, when, { route: "exchange", source: "member", scope: "exchange", peer_id: 1 });
    const items = threadItems([handed(6, "2026-10-20T09:10:00+08:00"), handed(5, "2026-10-20T09:05:00+08:00")], now);
    expect(items.flatMap((item) => (item.kind === "turn" ? [[item.key, (item.together ?? []).map(t => t.id)]] : []))).toEqual([["turn:6", [5]]]);
  });

  test("the first reply to a handover stands below its read bubble while the original work continues", () => {
    const date = "2026-10-20T09:00:00+08:00";
    const work = turn(1, date, { status: "running", messages: [
      { seq: 1, kind: "reply", text: "The totals are ready.", at_ms: now, after_turn_id: 2 },
      { seq: 2, kind: "reply", text: "I will include June.", at_ms: now, after_turn_id: 3 },
    ] });
    const input = turn(2, date, { source: "app", route: "owner_input", read_id: 3, question: "Include June", text: "" });
    const lines = threadItems([input, work], now).flatMap(item => item.kind === "turn" ? [[item.key, placed(item.part) ?? undefined]] : []);
    expect(lines).toEqual([["turn:1", { until: 3 }], ["turn:2", undefined], ["turn:1:after:2", { from: 3, after: 2 }]]);
  });

  test("a steered message divides replies only once read and old turns keep their original place", () => {
    const start = at("2026-10-20T09:00:00+08:00");
    const said = (seq: number, minutes: number, after_turn_id: number) => ({ seq, kind: "reply" as const, text: `Reply ${seq}`, at_ms: start + minutes * 60_000, after_turn_id });
    const joined = (id: number, minutes: number, more: Partial<AgentTurn> = {}) =>
      turn(id, "2026-10-20T09:00:00+08:00", { created_at_ms: start + minutes * 60_000, route: "owner_input", text: "", source: "app", ...more });
    const lines = (turns: AgentTurn[]) => threadItems(turns, now).flatMap(item => item.kind === "turn" ? [[item.key, placed(item.part)]] : []);
    const work = turn(1, "2026-10-20T09:00:00+08:00", { messages: [said(1, 1, 1), said(2, 5, 2), said(3, 9, 3)] });
    expect(lines([joined(3, 6), work, joined(2, 3)])).toEqual([
      ["turn:1", { until: 2 }],
      ["turn:2", null],
      ["turn:1:after:2", { from: 2, until: 3, after: 2 }],
      ["turn:3", null],
      ["turn:1:after:3", { from: 3, after: 3 }],
    ]);
    expect(lines([work, joined(2, 3), joined(4, 10)]).map(([key]) => key)).toEqual(["turn:1", "turn:2", "turn:1:after:2", "turn:4"]);
    const step = { seq: 4, kind: "progress" as const, text: "Working", at_ms: start + 4 * 60_000, after_turn_id: 2 };
    const running = { ...work, status: "running", messages: [said(1, 1, 1), step] };
    expect(lines([running, joined(2, 3)]).map(([key]) => key)).toEqual(["turn:1", "turn:2"]);
    expect(lines([{ ...running, status: "done" }, joined(2, 3)]).map(([key]) => key)).toEqual(["turn:1", "turn:2", "turn:1:after:2"]);
    expect(lines([work, joined(5, 2, { route: "answer", status: "queued" }), joined(6, 3)])).toEqual([["turn:1", null], ["turn:6", null], ["turn:5", null]]);
    expect(lines([work, joined(2, 3, { steering: true })])).toEqual([["turn:1", null], ["turn:2", null]]);
    expect(lines([work, joined(2, 3, { read_id: 3 })])).toEqual([
      ["turn:1", { until: 3 }], ["turn:2", null], ["turn:1:after:2", { from: 3, after: 2 }],
    ]);
    const asked = turn(7, "2026-10-20T09:00:00+08:00", { source: "member", scope: "exchange", peer_id: 2, messages: [said(1, 1, 7), said(2, 5, 8)] });
    expect(lines([asked, joined(8, 3)]).map(([key]) => key)).toEqual(["turn:7", "turn:8"]);
  });

  test("an owner input divides every earlier work that replies after it, oldest first", () => {
    const start = at("2026-10-20T09:00:00+08:00");
    const said = (seq: number, minutes: number, after_turn_id: number) => ({ seq, kind: "reply" as const, text: `Reply ${seq}`, at_ms: start + minutes * 60_000, after_turn_id });
    const lines = (turns: AgentTurn[]) => threadItems(turns, now).flatMap(item => item.kind === "turn" ? [[item.key, placed(item.part)]] : []);
    const task = turn(1, "2026-10-20T09:00:00+08:00", { status: "running", messages: [said(1, 1, 1), said(2, 12, 3)] });
    const asked = turn(2, "2026-10-20T09:04:00+08:00", { messages: [said(1, 6, 2)] });
    const message = turn(3, "2026-10-20T09:10:00+08:00", { route: "owner_input", text: "", source: "app" });
    expect(lines([message, asked, task])).toEqual([
      ["turn:1", { until: 2 }],
      ["turn:2", { owner: "question" }],
      ["turn:1:after:2", { from: 2, until: 3, after: 2 }],
      ["turn:2:answer", { owner: "answer" }],
      ["turn:3", null],
      ["turn:1:after:3", { from: 3, after: 3 }],
    ]);
    const answered = { ...asked, messages: [said(1, 6, 2), said(2, 11, 3)] };
    expect(lines([task, answered, message]).map(([key]) => key)).toEqual(["turn:1", "turn:2", "turn:1:after:2", "turn:2:answer", "turn:3", "turn:1:after:3", "turn:2:after:3"]);
    expect(lines([task, answered, { ...message, route: "answer" }]).map(([key]) => key)).toEqual([
      "turn:1", "turn:2", "turn:1:after:2", "turn:2:answer", "turn:3", "turn:1:after:3", "turn:2:after:3", "turn:3:answer",
    ]);
    expect(lines([{ ...task, messages: [said(1, 1, 1)] }, asked, message]).map(([key]) => key)).toEqual(["turn:1", "turn:2", "turn:3"]);
  });

  describe("an owner's own answer turn during earlier work", () => {
    const start = at("2026-10-20T20:41:08+08:00");
    const later = at("2026-10-20T20:43:21+08:00");
    const sent = at("2026-10-20T20:42:24+08:00");
    const row = (id: number, time: number, more: Partial<AgentTurn> = {}) =>
      turn(id, "2026-10-20T20:41:08+08:00", { created_at_ms: time, member_id: 2, conversation_id: 4, source: "app", ...more });
    const work = row(2072, start, { status: "superseded", messages: [
      { seq: 1, kind: "reply", at_ms: start + 1000, text: "I opened the site." },
      { seq: 2, kind: "reply", at_ms: later, after_turn_id: 2073, text: "I will check the whole page." },
    ] });
    const answer = row(2073, sent);
    const keys = (...turns: AgentTurn[]) => threadItems(turns, now).filter(item => item.kind === "turn").map(item => item.key);

    test("send now keeps both replies above the message that waited for them", () => {
      const waiting = ["turn:2072", "turn:2073"];
      expect(keys({ ...work, status: "running" }, { ...answer, status: "queued" })).toEqual(waiting);
      expect(keys(work, { ...answer, status: "queued" })).toEqual(waiting);
      const read = { ...answer, read_id: 2074 };
      expect(keys({ ...work, status: "done" }, { ...read, status: "running" })).toEqual(waiting);
      expect(keys(read, work)).toEqual(waiting);
      expect(keys(work, { ...read, created_at_ms: later + 1 })).toEqual(waiting);
    });

    test("a separate message after work ended keeps its intact turn in the same conversation", () => {
      const ended = { ...work, messages: work.messages?.map(line => ({ ...line, after_turn_id: work.id })) };
      expect(keys(ended, { ...answer, created_at_ms: later + 1 })).toEqual(["turn:2072", "turn:2073"]);
      expect(keys({ ...work, status: "done", messages: work.messages?.slice(0, 1) }, answer)).toEqual(["turn:2072", "turn:2073"]);
      expect(keys(work, { ...answer, conversation_id: 5 })).toEqual(["turn:2072", "turn:2073"]);
      expect(keys(work, { ...answer, member_id: 3 })).toEqual(["turn:2072", "turn:2073"]);
      expect(keys(work, { ...answer, scope: "room" })).toEqual(["turn:2072"]);
    });

    test("send now puts the promoted message first until both are read in that order", () => {
      const waiting = { ...answer, status: "queued", queue_seq: 2, text: "" };
      const promoted = row(2074, sent - 1, { status: "queued", queue_seq: 0, text: "" });
      const exchange = row(2075, sent - 2, { route: "exchange", scope: "exchange", source: "member" });
      const order = ["turn:2072", "turn:2075", "turn:2074", "turn:2073"];
      expect(keys(waiting, promoted, exchange, work)).toEqual(order);
      const running = { ...promoted, status: "running", read_id: 2076, queue_seq: undefined };
      expect(keys(...startedTurns([waiting, running, exchange, work]))).toEqual(order);
      expect(keys({ ...answer, read_id: 2077, route: "owner_input" }, exchange, running, work)).toEqual(order);
      expect(keys({ ...waiting, steering: true, status: "done", route: "owner_input" }, promoted, work)).toEqual(["turn:2072", "turn:2074", "turn:2073"]);
    });

    test.each([0, 2])("a background report straddles the read point through refresh and older pages in member %i", member_id => {
      const task = { ...work, member_id, status: "running", task: { id: 7, state: "running" } as AgentTurn["task"] };
      const waiting = { ...answer, member_id, status: "queued", text: "" };
      const reply = { seq: 3, kind: "reply" as const, text: "Later report", at_ms: start - 1000, after_turn_id: 2074 };
      const order = (turns: AgentTurn[]) => threadItems(turns, now).flatMap(item => {
        if (item.kind !== "turn") return [];
        const { from = 0, until = Infinity, owner } = item.part ?? {};
        const words = owner === "question" ? [] : item.turn.messages?.filter(line =>
          (line.after_turn_id ?? item.turn.id) >= from && (line.after_turn_id ?? item.turn.id) < until).map(line => line.text);
        return [item.key, ...words ?? []];
      });
      const before = ["turn:2072", "I opened the site.", "I will check the whole page.", "turn:2073"];
      expect(order([waiting, task])).toEqual(before);
      const read = { ...waiting, status: "running", read_id: 2074 };
      expect(order([read, task])).toEqual(before);
      const reported = { ...task, messages: [...task.messages!, reply] };
      const answered = { ...read, status: "done", messages: [{ ...reply, seq: 1, text: "New answer" }] };
      const expected = [...before, "turn:2072:after:2073", "Later report", "turn:2073:answer", "New answer"];
      expect(order([reported, answered])).toEqual(expected);
      const history = [{ ...reported, status: "done", task: { ...task.task!, state: "done" } }, answered];
      expect(order(refreshTurns([read, task], history, 2).turns)).toEqual(expected);
      expect(order(mergeTurns([answered], history))).toEqual(expected);
      expect(order(JSON.parse(JSON.stringify(history)))).toEqual(expected);
    });

    test("owner input, a colleague exchange and an independent owner turn divide the same work", () => {
      const input = row(2073, sent - 20_000, { route: "owner_input", text: "" });
      const exchange = row(2074, sent - 10_000, { route: "exchange", scope: "exchange", source: "member", peer_id: 3 });
      const busy = { ...work, status: "running", messages: work.messages?.map(line => line.seq === 2 ? { ...line, after_turn_id: 2075 } : line) };
      expect(keys({ ...answer, id: 2075 }, busy, exchange, input)).toEqual([
        "turn:2072", "turn:2073", "turn:2072:after:2073", "turn:2074",
        "turn:2072:after:2074", "turn:2075", "turn:2072:after:2075", "turn:2075:answer",
      ]);
    });
  });

  describe("a colleague's exchange that came while the member worked stands inside that work, where it came", () => {
    const start = at("2026-10-20T09:00:00+08:00");
    const min = (minutes: number) => start + minutes * 60_000;
    const said = (seq: number, minutes: number, after_turn_id: number, kind: "reply" | "progress" | "event" = "reply") => ({ seq, kind, text: `Said ${seq}`, at_ms: min(minutes), after_turn_id });
    const work = (more: Partial<AgentTurn> = {}) => turn(1, "2026-10-20T09:00:00+08:00", { status: "running", messages: [said(1, 1, 1)], ...more });
    const exchange = (id: number, minutes: number, more: Partial<AgentTurn> = {}) =>
      turn(id, "2026-10-20T09:00:00+08:00", { created_at_ms: min(minutes), source: "member", scope: "exchange", route: "exchange", peer_id: 2, ...more });
    const lines = (turns: AgentTurn[]) => threadItems(turns, now).flatMap(item => item.kind === "turn"
      ? [[item.key, placed(item.part), (item.together ?? []).map(earlier => earlier.id)]] : []);

    test("running work: what it said before stays above the exchange line, and the rest of it, its live line, below", () => {
      expect(lines([exchange(2, 3), work({ messages: [said(1, 1, 1), said(2, 4, 2, "progress")] })])).toEqual([
        ["turn:1", { until: 2 }, []],
        ["turn:2", null, []],
        ["turn:1:after:2", { from: 2, after: 2 }, []],
      ]);
      expect(lines([work({ status: "confirm" }), exchange(2, 3)]).map(([key]) => key)).toEqual(["turn:1", "turn:2", "turn:1:after:2"]);
      expect(lines([work({ status: "done", task: { id: 7, state: "running", started_at_ms: start, finished_at_ms: null } as AgentTurn["task"] }), exchange(2, 3)])
        .map(([key]) => key)).toEqual(["turn:1", "turn:2", "turn:1:after:2"]);
    });

    test("finished work: the reply it gave after the exchange stays under the exchange line", () => {
      expect(lines([work({ status: "done", messages: [said(1, 1, 1), said(2, 6, 2)] }), exchange(2, 3)])).toEqual([
        ["turn:1", { until: 2 }, []],
        ["turn:2", null, []],
        ["turn:1:after:2", { from: 2, after: 2 }, []],
      ]);
      expect(lines([work({ status: "done", messages: [said(1, 1, 1), said(2, 2, 1)] }), exchange(2, 3)])).toEqual([["turn:1", null, []], ["turn:2", null, []]]);
    });

    test("two exchanges with the same colleague are one line while the work says nothing between them, and two when it does", () => {
      expect(lines([work({ messages: [said(1, 1, 1), said(2, 4, 2, "progress")] }), exchange(2, 3), exchange(3, 5)])).toEqual([
        ["turn:1", { until: 2 }, []],
        ["turn:3", null, [2]],
        ["turn:1:after:3", { from: 2, after: 3 }, []],
      ]);
      expect(lines([work({ messages: [said(1, 1, 1), said(2, 4, 2)] }), exchange(2, 3), exchange(3, 5)])).toEqual([
        ["turn:1", { until: 2 }, []],
        ["turn:2", null, []],
        ["turn:1:after:2", { from: 2, until: 3, after: 2 }, []],
        ["turn:3", null, []],
        ["turn:1:after:3", { from: 3, after: 3 }, []],
      ]);
      const handed = work({ id: 2, question: "", route: "worker", source: "worker", peer_id: 2, member_id: 5, messages: [said(1, 4, 3, "event")] });
      expect(lines([exchange(1, -1, { status: "running", text: "" }), handed, exchange(3, 3)])).toEqual([
        ["turn:3", null, [1]],
        ["turn:2:after:3", { after: 3 }, []],
      ]);
    });

    test("an exchange before any work stands where it came, and the work after it is one line", () => {
      expect(lines([exchange(1, -5), work({ id: 2 })])).toEqual([["turn:1", null, []], ["turn:2", null, []]]);
    });

    test("owner messages and an exchange in the same work each stand at their own moment inside it", () => {
      const input = (id: number, minutes: number) => turn(id, "2026-10-20T09:00:00+08:00", { created_at_ms: min(minutes), route: "owner_input", text: "", source: "app" });
      const busy = work({ messages: [said(1, 1, 1), said(2, 3, 2), said(3, 6, 3), said(4, 8, 4)] });
      expect(lines([busy, input(2, 2), exchange(3, 5), input(4, 7)])).toEqual([
        ["turn:1", { until: 2 }, []],
        ["turn:2", null, []],
        ["turn:1:after:2", { from: 2, until: 3, after: 2 }, []],
        ["turn:3", null, []],
        ["turn:1:after:3", { from: 3, until: 4, after: 3 }, []],
        ["turn:4", null, []],
        ["turn:1:after:4", { from: 4, after: 4 }, []],
      ]);
      expect(lines([work(), exchange(3, 5), input(4, 7)]).map(([key]) => key)).toEqual(["turn:1", "turn:3", "turn:1:after:3", "turn:4"]);
    });

    test("an exchange divides the nearest work still under way past finished turns and queued words", () => {
      const between = turn(2, "2026-10-20T09:02:00+08:00", { messages: [said(1, 2.5, 2)] });
      expect(lines([work(), between, exchange(3, 4)])).toEqual([
        ["turn:1", { until: 3 }, []],
        ["turn:2", null, []],
        ["turn:3", null, []],
        ["turn:1:after:3", { from: 3, after: 3 }, []],
      ]);
      const queued = turn(2, "2026-10-20T09:02:00+08:00", { status: "queued", route: "answer", text: "", source: "app" });
      expect(lines([work(), queued, exchange(3, 4)]).map(([key]) => key)).toEqual(["turn:1", "turn:3", "turn:1:after:3", "turn:2"]);
      expect(lines([work(), work({ id: 2 }), exchange(3, 4)]).map(([key]) => key)).toEqual(["turn:1", "turn:2", "turn:3", "turn:2:after:3"]);
    });
  });

  test("a turn from a core that keeps no source is a spoken one", () => {
    const old = { ...turn(1, "2026-10-20T09:00:00+08:00") };
    delete old.source;
    expect(sourceOf(old)).toBe(VOICE);
    expect(sourceOf(turn(2, "2026-10-20T09:00:00+08:00", { source: "app" }))).toBe(TYPED);
  });
});

test("a message the core has just taken in, with nothing working or waiting ahead of it, is drawn as started, and one behind other work still waits", () => {
  const done = turn(1, "2026-10-20T09:00:00+08:00");
  const fresh = turn(2, "2026-10-20T09:01:00+08:00", { status: "queued", text: "" });
  const status = (turns: AgentTurn[]): string[] => startedTurns(turns).map(item => item.status);
  expect(status([done, fresh])).toEqual(["done", "running"]);
  expect(status([turn(3, "2026-10-20T09:02:00+08:00", { status: "queued", text: "" }), fresh, done])).toEqual(["queued", "running", "done"]);
  expect(status([{ ...done, status: "running" }, fresh])).toEqual(["running", "queued"]);
  expect(status([{ ...done, status: "confirm" }, fresh])).toEqual(["confirm", "queued"]);
  expect(status([{ ...done, task: { id: 4, state: "waiting" } as AgentTurn["task"] }, fresh])).toEqual(["done", "queued"]);
  expect(status([{ ...done, status: "running", scope: "exchange" }, fresh])).toEqual(["running", "running"]);
  const promoted = turn(3, "2026-10-20T09:02:00+08:00", { status: "queued", queue_seq: 0, text: "" });
  expect(status([promoted, { ...fresh, queue_seq: 1 }, done])).toEqual(["running", "queued", "done"]);
  expect(status([{ ...done, steering: true }, fresh])).toEqual(["done", "queued"]);
  const late = { ...done, messages: [{ seq: 1, kind: "reply" as const, text: "Said while it waited", at_ms: done.created_at_ms, after_turn_id: 5 }] };
  expect(threadItems(startedTurns([{ ...fresh, queue_seq: 1 }, late]), done.created_at_ms).flatMap(item => item.kind === "turn" ? [item.key] : [])).toEqual(["turn:1", "turn:2"]);
  const kept = [done, { ...fresh, status: "running" }];
  expect(startedTurns(kept)).toBe(kept);
  expect(fresh.status).toBe("queued");
});

describe("the search", () => {
  test("a turn holds the words in what was asked, answered or said at length; width and case do not matter", () => {
    const t1 = turn(1, "2026-10-20T09:00:00+08:00", { question: "台北天氣", text: "Rainy in TAIPEI", detail: "帶傘" });
    expect(turnMatches(t1, "台北")).toBe(true);
    expect(turnMatches(t1, "taipei")).toBe(true);
    expect(turnMatches(t1, "ＴＡＩＰＥＩ")).toBe(true);
    expect(turnMatches(t1, "傘")).toBe(true);
    expect(turnMatches(t1, "高雄")).toBe(false);
    expect(turnMatches(t1, "  ")).toBe(true);
  });

  test("the words are marked where they are, and everything else is escaped", () => {
    expect(highlightHTML("「台北下雨，台北好冷」", "台北")).toBe("「<mark>台北</mark>下雨，<mark>台北</mark>好冷」");
    expect(highlightHTML("Rain in Taipei <b>", "TAIPEI")).toBe("Rain in <mark>Taipei</mark> &lt;b&gt;");
    expect(highlightHTML("<i>x</i>", "")).toBe("&lt;i&gt;x&lt;/i&gt;");
    expect(highlightHTML("a<b>c", "<b>")).toBe("a<mark>&lt;b&gt;</mark>c");
  });
});

describe("detail", () => {
  test("a turn has a detail when there is more than its line", () => {
    expect(hasDetail(turn(1, "2026-10-20T09:00:00+08:00", { detail: "更長的說明" }))).toBe(true);
    expect(hasDetail(turn(1, "2026-10-20T09:00:00+08:00", { detail: null }))).toBe(false);
    expect(hasDetail(turn(1, "2026-10-20T09:00:00+08:00", { detail: "   " }))).toBe(false);
    expect(hasDetail(turn(1, "2026-10-20T09:00:00+08:00", { detail: " 回答 1 " }))).toBe(false);
  });
});

describe("paging back", () => {
  test("older turns are added to the loaded ones in arrival order, none twice", () => {
    const loaded = [NEWEST_FIRST[0], NEWEST_FIRST[1], NEWEST_FIRST[2]];
    const merged = mergeTurns(loaded, [NEWEST_FIRST[2], NEWEST_FIRST[3], NEWEST_FIRST[4]]);
    expect(merged.map((t) => t.id)).toEqual([1, 2, 3, 4, 5]);
    expect(mergeTurns([], [])).toEqual([]);
  });

  test("the cursor is the oldest id, and there is none without turns", () => {
    expect(oldestId(NEWEST_FIRST)).toBe(1);
    expect(oldestId([NEWEST_FIRST[0], NEWEST_FIRST[2]])).toBe(3);
    expect(oldestId([])).toBeUndefined();
  });

  test("the newest page brought again keeps the older turns only when it reaches back to them", () => {
    const span = (from: number, to: number): AgentTurn[] =>
      Array.from({ length: to - from + 1 }, (_, i) => turn(to - i, "2026-10-20T09:00:00+08:00"));
    const ids = (turns: AgentTurn[]): number[] => turns.map((t) => t.id);
    const joined = refreshTurns(span(1, 50), span(11, 60), 50);
    expect(ids(joined.turns)).toEqual(ids(threadOrder(span(1, 60))));
    expect(joined.keptOlder).toBe(true);
    const apart = refreshTurns(span(1, 50), span(101, 150), 50);
    expect(ids(apart.turns)).toEqual(ids(threadOrder(span(101, 150))));
    expect(apart.keptOlder).toBe(false);
    expect(refreshTurns(span(1, 50), span(40, 60), 50)).toEqual({ turns: threadOrder(span(40, 60)), keptOlder: false });
    expect(refreshTurns(span(1, 50), [], 50)).toEqual({ turns: [], keptOlder: false });
  });
});

test("a line with the time stands before the next words after a pause, also behind a reply that came late or joined running work", () => {
  const start = at("2026-10-20T09:00:00+08:00"), minutes = (count: number): number => start + count * 60_000;
  const said = (seq: number, late: number, after_turn_id?: number) => ({ seq, kind: "reply" as const, text: `Reply ${seq}`, at_ms: minutes(late), after_turn_id });
  const days = (turns: AgentTurn[]): string[] => threadItems(turns, now).filter(item => item.kind === "day").map(item => item.key);
  const asked = turn(1, "2026-10-20T09:00:00+08:00", { messages: [said(1, 40)] });
  expect(days([asked, turn(2, "2026-10-20T09:50:00+08:00")])).toEqual(["time:1"]);
  expect(days([asked, turn(2, "2026-10-20T09:55:00+08:00")])).toEqual(["time:1", "time:2"]);
  const own = turn(2, "2026-10-20T09:01:00+08:00", { question: "", messages: [said(1, 30)] });
  expect(threadItems([turn(1, "2026-10-20T09:00:00+08:00"), own], now).filter(item => item.kind === "day").map(item => item.label)).toEqual(["2026-10-20T09:00:00+08:00", "2026-10-20T09:30:00+08:00"].map(iso => momentLabel(at(iso), now)));
  expect(lastSpokenAt(asked)).toBe(minutes(40));
  expect([startsAnew(minutes(15), start), startsAnew(minutes(14), start), startsAnew(start, minutes(60)), startsAnew(start, null)]).toEqual([true, false, false, true]);
});
