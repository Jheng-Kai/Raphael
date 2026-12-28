// @vitest-environment happy-dom
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { ownerQuestionBring } from "./api";
import { cardAttempt, cardCloseHTML, cardFailure, cardHTML, carryCardFailures } from "./card";
import { setLocale } from "./i18n";
import { ownerQuestionHTML } from "./permission-card";
import type { OwnerQuestion } from "./types";
import { toaster } from "./ui";
import { mountWaitingCards } from "./waiting-cards";

vi.mock("./api", () => ({ ownerQuestionBring: vi.fn(async () => ({ turn_id: 8 })) }));
const question: OwnerQuestion = { id: "day", task_id: 7, turn_id: 2, member_id: 1, kind: "ask_owner", card_id: "",
  question: "Which day?", options: ["Tuesday"], free_text: true, state: "asked", result: null };
const key = (id: string) => cardHTML({ title: "Key", status: "waiting", attrs: ` data-secret-card="${id}"` });
const frame = () => new Promise(requestAnimationFrame);
afterEach(() => { document.body.replaceChildren(); setLocale("zh-TW"); vi.restoreAllMocks(); vi.clearAllMocks(); });

function mount(html: string, questions: OwnerQuestion[] = []) {
  document.body.innerHTML = `<section class="page-agent"><div class="mb-chat"><div class="ra-find" hidden></div><div class="ra-stage"><div class="ra-scroll"><ol>${html}</ol></div><div class="ra-dock"></div><button class="conversation-latest" hidden></button></div></div></section>`;
  const scroll = document.querySelector<HTMLElement>(".ra-scroll")!, thread = scroll.querySelector("ol")!;
  const changed = vi.fn(async () => {}), reveal = vi.fn(async (_turn: number) => {});
  const box = vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 400));
  scroll.parentElement!.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400);
  const sync = mountWaitingCards({ scroller: scroll, thread, changed, questions: () => questions, reveal, memberOfCard: () => ({ id: 1 }) }).sync;
  const pill = document.querySelector<HTMLButtonElement>(".waiting-cards")!;
  const cards = [...thread.querySelectorAll<HTMLElement>(".conversation-card")];
  const place = (card: HTMLElement, top: number, height = 100) => {
    card.getBoundingClientRect = () => new DOMRect(0, top, 300, height);
    scroll.dispatchEvent(new Event("scroll"));
  };
  return { scroll, thread, cards, box, sync, pill, changed, reveal, place };
}

test("ordinary reply mutations do not measure an empty waiting area", async () => {
  const { thread, box } = mount("");
  for (let index = 0; index < 20; index++) thread.append(document.createElement("li"));
  await frame(); await frame();
  expect(box).not.toHaveBeenCalled();
});

test("one button counts each waiting card once and jumps to the nearest one above or below", async () => {
  const view = mount(key("key") + cardHTML({ title: "Ready", status: "done" }) + ownerQuestionHTML({ ...question, kind: "show_page" }) + key("key") +
    cardHTML({ title: "Review", status: "waiting", attrs: ' data-permission-card="allow"' }), [question]);
  const { pill, cards, place } = view;
  const [first, , page, , last] = cards;
  place(first, -240); place(page, 432); place(last, 702);
  page.scrollIntoView = vi.fn(() => place(page, 128));
  first.scrollIntoView = vi.fn(() => place(first, 6));
  last.scrollIntoView = vi.fn(() => place(last, 264));
  pill.getBoundingClientRect = () => new DOMRect(0, 68, 151, 32);
  await frame();
  expect(document.querySelectorAll(".waiting-cards")).toHaveLength(1);
  expect(pill.textContent).toBe("還有 3 件事等你");
  expect(pill.style.left).toBe("225px");
  expect(pill.dataset.direction).toBe("down");
  expect(pill.tabIndex).toBe(0);
  pill.click();
  expect(document.activeElement).toBe(page);
  expect(page.classList.contains("is-flash")).toBe(true);
  expect(page.scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "instant" });
  expect(page.parentElement).toBe(view.thread);
  expect(ownerQuestionBring).not.toHaveBeenCalled();
  setLocale("en"); await frame();
  expect(pill.textContent).toBe("2 things waiting for you");
  expect(pill.dataset.direction).toBe("up");
  pill.click(); await frame();
  expect(document.activeElement).toBe(first);
  expect(pill.textContent).toBe("1 thing waiting for you");
  pill.click(); await frame();
  expect(document.activeElement).toBe(last);
  expect(pill.hidden).toBe(true);
});

test("questions need readable words between the header fade and the dock", async () => {
  const { scroll, cards: [card], place, pill } = mount(ownerQuestionHTML(question), [question]);
  scroll.style.scrollPaddingTop = "104px";
  scroll.style.scrollPaddingBottom = "118px";
  for (const [top, readable] of [[82, false], [103, false], [104, true], [262, true], [263, false], [320, false]] as const) {
    card.querySelector(".card-title")!.getBoundingClientRect = () => new DOMRect(0, top, 100, 20);
    place(card, top - 8);
    await frame();
    expect(pill.hidden, String(top)).toBe(readable);
  }
  card.dataset.cardState = "answered";
  await vi.waitFor(() => expect(pill.hidden).toBe(true));
});

test("the search box and the dock bound the readable area for other cards", async () => {
  const { cards: [card], place, pill } = mount(key("off"));
  const find = document.querySelector<HTMLElement>(".ra-find")!;
  find.hidden = false;
  find.getBoundingClientRect = () => new DOMRect(0, 60, 200, 40);
  document.querySelector(".ra-dock")!.getBoundingClientRect = () => new DOMRect(0, 320, 600, 80);
  for (const [top, readable] of [[0, false], [1, true], [319, true], [320, false]] as const) {
    place(card, top);
    await frame();
    expect(pill.hidden, String(top)).toBe(readable);
  }
});

test("a question outside the loaded page is brought once then focused in the newest turn", async () => {
  const { scroll, thread, changed, reveal, pill } = mount("", [question]);
  scroll.dataset.windowLater = "6";
  const latest = vi.fn(() => { scroll.dataset.windowLater = "0"; });
  scroll.addEventListener("conversation-latest", latest);
  const show = vi.fn();
  changed.mockImplementation(async () => {
    thread.innerHTML = '<li class="tn-asked">' + ownerQuestionHTML({ ...question, turn_id: 0 }) + "</li>";
    thread.querySelector<HTMLElement>(".conversation-card")!.scrollIntoView = show;
  });
  await frame();
  expect(pill.dataset.direction).toBe("down");
  pill.click(); pill.click();
  await vi.waitFor(() => expect(show).toHaveBeenCalledOnce());
  expect(ownerQuestionBring).toHaveBeenCalledExactlyOnceWith("day");
  expect(changed).toHaveBeenCalledOnce();
  expect(reveal).toHaveBeenCalledExactlyOnceWith(8);
  expect(latest).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(thread.querySelector(".conversation-card"));
});

test("a failed move shows the reason and a second press retries the same question", async () => {
  const notice = vi.spyOn(toaster, "info").mockImplementation(() => {});
  const { changed, pill } = mount("", [question]);
  vi.mocked(ownerQuestionBring).mockRejectedValueOnce(new Error("Unavailable"));
  await frame();
  pill.click();
  await vi.waitFor(() => expect(notice).toHaveBeenCalledOnce());
  expect(pill.disabled || pill.hidden).toBe(false);
  expect(changed).not.toHaveBeenCalled();
  pill.click();
  await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce());
});

test("the waiting button clears the way down when a tall composer leaves room for only one button", async () => {
  const { pill } = mount(key("first"));
  const lower = document.querySelector<HTMLButtonElement>(".conversation-latest")!;
  pill.getBoundingClientRect = () => new DOMRect(0, 68, 150, 32);
  lower.getBoundingClientRect = () => new DOMRect(0, 92, 32, lower.hidden ? 0 : 32);
  await frame();
  expect(pill.hidden).toBe(false);
  lower.hidden = false;
  await vi.waitFor(() => expect(pill.hidden).toBe(true));
  lower.hidden = true;
  await vi.waitFor(() => expect(pill.hidden).toBe(false));
});

test("the waiting button shares the count style and clears the header, search and board", () => {
  const css = readFileSync(join(__dirname, "agent.css"), "utf8");
  expect(css).toContain(".btn:is(.conversation-latest[data-news], .waiting-cards)");
  expect(css).toContain("top: calc(var(--row-lead, var(--pa-top)) + var(--sp-2))");
  expect(css).toContain("margin-top: var(--find-room, 0px)");
  expect(css).toMatch(/\.room-meeting-row:not\(\[hidden\]\) ~ \.waiting-cards/);
  expect(css).not.toMatch(/\.btn\.waiting-cards \{[^}]*translateX/);
});

test("a failed permission stays waiting with its retry and its original close action", async () => {
  const { thread, pill, cards: [card] } = mount(cardHTML({ title: "Review", status: "waiting", close: cardCloseHTML("id") }));
  const retry = vi.fn(), close = card.querySelector<HTMLButtonElement>(".card-close")!;
  const original = close.getAttribute("aria-label");
  cardFailure(card, retry); await frame();
  expect(pill.hidden).toBe(false);
  card.querySelector<HTMLButtonElement>("[data-card-retry]")!.click();
  expect(retry).toHaveBeenCalledOnce();
  cardFailure(card, retry);
  close.click();
  expect(card.querySelector(".card-failure")).toBeNull();
  expect(card.querySelector(".is-waiting")).not.toBeNull();
  expect(close.getAttribute("aria-label")).toBe(original);
  thread.replaceChildren();
  await vi.waitFor(() => expect(pill.hidden).toBe(true));
});

test("an animation that only says where it starts never fills past its end", () => {
  const sheets = (readdirSync(__dirname, { recursive: true }) as string[])
    .filter(name => name.endsWith(".css")).map(name => [name, readFileSync(join(__dirname, name), "utf8")] as const);
  const startOnly = new Set<string>();
  for (const [, css] of sheets) {
    for (const [, name, body] of css.matchAll(/@keyframes ([\w-]+) \{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)) {
      if (/^\s*from \{[^{}]*\}\s*$/.test(body!)) startOnly.add(name!);
    }
  }
  expect([...startOnly]).toEqual(expect.arrayContaining(["ra-turn-in", "ra-step-in", "peer-in"]));
  const filling = sheets.flatMap(([file, css]) => [...css.matchAll(/animation:([^;}]*)/g)]
    .flatMap(([, value]) => value!.split(/,(?![^(]*\))/))
    .filter(one => /\b(both|forwards)\b/.test(one) && one.trim().split(/\s+/).some(word => startOnly.has(word)))
    .map(one => `${file}: ${one.trim()}`));
  expect(filling).toEqual([]);
});

test("both handovers take the full thread width", () => {
  const sheet = readFileSync(join(__dirname, "desktop-viewer.css"), "utf8").replace(/\r\n/g, "\n");
  const rules = [...sheet.matchAll(/([^{}]*\.computer-card[^{}]*)\{[^}]*width: 100%;[^}]*\}/g)].map(match => match[1]!.trim());
  for (const attrs of ['data-work-state="waiting_control"', 'data-card-state="control"']) {
    const { thread } = mount(`<li>${cardHTML({ title: "Control", status: "waiting", cls: "computer-card", attrs: " " + attrs })}</li>`);
    const shown = thread.querySelector<HTMLElement>(".conversation-card")!;
    expect(rules.some(rule => shown.matches(rule))).toBe(true);
  }
});

test("a waiting card and its retry find the same replacement for every kind of card", async () => {
  const kinds = ["permission-card", "owner-question", "connector", "secret-card", "mail-card", "mail-offer",
    "mcp-proposal", "computer-card", "desktop-work", "pairing-card", "template-card-id", "rz-key", "bgq-card", "close", "line"];
  for (const kind of kinds) {
    const row = (id: string, waiting: boolean) => cardHTML({
      title: "Review", status: waiting ? "waiting" : "done",
      attrs: kind === "close" || kind === "line" ? "" : ` data-${kind}="${id}"`,
      close: kind === "close" ? cardCloseHTML(id) : "",
      actions: '<button data-act="allow">Allow</button>',
    });
    const cards = () => row("first", false) + row("second", true);
    const { thread, pill } = mount(`<li${kind === "line" ? ' data-key="turn"' : ""}>${cards()}</li>`);
    const current = () => thread.querySelector<HTMLElement>(".conversation-card:last-child")!;
    const retry = vi.fn();
    const failed = cardAttempt(thread, current().querySelector("[data-act]")!, retry);
    thread.querySelector("li")!.innerHTML = cards();
    expect(failed("Try again"), kind).toBe(true);
    await frame();
    expect(pill.hidden, kind).toBe(false);
    const button = current().querySelector("[data-act]")!;
    current().querySelector<HTMLButtonElement>("[data-card-retry]")!.click();
    expect(retry, kind).toHaveBeenCalledWith(button);
  }
});

test("another question on the same step does not inherit the retry", async () => {
  const contents = (id: string) => `<div data-bgq-card="${id}">${cardHTML({
    title: "Review", status: "waiting", attrs: ' data-permission-card="approval"', actions: '<button data-act="allow">Allow</button>',
  })}</div>`;
  const { thread, pill } = mount(`<li data-rz-key="step">${contents("first")}</li>`);
  const failed = cardAttempt(thread, thread.querySelector("[data-act]")!);
  expect(failed()).toBe(true);
  thread.querySelector("li")!.innerHTML = contents("second");
  carryCardFailures(thread);
  await frame();
  expect(thread.querySelector(".card-failure")).toBeNull();
  expect(pill.hidden).toBe(false);
});
