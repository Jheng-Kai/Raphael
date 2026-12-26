// @vitest-environment happy-dom
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { ownerQuestionBring } from "./api";
import { mountPendingQuestions } from "./pending-questions";
import { preserveRichScroll } from "./message-rich";
import { ownerQuestionHTML } from "./permission-card";
import type { OwnerQuestion } from "./types";

vi.mock("./api", () => ({ ownerQuestionBring: vi.fn(async () => ({ turn_id: 8 })) }));
const question: OwnerQuestion = { id: "day", task_id: 7, turn_id: 2, member_id: 1, kind: "ask_owner", card_id: "",
  question: "Which day?", options: ["Tuesday"], free_text: true, state: "asked", result: null };
afterEach(() => { document.body.innerHTML = ""; vi.clearAllMocks(); });

function setup(questions = [question]) {
  document.body.innerHTML = `<section><div class="ra-scroll"><ol>${questions.map(question => ownerQuestionHTML(question)).join("")}</ol></div><form></form></section>`;
  const scroll = document.querySelector<HTMLElement>(".ra-scroll")!, thread = scroll.querySelector<HTMLElement>("ol")!;
  vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue({ top: 0, bottom: 400 } as DOMRect);
  let top = 60;
  for (const card of thread.querySelectorAll<HTMLElement>("[data-owner-question]")) {
    vi.spyOn(card, "getBoundingClientRect").mockImplementation(() => ({ top, bottom: top + 100 } as DOMRect));
  }
  const changed = vi.fn(async () => {});
  mountPendingQuestions(thread, scroll, changed);
  return { scroll, thread, changed, position(value: number) { top = value; scroll.dispatchEvent(new Event("scroll")); } };
}

test("ordinary reply mutations do not measure an empty pending-question viewport", async () => {
  const { scroll, thread } = setup([]);
  const measured = vi.mocked(scroll.getBoundingClientRect);
  measured.mockClear();
  for (let index = 0; index < 20; index++) thread.append(document.createElement("li"));
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
  expect(measured).not.toHaveBeenCalled();
});

test("only pending off-screen questions float; visible and answered cards do not", async () => {
  const view = setup();
  const row = document.querySelector<HTMLElement>(".pending-questions")!;
  await vi.waitFor(() => expect(row.querySelector("button")).not.toBeNull());
  expect(row.hidden).toBe(true);
  view.position(-200);
  await vi.waitFor(() => expect(row.hidden).toBe(false));
  expect(row.textContent).toContain("Which day?");
  view.position(60);
  await vi.waitFor(() => expect(row.hidden).toBe(true));
  view.position(-200);
  view.thread.querySelector<HTMLElement>("[data-owner-question]")!.dataset.cardState = "answered";
  await vi.waitFor(() => expect(row.hidden).toBe(true));
});

test("questions under the header fade or behind the dock keep their reminder", async () => {
  const { scroll, position } = setup();
  scroll.style.scrollPaddingTop = "104px";
  scroll.style.scrollPaddingBottom = "118px";
  const row = document.querySelector<HTMLElement>(".pending-questions")!;
  for (const [top, visible] of [[-40, false], [4, false], [5, true], [281, true], [282, false], [330, false]] as const) {
    position(top);
    await new Promise(requestAnimationFrame);
    expect(row.hidden, String(top)).toBe(visible);
  }
});

test("one press brings once, refreshes history and scrolls to the moved card", async () => {
  const view = setup(); view.position(-200);
  const card = view.thread.querySelector<HTMLElement>("[data-owner-question]")!;
  card.scrollIntoView = vi.fn(() => { view.scroll.scrollTop = 20; });
  view.changed.mockImplementation(async () => {
    preserveRichScroll(view.scroll, () => { card.dataset.ownerTurn = "8"; });
  });
  await vi.waitFor(() => expect(document.querySelector<HTMLElement>(".pending-questions")!.hidden).toBe(false));
  document.querySelector<HTMLButtonElement>(".pending-question")!.click();
  document.querySelector<HTMLButtonElement>(".pending-question")!.click();
  await vi.waitFor(() => expect(card.scrollIntoView).toHaveBeenCalledWith({ block: "end", behavior: "instant" }));
  expect(ownerQuestionBring).toHaveBeenCalledExactlyOnceWith("day");
  expect(view.changed).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(card);
  await new Promise(requestAnimationFrame);
  expect(view.scroll.scrollTop).toBe(20);
});

test("several questions share a counted row and a small list", async () => {
  const view = setup([question, { ...question, id: "place", question: "Which place?" }]); view.position(-200);
  await vi.waitFor(() => expect(document.querySelector<HTMLElement>(".pending-questions")!.hidden).toBe(false));
  expect(document.querySelectorAll(".pending-question")).toHaveLength(1);
  expect(document.querySelector(".pending-question-mark")!.textContent).toContain("2");
  document.querySelector<HTMLButtonElement>(".pending-question")!.click();
  expect(document.querySelector('[role="menu"]')?.textContent).toContain("Which place?");
  expect(ownerQuestionBring).not.toHaveBeenCalled();
});

test("a pending question outside the loaded history page can be brought back", async () => {
  document.body.innerHTML = '<section><div class="ra-scroll"><ol></ol></div></section>';
  const scroll = document.querySelector<HTMLElement>(".ra-scroll")!, thread = scroll.querySelector<HTMLElement>("ol")!;
  let card: HTMLElement;
  const changed = vi.fn(async () => {
    thread.innerHTML = ownerQuestionHTML({ ...question, turn_id: 8 });
    card = thread.firstElementChild as HTMLElement; card.scrollIntoView = vi.fn();
  });
  mountPendingQuestions(thread, scroll, changed, () => [question]);
  await vi.waitFor(() => expect(document.querySelector<HTMLElement>(".pending-questions")!.hidden).toBe(false));
  document.querySelector<HTMLButtonElement>(".pending-question")!.click();
  await vi.waitFor(() => expect(card.scrollIntoView).toHaveBeenCalledOnce());
  expect(ownerQuestionBring).toHaveBeenCalledExactlyOnceWith("day");
});

test("a failed bring stays pending and can be retried", async () => {
  const view = setup(); view.position(-200);
  vi.mocked(ownerQuestionBring).mockRejectedValueOnce(new Error("Unavailable"));
  await vi.waitFor(() => expect(document.querySelector<HTMLElement>(".pending-questions")!.hidden).toBe(false));
  document.querySelector<HTMLButtonElement>(".pending-question")!.click();
  await vi.waitFor(() => expect(document.querySelector<HTMLElement>('.pending-questions [role="alert"]')!.hidden).toBe(false));
  expect(document.querySelector<HTMLButtonElement>(".pending-question")!.disabled).toBe(false);
  expect(view.changed).not.toHaveBeenCalled();
});

test("a member's conversation and a room press the same row, and nothing else calls the bring request", () => {
  const source = (file: string): string => readFileSync(join(__dirname, file), "utf8");
  for (const [file, then] of [["./pages/agent.ts", "{ proactive.leavePane(); return load("], ["./group-chats.ts", "refresh("]] as const) {
    const text = source(file);
    expect(text, file).toMatch(/import \{ mountPendingQuestions \} from "\.\.?\/pending-questions"/);
    expect(text.match(/mountPendingQuestions\(/g), file).toHaveLength(1);
    expect(/mountPendingQuestions\(thread, \w+, \(\) => (.*)/.exec(text)?.[1].startsWith(then), file).toBe(true);
  }
  const callers = readdirSync(__dirname, { recursive: true, encoding: "utf8" })
    .filter(file => /\.ts$/.test(file) && !/\.test\.ts$/.test(file) && /ownerQuestionBring\(/.test(source(file)));
  expect(callers.map(file => file.split("\\").join("/")).sort()).toEqual(["pending-questions.ts"]);
});

test("the pill of a waiting card stands under the row of a waiting question, in the stylesheet that places both", () => {
  const css = readFileSync(join(__dirname, "conversations.css"), "utf8").replace(/\r\n/g, "\n");
  const cardCss = readFileSync(join(__dirname, "card.css"), "utf8");
  expect(cardCss).toMatch(/\.card-float \{[^}]*top: calc\(var\(--row-lead, var\(--pa-top\)\) \+ var\(--find-room, 0px\) \+ var\(--sp-2\)\)/);
  expect(css).toMatch(/\.mb-chat \.ra-stage > \.pending-questions \{ order: -2; \}/);
  expect(css).toMatch(/~ \.card-float \{ position: relative; top: auto; order: -1; flex: none; align-self: flex-start; box-sizing: border-box; height: calc\(var\(--h-menu\) \+ var\(--sp-2\)\); margin-block: var\(--sp-2\) calc\(-1 \* \(var\(--h-menu\) \+ 2 \* var\(--sp-2\)\)\); \}/);
  expect(css).toMatch(/\.pending-questions \{[^}]*padding: var\(--sp-2\)/);
  expect(readFileSync(join(__dirname, "card-float.ts"), "utf8")).toMatch(/o\.stage\.append\(pill\)/);
});

test("the strip stands right under the header as a 28px control, and the messages run up to it and fade under it", () => {
  const css = readFileSync(join(__dirname, "conversations.css"), "utf8");
  expect(css).toContain("margin-top: calc(var(--row-lead) + var(--find-room, 0px) + 2px - var(--sp-2)); padding-bottom: 0;");
  expect(css).toContain(".pending-questions .btn.pending-question { height: var(--h-tab); min-height: var(--h-tab); }");
  expect(css).toContain(".mb-chat .ra-stage > .pending-questions:not([hidden]) ~ .pending-questions { margin-top: 0; }");
  expect(css).toContain(".mb-chat .ra-stage > .pending-questions:not([hidden]) ~ .ra-scroll { --row-lead: var(--sp-3); --find-room: 0px; --ra-lead-fade: var(--sp-3); }");
});

test("a private question needs readable words and returns from an older page without moving the question", async () => {
  document.body.innerHTML = '<section><div><ol></ol></div></section>';
  const scroll = document.querySelector("div")!, thread = document.querySelector("ol")!;
  vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue({ top: 0, bottom: 400 } as DOMRect);
  scroll.dataset.windowLater = "5";
  const show = vi.fn();
  let top = 394;
  scroll.addEventListener("conversation-latest", () => {
    scroll.dataset.windowLater = "0";
    thread.innerHTML = '<li class="tn-asked">' + ownerQuestionHTML(question) + "</li>";
    const card = thread.querySelector<HTMLElement>("[data-owner-question]")!;
    card.scrollIntoView = show;
    vi.spyOn(card, "getBoundingClientRect").mockReturnValue({ top: 380, bottom: 600 } as DOMRect);
    vi.spyOn(card.querySelector(".card-title")!, "getBoundingClientRect").mockImplementation(() => ({ top, bottom: top + 20 } as DOMRect));
  });
  const pending = mountPendingQuestions(thread, scroll, vi.fn(), () => [question], undefined, true);
  const row = document.querySelector<HTMLElement>(".pending-questions")!;
  await vi.waitFor(() => expect(row.hidden).toBe(false));
  row.querySelector("button")!.click();
  await vi.waitFor(() => expect(show).toHaveBeenCalledOnce());
  expect(ownerQuestionBring).not.toHaveBeenCalled();
  await new Promise(requestAnimationFrame);
  expect(row.hidden).toBe(false);
  top = 365;
  pending.sync();
  await vi.waitFor(() => expect(row.hidden).toBe(true));
});
