// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ownerQuestionHTML } from "./permission-card";
import { pageAnswerFor, mountOwnerQuestions } from "./owner-questions";
import { carryCardFailures } from "./card";
import { toaster } from "./ui";
import { t } from "./i18n";
import { dropAnswer } from "./typed-answers";
import type { OwnerQuestion } from "./types";

vi.mock("./api", () => ({ ownerQuestionAnswer: vi.fn(async () => ({ status: "answered", accepted: true })) }));

const question: OwnerQuestion = { id: "q1", task_id: 7, turn_id: 2, member_id: 1, kind: "ask_owner",
  card_id: "", question: "哪一天出發？", options: ["週一", "週二", "週三", "週四"], free_text: true, state: "asked", result: null };

describe("owner question card", () => {
  beforeEach(() => { vi.clearAllMocks(); dropAnswer(question.id); });
  it("reuses the shared card and offers real option, text and cancel buttons", () => {
    document.body.innerHTML = ownerQuestionHTML(question);
    expect(document.querySelector(".connector-card")).not.toBeNull();
    expect(document.querySelectorAll("button[data-owner-option]")).toHaveLength(4);
    expect(document.querySelector("textarea[data-owner-answer-input]")).not.toBeNull();
    expect(document.querySelector("textarea[data-owner-answer-input]")!.classList.contains("mb-fin")).toBe(true);
    expect(document.querySelector("textarea[data-owner-answer-input]")!.getAttribute("rows")).toBe("1");
    expect(document.querySelector("select")).toBeNull();
    expect(document.querySelector('[data-owner-answer="cancel"]')).not.toBeNull();
  });

  it("shows the persisted answer or cancellation without active controls", () => {
    document.body.innerHTML = ownerQuestionHTML({ ...question, state: "answered", result: { state: "answered", answer: "週二" } });
    expect(document.body.textContent).toContain("週二");
    expect(document.querySelector("[data-owner-option],[data-owner-answer]")).toBeNull();
    document.body.innerHTML = ownerQuestionHTML({ ...question, state: "cancelled", result: { state: "cancelled" } });
    expect(document.querySelector("textarea[data-owner-answer-input]")).toBeNull();
  });

  it("dismissing a failure leaves the question waiting until the next press", async () => {
    const { ownerQuestionAnswer } = await import("./api");
    vi.mocked(ownerQuestionAnswer).mockRejectedValueOnce(new Error("offline"));
    const thread = document.createElement("div");
    document.body.replaceChildren(thread);
    thread.innerHTML = ownerQuestionHTML(question);
    const dispose = mountOwnerQuestions(thread, vi.fn());
    thread.querySelector<HTMLButtonElement>("[data-owner-option]")!.click();
    await vi.waitFor(() => expect(thread.querySelector(".card-failure-note")).not.toBeNull());
    expect(thread.querySelector("[data-card-retry]")).toBeNull();
    vi.mocked(ownerQuestionAnswer).mockClear();
    const close = thread.querySelector<HTMLButtonElement>('[data-owner-answer="cancel"]')!;
    close.click();
    expect(thread.querySelector(".card-failure-note")).toBeNull();
    expect(ownerQuestionAnswer).not.toHaveBeenCalled();
    close.click();
    expect(ownerQuestionAnswer).toHaveBeenCalledExactlyOnceWith(question.id, null);
    dispose();
  });

  it.each(["[data-owner-option]", "[data-owner-skip]"])("marks the sent choice %s while it is sent and after it fails, moves the mark to another press and drops it with the failure", async selector => {
    const api = await import("./api");
    let fail!: () => void;
    vi.mocked(api.ownerQuestionAnswer).mockImplementationOnce(() => new Promise((_done, reject) => { fail = () => reject(new Error("offline")); }))
      .mockRejectedValueOnce(new Error("offline"));
    const thread = document.createElement("div");
    thread.className = "thread";
    document.body.replaceChildren(thread);
    const draw = (): void => { thread.innerHTML = ownerQuestionHTML({ ...question, skip: true }); };
    draw();
    const dispose = mountOwnerQuestions(thread, vi.fn());
    const marked = () => [...thread.querySelectorAll<HTMLButtonElement>('.question-choice[aria-current="true"]')];
    const first = () => thread.querySelector<HTMLButtonElement>(selector)!;
    first().click();
    expect(marked()).toEqual([first()]);
    expect(first().getAttribute("aria-checked")).toBeNull();
    fail();
    await vi.waitFor(() => expect(thread.querySelector(".card-failure-note")).not.toBeNull());
    expect(marked()).toEqual([first()]);
    draw();
    carryCardFailures(thread);
    expect(marked()).toEqual([first()]);
    const other = () => thread.querySelectorAll<HTMLButtonElement>("[data-owner-option]")[2]!;
    other().click();
    expect(marked()).toEqual([other()]);
    await vi.waitFor(() => expect(thread.querySelector(".card-failure-note")).not.toBeNull());
    thread.querySelector<HTMLButtonElement>('[data-owner-answer="cancel"]')!.click();
    expect(thread.querySelector(".card-failure-note")).toBeNull();
    expect(marked()).toEqual([]);
    dispose();
  });

  it.each([
    ["typed words", '[data-owner-answer="text"]', false, ["Next week"], 1],
    ["a pressed choice", "[data-owner-option]", false, [], 1],
    ["an answer the core does not mark", '[data-owner-answer="text"]', undefined, [], 0],
  ] as const)("tells a late answer apart for %s", async (_what, press, accepted, returned, notices) => {
    const api = await import("./api");
    vi.mocked(api.ownerQuestionAnswer).mockResolvedValueOnce({ status: "answered", accepted: accepted as unknown as boolean });
    const said = vi.spyOn(toaster, "info").mockImplementation(() => {});
    const thread = document.createElement("div");
    document.body.replaceChildren(thread);
    thread.innerHTML = ownerQuestionHTML(question);
    const giveBack = vi.fn(), changed = vi.fn(), origin = document.createElement("form");
    const dispose = mountOwnerQuestions(thread, changed, () => ({ origin, giveBack }));
    const field = thread.querySelector<HTMLTextAreaElement>("textarea")!;
    field.value = "Next week"; field.dispatchEvent(new Event("input", { bubbles: true }));
    thread.querySelector<HTMLButtonElement>(press)!.click();
    await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce());
    await Promise.resolve();
    expect(giveBack.mock.calls.flat()).toEqual(returned);
    expect(said).toHaveBeenCalledTimes(notices);
    if (notices) expect(said).toHaveBeenCalledWith(t("backend.questionGone"), origin);
    said.mockRestore();
    dispose();
  });

  it("submits only once while busy", async () => {
    const api = await import("./api");
    let release!: () => void;
    vi.mocked(api.ownerQuestionAnswer).mockImplementationOnce(() => new Promise(resolve => { release = () => resolve({ status: "answered", accepted: true }); }));
    const thread = document.createElement("div");
    thread.innerHTML = ownerQuestionHTML(question);
    const changed = vi.fn();
    mountOwnerQuestions(thread, changed);
    const button = thread.querySelector<HTMLButtonElement>("[data-owner-option]")!;
    button.click(); button.click();
    expect(api.ownerQuestionAnswer).toHaveBeenCalledTimes(1);
    release();
    await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce());
  });

  it("omits a cancellation disclosure that only repeats its decision pill", () => {
    document.body.innerHTML = ownerQuestionHTML({ ...question, state: "cancelled", result: { state: "cancelled" } });
    expect(document.querySelector("[data-card-disclosure]")).toBeNull();
    expect(document.querySelector(".card-status")?.textContent).toContain("已取消");
  });

  it("uses a neutral mark for a cancelled question", () => {
    document.body.innerHTML = ownerQuestionHTML({ ...question, state: "cancelled", result: { state: "cancelled" } });
    expect(document.querySelector(".card-status.is-ready")).not.toBeNull();
  });

  it("keeps typed text and shows a local error when submitting fails", async () => {
    const api = await import("./api");
    vi.mocked(api.ownerQuestionAnswer).mockRejectedValueOnce(new Error("Unavailable"));
    const thread = document.createElement("div");
    thread.innerHTML = ownerQuestionHTML(question);
    mountOwnerQuestions(thread, vi.fn());
    const field = thread.querySelector<HTMLTextAreaElement>("textarea[data-owner-answer-input]")!;
    field.value = "Next Tuesday"; field.dispatchEvent(new Event("input", { bubbles: true }));
    thread.querySelector<HTMLButtonElement>('[data-owner-answer="text"]')!.click();
    await vi.waitFor(() => expect(thread.querySelector<HTMLElement>('[role="alert"]')!.hidden).toBe(false));
    expect(field.value).toBe("Next Tuesday");
    expect(field.disabled).toBe(false);
    expect(api.ownerQuestionAnswer).toHaveBeenCalledWith("q1", "Next Tuesday");
  });

  it("keeps the empty answer submit disabled after an option fails", async () => {
    const api = await import("./api");
    vi.mocked(api.ownerQuestionAnswer).mockRejectedValueOnce(new Error("Unavailable"));
    const thread = document.createElement("div");
    thread.innerHTML = ownerQuestionHTML(question);
    mountOwnerQuestions(thread, vi.fn());
    thread.querySelector<HTMLButtonElement>("[data-owner-option]")!.click();
    const field = thread.querySelector<HTMLTextAreaElement>("[data-owner-answer-input]")!;
    const submit = thread.querySelector<HTMLButtonElement>('[data-owner-answer="text"]')!;
    await vi.waitFor(() => expect(field.disabled).toBe(false));
    expect(submit.disabled).toBe(true);
    field.value = "Next Tuesday";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    expect(submit.disabled).toBe(false);
    field.value = "  ";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    expect(submit.disabled).toBe(true);
  });

  it("answers an operable page's waiting task before starting another message", async () => {
    const api = await import("./api");
    const thread = document.createElement("div");
    thread.innerHTML = ownerQuestionHTML({ ...question, kind: "show_page", card_id: "page1" });
    expect(await pageAnswerFor(thread, "page1")!.submit("Chosen date")).toBe(true);
    expect(api.ownerQuestionAnswer).toHaveBeenCalledWith("q1", "Chosen date");
    expect(pageAnswerFor(thread, "another-page")).toBeUndefined();
  });

  it("puts a page question's field first and its done button at the card's foot", () => {
    const thread = document.createElement("div");
    thread.innerHTML = ownerQuestionHTML({ ...question, kind: "show_page", card_id: "page1", options: [], free_text: true });
    const done = thread.querySelector<HTMLElement>(".conversation-card > .card-actions > [data-owner-option]")!;
    const field = thread.querySelector<HTMLElement>("[data-owner-answer-input]")!;
    expect(field.compareDocumentPosition(done) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(thread.querySelector(".owner-question-form .card-actions")).toBeNull();
  });

  it("retries a failed page answer against the original question", async () => {
    const api = await import("./api");
    vi.mocked(api.ownerQuestionAnswer).mockRejectedValueOnce(new Error("Unavailable"));
    const thread = document.createElement("div"); document.body.append(thread);
    thread.innerHTML = ownerQuestionHTML({...question, kind:"show_page", card_id:"page1"});
    const answer = pageAnswerFor(thread, "page1")!;
    await expect(answer.submit("Chosen date")).rejects.toThrow();
    thread.innerHTML = ownerQuestionHTML({ ...question, id: "new", kind: "show_page", card_id: "page1" });
    expect(await answer.submit("Chosen date")).toBe(true);
    expect(api.ownerQuestionAnswer).toHaveBeenLastCalledWith("q1", "Chosen date");
  });
});
