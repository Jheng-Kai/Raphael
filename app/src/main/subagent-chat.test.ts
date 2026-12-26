// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { subagentConversation } from "./api";
import { backgroundQuestionHTML, type BackgroundQuestions } from "./background-questions";
import { delegateGroupHTML } from "./delegate-line";
import { setLocale } from "./i18n";
import { openMemberConversation } from "./subagent-chat";
import type { AgentTurn, DelegateView, SubagentConversation } from "./types";

vi.mock("./api", async original => ({ ...await original<typeof import("./api")>(), subagentConversation: vi.fn() }));
const read = vi.mocked(subagentConversation);
const file = "a".repeat(32) + ".txt";
const task = (id: number, state: DelegateView["state"] = "done", reason: string | null = null): DelegateView => ({
  task_id: id, source_turn_id: 5, member_id: 3, state, reason, created_at_ms: id, waiting_owner: Number(state === "waiting"),
  model: "example/orchid", model_name: "Orchid",
});
const detail = (child: DelegateView): SubagentConversation => ({
  ...child, goal: "Review the plan", context: "Check the schedule. " + "All details. ".repeat(80) + "Last detail.",
  steps: [{ kind: "tool", tool: "read_file", server: null, at_ms: 1, ms: 5, outcome: "ok", reason: null, detail: "raw argument" },
    { kind: "progress", text: "I found a gap." }, { kind: "tool", tool: "write_file", server: null, at_ms: 3, ms: 3, outcome: "ok", reason: null }],
  report: child.state === "done" ? "Report " + child.task_id + "\n\n| Day | Total |\n| --- | --- |\n| Monday | 5 |\n\n[Notes](https://example.org) [File](attachment:" + file + ")" : "",
  files: [{ id: file, name: "note.txt" }],
});
const turn = (delegates: DelegateView[]): AgentTurn => ({
  id: 5, member_id: 3, conversation_id: 7, created_at_ms: 1, question: "Check", text: "", prefix: "", route: "answer", status: "running", detail: null, delegates,
});
const arrow = (key: string, target: EventTarget = document) => target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
let close: () => void;
beforeEach(() => setLocale("en"));
afterEach(() => { close?.(); setLocale("zh-TW"); document.body.replaceChildren(); read.mockReset(); });

function mount(source: AgentTurn, waiting: Pick<BackgroundQuestions, "element" | "load"> | null = null) {
  const host = document.createElement("section");
  host.className = "mb-chat";
  host.innerHTML = delegateGroupHTML(source);
  document.body.append(host);
  const trigger = host.querySelector<HTMLButtonElement>(".event-count")!;
  const closed = vi.fn();
  read.mockImplementation(async (_, __, id) => detail(source.delegates!.find(child => child.task_id === id)!));
  const view = openMemberConversation(host, trigger, () => [source],
    () => ({ name: "June", face: "<i class='sample-face'></i>", accent: "var(--accent)" }), waiting, () => undefined, closed)!;
  close = view.close;
  const get = (selector: string) => view.el.querySelector<HTMLButtonElement>(selector)!;
  return { view, trigger, closed, get };
}

test("the first running subagent opens with what the member asked, then shows its words and work in order", async () => {
  const { view, get } = mount(turn([task(10), task(11, "running"), task(12, "queued"), task(13, "running")]));
  await Promise.resolve();
  expect(read).toHaveBeenCalledExactlyOnceWith(7, 5, 11);
  expect(view.el.getAttribute("aria-label")).toMatch(/June.*2 \/ 4.*orchid.*In progress/i);
  expect(get(".subagent-index").textContent).toBe("2 / 4");
  expect(get(".subagent-pill .sample-face")).toBeTruthy();
  expect(get(".subagent-pill b").textContent).toBe("June");
  expect(get(".peer-thread").textContent).toMatch(/June To the subagent.*Review the plan.*Last detail.*I found a gap.*Read a file.*Wrote a file/s);
  expect(view.el.innerHTML).not.toMatch(/read_file|write_file|raw argument/);
  expect(get(".me")).toBeNull();
  expect(view.el.querySelectorAll("[data-subagent-asked] .subagent-asked .sample-face")).toHaveLength(1);
  expect(get(".message-actions, .subagent-badge")).toBeNull();
  expect(get(".work-body").hidden).toBe(true);
  get("[data-subagent-steps]").click();
  expect(get(".work-body").hidden).toBe(false);
  expect(get(".live-presence .sample-face")).toBeTruthy();
  expect(get(".composer, textarea")).toBeNull();
});

test("the first waiting subagent goes to its own card without answering it", async () => {
  const element = document.createElement("div");
  document.body.append(element);
  const question = { id: "a", task_id: 12, member_id: 3, prefix: "", text: "Allow?", tier: null, created_at_ms: 1, expires_at_ms: 3 };
  element.innerHTML = backgroundQuestionHTML({ ...question, id: "b", task_id: 13 }) + backgroundQuestionHTML(question);
  const { get, view, closed } = mount(turn([task(11, "running"), task(12, "waiting"), task(13, "waiting")]), { element, load: vi.fn() });
  await Promise.resolve();
  expect(get(".subagent-wait").textContent).toContain("Waiting for you");
  expect(get(".permission-card, .live-presence")).toBeNull();
  get("[data-subagent-request]").click();
  expect(view.el.isConnected).toBe(false);
  expect(closed).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(element.querySelector('[data-bgq-card="a"]'));
});

test("buttons and keys keep each reading place and stop at both ends", async () => {
  const { view, get, trigger } = mount(turn([task(10), task(11)]));
  await Promise.resolve();
  const scroll = get(".peer-scroll");
  Object.defineProperties(scroll, { scrollHeight: { value: 1300 }, clientHeight: { value: 300 } });
  scroll.scrollTop = 370;
  scroll.dispatchEvent(new Event("scroll"));
  expect(get(".peer-latest").hidden).toBe(false);
  expect(get("[data-peer=previous]").disabled).toBe(true);
  arrow("ArrowLeft");
  get("[data-peer=next]").click();
  await Promise.resolve();
  expect(get("[data-peer=next]").disabled).toBe(true);
  expect(get(".subagent-index").textContent).toBe("2 / 2");
  scroll.scrollTop = 210;
  const input = document.createElement("input");
  view.el.append(input); input.focus();
  arrow("ArrowLeft", input);
  expect(get(".subagent-index").textContent).toBe("2 / 2");
  input.remove();
  arrow("ArrowLeft");
  expect(scroll.scrollTop).toBe(370);
  arrow("ArrowRight");
  expect(scroll.scrollTop).toBe(210);
  const latest = vi.spyOn(scroll, "scrollTo");
  get(".peer-latest").click();
  expect(latest).toHaveBeenCalledWith({ top: scroll.scrollHeight, behavior: "smooth" });
  expect(read).toHaveBeenCalledTimes(2);
  arrow("Escape");
  expect(document.activeElement).toBe(trigger);
});

test("only changes to the open task read again and a report uses rich reply content", async () => {
  const source = turn([task(11, "running"), task(12)]);
  const { view, get } = mount(source);
  await Promise.resolve();
  view.update(); view.changed!(12); view.changed!(20);
  expect(read).toHaveBeenCalledTimes(1);
  const scroll = get(".peer-scroll");
  Object.defineProperties(scroll, { scrollHeight: { value: 1200 }, clientHeight: { value: 200 } });
  scroll.scrollTop = 920;
  source.delegates![0] = task(11);
  view.changed!(11);
  await Promise.resolve();
  expect(scroll.scrollTop).toBe(920);
  expect(get(".live-presence")).toBeNull();
  expect(get(".ra .chat-message")).toBeTruthy();
  expect(get("[data-reply] table").textContent).toContain("Monday");
  expect(get("[data-reply] .message-link")).toBeTruthy();
  expect(get("[data-reply] [data-attachment-link]").dataset.id).toBe(file);
  expect(get(".subagent-model").textContent?.toLowerCase()).toContain("orchid");
  expect(read).toHaveBeenCalledTimes(2);
});

test("a single subagent has no paging controls and a failed read is visible", async () => {
  read.mockRejectedValueOnce(new Error("unavailable"));
  const { get, view } = mount(turn([task(20)]));
  await Promise.resolve();
  expect(get(".subagent-nav, .subagent-index")).toBeNull();
  expect(arrow("ArrowLeft")).toBe(true);
  expect(get("[role=alert]").textContent).toContain("Could not load");
  view.changed!(20);
  await Promise.resolve();
  expect(get(".peer-thread").textContent).toContain("Report 20");
});

test("a failure, a restart and a timeout end in quiet words", async () => {
  const { get } = mount(turn([task(11, "failed", "network"), task(12, "interrupted", "restart"), task(13, "cancelled", "limit_time")]));
  for (const reason of ["Can't reach the service", "closed", "Timed out"]) {
    await Promise.resolve();
    expect(get(".ra [role=status]").textContent).toContain(reason);
    expect(get("[data-reply]").textContent).toContain("I found a gap.");
    expect(get(".live-presence")).toBeNull();
    arrow("ArrowRight");
  }
});

test("named native activity shares the line and never asks for a worker task", async () => {
  const source = turn([task(10)]);
  const event = (state: string, seq: number) => ({ seq, kind: "event" as const, at_ms: 20 + seq,
    text: JSON.stringify({ type: "subagent", key: "a", name: "Reviewer", model: "orchid", state }) });
  source.messages = [event("running", 1)];
  const { view, get, trigger } = mount(source);
  expect(trigger.textContent).toBe("2 subagents");
  expect(get(".subagent-pill b").textContent).toBe("June");
  expect(get(".subagent-index").textContent).toBe("2 / 2");
  source.messages.push(event("done", 2));
  view.update();
  expect(view.el.getAttribute("aria-label")).toMatch(/June.*2 \/ 2.*Completed/);
  expect(read).not.toHaveBeenCalled();
});

test("a late answer for another subagent never replaces the one being read", async () => {
  const first = task(11, "running"), second = task(12);
  let finish!: (detail: SubagentConversation) => void;
  read.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const { get, view } = mount(turn([first, second]));
  view.changed!(11);
  view.changed!(11);
  arrow("ArrowRight");
  await Promise.resolve();
  finish(detail(first));
  await Promise.resolve();
  expect(read).toHaveBeenCalledTimes(2);
  expect(view.el.textContent).toContain("Report 12");
  arrow("ArrowLeft");
  await Promise.resolve();
  expect(read).toHaveBeenCalledTimes(3);
  expect(get(".live-presence")).toBeTruthy();
});

test("native words refresh in the same timeline with the level below the member name", async () => {
  const source = turn([]);
  const model = "example/orchid?effort=persistent";
  source.messages = [{ seq: 1, at_ms: 21, kind: "event", text: JSON.stringify({
    type: "subagent", member_id: 3, key: "piece", name: "Reviewer", state: "running", model,
  }) }];
  const native = { ...detail(task(11, "running")), goal: "", context: "", task_id: undefined, key: "piece", model };
  read.mockResolvedValueOnce(native);
  const { view, get } = mount(source);
  await Promise.resolve();
  expect(read).toHaveBeenCalledWith(7, 5, "piece");
  expect(get(".subagent-pill ~ .subagent-facts > .subagent-model [data-persistent]")).toBeTruthy();
  expect(get(".me, [data-subagent-asked]")).toBeNull();
  expect(get("[data-reply]").textContent).toContain("I found a gap.");
  read.mockResolvedValueOnce({ ...native, steps: [{ kind: "progress", text: "Verified" }] });
  view.changed!(-5);
  await Promise.resolve();
  expect(get("[data-reply]").textContent).toContain("Verified");
});
