// @vitest-environment happy-dom
import { afterEach, describe, expect, test } from "vitest";
import { contextAnalysisHTML, contextShares, contextWaitHTML } from "./context-analysis";
import { setLocale } from "./i18n";
import type { ContextRequest } from "./usage-analytics-types";

afterEach(() => { document.body.replaceChildren(); setLocale("zh-TW"); });

const REQUEST: ContextRequest = {
  at_ms: Date.UTC(2026, 11, 3, 4, 5), model: "cli:claude:claude-opus-5-5", turn_id: 4, prompt: 60000, used: 62000, window: 200000,
  input: 5000, cache_read: 54000, cache_write: 1000, cache_write_long: 0, output: 2000, reasoning: 300, summarize_at: 24000,
  makeup: { estimated: true, system: 9000, tools: { builtin: 12000, connected: 3000 }, skills: 0, memory: 800, messages: 30000,
    tool_results: { other: 1200, web_search: 4000, vm_exec: 0 }, harness: 0 },
};
const draw = (r: ContextRequest, toolsOpen = false): HTMLElement => {
  const host = document.createElement("div");
  host.innerHTML = contextAnalysisHTML(r, { model: (ref) => (ref === "cli:claude:claude-opus-5-5" ? "Claude Opus 5.5" : ref), toolsOpen });
  document.body.append(host);
  return host;
};
const cells = (root: ParentNode, selector: string): string[][] =>
  [...root.querySelectorAll(selector)].map((row) => [...row.children].filter((cell) => cell.tagName !== "I" && cell.tagName !== "UL").map((cell) => cell.textContent ?? ""));

describe("what a conversation's context holds", () => {
  test("each part of the last request with the reply in the conversation, tool results summed with each tool inside, what the parts leave out as 未細分, and nothing empty", () => {
    expect(contextShares(REQUEST).map((share) => [share.key, share.name, share.tokens, share.items.map((item) => [item.name, item.tokens])])).toEqual([
      ["messages", "對話內容", 32000, []], ["tool_results", "工具結果", 5200, [["web_search", 4000], ["其他", 1200]]],
      ["system", "系統提示", 9000, []], ["builtin", "內建工具定義", 12000, []], ["connected", "連接的工具定義", 3000, []],
      ["memory", "記憶", 800, []],
    ]);
    expect(contextShares({ ...REQUEST, makeup: { system: 1000, messages: 9000 } }).map((share) => [share.key, share.tokens]))
      .toEqual([["messages", 11000], ["system", 1000], ["unknown", 50000]]);
    expect(contextShares({ ...REQUEST, makeup: null }).map((share) => [share.key, share.tokens])).toEqual([["messages", 2000], ["unknown", 60000]]);
  });

  test("the share of the window and the tokens over it, the model and the time, a coloured bar with the summary mark, and a row per part with its tokens and share of the window, then the free space", () => {
    const view = draw(REQUEST);
    expect(view.querySelector(".cx-sum")!.textContent).toBe("31%已用 6.2萬 / 20萬 tokens");
    expect(view.querySelector(".cx-meta")!.textContent).toMatch(/^Claude Opus 5\.5 · /);
    expect([...view.querySelectorAll<HTMLElement>("[data-k=cx-context] .cx-bar > i")].map((part) => [part.dataset.c, part.style.width])).toEqual([
      ["messages", "16.00%"], ["tool_results", "2.60%"], ["system", "4.50%"], ["builtin", "6.00%"], ["connected", "1.50%"], ["memory", "0.40%"],
    ]);
    expect(view.querySelector<HTMLElement>(".cx-mark")!.style.left).toBe("12.00%");
    expect(view.querySelector(".cx-note")!.textContent).toBe("超過 2.4萬 tokens 時，較早的對話會整理成摘要");
    expect(cells(view, "[data-k=cx-context] .cx-rows > li")).toEqual([
      ["對話內容", "32,000", "16%"], ["工具結果", "5,200", "2.6%"], ["系統提示", "9,000", "4.5%"],
      ["內建工具定義", "12,000", "6%"], ["連接的工具定義", "3,000", "1.5%"], ["記憶", "800", "0.4%"], ["剩餘空間", "138,000", "69%"],
    ]);
    expect(view.querySelector("[data-k=cx-context] .cx-card > .cx-note:last-child")!.textContent).toBe("各部分是估計值，加起來等於這次請求的提示");
  });

  test("工具結果 opens the tokens of each tool and closes again, saying which with aria-expanded", () => {
    const closed = draw(REQUEST);
    const button = closed.querySelector<HTMLButtonElement>("[data-det=cx-tools]")!;
    expect([button.textContent, button.getAttribute("aria-expanded"), button.hasAttribute("aria-controls"), closed.querySelector(".cx-items")]).toEqual(["工具結果", "false", false, null]);
    const open = draw(REQUEST, true);
    expect(open.querySelector("[data-det=cx-tools]")!.getAttribute("aria-expanded")).toBe("true");
    expect(open.querySelector("[data-det=cx-tools]")!.getAttribute("aria-controls")).toBe("cx-tools");
    expect(cells(open, "#cx-tools > li")).toEqual([["web_search", "4,000", "2%"], ["其他", "1,200", "0.6%"]]);
  });

  test("the request's cache hit with a bar of the prompt by cache, and its tokens with each prompt part's share", () => {
    const view = draw(REQUEST);
    const request = view.querySelector("[data-k=cx-request]")!;
    expect(request.querySelector(".mb-dh")!.textContent).toBe("這次請求");
    expect(request.querySelector(".cx-sum")!.textContent).toBe("快取命中 90%");
    expect([...request.querySelectorAll<HTMLElement>(".cx-bar > i")].map((part) => [part.dataset.c, part.style.width])).toEqual([
      ["read", "90.00%"], ["write", "1.67%"], ["input", "8.33%"],
    ]);
    expect(cells(request, ".cx-rows > li")).toEqual([
      ["快取讀取", "54,000", "90%"], ["快取寫入", "1,000", "1.7%"], ["新輸入", "5,000", "8.3%"], ["輸出", "2,000", ""], ["推理", "300", ""],
    ]);
  });

  test("without a known window it says the tokens alone, with no free space and no summary mark", () => {
    const view = draw({ ...REQUEST, window: null, summarize_at: null, makeup: { messages: 60000 } });
    expect(view.querySelector(".cx-sum")!.textContent).toBe("6.2萬 tokens");
    expect(view.querySelector(".cx-mark")).toBeNull();
    expect(view.querySelector('[data-c="free"]')).toBeNull();
    expect(cells(view, "[data-k=cx-context] .cx-rows > li")).toEqual([["對話內容", "62,000", "100%"]]);
    expect(view.querySelector("[data-k=cx-context] .cx-card > .cx-note")).toBeNull();
  });

  test("a reading under way waits quietly and a conversation with no request says so in one line", () => {
    const host = document.createElement("div");
    host.innerHTML = contextWaitHTML(undefined);
    expect(host.querySelector(".spin[role=status]")).not.toBeNull();
    host.innerHTML = contextWaitHTML(null);
    expect(host.querySelector(".mp-empty")!.textContent).toBe("這段對話還沒有請求紀錄");
    setLocale("en");
    host.innerHTML = contextAnalysisHTML(REQUEST, { model: () => "Claude Opus 5.5", toolsOpen: false });
    expect(host.querySelector(".cx-sum")!.textContent).toBe("31%62K / 200K tokens used");
  });
});
