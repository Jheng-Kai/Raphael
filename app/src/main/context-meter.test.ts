// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { contextSummary, createContextMeter, makeupRows, requestRows } from "./context-meter";
import { setLocale } from "./i18n";
import type { ContextRequest, ConversationContext } from "./usage-analytics-types";

afterEach(() => { document.body.replaceChildren(); setLocale("zh-TW"); });

const REQUEST: ContextRequest = {
  at_ms: 1, model: "anthropic/claude-sonnet-5.5", turn_id: 4, prompt: 60000, used: 62000, window: 200000,
  input: 5000, cache_read: 54000, cache_write: 1000, cache_write_long: 0, output: 2000, reasoning: 300,
  makeup: { estimated: true, system: 9000, tools: { builtin: 12000, connected: 3000 }, skills: 0, memory: 800, messages: 30000,
    tool_results: { web_search: 4000, other: 1200, vm_exec: 0 }, harness: 0 },
};
const flush = async (): Promise<void> => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
const texts = (root: ParentNode, selector: string): string[] => [...root.querySelectorAll(selector)].map((node) => node.textContent ?? "");

describe("the context of a conversation's last request", () => {
  test("says the share of the window, the tokens used over the window and the cache hit, and without a window the tokens alone", () => {
    expect(contextSummary(REQUEST)).toBe("上下文 31% · 6.2萬 / 20萬 · 快取命中 90%");
    setLocale("en");
    expect(contextSummary(REQUEST)).toBe("Context 31% · 62K / 200K · Cache hit 90%");
    expect(contextSummary({ ...REQUEST, window: null })).toBe("Context · 62K tokens · Cache hit 90%");
    expect(contextSummary({ ...REQUEST, prompt: 0, cache_read: 0, window: null })).toBe("Context · 62K tokens");
  });

  test("lists what the prompt held part by part, the largest tool results first, and the request's tokens by cache, leaving out what is empty", () => {
    expect(makeupRows(REQUEST.makeup).map((row) => [row.name, row.tokens])).toEqual([
      ["系統提示", 9000], ["內建工具定義", 12000], ["連接的工具定義", 3000], ["記憶", 800], ["對話內容", 30000],
      ["工具結果：web_search", 4000], ["工具結果：其他", 1200],
    ]);
    expect(makeupRows(null)).toEqual([]);
    expect(requestRows(REQUEST).map((row) => [row.name, row.tokens])).toEqual([
      ["快取讀取", 54000], ["快取寫入", 1000], ["新輸入", 5000], ["輸出", 2000], ["推理", 300],
    ]);
  });
});

describe("the meter above the composer", () => {
  const reading = (conversation: number, request: ContextRequest | null = REQUEST): ConversationContext => ({ conversation_id: conversation, request });

  test("reads a conversation once per change, stays hidden until a request is there, and clears the last conversation before the next one is read", async () => {
    const usageContext = vi.fn(async (id: number) => reading(id, id === 9 ? null : REQUEST));
    const meter = createContextMeter({ usageContext });
    document.body.append(meter.el);
    expect(meter.el.hidden).toBe(true);
    meter.read(7, "1:done:0"); await flush();
    expect(usageContext).toHaveBeenCalledExactlyOnceWith(7);
    expect(meter.el.hidden).toBe(false);
    expect(meter.el.querySelector(".context-chip > span")!.textContent).toBe("上下文 31% · 6.2萬 / 20萬 · 快取命中 90%");
    meter.read(7, "1:done:0"); await flush();
    expect(usageContext).toHaveBeenCalledTimes(1);
    meter.read(7, "1:done:0,2:running:3"); await flush();
    expect(usageContext).toHaveBeenCalledTimes(2);
    let answer!: (value: ConversationContext) => void;
    usageContext.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    meter.read(8, "5:done:0");
    expect(meter.el.hidden).toBe(true);
    answer(reading(8)); await flush();
    expect(meter.el.hidden).toBe(false);
    meter.read(9, "6:done:0"); await flush();
    expect(meter.el.hidden).toBe(true);
    meter.read(undefined, ""); await flush();
    expect(usageContext).toHaveBeenCalledTimes(4);
    expect(meter.el.hidden).toBe(true);
  });

  test("hands its reading to the member panel: unknown while a conversation is read, then the request or none, and says each change", async () => {
    const changed = vi.fn();
    let answer!: (value: ConversationContext) => void;
    const usageContext = vi.fn((): Promise<ConversationContext> => new Promise((resolve) => { answer = resolve; }));
    const meter = createContextMeter({ usageContext, changed });
    expect(meter.current()).toBeNull();
    meter.read(7, "a");
    expect([meter.current(), changed.mock.calls.length]).toEqual([undefined, 1]);
    answer(reading(7)); await flush();
    expect([meter.current(), changed.mock.calls.length]).toEqual([REQUEST, 2]);
    meter.read(8, "b"); answer(reading(8, null)); await flush();
    expect(meter.current()).toBeNull();
    usageContext.mockRejectedValueOnce(new Error("down"));
    meter.read(9, "c"); await flush();
    expect(meter.current()).toBeNull();
    meter.read(undefined, "");
    expect(meter.current()).toBeNull();
  });

  test("a reading of an earlier conversation that comes back late is never shown", async () => {
    const answers: ((value: ConversationContext) => void)[] = [];
    const meter = createContextMeter({ usageContext: () => new Promise((resolve) => { answers.push(resolve); }) });
    meter.read(7, "a"); meter.read(8, "b");
    answers[0]!(reading(7)); await flush();
    expect(meter.el.hidden).toBe(true);
    answers[1]!(reading(8, { ...REQUEST, used: 100000 })); await flush();
    expect(meter.el.textContent).toContain("上下文 50%");
  });

  test("細節 opens what the prompt held and the request's tokens, says the parts are estimates, and closes again with the focus kept on it", async () => {
    const meter = createContextMeter({ usageContext: async (id) => reading(id) });
    document.body.append(meter.el);
    meter.read(7, "a"); await flush();
    const button = (): HTMLButtonElement => meter.el.querySelector<HTMLButtonElement>('[data-act="context-detail"]')!;
    expect([button().textContent, button().getAttribute("aria-expanded"), meter.el.querySelector(".context-detail")]).toEqual(["細節", "false", null]);
    button().focus();
    button().click();
    expect(button().getAttribute("aria-expanded")).toBe("true");
    expect(button().getAttribute("aria-controls")).toBe("context-detail");
    expect(document.activeElement).toBe(button());
    expect(texts(meter.el, ".context-head")).toEqual(["提示內容", "這次請求"]);
    expect(texts(meter.el, ".context-detail dl > div")).toContain("對話內容30,000");
    expect(texts(meter.el, ".context-detail dl > div")).toContain("快取讀取54,000");
    expect(meter.el.querySelector(".context-note")!.textContent).toBe("各部分是估計值，加起來等於這次請求的提示");
    button().click();
    expect(meter.el.querySelector(".context-detail")).toBeNull();
    expect(document.activeElement).toBe(button());
  });
});
