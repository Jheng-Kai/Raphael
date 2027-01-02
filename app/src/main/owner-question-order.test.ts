// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import { emptyTimelineState, turnHTML, type TurnLook } from "./timeline";
import type { AgentTurn, OwnerQuestion, SecretCard } from "./types";

const LOOK: TurnLook = { face: () => "<i></i>" };
const question = (over: Partial<OwnerQuestion> = {}): OwnerQuestion => ({ id: "q1", task_id: 7, turn_id: 7, member_id: 1, kind: "ask_owner", card_id: "",
  question: "哪一天出發？", options: ["週一", "週二"], free_text: false, state: "answered", result: { state: "answered", answer: "週二" }, ...over });
const turn = (over: Partial<AgentTurn> = {}): AgentTurn => ({ id: 7, member_id: 1, created_at_ms: 1000, question: "安排行程", route: "answer", prefix: "答", text: "已安排。", detail: null,
  status: "done", source: "app", steps: [], task: null,
  messages: [{ seq: 1, kind: "reply", text: "先說明一下。", at_ms: 2000 }, { seq: 2, kind: "reply", text: "已安排。", at_ms: 4000 }], ...over });
const order = (html: string, ...marks: string[]): number[] => marks.map(mark => html.indexOf(mark));

describe("an owner question card in a turn", () => {
  test("waiting for the owner, it stands after every reply", () => {
    const html = turnHTML(turn({ owner_questions: [question({ state: "asked", result: null })] }), emptyTimelineState(), false, LOOK);
    const [first, second, card] = order(html, 'data-seq="1"', 'data-seq="2"', 'data-owner-question="q1"');
    expect(first).toBeGreaterThan(-1);
    expect(card).toBeGreaterThan(second!);
    expect(second).toBeGreaterThan(first!);
  });

  test("answered, it stands where it was asked: before the replies it led to when its time is not known", () => {
    const html = turnHTML(turn({ owner_questions: [question()] }), emptyTimelineState(), false, LOOK);
    const [first, card] = order(html, 'data-seq="1"', 'data-owner-question="q1"');
    expect(card).toBeGreaterThan(-1);
    expect(card).toBeLessThan(first!);
  });

  test("answered or cancelled, it stands among the replies by the time it was asked", () => {
    const between = question({ created_at_ms: 3000 });
    const cancelled = question({ id: "q2", state: "cancelled", result: { state: "cancelled" }, created_at_ms: 5000 });
    const html = turnHTML(turn({ owner_questions: [cancelled, between] }), emptyTimelineState(), false, LOOK);
    const [first, middle, second, last] = order(html, 'data-seq="1"', 'data-owner-question="q1"', 'data-seq="2"', 'data-owner-question="q2"');
    expect(first).toBeLessThan(middle!);
    expect(middle).toBeLessThan(second!);
    expect(second).toBeLessThan(last!);
  });

  test("an answered one and a waiting one: the answered stands in the conversation, the waiting one at its end", () => {
    const html = turnHTML(turn({ owner_questions: [question(), question({ id: "q3", state: "asked", result: null })] }), emptyTimelineState(), false, LOOK);
    const [answered, reply, waiting] = order(html, 'data-owner-question="q1"', 'data-seq="2"', 'data-owner-question="q3"');
    expect(answered).toBeLessThan(reply!);
    expect(waiting).toBeGreaterThan(reply!);
  });

  test("a stored reply sequence places the card even when the clock goes backwards", () => {
    const card = question({ created_at_ms: 1500, after_turn_id: 7, after_message_seq: 1 });
    const html = turnHTML(turn({ owner_questions: [card] }), emptyTimelineState(), false, LOOK);
    const [first, between, second] = order(html, 'data-seq="1"', 'data-owner-question="q1"', 'data-seq="2"');
    expect(first).toBeGreaterThan(-1);
    expect(first).toBeLessThan(between!);
    expect(between).toBeLessThan(second!);
  });
});

describe("the question a card asks is said once", () => {
  const asking = (over: Partial<AgentTurn> = {}): AgentTurn => turn({ route: "delegate", prefix: "", text: "哪一天出發？",
    messages: [{ seq: 1, kind: "reply", text: "哪一天出發？", at_ms: 2000 }], ...over });
  const bubbles = (html: string): number => (html.match(/class="chat-message(?![^"]*owner-message)/g) ?? []).length;
  const render = (value: AgentTurn): HTMLElement => {
    const list = document.createElement("ul");
    list.innerHTML = turnHTML(value, emptyTimelineState(), false, LOOK);
    return list;
  };

  test("answered: the card keeps the question, the answer and its check, with no bubble repeating it", () => {
    const list = render(asking({ owner_questions: [question()] }));
    expect(list.querySelector('[data-owner-question="q1"]')?.textContent).toContain("哪一天出發？");
    expect(list.querySelector('[data-owner-question="q1"]')?.textContent).toContain("週二");
    expect(list.querySelector('[data-seq="1"]')).toBeNull();
    expect(bubbles(list.innerHTML)).toBe(0);
  });

  test("waiting: the card asks it and no bubble says it first", () => {
    const list = render(asking({ owner_questions: [question({ state: "asked", result: null })] }));
    expect(list.querySelector('[data-owner-question="q1"]')).not.toBeNull();
    expect(list.querySelector('[data-seq="1"]')).toBeNull();
    expect(bubbles(list.innerHTML)).toBe(0);
  });

  test("a saved turn whose only words are the question does not bring it back as the turn's text", () => {
    const list = render(asking({ messages: [], owner_questions: [question()] }));
    expect(list.querySelector('[data-owner-question="q1"]')).not.toBeNull();
    expect(bubbles(list.innerHTML)).toBe(0);
  });

  test("answered by a message: the card leaves the conversation and the member's question is its own bubble again", () => {
    for (const result of [{ state: "answered", answer: "週二", by: "message" }, { state: "cancelled", by: "message", said: "先看天氣" }]) {
      const list = render(asking({ owner_questions: [question({ state: result.state === "answered" ? "answered" : "cancelled", result })] }));
      expect(list.querySelector('[data-owner-question="q1"]')).toBeNull();
      expect(list.querySelector('[data-seq="1"]')?.textContent).toContain("哪一天出發？");
      expect(bubbles(list.innerHTML)).toBe(1);
    }
  });

  test("a reply that says something else is still shown", () => {
    const list = render(asking({ text: "好，週二出發。", owner_questions: [question()],
      messages: [{ seq: 1, kind: "reply", text: "哪一天出發？", at_ms: 2000 }, { seq: 2, kind: "reply", text: "好，週二出發。", at_ms: 4000 }] }));
    expect(list.querySelector('[data-seq="1"]')).toBeNull();
    expect(list.querySelector('[data-seq="2"]')?.textContent).toContain("好，週二出發。");
    expect(bubbles(list.innerHTML)).toBe(1);
  });
});

describe("a card the run waited at", () => {
  const key = (over: Partial<SecretCard> = {}): SecretCard => ({ key: true, purpose: "測試", id: "k1", name: "TMP_KEY", secret: "TMP_KEY",
    state: "resumed", error: null, expires_at_ms: 9_000, resumed: true, ...over });
  const waited = (over: Partial<OwnerQuestion> = {}): OwnerQuestion => question({ id: "w1", kind: "request_secret", card_id: "k1", question: "",
    options: [], after_turn_id: 7, after_message_seq: 1, result: { state: "answered" }, ...over });
  const html = (over: Partial<AgentTurn>, look: TurnLook = LOOK): string => turnHTML(turn(over), emptyTimelineState(), false, look);
  const connector = { id: "k1", app: "gmail", name: "Gmail", state: "connected", error: null, expires_at_ms: 9_000, resumed: true };
  const draft = { id: "k1", kind: "email", mode: "card", state: "sent", to: "a@example.com", cc: "", subject: "Plan", body: "Hello", senders: [], from: "", error: null };

  test.each([
    ["key", { secrets: [key()] }, 'data-secret-card="k1"'],
    ["connection", { connectors: [connector] }, 'data-connector="k1"'],
    ["draft", { drafts: [draft] }, 'data-mail-card="k1"'],
  ])("answered, a %s card stays where the run waited and the later words stand under it", (_, cards, mark) => {
    const shown = html({ ...cards, owner_questions: [waited()] } as unknown as Partial<AgentTurn>);
    const [first, card, second] = order(shown, 'data-seq="1"', mark, 'data-seq="2"');
    expect(first).toBeGreaterThan(-1);
    expect(card).toBeGreaterThan(first!);
    expect(second).toBeGreaterThan(card!);
    expect(shown.split(mark)).toHaveLength(2);
  });

  test("it stands at the end while it waits, and so does a card no run waited at", () => {
    for (const over of [{ secrets: [key({ state: "pending", resumed: false })], owner_questions: [waited({ state: "asked", result: null })] }, { secrets: [key()] }]) {
      const [second, card] = order(html(over), 'data-seq="2"', 'data-secret-card="k1"');
      expect(second).toBeGreaterThan(-1);
      expect(card).toBeGreaterThan(second!);
    }
  });

  test("the keys of one request stand together, and a later card that still waits is at the end", () => {
    const shown = html({ secrets: [key(), key({ id: "k2" }), key({ id: "k3", state: "pending", resumed: false })],
      owner_questions: [waited({ card_ids: ["k1", "k2"] }), waited({ id: "w2", card_id: "k3", state: "asked", result: null, after_message_seq: 2 })] });
    const places = order(shown, 'data-seq="1"', 'data-secret-card="k1"', 'data-secret-card="k2"', 'data-seq="2"', 'data-secret-card="k3"');
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(places[0]).toBeGreaterThan(-1);
  });

  test("an answer saved without separate messages stands under it", () => {
    const [card, answer] = order(html({ messages: [], secrets: [key()], owner_questions: [waited({ after_message_seq: -1 })] }), 'data-secret-card="k1"', "已安排。");
    expect(card).toBeGreaterThan(-1);
    expect(answer).toBeGreaterThan(card!);
  });

  test("work parted by a message of the owner shows it once, in the part where it waited", () => {
    const over = { secrets: [key()], owner_questions: [waited()], messages: [{ seq: 1, kind: "reply", text: "先說明一下。", at_ms: 2000 },
      { seq: 2, kind: "reply", text: "已安排。", at_ms: 4000, after_turn_id: 8 }] } as unknown as Partial<AgentTurn>;
    expect(html(over, { ...LOOK, part: { until: 8 } })).toContain('data-secret-card="k1"');
    expect(html(over, { ...LOOK, part: { from: 8 } })).not.toContain('data-secret-card="k1"');
  });
});
