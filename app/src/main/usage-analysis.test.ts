// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { closeMenu, openPopover } from "./ui";
import { setLocale } from "./i18n";
import { bindUsageReadings, createUsageAnalysis, dayAt, readingAt, scaleTop, seriesLabel, sliceAt, usageAnalysisHTML, type UsageAnalysisView } from "./usage-analysis";
import type { SpendByPart, UsageAnalytics, UsageBreakdown } from "./usage-analytics-types";

afterEach(() => { document.body.replaceChildren(); setLocale("zh-TW"); });

const DAYS = ["2026-11-15", "2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-21"];
const line = (key: string, values: number[], share: number, label = key) => ({ key, label, values, total: values.reduce((a, b) => a + b, 0), share });
const breakdown = (...series: ReturnType<typeof line>[]): UsageBreakdown => ({ total: series.reduce((sum, s) => sum + s.total, 0), series });
const none: UsageBreakdown = { total: 0, series: [] };
const person = (id: number, name: string, turns: number, cost: number, model = "openai/gpt-6-sol", plan = 0) => ({ id, name, role: "", turns, cost_usd: cost, plan_usd: plan, share: 0, models: [{ model, turns, cost_usd: cost }] });

const WEEK: UsageAnalytics = {
  range: "7d", days: DAYS,
  cost_by: {
    purpose: breakdown(
      line("agent", [1, 0.5, 0, 1, 0.5, 0, 1], 0.5), line("cleanup", [0.2, 0.2, 0, 0.2, 0.2, 0, 0.2], 0.1),
      line("stt", [0.2, 0, 0, 0.2, 0, 0, 0.2], 0.06), line("memory", [0.1, 0, 0, 0, 0, 0, 0], 0.01),
      line("image", [0, 0, 0, 0, 0, 0, 1], 0.1), line("__other__", [0.5, 0.5, 0, 0.5, 0.5, 0, 0.5], 0.23),
    ),
    model: breakdown(line("openai/gpt-6-sol", [2, 1, 0, 2, 1, 0, 3], 0.9), line("cli:codex:gpt-6.1", [0, 0, 0, 0, 0, 0, 1], 0.1)),
    provider: breakdown(line("openrouter", [2, 1, 0, 2, 1, 0, 4], 1, "OpenRouter")),
    billing: breakdown(line("api", [2, 1, 0, 2, 1, 0, 2.2], 0.89), line("subscription", [0, 0, 0, 0, 0, 0, 1], 0.11)),
  },
  spend: { api_usd: 8.2, plan_usd: 1, unpriced: 2 },
  members: [person(0, "Raphael", 20, 1.2), person(1, "小晴", 9, 2.4, "anthropic/claude-sonnet-5.5"), person(2, "小森", 7, 0.8, undefined, 1), person(3, "小葵", 5, 0.4),
    person(4, "阿哲", 3, 0.3), person(5, "小安", 2, 0.2), person(6, "小樂", 1, 0.1, "unknown")],
  tools: breakdown(line("web_search", [3, 1, 0, 2, 0, 0, 4], 0.6), line("connection:Gmail", [1, 0, 0, 1, 0, 0, 2], 0.27, "Gmail"), line("__other__", [1, 0, 0, 0, 0, 0, 1], 0.13)),
  messages_by: {
    model: breakdown(line("openai/gpt-6-sol", [4, 2, 0, 4, 2, 0, 6], 0.9), line("unknown", [1, 0, 0, 0, 0, 0, 1], 0.1)),
    source: breakdown(line("app", [3, 1, 0, 3, 1, 0, 4], 0.7), line("telegram", [1, 1, 0, 1, 1, 0, 2], 0.3), line("future-source", [1, 0, 0, 0, 0, 0, 0], 0.05)),
  },
};
const EMPTY: UsageAnalytics = { range: "7d", days: DAYS, cost_by: { purpose: none, model: none, provider: none, billing: none }, spend: { api_usd: 0, plan_usd: 0, unpriced: 0 }, members: [], tools: none, messages_by: { model: none, source: none } };
const names = { model: (id: string) => ({ "openai/gpt-6-sol": "GPT-6 Sol", "anthropic/claude-sonnet-5.5": "Claude Sonnet 5.5" } as Record<string, string>)[id] ?? `name of ${id}` };
const view = (over: Partial<UsageAnalysisView> = {}): UsageAnalysisView => ({ range: "7d", group: "purpose", messages: "model", allPeople: false, data: WEEK, people: new Map(), ...over });
const draw = (over: Partial<UsageAnalysisView> = {}): HTMLElement => {
  const host = document.createElement("div");
  host.innerHTML = usageAnalysisHTML(view(over), names);
  document.body.append(host);
  return host;
};
const texts = (root: ParentNode, selector: string): string[] => [...root.querySelectorAll(selector)].map((node) => node.textContent ?? "");

describe("花費紀錄", () => {
  test("the period's total, a stacked bar a day on a scale with two lines, the dates under a few days, and each line's share", () => {
    const host = draw();
    const card = host.querySelector('[data-ua-card="cost"]')!;
    expect(texts(card, ".ua-sum > *")).toEqual(["11/15 – 11/21 花費", "US$9.20"]);
    expect(card.querySelector(".ua-plot")!.getAttribute("role")).toBe("img");
    expect(card.querySelector(".ua-plot")!.getAttribute("aria-label")).toBe("每天的花費");
    expect(texts(card, ".ua-y > span")).toEqual(["US$3.00", "US$1.50", "US$0.00"]);
    const days = card.querySelectorAll(".ua-bars > .ua-day");
    expect(days).toHaveLength(7);
    expect((days[6] as HTMLElement).style.height).toBe("96.67%");
    expect(days[6].querySelectorAll("i")).toHaveLength(5);
    expect(days[2].querySelectorAll("i")).toHaveLength(0);
    expect(days[6].getAttribute("title")).toBeNull();
    expect([(days[6] as HTMLElement).dataset.day, (days[6] as HTMLElement).dataset.total]).toEqual(["11/21", "US$2.90"]);
    expect(texts(card, ".ua-x > span")).toEqual(["11/15", "", "", "11/18", "", "", "11/21"]);
    expect(texts(card, ".ua-lname")).toEqual(["對話", "聽寫整理", "語音轉文字", "記憶", "畫圖", "其他"]);
    expect(texts(card, ".ua-legend strong")).toEqual(["50%", "10%", "6%", "1%", "10%", "23%"]);
    expect([...card.querySelectorAll<HTMLElement>(".ua-legend > li")].map((li) => li.dataset.s)).toEqual(["1", "2", "3", "4", "5", "other"]);
    expect(host.innerHTML).not.toContain("__other__");
  });

  test("a section with nothing says so on one quiet card", () => {
    const host = draw({ data: EMPTY });
    expect([...host.querySelectorAll(".ua-line")].every((line) => line.classList.contains("empty-card"))).toBe(true);
    expect(host.querySelectorAll(".ua-line").length).toBeGreaterThan(0);
  });

  test("the parts of a bar share its height with the gaps already taken out, and a bar too short for gaps has none", () => {
    const host = draw({ data: { ...WEEK, cost_by: { ...WEEK.cost_by, purpose: breakdown(line("agent", [1, 0.001, 0, 0, 0, 0, 1], 0.5), line("cleanup", [1, 0.001, 0, 0, 0, 0, 0.001], 0.5)) } } });
    const days = [...host.querySelectorAll<HTMLElement>(".ua-day")];
    const parts = [...days[6].querySelectorAll<HTMLElement>("i")];
    expect(parts.map((part) => [part.style.height, Number(part.style.flexGrow)])).toEqual([["", 99.9], ["", 0.1]]);
    expect([days[6].classList.contains("is-tight"), days[1].classList.contains("is-tight")]).toEqual([false, true]);
    const sheet = readFileSync(join(__dirname, "usage-analysis.css"), "utf8").replace(/\r\n/g, "\n");
    expect(sheet).toMatch(/^\.ua-day > i \{[^}]*flex: 1 1 0; min-height: 1px;/m);
    expect(sheet).toMatch(/^\.ua-day\.is-tight \{ gap: 0; \}$/m);
    expect(sheet).toMatch(new RegExp(`^\\.ua-bars \\{[^}]*height: 160px;`, "m"));
  });

  test("the period, a choice of 7 or 30 days, and the grouping, a dropdown by purpose, model or provider: there is no 依成員", () => {
    const host = draw({ range: "30d" });
    const period = host.querySelector('[data-ua-section="cost"] .tabs.seg')!;
    expect(period.getAttribute("aria-label")).toBe("期間");
    expect(texts(period, ".tab .tab-label > span")).toEqual(["7 天", "30 天"]);
    expect(period.querySelector('[data-ua-range="30d"]')!.getAttribute("aria-pressed")).toBe("true");
    const group = host.querySelector<HTMLButtonElement>('.sel[data-k="ua-group"]')!;
    expect(group.getAttribute("aria-label")).toBe("分類方式");
    expect(group.textContent).toBe("依用途");
    const controller = createUsageAnalysis({ api: { usageAnalytics: vi.fn() }, redraw: vi.fn() });
    expect(controller.menuFor("ua-group")!.choices.map((c) => c.label)).toEqual(["依用途", "依模型", "依供應商"]);
    expect(host.innerHTML).not.toContain("依成員");
  });

  test("API paid and the subscription equivalent are told apart, and requests with no price are counted, never shown as free", () => {
    const card = draw().querySelector('[data-ua-card="cost"]')!;
    expect(card.querySelector("[data-ua-split]")!.textContent).toBe("API 實付 US$8.20，訂閱等值 US$1.00：訂閱的部分是用量乘上目前的 API 價格，不會另外收費");
    expect(card.querySelector("[data-ua-unpriced]")!.textContent).toBe("2 次請求的模型查不到價格，沒有算進去");
    const paid = draw({ data: { ...WEEK, spend: { api_usd: 9.2, plan_usd: 0, unpriced: 0 } } });
    expect(paid.querySelector("[data-ua-split], [data-ua-unpriced]")).toBeNull();
  });

  test("by model a model reads as the app names models, and by provider the core's name of it", () => {
    expect(texts(draw({ group: "model" }), '[data-ua-card="cost"] .ua-lname')).toEqual(["GPT-6 Sol", "name of cli:codex:gpt-6.1"]);
    expect(texts(draw({ group: "provider" }), '[data-ua-card="cost"] .ua-lname')).toEqual(["OpenRouter"]);
  });

  test("a month of days labels every seventh and the last", () => {
    const days = Array.from({ length: 30 }, (_, i) => `2026-10-${String(i + 1).padStart(2, "0")}`);
    const month: UsageAnalytics = { ...WEEK, days, cost_by: { ...WEEK.cost_by, purpose: breakdown(line("agent", days.map((_, i) => (i % 3 ? 0.1 : 0)), 1)) } };
    const labels = texts(draw({ range: "30d", data: month }), ".ua-x > span");
    expect(labels.filter(Boolean)).toEqual(["10/1", "10/8", "10/15", "10/22", "10/30"]);
    expect(draw({ data: month }).querySelector(".ua-bars")!.getAttribute("data-n")).toBe("30");
  });
});

describe("誰花最多", () => {
  test("five rows, the one who cost most first, each with a face, API and subscription cost and most used model, then 顯示更多, which folds back with 顯示較少", () => {
    const people = new Map([[0, { id: 0, name: "拉斐爾", avatar: "" }], [2, { id: 2, name: "小森", avatar: "slime:green-plain" }]]);
    const host = draw({ people });
    expect(texts(host, ".ua-table thead th")).toEqual(["名字", "API", "訂閱", "最常用的模型"]);
    const rows = [...host.querySelectorAll(".ua-table tbody tr")];
    expect(rows.map((row) => texts(row, "th, td"))).toEqual([
      ["小晴", "US$2.40", "US$0.00", "Claude Sonnet 5.5"],
      ["小森", "US$0.80", "US$1.00", "GPT-6 Sol"],
      ["拉斐爾", "US$1.20", "US$0.00", "GPT-6 Sol"],
      ["小葵", "US$0.40", "US$0.00", "GPT-6 Sol"],
      ["阿哲", "US$0.30", "US$0.00", "GPT-6 Sol"],
    ]);
    expect(rows.every((row) => row.querySelector(".ua-who .av"))).toBe(true);
    expect(host.querySelector('[data-ua-person="0"] .av')!.getAttribute("data-presence-member")).toBe("0");
    expect(host.querySelector<HTMLButtonElement>("[data-ua-more]")!.className).toBe("btn sm ua-more");
    expect(host.querySelector("[data-ua-more]")!.textContent).toBe("顯示更多");
    expect(host.querySelector("[data-ua-more]")!.getAttribute("aria-expanded")).toBe("false");
    const all = draw({ allPeople: true });
    expect(all.querySelectorAll(".ua-table tbody tr")).toHaveLength(7);
    expect(all.querySelector('[data-ua-person="6"] .ua-model')!.textContent).toBe("未記錄");
    const less = all.querySelector<HTMLButtonElement>("[data-ua-more]")!;
    expect([less.textContent, less.getAttribute("aria-expanded"), less.getAttribute("aria-controls"), less.dataset.k]).toEqual(["顯示較少", "true", "ua-people", "ua-more"]);
    expect(all.querySelector("#ua-people")).not.toBeNull();
    expect(draw({ data: { ...WEEK, members: WEEK.members.slice(0, 5) } }).querySelector("[data-ua-more]")).toBeNull();
  });

  test("Raphael without the list is named in the window's language, not by the core's English name", () => {
    expect(draw().querySelector('[data-ua-person="0"] th')!.textContent).toBe("拉斐爾");
  });
});

describe("工具使用 and 訊息", () => {
  test("the period's count, a line a day per tool on one scale, the first and last day, and each tool's count", () => {
    const card = draw().querySelector('[data-ua-card="tools"]')!;
    expect(texts(card, ".ua-sum > *")).toEqual(["工具呼叫", "16"]);
    const svg = card.querySelector("svg.ua-lines")!;
    const box = card.querySelector<HTMLElement>(".ua-linebox")!;
    expect([box.getAttribute("role"), box.getAttribute("aria-label"), box.getAttribute("tabindex"), svg.getAttribute("aria-hidden")]).toEqual(["img", "每天的工具呼叫次數", "0", "true"]);
    expect(svg.querySelectorAll("polyline")).toHaveLength(3);
    expect(svg.querySelectorAll("line.ua-grid")).toHaveLength(2);
    expect(svg.querySelector("polyline")!.getAttribute("points")!.split(" ")[6]).toBe("600.0,8.0");
    expect(texts(card, ".ua-ends > span")).toEqual(["11/15", "11/21"]);
    expect(texts(card, ".ua-lname")).toEqual(["搜尋網路", "Gmail", "其他"]);
    expect(texts(card, ".ua-legend strong")).toEqual(["10 次", "4 次", "2 次"]);
  });

  test("a period of one day draws one point a line and one date, in the middle", () => {
    const one = { ...WEEK, days: ["2026-11-15"], tools: breakdown(line("web_search", [3], 0.75), line("__other__", [1], 0.25)) };
    const card = draw({ data: one }).querySelector('[data-ua-card="tools"]')!;
    expect(texts(card, ".ua-ends > span")).toEqual(["11/15"]);
    expect(card.querySelector(".ua-ends")!.classList.contains("is-lone")).toBe(true);
    expect([...card.querySelectorAll<HTMLElement>(".ua-point")].map((dot) => [dot.dataset.s, dot.style.left, parseFloat(dot.style.top)])).toEqual([["1", "50%", 5], ["other", "50%", 66.69]]);
  });

  test("messages by model or by source, chosen with a segmented choice, a source read as words and an unknown one as 其他", () => {
    const byModel = draw();
    const choice = byModel.querySelector('[data-ua-section="messages"] .tabs.seg')!;
    expect(choice.getAttribute("aria-label")).toBe("訊息分類");
    expect(choice.querySelector('[data-ua-messages="model"]')!.getAttribute("aria-pressed")).toBe("true");
    expect(texts(byModel, '[data-ua-card="messages"] .ua-lname')).toEqual(["GPT-6 Sol", "未記錄"]);
    expect(texts(byModel, '[data-ua-card="messages"] .ua-sum > *')).toEqual(["訊息", "20"]);
    const bySource = draw({ messages: "source" });
    expect(texts(bySource, '[data-ua-card="messages"] .ua-lname')).toEqual(["打字", "Telegram", "其他"]);
    expect(texts(bySource, '[data-ua-card="messages"] .ua-legend strong')).toEqual(["12 則", "6 則", "1 則"]);
  });
});

describe("every chart answers the pointer", () => {
  const laidOut = (node: Element, top = 300): void => {
    node.getBoundingClientRect = () => ({ left: 100, width: 700, right: 800, top, bottom: top + 160, height: 160, x: 100, y: top, toJSON: () => ({}) }) as DOMRect;
  };
  const point = (node: Element, x: number): void => { node.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: x, clientY: 380 })); };
  const rows = (tip: Element): string[][] => [...tip.querySelectorAll("li")].map((row) => [(row as HTMLElement).dataset.s ?? "", ...texts(row, "span, strong")]);

  test("a popover clears the reading and its guide and keeps the chart quiet", () => {
    const host = draw();
    bindUsageReadings(host);
    const plot = host.querySelector<HTMLElement>('[data-ua-card="tools"] .ua-linebox')!;
    laidOut(plot);
    point(plot, 330);
    expect(plot.querySelector(".ua-guide")).not.toBeNull();
    try {
      openPopover(plot, "", { role: "dialog", className: "menu" });
      point(plot, 400);
      expect(plot.querySelector(".ua-guide")).toBeNull();
      expect(plot.hasAttribute("aria-describedby")).toBe(false);
      expect(host.querySelector<HTMLElement>(".ua-tip")!.hidden).toBe(true);
    } finally { closeMenu(); }
  });

  test("a bar of 花費紀錄 says its day, its total and what each colour cost that day, and lights while the others step back", () => {
    const host = draw();
    bindUsageReadings(host);
    const plot = host.querySelector<HTMLElement>('[data-ua-card="cost"] .ua-plot')!;
    expect([plot.getAttribute("tabindex"), plot.dataset.uaRead]).toEqual(["0", "cost"]);
    laidOut(plot.querySelector(".ua-bars")!);
    point(plot.querySelector(".ua-day:nth-child(7)")!, 760);
    const tip = host.querySelector<HTMLElement>(".ua-tip")!;
    expect(tip.hidden).toBe(false);
    expect(tip.matches(".message-tooltip")).toBe(true);
    expect(texts(tip, ".ua-tip-day > *")).toEqual(["11/21", "US$2.90"]);
    expect(rows(tip)).toEqual([["1", "對話", "US$1.00"], ["2", "聽寫整理", "US$0.20"], ["3", "語音轉文字", "US$0.20"], ["4", "記憶", "US$0.00"], ["5", "畫圖", "US$1.00"], ["other", "其他", "US$0.50"]]);
    expect(plot.classList.contains("is-reading")).toBe(true);
    expect([...plot.querySelectorAll(".ua-day")].map((bar) => bar.classList.contains("is-on"))).toEqual([false, false, false, false, false, false, true]);
    expect(plot.getAttribute("aria-describedby")).toBe(tip.id);
    point(plot, 150);
    expect(texts(tip, ".ua-tip-day > *")).toEqual(["11/15", "US$2.00"]);
    plot.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: host }));
    expect(tip.hidden).toBe(true);
    expect(plot.querySelector(".is-on")).toBeNull();
    expect(plot.classList.contains("is-reading")).toBe(false);
  });

  test("a line chart shows the day under the pointer with a guide, a dot on each line and each line's value there", () => {
    const host = draw();
    bindUsageReadings(host);
    const box = host.querySelector<HTMLElement>('[data-ua-card="tools"] .ua-linebox')!;
    laidOut(box);
    point(box, 330);
    const tip = host.querySelector<HTMLElement>(".ua-tip")!;
    expect(texts(tip, ".ua-tip-day > *")).toEqual(["11/17"]);
    expect(rows(tip)).toEqual([["1", "搜尋網路", "0 次"], ["2", "Gmail", "0 次"], ["other", "其他", "0 次"]]);
    point(box, 800);
    expect(texts(tip, ".ua-tip-day > *")).toEqual(["11/21"]);
    expect(rows(tip)).toEqual([["1", "搜尋網路", "4 次"], ["2", "Gmail", "2 次"], ["other", "其他", "1 次"]]);
    expect(box.querySelector<HTMLElement>(".ua-guide")!.style.left).toBe("100%");
    const dots = [...box.querySelectorAll<HTMLElement>(".ua-dot")];
    expect(dots.map((dot) => [dot.dataset.s, parseFloat(dot.style.left), parseFloat(dot.style.top)])).toEqual([["1", 100, 5], ["2", 100, 51.25], ["other", 100, 74.38]]);
    const messages = host.querySelector<HTMLElement>('[data-ua-card="messages"] .ua-linebox')!;
    laidOut(messages);
    point(messages, 100);
    expect(rows(tip)).toEqual([["1", "GPT-6 Sol", "4 則"], ["2", "未記錄", "1 則"]]);
    expect(box.querySelector(".ua-guide, .ua-dot")).toBeNull();
  });

  test("the keys read a chart too: the last day on focus, then the arrows, Home and End", () => {
    const host = draw();
    bindUsageReadings(host);
    const plot = host.querySelector<HTMLElement>('[data-ua-card="cost"] .ua-plot')!;
    laidOut(plot.querySelector(".ua-bars")!);
    const matches = plot.matches.bind(plot);
    plot.matches = ((selector: string) => selector === ":focus-visible" || matches(selector)) as typeof plot.matches;
    plot.focus();
    const tip = host.querySelector<HTMLElement>(".ua-tip")!;
    expect(texts(tip, ".ua-tip-day > *")).toEqual(["11/21", "US$2.90"]);
    expect(tip.getAttribute("aria-live")).toBe("polite");
    const key = (name: string): void => { plot.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true })); };
    key("ArrowLeft");
    expect(texts(tip, ".ua-tip-day > *")[0]).toBe("11/20");
    key("Home");
    expect(texts(tip, ".ua-tip-day > *")[0]).toBe("11/15");
    key("ArrowLeft");
    expect(texts(tip, ".ua-tip-day > *")[0]).toBe("11/15");
    key("End");
    expect(texts(tip, ".ua-tip-day > *")[0]).toBe("11/21");
    plot.blur();
    expect(tip.hidden).toBe(true);
  });

  test("a chart scrolled under the title bar is read below the bar, not over it", () => {
    const host = draw();
    host.classList.add("modal");
    const bar = document.createElement("div");
    bar.className = "modal-bar";
    bar.getBoundingClientRect = () => ({ top: 34, left: 0, right: 900, bottom: 86, width: 900, height: 52 }) as DOMRect;
    host.prepend(bar);
    bindUsageReadings(host);
    const plot = host.querySelector<HTMLElement>('[data-ua-card="cost"] .ua-plot')!;
    laidOut(plot.querySelector(".ua-bars")!);
    point(plot, 760);
    const tip = host.querySelector<HTMLElement>(".ua-tip")!;
    expect(parseFloat(tip.style.top)).toBeGreaterThanOrEqual(94);
  });

  test("a long name wraps in the reading, on two lines at most, with its value on the first line's right", () => {
    const sheet = readFileSync(join(__dirname, "usage-analysis.css"), "utf8").replace(/\r\n/g, "\n");
    expect(sheet).toMatch(/^\.ua-tip li > span \{[^}]*-webkit-line-clamp: 2;[^}]*overflow-wrap: anywhere;/m);
    expect(sheet).not.toMatch(/^\.ua-tip li > span \{[^}]*nowrap/m);
    expect(sheet).toMatch(/^\.ua-tip li \{[^}]*align-items: start;/m);
    expect(sheet).toMatch(/^\.message-tooltip\.ua-tip \{[^}]*max-width: min\(var\(--layout-card-min\), calc\(100vw - var\(--sp-4\)\)\);/m);
  });

  test("the tab drawn again takes the tip of the chart that was read with it", async () => {
    const host = draw();
    bindUsageReadings(host);
    const plot = host.querySelector<HTMLElement>('[data-ua-card="cost"] .ua-plot')!;
    laidOut(plot.querySelector(".ua-bars")!);
    point(plot, 760);
    const tip = host.querySelector<HTMLElement>(".ua-tip")!;
    expect(tip.hidden).toBe(false);
    host.querySelector('[data-ua-section="cost"]')!.remove();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(tip.hidden).toBe(true);
  });

  test("what a day says comes from what the chart drew, and the day under the pointer is its column or the nearest point", () => {
    const host = draw();
    expect(readingAt(host.querySelector<HTMLElement>(".ua-plot")!, 7)).toBeNull();
    expect(readingAt(host.querySelector<HTMLElement>('[data-ua-card="messages"] .ua-linebox')!, 0)!.rows.map((row) => row.value)).toEqual(["4 則", "1 則"]);
    expect([dayAt("cost", 100, 100, 700, 7), dayAt("cost", 199, 100, 700, 7), dayAt("cost", 200, 100, 700, 7), dayAt("cost", 900, 100, 700, 7)]).toEqual([0, 0, 1, 6]);
    expect([dayAt("lines", 100, 100, 700, 7), dayAt("lines", 160, 100, 700, 7), dayAt("lines", 0, 100, 700, 7), dayAt("lines", 800, 100, 700, 7)]).toEqual([0, 1, 0, 6]);
  });
});

describe("a period with nothing in it", () => {
  test("each section says so in one quiet line: no chart frame, no dropdown with nothing to group, no raw key", () => {
    const host = draw({ data: EMPTY });
    expect(texts(host, ".ua-line")).toEqual(["這段時間沒有花費。", "這段時間沒有人回覆。", "這段時間沒有用到工具。", "這段時間沒有訊息。"]);
    expect(host.querySelector(".ua-card, .ua-plot, svg, table, [data-ua-more], [data-ua-messages]")).toBeNull();
    expect(host.querySelector('[data-k="ua-group"]')).toBeNull();
    expect(host.querySelectorAll("[data-ua-range]")).toHaveLength(2);
  });

  test("while the first reading is out its place moves, and one that failed says so, with the period still there", () => {
    const loading = draw({ data: null });
    expect(loading.querySelector('.page-loading[role="status"]')?.getAttribute("aria-label")).toBe("正在載入用量…");
    expect(loading.querySelectorAll("[data-ua-section]")).toHaveLength(1);
    const failed = draw({ data: "failed" });
    expect(texts(failed, ".ua-line")).toEqual(["讀不到這段時間的紀錄，等一下再打開看看。"]);
    expect(failed.querySelectorAll("[data-ua-range]")).toHaveLength(2);
  });
});

describe("花費去向", () => {
  const part = (p: SpendByPart["parts"][number]["part"], name: string | null, tokens: number, cost: number) => ({ part: p, name, tokens, cost_usd: cost, reported_cost_usd: 0 });
  const PARTS: SpendByPart = { range: "7d", parts: [
    part("messages", null, 120000, 0.6), part("tool_results", "web_search", 40000, 0.2), part("system", null, 30000, 0.15),
    part("tools", "builtin", 20000, 0.1), part("tools", "connected", 8000, 0.04), part("output", null, 2000, 0.03),
    part("skills", null, 1500, 0.02), part("memory", null, 1200, 0.012), part("harness", null, 900, 0.01),
    part("tool_results", "other", 800, 0.008), part("unknown", null, 700, 0.007), part("tool_results", "vm_exec", 600, 0.006),
    part("tool_results", "file_read", 0, 0),
  ] };

  const NAMES = ["對話內容", "工具結果：web_search", "系統提示", "內建工具定義", "連接的工具定義", "輸出", "技能", "其他"];

  test("a ring of where the tokens went, the largest part first, seven parts and then 其他, names alone beside it and the total in the middle", () => {
    const host = draw({ parts: { ...PARTS, parts: [...PARTS.parts].reverse() } });
    const section = host.querySelector("[data-ua-section=parts]")!;
    expect(section.querySelector("h2")!.textContent).toBe("花費去向");
    const box = section.querySelector<HTMLElement>(".ua-donut-box")!;
    expect([box.dataset.uaRead, box.getAttribute("role"), box.getAttribute("aria-label"), box.getAttribute("tabindex")]).toEqual(["parts", "img", "各部分的 tokens 比例", "0"]);
    const slices = [...section.querySelectorAll(".ua-slice")];
    expect(slices.map((slice) => slice.getAttribute("data-s"))).toEqual(["1", "2", "3", "4", "5", "6", "7", "other"]);
    expect(slices.map((slice) => slice.getAttribute("data-name"))).toEqual(NAMES);
    expect([slices[0].getAttribute("data-from"), slices[0].getAttribute("data-to"), slices[7].getAttribute("data-to")]).toEqual(["0.00000", "0.53168", "1.00000"]);
    expect(texts(section, ".ua-donut-legend .ua-lname")).toEqual(NAMES);
    expect(section.querySelector(".ua-donut-legend strong, table")).toBeNull();
    expect(texts(section, ".ua-donut-mid > *")).toEqual(["22.6萬", "Tokens"]);
    expect(section.querySelector(".ua-note")).toBeNull();
  });

  test("the pointer on a slice or its name lights it and says its share, tokens and cost, the hole says nothing, and the keys walk the slices", () => {
    const host = draw({ parts: PARTS });
    bindUsageReadings(host);
    const box = host.querySelector<HTMLElement>(".ua-donut-box")!;
    const ring = box.querySelector("svg")!;
    ring.getBoundingClientRect = () => ({ left: 100, top: 300, width: 168, height: 168, right: 268, bottom: 468, x: 100, y: 300, toJSON: () => ({}) }) as DOMRect;
    const at = (node: Element, x: number, y: number): void => { node.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: x, clientY: y })); };
    const tip = host.querySelector<HTMLElement>(".ua-tip")!;
    const said = (): string[][] => [[tip.querySelector(".ua-tip-day > i")?.getAttribute("data-s") ?? "", ...texts(tip, ".ua-tip-day > span, .ua-tip-day > strong")],
      ...[...tip.querySelectorAll("li")].map((row) => [row.querySelector("i") ? "dot" : "", ...texts(row, "span, strong")])];
    at(box.querySelector(".ua-slice")!, 246, 384);
    expect(tip.hidden).toBe(false);
    expect(said()).toEqual([["1", "對話內容", "53.2%"], ["", "Tokens", "120,000"], ["", "花費", "US$0.60"]]);
    expect([box.classList.contains("is-reading"), [...box.querySelectorAll(".is-on")].map((on) => on.getAttribute("data-s"))]).toEqual([true, ["1", "1"]]);
    at(box.querySelector(".ua-slice")!, 122, 384);
    expect(said()[0]).toEqual(["3", "系統提示", "13.3%"]);
    at(ring, 184, 384);
    expect([tip.hidden, box.querySelector(".is-on")]).toEqual([true, null]);
    at(box.querySelector('li[data-i="7"] .ua-lname')!, 400, 384);
    expect(said()).toEqual([["other", "其他", "1.9%"], ["", "Tokens", "4,200"], ["", "花費", "US$0.04"]]);
    const matches = box.matches.bind(box);
    box.matches = ((selector: string) => selector === ":focus-visible" || matches(selector)) as typeof box.matches;
    box.focus();
    expect(said()[0]).toEqual(["1", "對話內容", "53.2%"]);
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(said()[0]).toEqual(["2", "工具結果：web_search", "17.7%"]);
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    expect(said()[0][1]).toBe("其他");
    box.blur();
    expect(tip.hidden).toBe(true);
  });

  test("the slice under a point is found by its angle from the top, clockwise, only on the ring", () => {
    const ends = [0.5, 0.75, 1];
    expect([sliceAt(0, -52, 140, ends), sliceAt(52, 0, 140, ends), sliceAt(0, 52, 140, ends), sliceAt(-52, 0, 140, ends), sliceAt(-1, -52, 140, ends)]).toEqual([0, 0, 1, 2, 2]);
    expect([sliceAt(0, 0, 140, ends), sliceAt(0, -80, 140, ends), sliceAt(0, -104, 280, ends), sliceAt(0, -52, 0, ends)]).toEqual([-1, -1, 0, -1]);
  });

  test("a period that began before requests were recorded part by part says from when they were, over the same ring", () => {
    const since = new Date(2026, 11, 2, 20, 26).getTime();
    const host = draw({ parts: { ...PARTS, since_ms: since } });
    const when = new Intl.DateTimeFormat("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(since);
    expect(texts(host, "[data-ua-section=parts] .ua-note")).toEqual([`從 ${when} 起才逐項記錄，更早的請求不列入`]);
    expect(host.querySelectorAll(".ua-slice")).toHaveLength(8);
  });

  test("nothing spent and a reading that failed each say so in one quiet line, one still out moves in its place, and with no reader of parts there is no section", () => {
    expect(texts(draw({ parts: { range: "7d", parts: [] } }), "[data-ua-section=parts] .ua-line")).toEqual(["這段時間沒有花費。"]);
    expect(draw({ parts: null }).querySelector("[data-ua-section=parts] .page-loading")?.getAttribute("aria-label")).toBe("正在載入用量…");
    expect(texts(draw({ parts: "failed" }), "[data-ua-section=parts] .ua-line")).toEqual(["讀不到這段時間的紀錄，等一下再打開看看。"]);
    expect(draw().querySelector("[data-ua-section=parts]")).toBeNull();
  });

  test("the tab reads where the spend went with its period, and keeps the last reading when the next one fails", async () => {
    const usageByTool = vi.fn().mockResolvedValueOnce(PARTS).mockRejectedValueOnce(new Error("offline"));
    const tab = createUsageAnalysis({ api: { usageAnalytics: vi.fn().mockResolvedValue(WEEK), usageByTool }, redraw: vi.fn() });
    expect(tab.view().parts).toBeNull();
    await tab.load();
    expect(usageByTool).toHaveBeenLastCalledWith("7d");
    expect(tab.view().parts).toBe(PARTS);
    await tab.load();
    expect(tab.view().parts).toBe(PARTS);
    expect(createUsageAnalysis({ api: { usageAnalytics: vi.fn() }, redraw: vi.fn() }).view()).not.toHaveProperty("parts");
  });
});

describe("the words of a line", () => {
  test("never a raw key: purposes, tools and sources have words, connections their own names, the rest 其他", () => {
    const say = (kind: Parameters<typeof seriesLabel>[0], key: string, label = key) => seriesLabel(kind, { key, label }, names);
    expect([say("purpose", "agent"), say("purpose", "video"), say("purpose", "vision"), say("purpose", "future-service"), say("purpose", "__other__"), say("purpose", "unknown")])
      .toEqual(["對話", "做影片", "看圖片", "其他", "其他", "未記錄"]);
    expect([say("tool", "computer"), say("tool", "web_read"), say("tool", "routines"), say("tool", "ask_member"), say("tool", "files"), say("tool", "connection:Notion", "Notion")])
      .toEqual(["操作電腦", "讀網頁", "例行工作", "請同事幫忙", "檔案", "Notion"]);
    expect([say("source", "voice"), say("source", "overlay"), say("source", "routine"), say("source", "worker"), say("source", "slack")])
      .toEqual(["語音", "快速提問", "例行工作", "背景工作", "Slack"]);
    setLocale("en");
    expect(say("purpose", "__other__")).toBe("Other");
    expect(say("source", "app")).toBe("Typed");
  });

  test("the scale's top is the next round step above the highest day", () => {
    expect([scaleTop(0), scaleTop(0.0042), scaleTop(1.23), scaleTop(3.2), scaleTop(7), scaleTop(12)]).toEqual([1, 0.005, 1.5, 4, 8, 15]);
  });
});

describe("the tab's state", () => {
  test("reads the chosen period with the members' faces, keeps what it knew when a reading fails, and draws again only on a change", async () => {
    const usageAnalytics = vi.fn().mockResolvedValueOnce(WEEK).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(EMPTY);
    const membersList = vi.fn().mockResolvedValue({ members: [{ id: 2, name: "小森", avatar: "slime:green-plain" }], groups: [] });
    const redraw = vi.fn();
    const tab = createUsageAnalysis({ api: { usageAnalytics, membersList }, redraw });
    expect(tab.view().data).toBeNull();
    await tab.load();
    expect(usageAnalytics).toHaveBeenLastCalledWith("7d");
    expect(tab.view().data).toBe(WEEK);
    expect(tab.view().people.get(2)!.name).toBe("小森");
    expect(redraw).toHaveBeenCalledTimes(1);
    await tab.load();
    expect(tab.view().data).toBe(WEEK);
    expect(redraw).toHaveBeenCalledTimes(1);
    const range = document.createElement("button"); range.dataset.uaRange = "30d";
    expect(tab.click(range)).toBe(true);
    expect(tab.view().range).toBe("30d");
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(usageAnalytics).toHaveBeenLastCalledWith("30d");
    const more = document.createElement("button"); more.dataset.uaMore = "";
    expect(tab.click(more)).toBe(true);
    expect(tab.view().allPeople).toBe(true);
    expect(tab.click(more)).toBe(true);
    expect(tab.view().allPeople).toBe(false);
    tab.click(more);
    const source = document.createElement("button"); source.dataset.uaMessages = "source";
    expect(tab.click(source)).toBe(true);
    expect(tab.view().messages).toBe("source");
    tab.menuFor("ua-group")!.pick("model");
    expect(tab.view().group).toBe("model");
    expect(tab.click(document.createElement("button"))).toBe(false);
  });

  test("a core that does not know the reading is a failed reading, said once", async () => {
    const tab = createUsageAnalysis({ api: { usageAnalytics: () => { throw new Error("unknown method"); } }, redraw: vi.fn() });
    await tab.load();
    expect(tab.view().data).toBe("failed");
  });
});
