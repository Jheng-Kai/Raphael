// @vitest-environment happy-dom
import { expect, test, vi } from "vitest";
import * as words from "./conversation-find-text";
import { FindRecords } from "./find-records";
import { getLocale, setLocale } from "./i18n";
import { emptyTimelineState, type TurnLook } from "./timeline";
import type { AgentTurn, RoomMessage } from "./types";

test("a second search draws no turns and each change to the displayed words invalidates the affected entries", () => {
  const locale = getLocale(), draw = vi.spyOn(words, "findTexts");
  const cache = new FindRecords(), state = emptyTimelineState(), look: TurnLook = { face: () => "" };
  const id = "a".repeat(32) + ".md";
  const turns: AgentTurn[] = Array.from({ length: 100 }, (_, i) => ({
    id: i + 1, created_at_ms: i, question: "Find this", text: i ? "Other" : `[file](attachment:${id})`,
    prefix: "", route: "answer", source: "app", session_id: "sample", status: "done", detail: null, steps: [], task: null,
  }));
  const search = (expected: number) => {
    draw.mockClear();
    const result = cache.turns(turns, state, look);
    expect(draw).toHaveBeenCalledTimes(expected);
    return result;
  };
  try {
    search(100);
    search(0);
    turns[1] = { ...turns[1], text: "Later" };
    expect(search(1)[1].texts).toContain("Later");
    state.files = new Map([[id, { name: "old.md" }]]);
    search(1);
    state.files = new Map([[id, { name: "new.md" }]]);
    search(1);
    state.bubbleEditing = { turnId: 1, text: "new", missing: [], sendable: true };
    expect(search(1)[0].texts).not.toContain("Find this");
    state.bubbleEditing = null;
    expect(search(1)[0].texts).toContain("Find this");
    look.mentions = [{ kind: "member", name: "Alex", mark: () => "" }];
    search(100);
    look.skills = new Map([["plan", 1]]);
    search(100);
    look.skills = new Map(look.skills);
    search(0);
    setLocale(locale === "en" ? "fr" : "en");
    search(100);
    cache.retain(new Set(turns.slice(1).map(turn => turn.id)));
    search(1);
  } finally { draw.mockRestore(); setLocale(locale); }
});

test("room Find reuses equal history and draws only the changed message on the next search", () => {
  const draw = vi.spyOn(words, "findTexts"), cache = new FindRecords();
  const messages = [null, 1].map((member_id, index) => ({ member_id, id: index + 1, text: "Frame", status: "done" } as RoomMessage));
  try {
    cache.room(messages, []);
    expect(draw).toHaveBeenCalledTimes(2);
    draw.mockClear();
    cache.room(structuredClone(messages), []);
    expect(draw).not.toHaveBeenCalled();
    const next = cache.room([messages[0], { ...messages[1], text: "Wheel" }], []);
    expect(draw).toHaveBeenCalledTimes(1);
    expect(next[1].texts).toContain("Wheel");
  } finally { draw.mockRestore(); }
});
