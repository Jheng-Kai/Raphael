import { describe, expect, test, vi } from "vitest";
import { createContextReading } from "./context-reading";
import type { ContextRequest, ConversationContext } from "./usage-analytics-types";

const REQUEST: ContextRequest = {
  at_ms: 1, model: "vendor/model", turn_id: 4, prompt: 60000, used: 62000,
  window: 200000, window_default: false, reply_reserve: 8192, limit_share: 0.75, limit: 143856, conversation_limit: 24000, compacts_itself: false, compactions: [],
  input: 5000, cache_read: 54000, cache_write: 1000, cache_write_long: 0, output: 2000, reasoning: 0, makeup: null, history: [],
};
const reading = (conversation: number, request: ContextRequest | null = REQUEST): ConversationContext => ({ conversation_id: conversation, request });
const flush = async (): Promise<void> => { for (let i = 0; i < 4; i += 1) await Promise.resolve(); };

describe("the reading of the open conversation's context", () => {
  test("reads a conversation once per change of its turns, and clears the last conversation before the next one is read", async () => {
    const usageContext = vi.fn(async (id: number) => reading(id, id === 9 ? null : REQUEST));
    const context = createContextReading({ usageContext });
    context.read(7, "1:done:0"); await flush();
    expect(usageContext).toHaveBeenCalledExactlyOnceWith(7);
    expect(context.current()).toBe(REQUEST);
    context.read(7, "1:done:0"); await flush();
    expect(usageContext).toHaveBeenCalledTimes(1);
    context.read(7, "1:done:0,2:running:3"); await flush();
    expect(usageContext).toHaveBeenCalledTimes(2);
    let answer!: (value: ConversationContext) => void;
    usageContext.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    context.read(8, "5:done:0");
    expect(context.current()).toBeUndefined();
    answer(reading(8)); await flush();
    expect(context.current()).toBe(REQUEST);
    context.read(9, "6:done:0"); await flush();
    expect(context.current()).toBeNull();
    context.read(undefined, ""); await flush();
    expect(usageContext).toHaveBeenCalledTimes(4);
    expect(context.current()).toBeNull();
  });

  test("hands its reading to the member panel: unknown while a conversation is read, then the request or none, and says each change", async () => {
    const changed = vi.fn();
    let answer!: (value: ConversationContext) => void;
    const usageContext = vi.fn((): Promise<ConversationContext> => new Promise((resolve) => { answer = resolve; }));
    const context = createContextReading({ usageContext, changed });
    expect(context.current()).toBeNull();
    context.read(7, "a");
    expect([context.current(), changed.mock.calls.length]).toEqual([undefined, 1]);
    answer(reading(7)); await flush();
    expect([context.current(), changed.mock.calls.length]).toEqual([REQUEST, 2]);
    context.read(8, "b"); answer(reading(8, null)); await flush();
    expect(context.current()).toBeNull();
    usageContext.mockRejectedValueOnce(new Error("down"));
    context.read(9, "c"); await flush();
    expect(context.current()).toBeNull();
    context.read(undefined, "");
    expect(context.current()).toBeNull();
  });

  test("a reading of an earlier conversation that comes back late is never shown", async () => {
    const answers: ((value: ConversationContext) => void)[] = [];
    const context = createContextReading({ usageContext: () => new Promise((resolve) => { answers.push(resolve); }) });
    context.read(7, "a"); context.read(8, "b");
    answers[0]!(reading(7)); await flush();
    expect(context.current()).toBeUndefined();
    const later = { ...REQUEST, used: 100000 };
    answers[1]!(reading(8, later)); await flush();
    expect(context.current()).toBe(later);
  });
});
