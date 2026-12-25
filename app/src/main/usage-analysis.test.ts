// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { closeMenu, openPopover } from "./ui";
import { setLocale } from "./i18n";
import { bindLegendRow, bindUsageReadings, createUsageAnalysis, dayAt, inCents, memberPaints, moneyScale, readingAt, scaleTop, seriesLabel, usageAnalysisHTML, type Person, type UsageAnalysisView } from "./usage-analysis";
import type { UsageAnalytics, UsageBreakdown } from "./usage-analytics-types";

afterEach(() => { document.body.replaceChildren(); setLocale("zh-TW"); });

const DAYS = ["2026-11-15", "2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-21"];
const line = (key: string, values: number[], label = key) => ({ key, label, values, total: values.reduce((a, b) => a + b, 0), share: 0 });
const breakdown = (...series: ReturnType<typeof line>[]): UsageBreakdown => ({ total: series.reduce((sum, s) => sum + s.total, 0), series });
const none: UsageBreakdown = { total: 0, series: [] };

const WEEK: UsageAnalytics = {
  range: "7d", days: DAYS,
  cost_by: {
    purpose: breakdown(line("agent", [1, 0.5, 0, 1, 0.5, 0, 1]), line("cleanup", [0.2, 0.2, 0, 0.2, 0.2, 0, 0.2]), line("image", [0, 0, 0, 0, 0, 0, 1]), line("__other__", [0.5, 0.5, 0, 0.5, 0.5, 0, 0.5])),
    model: breakdown(line("openai/gpt-6-sol", [1.7, 1.2, 0, 1.7, 1.2, 0, 2.7]), line("cli:codex:gpt-6.1", [0, 0, 0, 0, 0, 0, 0])),
    provider: none,
    billing: none,
    member: breakdown(line("0", [1, 0.5, 0, 1, 0.5, 0, 1], "Raphael"), line("2", [0.2, 0.2, 0, 0.2, 0.2, 0, 0.2], "小森"), line("__other__", [0.5, 0.5, 0, 0.5, 0.5, 0, 1.5])),
  },
  spend: { api_usd: 7.5, plan_usd: 1, unpriced: 2 },
};
const EMPTY: UsageAnalytics = { range: "7d", days: DAYS, cost_by: { purpose: none, model: none, provider: none, billing: none, member: none }, spend: { api_usd: 0, plan_usd: 0, unpriced: 0 } };
const MONTH_DAYS = Array.from({ length: 30 }, (_, i) => `2026-10-${String(i + 1).padStart(2, "0")}`);
const month: UsageAnalytics = { ...WEEK, range: "30d", days: MONTH_DAYS, cost_by: { ...WEEK.cost_by, purpose: breakdown(line("agent", MONTH_DAYS.map((_, i) => (i % 3 ? 0.1 : 0)))) } };
const names = { model: (id: string) => ({ "openai/gpt-6-sol": "GPT-6 Sol" } as Record<string, string>)[id] ?? `name of ${id}` };
const view = (over: Partial<UsageAnalysisView> = {}): UsageAnalysisView => ({ range: "7d", group: "purpose", data: WEEK, people: new Map(), ...over });
const draw = (over: Partial<UsageAnalysisView> = {}): HTMLElement => {
  const host = document.createElement("div");
  host.innerHTML = usageAnalysisHTML(view(over), names);
  document.body.append(host);
  return host;
};
const texts = (root: ParentNode, selector: string): string[] => [...root.querySelectorAll(selector)].map((node) => node.textContent ?? "");
const sheet = (): string => readFileSync(join(__dirname, "usage-analysis.css"), "utf8").replace(/\r\n/g, "\n");
const varOf = (node: Element, name: string): string => (node as HTMLElement).style.getPropertyValue(name);

describe("the one card of spend", () => {
  test("the period beside its heading, then the total over its dates and the three groupings", () => {
    const host = draw({ range: "30d" });
    expect(host.querySelectorAll("[data-ua-section]")).toHaveLength(1);
    expect(host.querySelectorAll(".ua-card")).toHaveLength(1);
    const range = host.querySelector(".ua-top .tabs")!;
    expect([range.getAttribute("aria-label"), ...texts(range, ".tab .tab-label > span")]).toEqual(["期間", "7 天", "30 天"]);
    expect(range.querySelector('[data-ua-range="30d"]')!.getAttribute("aria-pressed")).toBe("true");
    const card = host.querySelector('[data-ua-card="cost"]')!;
    expect(texts(card, ".ua-sum > *")).toEqual(["US$8.50", "11/15 – 11/21"]);
    const by = card.querySelector(".tabs.seg.ua-by")!;
    expect([by.getAttribute("aria-label"), ...texts(by, ".tab .tab-label > span")]).toEqual(["分類方式", "依用途", "依角色", "依模型"]);
    expect([...by.querySelectorAll(".tab")].map((tab) => tab.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);
    expect(host.querySelector("table, .sel, [data-ua-more], [data-ua-messages]")).toBeNull();
    expect(host.innerHTML).not.toContain("__other__");
  });

  test("the bar and the legend carry the same series in the same order, with amounts and not shares", () => {
    const card = draw().querySelector('[data-ua-card="cost"]')!;
    expect(texts(card, ".ua-keys .ua-lname")).toEqual(["對話", "聽寫整理", "畫圖", "其他"]);
    expect(texts(card, ".ua-keys strong")).toEqual(["US$4.00", "US$1.00", "US$1.00", "US$2.50"]);
    const pieces = [...card.querySelectorAll<HTMLElement>(".ua-share > i")];
    expect(pieces.map((piece) => Number(piece.style.flexGrow).toFixed(1))).toEqual(["4.0", "1.0", "1.0", "2.5"]);
    expect(pieces.map((piece) => varOf(piece, "--cd"))).toEqual(["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--text-3)"]);
    expect([...card.querySelectorAll(".ua-keys > li")].map((li) => varOf(li, "--cl"))).toEqual(pieces.map((piece) => varOf(piece, "--cl")));
    expect(sheet()).toMatch(/^\.ua-share \{[^}]*gap: 2px; height: 8px;/m);
    expect(sheet()).toMatch(/^\.ua-share > i \{[^}]*min-width: 4px;/m);
  });

  test("the bar is filled when the period cost less than a dollar", () => {
    for (const values of [[0.22, 0.06, 0.02], [0.0079, 0.0022, 0.001]]) {
      const data = { ...WEEK, cost_by: { ...WEEK.cost_by, purpose: breakdown(...values.map((value, i) => line(["agent", "cleanup", "image"][i]!, [value, 0, 0, 0, 0, 0, 0]))) } };
      const grows = [...draw({ data }).querySelectorAll<HTMLElement>(".ua-share > i")].map((piece) => Number(piece.style.flexGrow));
      expect(grows.reduce((sum, grow) => sum + grow, 0)).toBeCloseTo(1, 4);
      expect(grows[0]! / grows[1]!).toBeCloseTo(values[0]! / values[1]!, 4);
    }
  });

  test("every amount beside the lines has the places its step needs", () => {
    const axis = (value: number): string[] => {
      const data = { ...WEEK, cost_by: { ...WEEK.cost_by, purpose: breakdown(line("agent", [value, 0, 0, 0, 0, 0, 0])) } };
      return texts(draw({ data }), ".ua-y > span");
    };
    expect(axis(0.12)).toEqual(["US$0.125", "US$0.100", "US$0.075", "US$0.050", "US$0.025", "US$0.000"]);
    expect(axis(0.0022)).toEqual(["US$0.0025", "US$0.0020", "US$0.0015", "US$0.0010", "US$0.0005", "US$0.0000"]);
    expect(axis(0.62)).toEqual(["US$0.80", "US$0.60", "US$0.40", "US$0.20", "US$0.00"]);
    expect(axis(7)).toEqual(["US$8", "US$6", "US$4", "US$2", "US$0"]);
    expect(axis(11)).toEqual(["US$12.50", "US$10.00", "US$7.50", "US$5.00", "US$2.50", "US$0.00"]);
  });

  test("the legend's cents add up to the total, and less than a cent stays itself", () => {
    expect(inCents([1.005, 1.005, 0.99], 3)).toEqual([1.01, 1, 0.99]);
    expect(inCents([0.004, 0.996], 1)).toEqual([0.004, 1]);
  });

  test("the chart stacks the series as the bar orders them, on round steps with the base ruled stronger", () => {
    const card = draw().querySelector('[data-ua-card="cost"]')!;
    const plot = card.querySelector(".ua-plot")!;
    expect([plot.getAttribute("role"), plot.getAttribute("aria-label"), plot.getAttribute("tabindex")]).toEqual(["img", "每天的花費", "0"]);
    expect(texts(card, ".ua-y > span")).toEqual(["US$3", "US$2", "US$1", "US$0"]);
    expect([...card.querySelectorAll(".ua-rule")].map((rule) => rule.classList.contains("is-base")).filter(Boolean)).toHaveLength(1);
    expect(card.querySelector("svg")!.getAttribute("viewBox")).toBe("0 0 700 120");
    expect([...card.querySelectorAll("g[data-name]")].map((g) => g.getAttribute("data-name"))).toEqual(["對話", "聽寫整理", "畫圖", "其他"]);
    expect(texts(card, ".ua-x > span")).toEqual(DAYS.map((day) => `11/${day.slice(-2)}`));
  });

  test("between two days on which a series spent nothing, nothing of it is drawn", () => {
    const data = { ...WEEK, cost_by: { ...WEEK.cost_by, purpose: breakdown(line("agent", [1, 0, 0, 0, 0, 0, 1])) } };
    const card = draw({ data }).querySelector('[data-ua-card="cost"]')!;
    const edges = [...card.querySelectorAll(".ua-edge")].map((path) => path.getAttribute("d")!.match(/[\d.]+,/g)!.map((x) => parseFloat(x)));
    expect(edges).toEqual([[50, 150], [550, 650]]);
    expect(card.querySelectorAll(".ua-fill")).toHaveLength(2);
    expect(sheet()).toMatch(/^\.ua-fill \{[^}]*fill-opacity: 0\.35;/m);
    expect(sheet()).toMatch(/^\.ua-edge \{[^}]*stroke-width: 1\.5;[^}]*vector-effect: non-scaling-stroke;/m);
  });

  test("a single day is shown as points in the middle, with the day's amount", () => {
    const data = { ...WEEK, days: ["2026-11-15"], cost_by: { ...WEEK.cost_by, purpose: breakdown(line("agent", [3]), line("cleanup", [1])) } };
    const host = draw({ data });
    const points = [...host.querySelectorAll<HTMLElement>(".ua-point")];
    expect(points.map((point) => [parseFloat(point.style.left), parseFloat(point.style.top)])).toEqual([[50, 25], [50, 0]]);
    expect(texts(host, ".ua-lone")).toEqual(["US$4.00"]);
  });

  test("a range with money on one day only marks that day with a dot and its amount, kept inside the plot", () => {
    const only = (values: number[]) => draw({ data: { ...WEEK, cost_by: { ...WEEK.cost_by, purpose: breakdown(line("agent", values)) } } });
    const middle = only([0, 0, 0, 2, 0, 0, 0]);
    expect([...middle.querySelectorAll<HTMLElement>(".ua-point")].map((point) => parseFloat(point.style.left))).toEqual([50]);
    expect(texts(middle, ".ua-lone")).toEqual(["US$2.00"]);
    document.body.replaceChildren();
    expect(only([0, 0, 0, 0, 0, 0, 2]).querySelector(".ua-lone")!.classList.contains("is-end")).toBe(true);
    document.body.replaceChildren();
    expect(only([2, 0, 0, 0, 0, 0, 0]).querySelector(".ua-lone")!.classList.contains("is-start")).toBe(true);
    document.body.replaceChildren();
    expect(only([1, 0, 0, 0, 0, 0, 2]).querySelector(".ua-point, .ua-lone")).toBeNull();
  });

  test("a month labels every fifth day counted from the last, and the last label ends on the plot's edge", () => {
    const axis = draw({ range: "30d", data: month }).querySelector(".ua-x")!;
    const ticks = [...axis.querySelectorAll("span")];
    expect(ticks).toHaveLength(30);
    expect(ticks.filter((tick) => tick.textContent).map((tick) => tick.textContent)).toEqual(["10/5", "10/10", "10/15", "10/20", "10/25", "10/30"]);
    expect(axis.classList.contains("is-month")).toBe(true);
    document.body.replaceChildren();
    expect(draw().querySelector(".ua-x.is-month")).toBeNull();
    expect(sheet()).toMatch(/^\.ua-x\.is-month > span:last-child \{ justify-self: end; \}/m);
  });

  test("API paid and the subscription equivalent are told apart, and requests with no price are counted, never shown as free", () => {
    const card = draw().querySelector('[data-ua-card="cost"]')!;
    expect(card.querySelector("[data-ua-split]")!.textContent).toBe("API 實付 US$7.50，訂閱等值 US$1.00：訂閱的部分是用量乘上目前的 API 價格，不會另外收費");
    expect(card.querySelector("[data-ua-unpriced]")!.textContent).toBe("2 次請求的模型查不到價格，沒有算進去");
    const paid = draw({ data: { ...WEEK, spend: { api_usd: 8.5, plan_usd: 0, unpriced: 0 } } });
    expect(paid.querySelector("[data-ua-split], [data-ua-unpriced]")).toBeNull();
  });

  test("by teammate and by model, each name is the one the app uses, and a series that spent nothing is left out", () => {
    const people = new Map<number, Person>([[0, { id: 0, name: "拉斐爾" }]]);
    expect(texts(draw({ group: "member", people }), ".ua-keys .ua-lname")).toEqual(["拉斐爾", "小森", "其他"]);
    expect(texts(draw({ group: "model" }), ".ua-keys .ua-lname")).toEqual(["GPT-6 Sol"]);
  });
});

describe("the legend's one row", () => {
  const width = { need: 0, room: 0 };
  let resize: () => void = () => {};
  const watched: Element[] = [];
  const stubbed = (): void => {
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resize = callback; }
      observe(node: Element): void { watched.push(node); }
      unobserve(node: Element): void { watched.splice(watched.indexOf(node), 1); }
    });
    for (const [name, key] of [["scrollWidth", "need"], ["clientWidth", "room"]] as const) {
      Object.defineProperty(HTMLUListElement.prototype, name, { configurable: true, get: () => width[key] });
    }
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const name of ["scrollWidth", "clientWidth"]) Reflect.deleteProperty(HTMLUListElement.prototype, name);
    watched.length = 0;
  });
  const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  test("items stand on one row while they all fit and fall back to columns when they do not, as the card's width changes", async () => {
    stubbed();
    Object.assign(width, { need: 400, room: 500 });
    const root = document.createElement("div");
    document.body.append(root);
    bindLegendRow(root);
    root.innerHTML = usageAnalysisHTML(view(), names);
    await settled();
    const row = (): boolean => root.querySelector(".ua-keys")!.classList.contains("is-row");
    expect(row()).toBe(true);
    expect(watched).toEqual([root.querySelector(".ua-head")]);
    width.room = 300;
    resize();
    expect(row()).toBe(false);
    width.room = 500;
    resize();
    expect(row()).toBe(true);
    expect(sheet()).toMatch(/^\.ua-keys\.is-row \{ display: flex; \}/m);
    expect(sheet()).toMatch(/^\.ua-keys\.is-row > li \{ flex: none; \}/m);
  });

  test("a legend drawn again is measured again, and one with no width yet waits for it", async () => {
    stubbed();
    Object.assign(width, { need: 400, room: 0 });
    const root = document.createElement("div");
    document.body.append(root);
    bindLegendRow(root);
    root.innerHTML = usageAnalysisHTML(view(), names);
    await settled();
    const keys = (): HTMLElement => root.querySelector<HTMLElement>(".ua-keys")!;
    expect(keys().classList.contains("is-row")).toBe(false);
    width.room = 500;
    resize();
    expect(keys().classList.contains("is-row")).toBe(true);
    keys().className = "ua-keys";
    await settled();
    expect(keys().classList.contains("is-row")).toBe(true);
    width.need = 600;
    root.innerHTML = usageAnalysisHTML(view({ group: "member" }), names);
    await settled();
    expect(keys().classList.contains("is-row")).toBe(false);
    expect(watched).toEqual([root.querySelector(".ua-head")]);
  });
});

test("the view names take a second line in a narrow card rather than overlapping", () => {
  expect(sheet()).toMatch(/@container ua-cost \(max-width: 420px\) \{\n {2}\.tabs\.seg\.ua-by \{ flex-wrap: wrap;/);
});

describe("a teammate's colour", () => {
  const people = (...list: [number, string][]) => new Map<number, Person>(list.map(([id, avatar]) => [id, { id, name: `m${id}`, avatar }]));
  const series = (...keys: string[]) => keys.map((key) => ({ key }));

  test("each takes their own, Raphael their blue, and what belongs to no one is quiet", () => {
    const paints = memberPaints(series("0", "1", "2", "__other__"), people([1, "slime:color:violet"], [2, "slime:color:coral"]));
    expect(paints.get("0")!.dark).toBe("var(--raphael-color)");
    expect(paints.get("1")!.dark).toMatch(/^#/);
    expect(paints.get("2")!.dark).not.toBe(paints.get("1")!.dark);
    expect(paints.get("__other__")).toEqual({ dark: "var(--text-3)", light: "var(--text-3)" });
  });

  test("a colour already used in the chart gives way to a free chart colour", () => {
    const paints = memberPaints(series("1", "2", "3"), people([1, "slime:color:violet"], [2, "slime:color:violet"], [3, "slime:color:violet"]));
    const dark = [...paints.values()].map((paint) => paint.dark);
    expect(dark[0]).toMatch(/^#/);
    expect(dark.slice(1).every((colour) => colour.startsWith("var(--chart-"))).toBe(true);
    expect(new Set(dark).size).toBe(3);
  });
});

describe("a day is read", () => {
  const laidOut = (node: Element, top = 300): void => {
    node.getBoundingClientRect = () => ({ left: 100, width: 700, right: 800, top, bottom: top + 120, height: 120, x: 100, y: top, toJSON: () => ({}) }) as DOMRect;
  };
  const point = (node: Element, x: number): void => { node.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: x, clientY: 350 })); };
  const rows = (tip: Element): string[][] => [...tip.querySelectorAll("li")].map((row) => texts(row, "span, strong"));
  const reading = (over: Partial<UsageAnalysisView> = {}) => {
    const host = draw(over);
    bindUsageReadings(host);
    const plot = host.querySelector<HTMLElement>(".ua-plot")!;
    laidOut(plot.querySelector(".ua-field")!);
    return { host, plot, tip: host.querySelector<HTMLElement>(".ua-tip")! };
  };

  test("the pointer says the day, its total and each series that spent that day, the biggest first, with a guide and a dot on each", () => {
    const { host, plot, tip } = reading();
    point(plot.querySelector(".ua-field")!, 760);
    expect(tip.hidden).toBe(false);
    expect(tip.matches(".message-tooltip.is-dots")).toBe(true);
    expect(texts(tip, ".ua-tip-day > *")).toEqual(["11/21", "US$2.70"]);
    expect(rows(tip)).toEqual([["對話", "US$1.00"], ["畫圖", "US$1.00"], ["其他", "US$0.50"], ["聽寫整理", "US$0.20"]]);
    expect(plot.querySelectorAll(".ua-field > .ua-guide")).toHaveLength(1);
    expect(plot.querySelectorAll(".ua-field > .ua-dot")).toHaveLength(4);
    expect(plot.querySelector<HTMLElement>(".ua-guide")!.style.left).toBe(`${(6.5 / 7) * 100}%`);
    expect(plot.getAttribute("aria-describedby")).toBe(tip.id);
    point(plot, 150);
    expect(texts(tip, ".ua-tip-day > *")).toEqual(["11/15", "US$1.70"]);
    expect(rows(tip)).toHaveLength(3);
    plot.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: host }));
    expect(tip.hidden).toBe(true);
    expect(plot.querySelector(".ua-guide, .ua-dot")).toBeNull();
  });

  test("the keys read the chart too: the last day on focus, then the arrows, Home and End", () => {
    const { plot, tip } = reading();
    const matches = plot.matches.bind(plot);
    plot.matches = ((selector: string) => selector === ":focus-visible" || matches(selector)) as typeof plot.matches;
    plot.focus();
    expect(texts(tip, ".ua-tip-day > *")).toEqual(["11/21", "US$2.70"]);
    expect(tip.getAttribute("aria-live")).toBe("polite");
    const key = (name: string): void => { plot.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true })); };
    key("ArrowLeft");
    expect(texts(tip, ".ua-tip-day > *")[0]).toBe("11/20");
    key("Home");
    key("ArrowLeft");
    expect(texts(tip, ".ua-tip-day > *")[0]).toBe("11/15");
    key("End");
    expect(texts(tip, ".ua-tip-day > *")[0]).toBe("11/21");
    plot.blur();
    expect(tip.hidden).toBe(true);
  });

  test("Escape on a chart that is being read closes the reading and no more, and the next one is left alone", () => {
    const { plot, tip } = reading();
    const matches = plot.matches.bind(plot);
    plot.matches = ((selector: string) => selector === ":focus-visible" || matches(selector)) as typeof plot.matches;
    plot.focus();
    expect(tip.hidden).toBe(false);
    const escape = (): boolean => !plot.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(escape()).toBe(true);
    expect(tip.hidden).toBe(true);
    expect(document.activeElement).toBe(plot);
    expect(escape()).toBe(false);
  });

  test("a popover clears the reading and its guide and keeps the chart quiet", () => {
    const { plot, tip } = reading();
    point(plot, 330);
    expect(plot.querySelector(".ua-guide")).not.toBeNull();
    try {
      openPopover(plot, "", { role: "dialog", className: "menu" });
      point(plot, 400);
      expect(plot.querySelector(".ua-guide")).toBeNull();
      expect(plot.hasAttribute("aria-describedby")).toBe(false);
      expect(tip.hidden).toBe(true);
    } finally { closeMenu(); }
  });

  test("a chart scrolled under the title bar is read below the bar, not over it", () => {
    const host = draw();
    host.classList.add("modal");
    const bar = document.createElement("div");
    bar.className = "modal-bar";
    bar.getBoundingClientRect = () => ({ top: 34, left: 0, right: 900, bottom: 86, width: 900, height: 52 }) as DOMRect;
    host.prepend(bar);
    bindUsageReadings(host);
    const plot = host.querySelector<HTMLElement>(".ua-plot")!;
    laidOut(plot.querySelector(".ua-field")!, 40);
    point(plot, 760);
    expect(host.querySelector<HTMLElement>(".ua-tip")!.style.top).toBe("94px");
  });

  test("the tab drawn again takes the tip of the chart that was read with it", async () => {
    const { host, plot, tip } = reading();
    point(plot, 760);
    expect(tip.hidden).toBe(false);
    host.querySelector('[data-ua-section="cost"]')!.remove();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(tip.hidden).toBe(true);
  });

  test("a line chart keeps its own reading: a guide, a dot on each line and every line's value in its legend's order", () => {
    const host = document.createElement("div");
    host.innerHTML = `<div class="cx-card"><div class="ua-linebox" data-ua-read="lines" tabindex="0" data-days='["a","b","c"]'><svg class="ua-lines" viewBox="0 0 600 160">` +
      `<polyline data-s="3" data-v='["x","y","z"]' points="0,100 300,80 600,60"></polyline><polyline data-s="1" data-v='["1","2","3"]' points="0,8 300,8 600,8"></polyline></svg></div>` +
      `<ul class="ua-legend"><li data-s="1"><span class="ua-lname">上下文</span></li><li data-s="3"><span class="ua-lname">快取讀取</span></li></ul></div>`;
    document.body.append(host);
    bindUsageReadings(host);
    const box = host.querySelector<HTMLElement>(".ua-linebox")!;
    laidOut(box);
    point(box, 800);
    const tip = host.querySelector<HTMLElement>(".ua-tip")!;
    expect(tip.classList.contains("is-dots")).toBe(false);
    expect(texts(tip, ".ua-tip-day > *")).toEqual(["c"]);
    expect(rows(tip)).toEqual([["上下文", "3"], ["快取讀取", "z"]]);
    expect(box.querySelector<HTMLElement>(":scope > .ua-guide")!.style.left).toBe("100%");
    expect([...box.querySelectorAll<HTMLElement>(":scope > .ua-dot")].map((dot) => dot.dataset.s)).toEqual(["3", "1"]);
  });

  test("a long name wraps in the reading, on two lines at most, with its value on the first line's right", () => {
    expect(sheet()).toMatch(/^\.ua-tip li > span \{[^}]*-webkit-line-clamp: 2;[^}]*overflow-wrap: anywhere;/m);
    expect(sheet()).not.toMatch(/^\.ua-tip li > span \{[^}]*nowrap/m);
    expect(sheet()).toMatch(/^\.ua-tip li \{[^}]*align-items: start;/m);
    expect(sheet()).toMatch(/^\.message-tooltip\.ua-tip \{[^}]*max-width: min\(var\(--layout-card-min\), calc\(100vw - var\(--sp-4\)\)\);/m);
  });

  test("what a day says comes from what the chart drew, and the day under the pointer is its column or the nearest point", () => {
    const host = draw();
    expect(readingAt(host.querySelector<HTMLElement>(".ua-plot")!, 7)).toBeNull();
    expect([dayAt("area", 100, 100, 700, 7), dayAt("area", 199, 100, 700, 7), dayAt("area", 200, 100, 700, 7), dayAt("area", 900, 100, 700, 7)]).toEqual([0, 0, 1, 6]);
    expect([dayAt("lines", 100, 100, 700, 7), dayAt("lines", 160, 100, 700, 7), dayAt("lines", 0, 100, 700, 7), dayAt("lines", 800, 100, 700, 7)]).toEqual([0, 1, 0, 6]);
  });
});

describe("a period with nothing in it", () => {
  test("one quiet card says so, with the period still there and no grouping", () => {
    const host = draw({ data: EMPTY });
    expect(texts(host, ".ua-line.empty-card")).toEqual(["這段時間沒有花費。"]);
    expect(host.querySelector(".ua-card, .ua-plot, svg, .ua-by")).toBeNull();
    expect(host.querySelectorAll("[data-ua-range]")).toHaveLength(2);
  });

  test("while the first reading is out its place moves, and one that failed says so", () => {
    expect(draw({ data: null }).querySelector('.page-loading[role="status"]')?.getAttribute("aria-label")).toBe("正在載入用量…");
    const failed = draw({ data: "failed" });
    expect(texts(failed, ".ua-line")).toEqual(["讀不到這段時間的紀錄，等一下再打開看看。"]);
    expect(failed.querySelectorAll("[data-ua-range]")).toHaveLength(2);
    expect(failed.querySelector(".ua-by")).toBeNull();
  });
});

describe("the words of a series and the scales", () => {
  test("never a raw key", () => {
    const say = (kind: Parameters<typeof seriesLabel>[0], key: string, label = key) => seriesLabel(kind, { key, label }, names);
    expect([say("purpose", "agent"), say("purpose", "video"), say("purpose", "vision"), say("purpose", "future-service"), say("purpose", "__other__"), say("purpose", "unknown")])
      .toEqual(["對話", "做影片", "看圖片", "其他", "其他", "未記錄"]);
    expect([say("member", "0", "Raphael"), say("member", "9", "小九"), say("member", "__other__")]).toEqual(["拉斐爾", "小九", "其他"]);
  });

  test("money steps in 1, 2, 2.5 or 5, four to six lines with the top at or above the highest day", () => {
    expect([moneyScale(0), moneyScale(0.62), moneyScale(2.9), moneyScale(5), moneyScale(7)])
      .toEqual([{ step: 1, steps: 4 }, { step: 0.2, steps: 4 }, { step: 1, steps: 3 }, { step: 1, steps: 5 }, { step: 2, steps: 4 }]);
  });

  test("the line chart's top is the next round step above the highest value", () => {
    expect([scaleTop(0), scaleTop(0.0042), scaleTop(1.23), scaleTop(3.2), scaleTop(7), scaleTop(12)]).toEqual([1, 0.005, 1.5, 4, 8, 15]);
  });
});

describe("the tab's state", () => {
  test("reads the period with the members' faces, keeps what it shows while another is read, and draws again only on a change", async () => {
    let finish: (value: UsageAnalytics) => void = () => {};
    const usageAnalytics = vi.fn().mockResolvedValueOnce(WEEK).mockRejectedValueOnce(new Error("offline")).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; })).mockImplementation(() => new Promise(() => {}));
    const membersList = vi.fn().mockResolvedValue({ members: [{ id: 2, name: "小森", avatar: "slime:color:leaf" }], groups: [] });
    const redraw = vi.fn();
    const tab = createUsageAnalysis({ api: { usageAnalytics, membersList }, redraw });
    await tab.load();
    expect(usageAnalytics).toHaveBeenLastCalledWith("7d");
    expect(tab.view().data).toBe(WEEK);
    expect(tab.view().people.get(2)!.name).toBe("小森");
    expect(redraw).toHaveBeenCalledTimes(1);
    await tab.load();
    expect(tab.view().data).toBe(WEEK);
    expect(redraw).toHaveBeenCalledTimes(1);
    const button = (key: "uaRange" | "uaGroup", value: string): HTMLElement => { const node = document.createElement("button"); node.dataset[key] = value; return node; };
    expect(tab.click(button("uaGroup", "member"))).toBe(true);
    expect(tab.view().group).toBe("member");
    expect(redraw).toHaveBeenCalledTimes(2);
    expect(tab.click(button("uaRange", "30d"))).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(usageAnalytics).toHaveBeenLastCalledWith("30d");
    finish(month);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(tab.view().data).toBe(month);
    tab.click(button("uaRange", "7d"));
    expect([tab.view().data, tab.view().group]).toEqual([WEEK, "member"]);
    expect(tab.click(document.createElement("button"))).toBe(false);
  });

  test("a core that does not know the reading is a failed reading, said once", async () => {
    const tab = createUsageAnalysis({ api: { usageAnalytics: () => { throw new Error("unknown method"); } }, redraw: vi.fn() });
    await tab.load();
    expect(tab.view().data).toBe("failed");
  });
});
