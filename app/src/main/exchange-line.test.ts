// @vitest-environment happy-dom
import { afterEach, describe, expect, test } from "vitest";
import { threadItems } from "./conversation";
import { MAIN_CHAT, SIDE_CHAT, exchangeView, exchangesOf, partyName, receivedLineHTML } from "./exchange-line";
import { setLocale, t } from "./i18n";
import { openPeerChat, peerChatHTML, peerCount, peerLines } from "./peer-chat";
import type { TurnLook } from "./timeline";
import type { AgentTurn } from "./types";

const visible = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const NAMES: Record<number, string> = { 0: "拉斐爾", 3: "行銷", 4: "PM" };
const LOOK: TurnLook = { face: () => "", memberName: (id) => NAMES[id] ?? "", memberFace: (id) => `<i class="face-${id}"></i>` };
const HANDED: AgentTurn = { id: 5, created_at_ms: 5000, question: "把新品頁做出來", route: "exchange", prefix: "", text: "做好了", detail: null, status: "done",
  source: "member", scope: "exchange", member_id: 3, peer_id: 4 };

afterEach(() => setLocale("zh-TW"));

describe("what a colleague said to a member, in that member's own chat", () => {
  test("is one line, as on the asker's side, that opens the two members' conversation instead of a box under it", () => {
    setLocale("zh-TW");
    const html = receivedLineHTML(HANDED, LOOK);
    expect(visible(html)).toBe("與 PM 的 2 則訊息");
    expect(html).toContain('<i class="face-4"></i>');
    expect(html).toContain('data-act="peer-chat"');
    expect(html).toContain('data-peer-keys="x5"');
    expect(html).not.toContain("<details");
    expect(html).not.toContain("把新品頁做出來");
  });

  test("the conversation it opens holds what was asked and what the member answered, under each one's face", () => {
    const view = exchangeView(HANDED);
    expect(view).toMatchObject({ from_member_id: 4, member_id: 3, request: "把新品頁做出來", result: "做好了", state: "done" });
    const people = (id: number, fallback: string) => ({ name: NAMES[id] ?? fallback, face: `<i class="face-${id}"></i>`, accent: "#000" });
    const chat = peerChatHTML(view.from_member_id, [view], people, 6000);
    expect(visible(chat)).toContain("PM ⇄ 行銷".replace(" ⇄ ", " "));
    expect(chat.indexOf("把新品頁做出來")).toBeLessThan(chat.indexOf("做好了"));
    expect(chat).toContain('data-peer="latest"');
  });

  test("the colleague's name on the line is written in that member's colour", () => {
    const host = document.createElement("div");
    host.innerHTML = receivedLineHTML(HANDED, { ...LOOK, memberAccent: (id) => id === 4 ? "light-dark(#6b3fd6, #b69cff)" : "" });
    const name = host.querySelector<HTMLElement>(".event-person > b")!;
    expect(name.textContent).toBe("PM");
    expect(name.style.getPropertyValue("--person-accent")).toBe("light-dark(#6b3fd6, #b69cff)");
  });

  test("an unfinished answer shows its state on the line", () => {
    expect(visible(receivedLineHTML({ ...HANDED, status: "running", text: "" }, LOOK))).toContain("執行中");
  });

  test("a consultation stopped before the answer shows Stopped on the line and in the chat", () => {
    setLocale("en");
    const stopped: AgentTurn = { ...HANDED, status: "cancelled", text: " ", messages: [
      { seq: 1, kind: "progress", text: "Checking", at_ms: 5500 },
    ] };
    const line = document.createElement("div");
    line.innerHTML = receivedLineHTML(stopped, LOOK);
    expect(line.querySelector(".exchange-event")?.getAttribute("data-state")).toBe("cancelled");
    expect(line.querySelector(".event-state")?.textContent).toBe("Stopped");
    const view = exchangeView(stopped);
    expect(view).toMatchObject({ result: "", finished_at_ms: 5500 });
    line.innerHTML = peerChatHTML(4, [view], id => ({ name: NAMES[id]!, face: "", accent: "" }));
    expect(line.querySelector(".peer-state")?.textContent).toBe("Stopped");
  });

  test("a folded line shows the latest stop and counts only the questions and answers", () => {
    const stopped = { ...HANDED, id: 6, status: "cancelled", text: "" };
    const rows = threadItems([HANDED, stopped], 6000).filter(item => item.kind === "turn");
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    const line = document.createElement("div");
    line.innerHTML = receivedLineHTML(row.turn, { ...LOOK, exchangeTogether: row.together });
    expect(line.querySelector(".event-count")?.getAttribute("data-peer-keys")).toBe("x5 x6");
    expect(line.querySelector(".event-count")?.textContent).toBe(t("handoff.count", { p0: 3 }));
    expect(line.querySelector(".event-state")?.textContent).toBe(t("handoff.cancelled"));
    expect(line.querySelector(".exchange-event")?.getAttribute("data-state")).toBe("cancelled");
  });

  test("stopping after a reply keeps the answer and leaves the line complete", () => {
    const answered = { ...HANDED, status: "cancelled" };
    expect(exchangeView(answered)).toMatchObject({ state: "done", result: HANDED.text });
    const streamed: AgentTurn = { ...answered, text: "", messages: [{ seq: 1, kind: "reply", text: "Ready", at_ms: 5100 }] };
    expect(exchangeView(streamed)).toMatchObject({ state: "done", result: "Ready" });
    expect(receivedLineHTML(streamed, LOOK)).not.toContain("event-state");
  });

  test("expiry, interruption and a task limit leave an unanswered consultation incomplete", () => {
    for (const ending of [{ status: "expired" }, { status: "interrupted" }, { status: "error" },
      ...["interrupted", "limit"].map(state => ({ status: "error", task: { id: 1, state, started_at_ms: 5000, finished_at_ms: 5100 } }))]) {
      const turn = { ...HANDED, ...ending, text: "" };
      expect(exchangeView(turn).state).toBe("failed");
      expect(visible(receivedLineHTML(turn, LOOK))).toContain(t("handoff.failed"));
    }
  });

  test("the window's language words the line", () => {
    setLocale("ja");
    expect(visible(receivedLineHTML(HANDED, LOOK))).toContain("PM");
    expect(visible(receivedLineHTML(HANDED, LOOK))).not.toContain("與");
  });
});

test("a side chat and its main conversation use the line and page two members use", () => {
  setLocale("zh-TW");
  const look: TurnLook = { face: () => "", memberName: partyName, memberFace: id => `<i class="face-${id}"></i>` };
  const asked: AgentTurn = { ...HANDED, id: 7, source: "side", scope: "private", route: "answer", peer_id: null, question: "查一下來源", text: "來源正確" };
  const wanted: AgentTurn = { ...HANDED, id: -8, source: "main", scope: "private", route: "answer", peer_id: null, question: "整理一下", text: "整理好了" };
  expect(visible(receivedLineHTML(asked, look))).toBe("與 側邊對話 的 2 則訊息");
  expect(visible(receivedLineHTML(wanted, look))).toBe("與 主對話 的 2 則訊息");
  expect(visible(receivedLineHTML({ ...asked, status: "queued", text: "" }, look))).toBe("與 側邊對話 的 1 則訊息 已排隊");
  expect(exchangeView({ ...asked, status: "queued", text: "" })).toMatchObject({ state: "queued", finished_at_ms: null });
  const stopped = exchangeView({ ...asked, status: "cancelled", text: "" });
  expect(visible(peerChatHTML(SIDE_CHAT, [stopped], id => ({ name: partyName(id), face: "", accent: "" }), 6000))).toContain("已停止");
  const question = { id: "q", state: "asked" } as unknown as NonNullable<AgentTurn["owner_questions"]>[number];
  expect(exchangeView({ ...asked, owner_questions: [question] }).state).toBe("waiting");
  expect(exchangeView({ ...asked, task: { id: 1, state: "running" } as AgentTurn["task"] }).state).toBe("running");
  const people = (id: number) => ({ name: partyName(id), face: "", accent: "" });
  expect(visible(peerChatHTML(SIDE_CHAT, [exchangeView(asked)], people, 6000))).toContain("側邊對話 主對話");
  expect(peerLines(exchangesOf([wanted, asked])).map(line => [line.from, line.text])).toEqual([
    [SIDE_CHAT, "查一下來源"], [MAIN_CHAT, "來源正確"], [MAIN_CHAT, "整理一下"], [SIDE_CHAT, "整理好了"],
  ]);
});

test("a note opens as one message from its sender on both sides", () => {
  const turn = { id: 9, created_at_ms: 2000, scope: "exchange", route: "note", member_id: 7, peer_id: 3, status: "done", text: "", question: "Checked" } as AgentTurn;
  const view = exchangeView(turn);
  expect(view).toMatchObject({ state: "done", inform_only: true, from_member_id: 3, member_id: 7 });
  expect(peerLines([view])).toMatchObject([{ from: 3, text: "Checked" }]);
  expect(peerLines([view])).toHaveLength(1);
  expect(peerCount([view])).toBe(1);
  const trigger = document.createElement("button");
  trigger.dataset.peerKeys = "x9";
  const chat = openPeerChat(document.createElement("div"), trigger, () => [view], id => ({ name: String(id), face: "", accent: "" }))!;
  expect(chat.el.querySelector(".peer-person b")?.textContent).toBe("3");
  expect(chat.el.getAttribute("aria-label")).toBe("3 ⇄ 7");
  chat.close();
});
