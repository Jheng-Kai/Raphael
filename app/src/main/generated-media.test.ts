import { expect, test } from "vitest";
import { turnMatches, turnMessageOrder } from "./conversation";
import { gaveTurn } from "./message-edit";
import { conversationCardsHTML, knownFiles } from "./timeline";
import type { AgentTurn } from "./types";

const id = (seq: number) => String(seq).repeat(32) + ".png";

function image(seq: number, replaces: string[] = [], draft = true) {
  const attachment = { id: id(seq), name: "drawing" + seq + ".png", mime: "image/png", size: 32 };
  return { seq, kind: "media" as const, at_ms: seq, text: JSON.stringify({ attachment, replaces, draft }) };
}

const turn: AgentTurn = {
  id: 1, created_at_ms: 1, question: "Draw", route: "answer", prefix: "", text: "", detail: null,
  status: "running", session_id: "draw", source: "app", cost_usd: 0, model: null, steps: [], task: null,
};

test("a draft protects the turn from Stop and reaches the room and viewer with its answer", () => {
  expect(gaveTurn({ ...turn, held_media: true })).toBe(true);
  const messages = [image(1), image(2, [id(1)]), image(3)];
  const working = { ...turn, messages };
  expect(turnMessageOrder(working)).toEqual([]);
  expect(knownFiles([working]).size).toBe(0);
  expect(conversationCardsHTML(working)).toBe("");
  const answered = { ...turn, messages: [...messages, { seq: 4, at_ms: 4, kind: "reply" as const, text: "Done" }, image(5)] };
  expect(turnMessageOrder(answered).map(m => m.seq)).toEqual([2, 3, 4]);
  expect([...knownFiles([answered]).keys()]).toEqual([id(2), id(3)]);
  expect(turnMatches(answered, "drawing1")).toBe(false);
  expect(conversationCardsHTML(answered)).toContain(id(2));
  expect(conversationCardsHTML(answered)).not.toContain(id(1));
  expect(turnMessageOrder({ ...answered, status: "error" }).map(m => m.seq)).toEqual([2, 3, 4, 5]);
  expect(turnMessageOrder({ ...turn, messages: [image(6, [], false)] })).toHaveLength(1);
});
