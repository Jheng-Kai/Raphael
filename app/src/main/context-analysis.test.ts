// @vitest-environment happy-dom
import { afterEach, describe, expect, test } from "vitest";
import { contextAnalysisHTML, contextShares, contextWaitHTML } from "./context-analysis";
import { setLocale } from "./i18n";
import { readingAt } from "./usage-analysis";
import type { ContextRequest } from "./usage-analytics-types";

afterEach(() => { document.body.replaceChildren(); setLocale("zh-TW"); });

const AT = Date.UTC(2026, 11, 3, 4, 5);
const REQUEST: ContextRequest = {
  at_ms: AT, model: "cli:claude:claude-opus-5-5", turn_id: 4, prompt: 60000, used: 62000,
  window: 200000, window_default: false, limit_share: 0.75, limit: 143856, conversation_limit: null, compactions: [],
  input: 5000, cache_read: 54000, cache_write: 1000, cache_write_long: 0, output: 2000, reasoning: 300,
  makeup: { estimated: true, system: 9000, tools: { builtin: 12000, connected: 3000 }, skills: 0, memory: 800, messages: 30000,
    tool_results: { other: 1200, web_search: 4000, vm_exec: 0 }, harness: 0 },
  history: [{ at_ms: AT - 120000, turn_id: 3, used: 20000, cache_read: 0 }, { at_ms: AT - 60000, turn_id: 3, used: 41000, cache_read: 19000 },
    { at_ms: AT, turn_id: 4, used: 62000, cache_read: 54000 }],
};
const OVER: ContextRequest = {
  ...REQUEST, model: "vendor/model", used: 120000, prompt: 118000, window: 128000, window_default: true, limit: 89856,
  conversation_limit: 24000, makeup: { messages: 118000 }, history: [],
};
const draw = (r: ContextRequest): HTMLElement => {
  const host = document.createElement("div");
  host.innerHTML = contextAnalysisHTML(r, { model: (ref) => (ref === "cli:claude:claude-opus-5-5" ? "Claude Opus 5.5" : ref) });
  document.body.append(host);
  return host;
};
const cells = (root: ParentNode, selector: string): string[][] =>
  [...root.querySelectorAll(selector)].map((row) => [...row.children].filter((cell) => cell.tagName !== "I").map((cell) => cell.textContent ?? ""));
const lines = (root: ParentNode, selector: string): string[] => [...root.querySelectorAll(selector)].map((line) => line.textContent ?? "");

describe("what a conversation's context holds", () => {
  test("each part of the last request with the reply in the conversation, every tool's results as one 工具結果 part, what the parts leave out as 未細分, and nothing empty", () => {
    expect(contextShares(REQUEST).map((share) => [share.key, share.name, share.tokens])).toEqual([
      ["messages", "對話內容", 32000], ["tool_results", "工具結果", 5200], ["system", "系統提示", 9000],
      ["builtin", "內建工具定義", 12000], ["connected", "連接的工具定義", 3000], ["memory", "記憶", 800],
    ]);
    expect(contextShares({ ...REQUEST, makeup: { system: 1000, messages: 9000 } }).map((share) => [share.key, share.tokens]))
      .toEqual([["messages", 11000], ["system", 1000], ["unknown", 50000]]);
    expect(contextShares({ ...REQUEST, makeup: null }).map((share) => [share.key, share.tokens])).toEqual([["messages", 2000], ["unknown", 60000]]);
  });

  test("the share of the app's own limit, the model and the time, a bar and a row per part against the limit, the free space, and where the limit comes from", () => {
    const view = draw(REQUEST);
    expect(view.querySelector("[data-k=cx-context] .cx-sum")!.textContent).toBe("43%已用 6.2萬，上限 14.4萬 tokens");
    expect(view.querySelector(".cx-meta")!.textContent).toMatch(/^Claude Opus 5\.5 · /);
    expect([...view.querySelectorAll<HTMLElement>("[data-k=cx-context] .cx-bar > i")].map((part) => [part.dataset.c, part.style.width])).toEqual([
      ["messages", "22.24%"], ["tool_results", "3.61%"], ["system", "6.26%"], ["builtin", "8.34%"], ["connected", "2.09%"], ["memory", "0.56%"],
    ]);
    expect(view.querySelector(".cx-mark")).toBeNull();
    expect(cells(view, "[data-k=cx-context] .cx-rows > li")).toEqual([
      ["對話內容", "32,000", "22.2%"], ["工具結果", "5,200", "3.6%"], ["系統提示", "9,000", "6.3%"],
      ["內建工具定義", "12,000", "8.3%"], ["連接的工具定義", "3,000", "2.1%"], ["記憶", "800", "0.6%"], ["剩餘空間", "81,856", "56.9%"],
    ]);
    expect(lines(view, "[data-k=cx-context] .cx-why > li")).toEqual([
      "模型視窗 20萬", "上限是視窗的 75%",
      "到了上限，CLI 會在同一輪裡自己把較早的對話整理成摘要再繼續；下一輪開始時也會先檢查一次",
    ]);
    expect(view.querySelector("[data-k=cx-context] .cx-card > .cx-note:last-child")!.textContent).toBe("各部分是估計值，加起來等於這次請求的提示");
  });

  test("a request over the limit reads past 100%, marks the limit on the bar, leaves no free space, and an API model says it folds there and where the conversation is summarized", () => {
    const view = draw(OVER);
    expect(view.querySelector("[data-k=cx-context] .cx-sum")!.textContent).toBe("134%已用 12萬，上限 9萬 tokens");
    expect(view.querySelector<HTMLElement>(".cx-mark")!.style.left).toBe("74.88%");
    expect(view.querySelector("[data-k=cx-context] .cx-note")!.textContent).toBe("上限 9萬 tokens");
    expect(view.querySelector('[data-c="free"]')).toBeNull();
    expect(lines(view, "[data-k=cx-context] .cx-why > li")).toEqual([
      "模型視窗 12.8萬（預設值：這個模型沒有回報視窗）", "上限是視窗的 75%",
      "到了上限，這一輪會把較早的步驟整理成摘要，並縮短舊的工具結果", "對話紀錄超過 2.4萬 tokens 時，較早的對話會整理成摘要",
    ]);
    expect(view.querySelector("[data-k=cx-trend]")).toBeNull();
  });

  test("the trend draws each request's context, its cache read and the limit, and a reading names each line by its legend", () => {
    const view = draw(REQUEST);
    const trend = view.querySelector("[data-k=cx-trend]")!;
    expect(trend.querySelector(".mb-dh")!.textContent).toBe("上下文走勢");
    expect(trend.querySelector(".cx-sum")!.textContent).toBe("6.2萬最近 3 次請求的最高值");
    expect([...trend.querySelectorAll("polyline")].map((line) => line.getAttribute("data-s"))).toEqual(["limit", "3", "1"]);
    expect(cells(trend, ".ua-legend > li")).toEqual([["上下文", "6.2萬"], ["快取讀取", "5.4萬"], ["上限", "14.4萬"]]);
    const chart = trend.querySelector<HTMLElement>("[data-ua-read=lines]")!;
    expect(chart.getAttribute("aria-label")).toBe("每次請求用掉的上下文");
    expect(readingAt(chart, 1)!.rows.map((row) => [row.slot, row.name, row.value])).toEqual([
      ["1", "上下文", "41,000 · 29%"], ["3", "快取讀取", "19,000 · 46%"], ["limit", "上限", "143,856"],
    ]);
    expect(readingAt(chart, 3)).toBeNull();
  });

  test("the trend scales to its own data and draws the limit only once the data reaches half of it", () => {
    const points = (view: HTMLElement, key: string): string => view.querySelector(`[data-k=cx-trend] polyline[data-s="${key}"]`)!.getAttribute("points")!;
    const far = draw(REQUEST);
    expect(points(far, "limit")).toBe("");
    expect(points(far, "1").split(" ")[2]).toBe("600.0,47.5");
    expect([...far.querySelectorAll("[data-k=cx-trend] .cx-tick")].map((tick) => tick.textContent)).toEqual(["4萬", "8萬"]);
    expect(far.querySelectorAll("[data-k=cx-trend] line.ua-base")).toHaveLength(3);
    expect(far.querySelector("[data-k=cx-trend] polygon.cx-area")!.getAttribute("points")).toMatch(/^0\.0,156 .* 600\.0,156$/);
    document.body.replaceChildren();
    expect(points(draw({ ...REQUEST, limit: 100000 }), "limit").split(" ")).toHaveLength(3);
  });

  test("every brain reads the one limit rule, and the trend marks each summary between the requests around it", () => {
    const view = draw({ ...REQUEST, compactions: [AT - 90000, AT + 1] });
    const rule = "上限是視窗的 75%";
    expect(lines(view, "[data-k=cx-context] .cx-why > li")).toEqual([
      "模型視窗 20萬", rule,
      "到了上限，CLI 會在同一輪裡自己把較早的對話整理成摘要再繼續；下一輪開始時也會先檢查一次",
    ]);
    expect(lines(draw({ ...REQUEST, model: "cli:codex:gpt-6-sol" }), "[data-k=cx-context] .cx-why > li")[2])
      .toBe("到了上限，CLI 會在同一輪裡自己把較早的對話整理成摘要再繼續；下一輪開始時也會先檢查一次");
    expect(lines(draw({ ...REQUEST, model: "cli:gemini:gemini-3-pro" }), "[data-k=cx-context] .cx-why > li")[2])
      .toBe("到了上限，下一輪開始時會先把較早的對話整理成摘要：能自己整理的 CLI 保留 session，其他的換新的 CLI session；同一輪裡不檢查，可能超過");
    expect(lines(draw({ ...REQUEST, model: "vendor/model" }), "[data-k=cx-context] .cx-why > li").slice(1)).toEqual([
      rule, "到了上限，這一輪會把較早的步驟整理成摘要，並縮短舊的工具結果",
    ]);
    const trend = view.querySelector("[data-k=cx-trend]")!;
    expect([...trend.querySelectorAll("line.cx-compacted")].map((line) => line.getAttribute("x1"))).toEqual(["150.0"]);
    expect(trend.querySelector("[data-cx-compacted]")!.textContent).toBe("整理成摘要 1 次");
    expect(cells(trend, ".ua-legend > li")).toHaveLength(3);
    expect(draw(REQUEST).querySelector("[data-cx-compacted], line.cx-compacted")).toBeNull();
  });

  test("after /compact the context shows no size until the next request reports one, and 這次請求 still reads the last request", () => {
    const view = draw({ ...REQUEST, compactions: [AT + 5000], after: { at_ms: AT + 5000 } });
    const context = view.querySelector("[data-k=cx-context]")!;
    expect(context.querySelector(".cx-meta")!.textContent).toMatch(/^Claude Opus 5\.5 · 整理後 · /);
    expect(context.querySelector("[data-cx-after]")!.textContent).toBe("已整理成摘要，下一次請求送出後才有實際大小");
    expect(context.querySelector(".cx-sum, .cx-bar, .cx-rows")).toBeNull();
    expect([context.querySelector(".num"), context.textContent!.includes("已用")]).toEqual([null, false]);
    expect(context.querySelectorAll(".cx-why > li").length).toBeGreaterThan(0);
    expect(view.querySelector("[data-k=cx-request] .cx-sum")!.textContent).toBe("90%快取命中");
    expect(draw({ ...REQUEST, after: null }).querySelector("[data-cx-after]")).toBeNull();
  });

  test("the request's cache hit with a bar of the prompt by cache, and its tokens with each prompt part's share", () => {
    const view = draw(REQUEST);
    const request = view.querySelector("[data-k=cx-request]")!;
    expect(request.querySelector(".mb-dh")!.textContent).toBe("這次請求");
    expect(request.querySelector(".cx-sum > strong")!.textContent).toBe("90%");
    expect(request.querySelector(".cx-sum > span")!.textContent).toBe("快取命中");
    expect([...request.querySelectorAll<HTMLElement>(".cx-bar > i")].map((part) => [part.dataset.c, part.style.width])).toEqual([
      ["read", "90.00%"], ["write", "1.67%"], ["input", "8.33%"],
    ]);
    expect(cells(request, ".cx-rows > li")).toEqual([
      ["快取讀取", "54,000", "90%"], ["快取寫入", "1,000", "1.7%"], ["未快取輸入", "5,000", "8.3%"], ["輸出", "2,000", ""], ["推理", "300", ""],
    ]);
  });

  test("the cache hit reads to a tenth like its row, so a prompt not wholly read from the cache does not read 100%", () => {
    const request = draw({ ...REQUEST, prompt: 328419, used: 329545, input: 2, cache_read: 328056, cache_write: 0, cache_write_long: 361,
      output: 1126, reasoning: 0 }).querySelector("[data-k=cx-request]")!;
    expect(request.querySelector(".cx-sum")!.textContent).toBe("99.9%快取命中");
    expect(cells(request, ".cx-rows > li")).toEqual([
      ["快取讀取", "328,056", "99.9%"], ["快取寫入（1 小時）", "361", "0.1%"], ["未快取輸入", "2", "0%"], ["輸出", "1,126", ""],
    ]);
  });

  test("a reading under way waits quietly, a conversation with no request says so in one line, and another language reads the same", () => {
    const host = document.createElement("div");
    host.innerHTML = contextWaitHTML(undefined);
    expect(host.querySelector(".spin[role=status]")).not.toBeNull();
    host.innerHTML = contextWaitHTML(null);
    expect(host.querySelector(".mp-empty")!.textContent).toBe("這段對話還沒有請求紀錄");
    setLocale("en");
    host.innerHTML = contextAnalysisHTML(REQUEST, { model: () => "Claude Opus 5.5" });
    expect(host.querySelector(".cx-sum")!.textContent).toBe("43%62K used of the 143.9K-token limit");
  });
});
