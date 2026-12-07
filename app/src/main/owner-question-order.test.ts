// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import { emptyTimelineState, turnHTML, type TurnLook } from "./timeline";
import type { AgentTurn, OwnerQuestion } from "./types";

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
