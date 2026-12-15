// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import { setLocale } from "./i18n";
import { emptyTimelineState, turnHTML, type TurnLook } from "./timeline";
import type { AgentTurn } from "./types";

const LOOK: TurnLook = { face: () => "<i></i>" };
const turn = (messages: AgentTurn["messages"], over: Partial<AgentTurn> = {}): AgentTurn => ({ id: 9, member_id: 1, created_at_ms: 1000, question: "開一個網頁", route: "answer",
  prefix: "", source: "app", text: "已開啟。", detail: null, status: "done", steps: [], task: null, messages, ...over });
const woke = (seq: number, text: string) => ({ seq, kind: "event" as const, text: JSON.stringify({ type: "computer_woke", text }), at_ms: 2000 + seq });
const reply = (seq: number, text: string) => ({ seq, kind: "reply" as const, text, at_ms: 2000 + seq });
const html = (value: AgentTurn) => turnHTML(value, emptyTimelineState(), false, LOOK);

describe("the line that a member woke the computer", () => {
  test("is one quiet centred line before the reply, and no message of the member's", () => {
    setLocale("zh-TW");
    const text = html(turn([woke(1, "小晴為了開網頁喚醒了電腦"), reply(2, "已開啟。")]));
    expect(text.match(/data-computer-woke/g)).toHaveLength(1);
    expect(text).toContain('<p class="bot-renamed" role="status" data-computer-woke>小晴為了開網頁喚醒了電腦</p>');
    expect(text).toContain("conversation-event-line");
    expect(text.indexOf("data-computer-woke")).toBeLessThan(text.indexOf('data-seq="2"'));
    expect(text.match(/data-seq="/g)).toHaveLength(1);
    expect(text.split("喚醒了電腦")).toHaveLength(2);
  });

  test("an older wake stored as a reply is still read, and a line that says nothing is not drawn", () => {
    setLocale("zh-TW");
    expect(html(turn([reply(1, "小晴為了開網頁喚醒了電腦")]))).not.toContain("data-computer-woke");
    expect(html(turn([woke(1, "   "), reply(2, "已開啟。")]))).not.toContain("data-computer-woke");
  });
});

describe("the line that the earlier conversation was summarized", () => {
  const compacted = (seq: number) => ({ seq, kind: "event" as const, text: JSON.stringify({ type: "context_compacted" }), at_ms: 2000 + seq });

  test("is one quiet line in the conversation where it happened, in the owner's language", () => {
    setLocale("zh-TW");
    const text = html(turn([reply(1, "先看第一份。"), compacted(2), reply(3, "已開啟。")]));
    expect(text.match(/data-context-compacted/g)).toHaveLength(1);
    expect(text).toContain('<p class="bot-renamed" role="status" data-context-compacted>較早的對話已整理成摘要，完整紀錄仍保留</p>');
    expect(text.indexOf('data-seq="1"')).toBeLessThan(text.indexOf("data-context-compacted"));
    expect(text.indexOf("data-context-compacted")).toBeLessThan(text.indexOf('data-seq="3"'));
    expect(text).not.toContain("context_compacted");
    setLocale("en");
    expect(html(turn([compacted(1), reply(2, "Opened.")]))).toContain("Earlier conversation summarized to make room; the full record is kept");
    setLocale("zh-TW");
  });

  test("/compact answers with that one line, or that there is nothing to summarize yet, and no message of the member's", () => {
    setLocale("zh-TW");
    const compactTurn = (event: object) => html(turn([{ seq: 1, kind: "event", text: JSON.stringify(event), at_ms: 2001 }],
      { question: "/compact", route: "compact", text: "" }));
    for (const event of [{ type: "context_compacted" }, { type: "context_compacted", messages: 1200 },
      { type: "context_compacted", tokens: 41000 }]) {
      const done = compactTurn(event);
      expect(done).toContain('data-context-compacted>較早的對話已整理成摘要，完整紀錄仍保留</p>');
      expect(done).not.toContain("data-seq=");
    }
    const nothing = compactTurn({ type: "context_compacted", nothing: true });
    expect(nothing).toContain('data-context-compacted>目前沒有需要整理的對話</p>');
    expect(nothing).not.toContain("較早的對話已整理成摘要");
  });

  test("while /compact runs the member says it is compacting the conversation, never that it is thinking", () => {
    setLocale("zh-TW");
    const running = html(turn([], { question: "/compact", route: "compact", text: "", status: "running" }));
    expect(running).toContain('<span class="live-action shimmer">正在整理對話</span>');
    expect(running).not.toContain("正在思考");
    expect(html(turn([], { status: "running", text: "" }))).toContain('<span class="live-action shimmer">正在思考</span>');
    setLocale("en");
    expect(html(turn([], { question: "/compact", route: "compact", text: "", status: "running" }))).toContain("Compacting the conversation");
    setLocale("zh-TW");
  });
});
