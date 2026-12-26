// @vitest-environment happy-dom
import { afterEach, expect, test } from "vitest";
import { LOCALES, setLocale, t } from "./i18n";
import { emptyTimelineState, hasWorkerTask, turnHTML } from "./timeline";
import type { AgentTurn, DelegateView } from "./types";

afterEach(() => { setLocale("zh-TW"); document.body.replaceChildren(); });
const child = (id: number, state: DelegateView["state"] = "done", changes: Partial<DelegateView> = {}): DelegateView => ({
  task_id: id, source_turn_id: 1, member_id: 0, state, reason: null, model: "sample", model_name: "Sample",
  created_at_ms: id, waiting_owner: 0, ...changes });
const turn = (delegates: DelegateView[] | undefined): AgentTurn => ({ id: 1, created_at_ms: 1, question: "Sample request", text: "Sample answer",
  route: "answer", prefix: "", detail: null, status: "done", session_id: "sample", source: "app", cost_usd: 0, model: "sample",
  steps: [], ...(delegates ? { delegates } : {}) } as AgentTurn);
const draw = (delegates: DelegateView[] | undefined): HTMLElement => {
  const el = document.createElement("div");
  el.innerHTML = turnHTML(turn(delegates), emptyTimelineState(), false, { face: () => "", memberFace: () => '<i class="sample-face"></i>' });
  return el;
};

test("every language puts the subagent count in one conversation link", () => {
  for (const locale of LOCALES) {
    setLocale(locale.id);
    const line = draw([child(1), child(2), child(3)]).querySelector("[data-delegate-group]")!;
    expect(line.matches("div.handoff-event")).toBe(true);
    expect(line.querySelectorAll("button")).toHaveLength(1);
    expect(line.querySelector(".event-count[data-subagent-turn='1']")?.textContent).toBe(t("delegate.count", { p0: 3 }));
    expect(line.querySelector("details, .event-state")).toBeNull();
    expect(draw([child(1)]).querySelector(".event-count")?.textContent).toBe(t("delegate.countOne"));
  }
  setLocale("en");
  expect(draw([child(1), child(2)]).querySelector(".event-line")?.textContent).toBe("Started 2 subagents");
});

test("a turn without subagents draws no line and the line contains no task details", () => {
  expect(draw(undefined).querySelector("[data-delegate-group]")).toBeNull();
  expect(draw([]).querySelector("[data-delegate-group]")).toBeNull();
  const html = draw([child(71, "running", { model: "private-model" })]).querySelector("[data-delegate-group]")!.outerHTML;
  expect(html).not.toMatch(/71|private-model|context/);
});

test("the line shows one state: the owner's yes first, then work that is not over, then what did not finish", () => {
  setLocale("en");
  const state = (delegates: DelegateView[]): string | undefined => draw(delegates).querySelector(".event-state")?.textContent ?? undefined;
  expect(state([child(1, "running", { waiting_owner: 1 }), child(2, "failed")])).toBe("Waiting for you");
  expect(state([child(1, "done"), child(2, "running"), child(3, "queued")])).toBe("In progress");
  expect(state([child(1, "done"), child(2, "failed", { reason: "auth" })])).toBe("Incomplete");
  expect(state([child(1, "done"), child(2, "cancelled")])).toBe("Incomplete");
  expect(state([child(1), child(2)])).toBeUndefined();
});

test("the page watches a subagent's task as it does a hand-off's", () => {
  expect(hasWorkerTask([turn([child(41, "running")])], 41)).toBe(true);
  expect(hasWorkerTask([turn([child(41, "running")])], 42)).toBe(false);
});

test("native activity has one count and no separate event notices or raw messages", () => {
  const input = turn(undefined);
  input.messages = ["running", "done"].map((state, seq) => ({ kind: "event", seq, at_ms: seq,
    text: JSON.stringify({ type: "subagent", key: "child", name: "Reviewer", state }) }));
  const el = document.createElement("div");
  el.innerHTML = turnHTML(input, emptyTimelineState(), false, { face: () => "" });
  expect(el.querySelectorAll(".event-count")).toHaveLength(1);
  expect(el.querySelector(".event-state, .timeline-event")).toBeNull();
  expect(el.textContent).not.toContain("Reviewer");
  input.messages = [{ kind: "event", seq: 1, at_ms: 1, text: JSON.stringify({ type: "subagent", key: "child", name: "Reviewer" }) }];
  el.innerHTML = turnHTML(input, emptyTimelineState(), false, { face: () => "" });
  expect(el.querySelector(".event-count, .timeline-event")).toBeNull();
});
