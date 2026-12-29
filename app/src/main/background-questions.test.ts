// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import { setLocale, t } from "./i18n";

const api = vi.hoisted(() => ({ core: vi.fn() }));
vi.mock("./api", () => api);
vi.mock("./ui", async (original) => ({ ...(await original<typeof import("./ui")>()), toaster: { info: vi.fn() } }));

import { type BackgroundQuestion, backgroundQuestionHTML, createBackgroundQuestions } from "./background-questions";
import { toaster } from "./ui";

afterEach(() => setLocale("zh-TW"));

test("side thread permissions name their own room and thread", async () => {
  api.core.mockResolvedValue({questions:[]});
  const questions = createBackgroundQuestions({memberId:()=>0,roomId:()=>4,threadId:()=>9});
  await questions.load();
  expect(api.core).toHaveBeenCalledWith("background.questions.list", {room_id:4,thread_id:9});
  questions.reset();
});

test("a background local command uses the shared card and submits its digest and global choice", async () => {
  const question: BackgroundQuestion = { ...QUESTION, permission: { id: "q-1", source: "background", kind: "local_access", service: "Alex", tool: "local_exec", summary: "Get-Process", reason: null, digest: "local-digest", always: true, state: "pending", expires_at_ms: 0 } };
  api.core.mockImplementation(async (method: string) => method === "background.questions.list" ? { questions: [question] } : { status: "approved" });
  const questions = createBackgroundQuestions({ memberId: () => 0 });
  document.body.append(questions.element);
  await questions.load();
  expect(questions.element.querySelector(".permission-card")).not.toBeNull();
  questions.element.querySelector<HTMLButtonElement>('[data-act="perm-always"]')!.click();
  await Promise.resolve();
  expect(api.core).toHaveBeenCalledWith("background.answer", { task_id: 7, question_id: "q-1", approved: true, digest: "local-digest", always: true, never: false });
});

test("a failed answer to a background permission shows its failure on the permission card itself, with one row of actions", async () => {
  const question: BackgroundQuestion = { ...QUESTION, permission: { id: "q-1", source: "background", kind: "tool", service: "Notes", tool: "write", summary: "Save a note", reason: null, digest: "digest", always: true, state: "pending", expires_at_ms: 0 } };
  api.core.mockImplementation(async (method: string) => {
    if (method === "background.questions.list") return { questions: [question] };
    throw new Error("core is not running");
  });
  const questions = createBackgroundQuestions({ memberId: () => 0 });
  document.body.append(questions.element);
  await questions.load();
  questions.element.querySelector<HTMLButtonElement>('[data-act="perm-once"]')!.click();
  await vi.waitFor(() => expect(questions.element.querySelector("[data-card-retry]")).not.toBeNull());
  const card = questions.element.querySelector<HTMLElement>(".permission-card")!;
  expect(card.querySelector(".card-failure-note")?.textContent).toBe(t("format.010"));
  expect(card.textContent).not.toContain(t("cards.retained"));
  expect(card.textContent).not.toContain(t("cards.tryAgain"));
  expect(card.querySelector(":scope > .card-failure [data-card-retry]")).not.toBeNull();
  expect([...questions.element.querySelectorAll<HTMLElement>(".card-actions")].filter(row => !row.hidden && !row.closest("[hidden]"))).toHaveLength(1);
  questions.element.remove();
});

const QUESTION: BackgroundQuestion = {
  id: "q-1",
  task_id: 7,
  member_id: 0,
  prefix: "問",
  text: "是否讓「Notes」執行「note」（買牛奶）？",
  facts: { area: "service", service: "Notes", action: "service", description: "新增筆記", fields: [{ label: "content", value: "買牛奶" }] },
  tier: "T2",
  created_at_ms: 1,
  expires_at_ms: 86_400_001,
};
const visible = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("the card of a question of the background", () => {
  test("a background approval names the service and shows Allow and Deny without a close button", () => {
    const html = backgroundQuestionHTML(QUESTION);
    expect(html).toContain('class="conversation-card connector-card approval-card bgq-card"');
    expect(html).toContain('data-bgq-card="q-1"');
    expect(visible(html)).toContain("Notes 需要你允許 拉斐爾想新增筆記 內容 買牛奶");
    expect(html).not.toContain(QUESTION.text);
    const deny = new DOMParser().parseFromString(html, "text/html").querySelector<HTMLButtonElement>('.card-actions [data-bgq="no"]')!;
    expect(deny.dataset).toMatchObject({ bgq: "no", task: "7", id: "q-1" });
    expect(deny.textContent).toBe("拒絕");
    expect(html).not.toContain("card-close");
    expect(html).toContain('<button type="button" class="btn sm pri bgq-yes" data-bgq="yes" data-task="7" data-id="q-1">允許</button>');
    expect(html).not.toContain("/brand/app-emblem-light-64.webp");
  });

  test("a background question names its member without drawing a face or an emblem", () => {
    const html = backgroundQuestionHTML({ ...QUESTION, member_id: 3, prefix: "問" }, false, "小幫手");
    expect(visible(html)).toContain("Notes 需要你允許 小幫手想新增筆記 內容 買牛奶");
    expect(html).not.toContain("《");
    expect(html).not.toContain("/brand/");
    expect(html).not.toContain("拉斐爾");
    expect(html).not.toContain("bgq-face");
    expect(html).toContain('data-bgq="yes" data-task="7" data-id="q-1"');
  });

  test("the background approval uses the same heading for the coordinator", () => {
    const html = backgroundQuestionHTML(QUESTION);
    expect(html).toContain("拉斐爾想新增筆記");
    expect(html).not.toContain("《");
  });

  test("its words are escaped, and its buttons are off while it is answered", () => {
    const html = backgroundQuestionHTML({ ...QUESTION, facts: undefined, text: "<b>x</b>" }, true);
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(html.match(/ disabled>/g)).toHaveLength(2);
  });

  test("one language at a time", () => {
    setLocale("en");
    const html = backgroundQuestionHTML({ ...QUESTION, prefix: "Question", facts: { ...QUESTION.facts!, description: "Write a note" } });
    expect(visible(html)).toContain("Notes Approval needed Raphael: Write a note Content 買牛奶");
    expect(visible(html)).toMatch(/Allow Deny$/);
  });
});

describe("the cards of a thread", () => {
  let changed = 0;
  let listed: BackgroundQuestion[] = [];
  let answered: string = "approved";

  beforeEach(() => {
    changed = 0;
    listed = [QUESTION];
    answered = "approved";
    vi.clearAllMocks();
    api.core.mockImplementation(async (method: string) => {
      if (method === "background.questions.list") return { questions: structuredClone(listed) };
      if (method === "background.answer") {
        listed = [];
        return { status: answered };
      }
      return {};
    });
  });

  const make = (member = 0) => createBackgroundQuestions({ memberId: () => member, changed: () => void changed++ });

  test("they show the questions that wait in this member's thread, and nothing when none does", async () => {
    const cards = make(3);
    expect(cards.element.hidden).toBe(true);
    await cards.load();
    expect(api.core).toHaveBeenCalledWith("background.questions.list", { member_id: 3 });
    expect(cards.element.hidden).toBe(false);
    expect(cards.element.querySelectorAll(".bgq-card")).toHaveLength(1);
    expect(changed).toBe(1);
    listed = [];
    await cards.load();
    expect(cards.element.hidden).toBe(true);
    expect(changed).toBe(2);
  });

  test("a card that did not change is not drawn again", async () => {
    const cards = make();
    await cards.load();
    const first = cards.element.firstElementChild;
    await cards.load();
    expect(cards.element.firstElementChild).toBe(first);
    expect(changed).toBe(1);
  });

  test("是 answers yes from the app, and the card goes", async () => {
    const cards = make();
    await cards.load();
    cards.element.querySelector<HTMLButtonElement>(".bgq-yes")!.click();
    await vi.waitFor(() => expect(cards.element.hidden).toBe(true));
    expect(api.core).toHaveBeenCalledWith("background.answer", { task_id: 7, question_id: "q-1", approved: true });
    expect(toaster.info).not.toHaveBeenCalled();
  });

  test("its 拒絕 answers no", async () => {
    answered = "denied";
    const cards = make();
    await cards.load();
    cards.element.querySelector<HTMLButtonElement>('.card-actions [data-bgq="no"]')!.click();
    await vi.waitFor(() => expect(api.core).toHaveBeenCalledWith("background.answer", { task_id: 7, question_id: "q-1", approved: false }));
    expect(toaster.info).not.toHaveBeenCalled();
  });

  test("a question that ended meanwhile says so", async () => {
    answered = "expired";
    const cards = make();
    await cards.load();
    cards.element.querySelector<HTMLButtonElement>(".bgq-yes")!.click();
    await vi.waitFor(() => expect(toaster.info).toHaveBeenCalledWith("這個問題已經結束"));
  });

  test("a background task that moved on has them read again", async () => {
    vi.useFakeTimers();
    try {
      const cards = make();
      cards.follow({ type: "WorkerChanged", task_id: 7, state: "waiting", running: false });
      cards.follow({ type: "WorkerChanged", task_id: 7, state: "waiting", running: false });
      cards.follow({ type: "AgentTurn", turn_id: 3 });
      await vi.advanceTimersByTimeAsync(200);
      expect(api.core.mock.calls.filter(([m]) => m === "background.questions.list")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

test("a background question stands one gap above the composer, as every card there does", async () => {
  const { readFileSync } = await import("node:fs"), { resolve } = await import("node:path");
  const css = readFileSync(resolve(import.meta.dirname, "background-questions.css"), "utf8");
  expect(css).toMatch(/\.bgq-list \{[^}]*margin: var\(--sp-1\) calc\(-1 \* var\(--sp-3\)\) 0; padding: 0 var\(--sp-3\) var\(--sp-2\);/);
});

test("a stack of approvals takes the room over the message box and scrolls inside it, softened where more lies", async () => {
  api.core.mockResolvedValue({ questions: [QUESTION, { ...QUESTION, id: "q-2", task_id: 8 }] });
  const questions = createBackgroundQuestions({ memberId: () => 0 });
  document.body.append(questions.element);
  const list = questions.element;
  Object.defineProperties(list, { scrollHeight: { get: () => 900 }, clientHeight: { get: () => 400 } });
  await questions.load();
  expect([list.hasAttribute("data-above"), list.hasAttribute("data-below")]).toEqual([false, true]);
  list.scrollTop = 500;
  list.dispatchEvent(new Event("scroll"));
  expect([list.hasAttribute("data-above"), list.hasAttribute("data-below")]).toEqual([true, false]);
  questions.dispose();
  list.remove();
  const css = readFileSync("src/main/background-questions.css", "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain(".ra-dock:has(> .ra-bgq > .bgq-list:not([hidden])) { display: flex; flex-direction: column; max-height: calc(100% - var(--row-lead, var(--pa-top)) - var(--pa-dock-bottom) - var(--sp-2)); }");
  expect(css).toMatch(/^\.bgq-list \{[^}]*overflow-y: auto;/m);
  expect(css).toContain(".ra-stage.is-page > .ra-dock > .ra-bgq > .bgq-list { max-height: 50vh; }");
});

test("stands on the page's own ground over an opened page, so a fading card never shows the page's words through it", () => {
  const css = readFileSync("src/main/background-questions.css", "utf8").replace(/\r\n/g, "\n");
  expect(css).toMatch(/^\.ra-stage\.is-page > \.ra-dock > \.ra-bgq::before \{ content: ""; position: absolute; z-index: -1; inset: 0 auto 0 0; width: var\(--reply-width, min\(560px, 100%\)\); border-radius: var\(--sp-5\); background: var\(--content\); pointer-events: none; \}$/m);
  expect(css).toMatch(/^\.ra-stage\.is-page > \.ra-dock > \.ra-bgq \{[^}]*isolation: isolate; \}$/m);
  expect(css).toMatch(/^\.bgq-list\[data-below\] \{ --fade-foot: var\(--sp-5\); \}$/m);
});

test("another answer and a refresh leave the first failure on its own background question", async () => {
  let listed = [QUESTION, { ...QUESTION, id: "other", task_id: 8 }];
  const received: unknown[] = [];
  api.core.mockImplementation(async (method, data) => {
    if (method === "background.questions.list") return { questions: listed };
    received.push(data);
    if (received.length === 1 || received.length === 3) throw new Error("core is not running");
    listed = listed.filter(item => item.id !== data.question_id);
    return { status: "approved" };
  });
  const cards = createBackgroundQuestions({ memberId: () => 0 });
  document.body.append(cards.element);
  const button = (selector: string) => cards.element.querySelector<HTMLButtonElement>(selector)!;
  await cards.load();
  button('[data-bgq="no"]').click();
  await vi.waitFor(() => expect(button("[data-card-retry]")).not.toBeNull());
  button('[data-id="other"]').click();
  await vi.waitFor(() => expect(cards.element.children).toHaveLength(1));
  listed = [{ ...QUESTION, text: "New details" }];
  await cards.load();
  button("[data-card-retry]").click();
  await vi.waitFor(() => expect(cards.element.querySelectorAll("[data-card-retry]")).toHaveLength(1));
  expect(cards.element.querySelectorAll(".card-failure-note")).toHaveLength(1);
  button("[data-card-retry]").click();
  await vi.waitFor(() => expect(cards.element.hidden).toBe(true));
  expect(received).toEqual([expect.objectContaining({ approved: false }), expect.objectContaining({ question_id: "other" }), received[0], received[0]]);
  cards.dispose();
  cards.element.remove();
});
