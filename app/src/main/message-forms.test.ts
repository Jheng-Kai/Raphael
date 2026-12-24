// @vitest-environment happy-dom
import { expect, test, vi } from "vitest";
import { messagePlainText, parseMessageBlocks, replyContentHTML, replyTextParts } from "./message-content";
import * as forms from "../shared/answer-forms";
import { formsPlainText, parseAnswerForm, type MapPoint } from "../shared/answer-forms";
import { getLocale } from "./i18n";
import { mapFrame, skyOf } from "./message-forms";
import { mountRichContent, RICH_POINT } from "./message-rich";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const examples = {
  forecast: { place: "Harbor", units: "°C", days: [{ day: "2026-11-01", condition: "Cloudy", high: 24, low: 18 }] },
  board: { columns: [{ title: "Ready", cards: [{ title: "Review draft", line: "Check dates", owner: "Alex" }] }] },
  chart: { type: "bar", title: "Visitors", units: "people", labels: ["Mon", "Tue"], series: [{ name: "Visits", values: [3, -2] }] },
};
const fence = (kind: string, data: unknown) => "```" + kind + "\n" + JSON.stringify(data) + "\n```";
for (const [kind, example] of Object.entries(examples)) {
  test(`${kind} renders as a card in the shared frame, its copy left to the message menu`, () => {
    expect(parseAnswerForm(kind, JSON.stringify(example))?.kind).toBe(kind);
    const html = replyContentHTML(fence(kind, example));
    expect(html).toContain(`rich-block rich-form message-${kind}`);
    expect(html).not.toContain('data-rich-act="copy-source"');
    expect(html).not.toContain("<pre>");
    expect(messagePlainText(fence(kind, example), true)).not.toContain('{"');
  });
  test(`${kind} invalid, oversized and incomplete blocks remain escaped code`, () => {
    expect(parseAnswerForm(kind, JSON.stringify(example) + " ".repeat(24000))).toBeNull();
    for (const text of [fence(kind, {}), fence(kind, { ...example, extra: true }), "```" + kind + "\n" + JSON.stringify(example), fence(kind, { ...example, title: "x".repeat(20000) }), "```" + kind + "\n{\"place\":"]) {
      expect(replyContentHTML(text)).toContain("<pre>");
      expect(replyContentHTML(text)).not.toContain(`message-${kind}`);
    }
  });
  test(`${kind} is a quiet pending card while its fence is still arriving`, () => {
    const open = "```" + kind + "\n" + JSON.stringify(example).slice(0, 20);
    const html = replyContentHTML(open, "", true);
    expect(html).toContain("answer-form-pending");
    expect(html).not.toContain("<pre>");
    expect(html).not.toContain(JSON.stringify(example).slice(1, 12));
    expect(replyContentHTML(open)).toContain("<pre>");
    expect(replyContentHTML(fence(kind, {}), "", true)).toContain("<pre>");
  });
  test(`${kind} every text field is escaped without active HTML or remote content`, () => {
    const attack = '<img src="https://example.test/a" onerror="alert(1)"><script>x</script>';
    const poison = (value: unknown): unknown => typeof value === "string" ? attack : Array.isArray(value) ? value.map(poison) : typeof value === "object" && value ? Object.fromEntries(Object.entries(value).map(([key, v]) => [key, key === "type" ? v : poison(v)])) : value;
    const root = document.createElement("div"); root.innerHTML = replyContentHTML(fence(kind, poison(example)));
    expect(root.querySelector(`.message-${kind}`)).not.toBeNull();
    expect(root.querySelector("img,script,iframe,a,[onerror],[src]" )).toBeNull();
    expect(root.textContent).toContain(attack);
  });
}
test.each(Object.entries(examples))("a saved %s fence with one trailing colon renders and copies like the standard fence", (kind, example) => {
  const standard = fence(kind, example);
  for (const name of [kind, kind.toUpperCase()]) {
    const saved = fence(`${name}:`, example);
    expect(replyContentHTML(saved)).toBe(replyContentHTML(standard));
    expect(messagePlainText(saved, true)).toBe(messagePlainText(standard, true));
  }
});

test("formsPlainText reads the values from a saved chart fence with a trailing colon", () => {
  expect(formsPlainText(fence("chart:", examples.chart))).toBe("Visitors\nMon: Visits 3 people\nTue: Visits -2 people");
});

test.each(["chart::", "chartx", "chart;", "chart :", `chart ${JSON.stringify(examples.chart)}`, `chart: ${JSON.stringify(examples.chart)}`])(
  "extra text on a chart fence opener stays ordinary code (%s)", opener => {
    const text = fence(opener, examples.chart);
    const html = replyContentHTML(text);
    expect(html).toContain("<pre>");
    expect(html).not.toContain("message-chart");
    expect(formsPlainText(text)).toBe(text);
  },
);

test("all schema counts and numeric geometry are bounded", () => {
  const invalid = [
    ["forecast", { ...examples.forecast, days: Array(8).fill(examples.forecast.days[0]) }],
    ["forecast", { ...examples.forecast, days: [{ ...examples.forecast.days[0], high: "24" }] }],
    ["forecast", { ...examples.forecast, days: [{ ...examples.forecast.days[0], high: '<script>x</script>' }] }],
    ["forecast", { ...examples.forecast, days: [{ ...examples.forecast.days[0], low: '<img src="x">' }] }],
    ["board", { columns: Array(6).fill(examples.board.columns[0]) }],
    ["board", { columns: [{ title: "Ready", cards: Array(21).fill({ title: "Task" }) }] }],
    ["chart", { ...examples.chart, series: Array(3).fill(examples.chart.series[0]) }],
    ["chart", { ...examples.chart, labels: Array(25).fill("Day"), series: [{ name: "A", values: Array(25).fill(1) }] }],
    ["chart", { ...examples.chart, series: [{ name: "A", values: [1] }] }],
    ["chart", { ...examples.chart, series: [{ name: "A", values: [1e30, 1] }] }],
    ["chart", { ...examples.chart, type: '<script>x</script>' }],
    ["chart", { ...examples.chart, series: [{ name: "A", values: ['<script>x</script>', 1] }] }],
  ];
  for (const [kind, data] of invalid) expect(replyContentHTML(fence(String(kind), data))).toContain("<pre>");
});
test("line charts expose every number and keep stable markup on unchanged refresh", () => {
  const text = fence("chart", { ...examples.chart, type: "line" });
  const html = replyContentHTML(text);
  expect(html).toContain("<polyline");
  expect(html).toContain("<title>Visits · Mon: 3 people</title>");
  expect(replyContentHTML(text)).toBe(html);
  expect(parseMessageBlocks(text)).toHaveLength(1);
});

test("forecast marks today and retains the exact source for the shared copy control", () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 10, 1, 12));
  try {
    const root = document.createElement("div"); root.innerHTML = replyContentHTML(fence("forecast", examples.forecast));
    expect(root.querySelector('[aria-current="date"]')).not.toBeNull();
    expect(root.querySelector<HTMLElement>('.rich-block')!.dataset.source).toBe(JSON.stringify(examples.forecast));
  } finally { vi.useRealTimers(); }
});

test("forecast days are named by their weekday, keeping the full date available", () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 9, 31, 12));
  try {
    const root = document.createElement("div"); root.innerHTML = replyContentHTML(fence("forecast", examples.forecast));
    const name = root.querySelector('.wx-day .wx-name')!.textContent!;
    expect(name).not.toMatch(/^\d{4}-/);
    expect(name).toBe(new Date("2026-11-01T12:00:00").toLocaleDateString(getLocale(), { weekday: "short" }));
    expect(root.querySelector<HTMLElement>('.wx-day')!.title).toContain("2026-11-01");
    expect(root.querySelector(".wx-now, .wx-hours")).toBeNull();
  } finally { vi.useRealTimers(); }
});

test("a full forecast draws now, the hours ahead, rain chances, the week's range bars and the source", () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 10, 1, 15));
  try {
    const full = { place: "Taipei", units: "°C", source: "Open-Meteo", updated: "15:00",
      now: { temp: 24.4, condition: "Cloudy", feels: 23, humidity: 74, wind: "18 km/h" },
      hours: [{ time: "15:00", condition: "Cloudy", temp: 24 }, { time: "20:00", condition: "Light rain", temp: 23, rain: 40 }, { time: "22:00", condition: "Clear", temp: 22 }],
      days: [{ day: "2026-11-01", condition: "Rain", high: 26, low: 22, rain: 87 }, { day: "2026-11-02", condition: "Partly cloudy", high: 29, low: 17 }] };
    const root = document.createElement("div"); root.innerHTML = replyContentHTML(fence("forecast", full));
    expect(root.querySelector(".wx-temp")!.textContent).toBe("24°");
    expect(root.querySelector(".wx-now-words")!.textContent).toContain("Cloudy");
    expect(root.querySelectorAll(".wx-hour")).toHaveLength(3);
    expect(root.querySelector('.wx-hours[role="region"]')).not.toBeNull();
    expect([...root.querySelectorAll(".wx-hour")].map(hour => hour.querySelector(".wx-rain")?.textContent ?? "")).toEqual(["", "40%", ""]);
    expect(root.querySelector('.wx-hour:nth-child(3) .wx-glyph')!.getAttribute("data-sky")).toBe("night");
    const [first, second] = [...root.querySelectorAll<HTMLElement>(".wx-range > i")];
    expect(first!.style.left).toBe("41.7%");
    expect(second!.style.left).toBe("0.0%");
    expect(second!.style.width).toBe("100.0%");
    expect(root.querySelector(".wx-foot")!.textContent).toContain("Open-Meteo");
  } finally { vi.useRealTimers(); }
});

test("the forecast's foot names its unit as a degree", () => {
  const foot = (units: string): string => {
    const root = document.createElement("div");
    root.innerHTML = replyContentHTML(fence("forecast", { place: "台中", units, source: "Open-Meteo", days: [{ day: "2026-11-24", condition: "小雨", high: 22, low: 15 }] }));
    return root.querySelector(".wx-foot")!.textContent!;
  };
  expect(foot("C")).toBe("°C · Open-Meteo");
  expect(foot("f")).toBe("°F · Open-Meteo");
  expect(foot("°C")).toBe("°C · Open-Meteo");
});

test("the sky of a condition is read in the languages a reply is written in", () => {
  expect(["Thunderstorm", "雷陣雨", "Snow", "小雪", "Light rain", "陣雨", "Fog", "霧", "Partly cloudy", "晴時多雲", "Overcast", "陰天", "Clear", "晴れ"].map(word => skyOf(word)))
    .toEqual(["storm", "storm", "snow", "snow", "rain", "rain", "fog", "fog", "partly", "partly", "cloud", "cloud", "clear", "clear"]);
  expect(skyOf("Clear", 22)).toBe("night");
});

test("the forecast form's optional parts are strict: a rain chance over 100 or an unknown key keeps it code", () => {
  const base = { place: "Harbor", units: "C", days: [{ day: "2026-11-01", condition: "Rain", high: 20, low: 15, rain: 60 }] };
  expect(parseAnswerForm("forecast", JSON.stringify({ ...base, now: { temp: 18, condition: "Rain", humidity: 90 }, hours: [{ time: "09:00", condition: "Rain", temp: 17, rain: 80 }], source: "Open-Meteo", updated: "08:00" }))).not.toBeNull();
  expect(parseAnswerForm("forecast", JSON.stringify({ ...base, days: [{ ...base.days[0], rain: 120 }] }))).toBeNull();
  expect(parseAnswerForm("forecast", JSON.stringify({ ...base, now: { temp: 18, condition: "Rain", uv: 3 } }))).toBeNull();
  expect(parseAnswerForm("forecast", JSON.stringify({ ...base, hours: [] }))).toBeNull();
});

const places = {
  title: "Gyms", source: "OpenStreetMap", points: [
    { label: "Home", kind: "home", lat: 24.1712, lng: 120.6447 },
    { label: "Office", kind: "work", lat: 24.1509, lng: 120.6512 },
    { label: "Gym A", kind: "pin", lat: 24.1658, lng: 120.6391, line: "Open 24 hours", url: "https://example.com/gym-a", from: [{ label: "Home", km: 0.8 }, { label: "Office", km: 2.1 }] },
    { label: "Gym B", kind: "pin", lat: 24.1602, lng: 120.6601 },
  ],
};
const mapCard = (data: unknown = places): HTMLElement => {
  const root = document.createElement("div"); document.body.append(root);
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue({ width: 600, top: 0 } as DOMRect);
  root.innerHTML = replyContentHTML(fence("map", data));
  mountRichContent(root);
  return root;
};

test("a map card draws its tiles and every point at once, numbers the pins and lists the distances without a button", () => {
  const root = mapCard();
  expect(root.querySelector(".message-map")).not.toBeNull();
  expect(root.querySelector(".map-view button,script,iframe")).toBeNull();
  expect(root.querySelector(".map-tiles > img")).not.toBeNull();
  const circles = [...root.querySelectorAll(".map-mark > circle")];
  expect(circles).toHaveLength(4);
  for (const circle of circles) {
    expect(Number(circle.getAttribute("cx"))).toBeGreaterThanOrEqual(13); expect(Number(circle.getAttribute("cx"))).toBeLessThanOrEqual(768 - 13);
    expect(Number(circle.getAttribute("cy"))).toBeGreaterThanOrEqual(13); expect(Number(circle.getAttribute("cy"))).toBeLessThanOrEqual(384 - 13);
  }
  expect([...root.querySelectorAll('.map-mark[data-kind="pin"] > text')].map(text => text.textContent)).toEqual(["1", "2"]);
  expect([...root.querySelectorAll(".map-row")].map(row => row.querySelector(".map-dot")!.getAttribute("data-kind"))).toEqual(["home", "work", "pin", "pin"]);
  expect(root.querySelector(".map-from")!.textContent).toBe("Home 0.8 km · Office 2.1 km");
  expect(root.querySelector<HTMLAnchorElement>(".map-row a")!.dataset.url).toBe("https://example.com/gym-a");
  expect(root.querySelector<HTMLElement>(".rich-block")!.dataset.source).toBe(JSON.stringify(places));
});

test("mounting a map requests only its view's tiles with the app's origin as the referrer and shows the credit", () => {
  const root = mapCard();
  const tiles = [...root.querySelectorAll<HTMLImageElement>(".map-tiles > img")];
  const view = [7057, 7058, 7059].flatMap(y => [13681, 13682, 13683, 13684].map(x => `https://tile.openstreetmap.org/14/${x}/${y}.png`));
  expect(tiles.map(tile => tile.src)).toEqual(view);
  for (const tile of tiles) expect(tile.referrerPolicy).toBe("strict-origin-when-cross-origin");
  expect(root.querySelector<HTMLElement>(".map-credit")!.hidden).toBe(false);
  expect(root.querySelector(".map-credit")!.textContent).toBe("© OpenStreetMap contributors");
});

test("a refused tile stays dropped and each redraw loads the remaining tiles once without a click", async ({ onTestFinished }) => {
  const north = { ...places, points: places.points.map(point => ({ ...point, lat: point.lat + 20 })) };
  const asked: string[] = [];
  const src = vi.spyOn(HTMLImageElement.prototype, "src", "set").mockImplementation(function (this: HTMLImageElement, value: string) { asked.push(value); this.setAttribute("src", value); });
  onTestFinished(() => { src.mockRestore(); });
  const root = mapCard(north);
  const settle = (): Promise<void> => new Promise(done => setTimeout(done, 80));
  const redraw = async (): Promise<void> => { root.innerHTML = replyContentHTML(fence("map", north)); await settle(); await settle(); };
  const first = asked.length, refused = asked[0];
  expect(first).toBeGreaterThan(1);
  root.querySelector<HTMLImageElement>(".map-tiles > img")!.dispatchEvent(new Event("error"));
  await settle(); await settle();
  expect(root.querySelectorAll(".map-tiles > img")).toHaveLength(first - 1);
  expect(asked).toHaveLength(first);
  await redraw();
  expect(asked).toHaveLength(first * 2 - 1);
  expect(asked.slice(first)).not.toContain(refused);
  for (const tile of root.querySelectorAll<HTMLImageElement>(".map-tiles > img")) tile.dispatchEvent(new Event("error"));
  await settle(); await settle();
  expect(root.querySelector(".map-tiles > img")).toBeNull();
  expect(root.querySelector<HTMLElement>(".map-credit")!.hidden).toBe(false);
  await redraw();
  expect(asked).toHaveLength(first * 2 - 1);
  expect(root.querySelector(".map-tiles > img")).toBeNull();
  expect(root.querySelector(".map-view button")).toBeNull();
});

test("one place alone is shown at street level and places a continent apart still fit one view", () => {
  expect(mapFrame([places.points[0]] as MapPoint[]).zoom).toBe(16);
  const far = mapFrame([{ label: "A", kind: "pin", lat: 25.03, lng: 121.56 }, { label: "B", kind: "pin", lat: 48.85, lng: 2.35 }]);
  expect(far.zoom).toBeGreaterThanOrEqual(1); expect(far.zoom).toBeLessThan(4);
});

test.each([
  [[85, 0], [-85, 0]], [[85, -180], [-85, 180]], [[90, 0]], [[-90, 179.9]], [[84, 10], [80, 12]], [[-84, 10], [-80, 12]], [[85.05, 0], [70, 0]],
])("places as far north and south as the map reaches stay inside its view, clear of the edge: %j", (...spots) => {
  const root = mapCard({ title: "Far", points: spots.map(([lat, lng], i) => ({ label: `P${i}`, kind: "pin", lat, lng })) });
  const circles = [...root.querySelectorAll(".map-mark > circle")];
  expect(circles).toHaveLength(spots.length);
  for (const circle of circles) {
    expect(Number(circle.getAttribute("cx"))).toBeGreaterThanOrEqual(55); expect(Number(circle.getAttribute("cx"))).toBeLessThanOrEqual(768 - 55);
    expect(Number(circle.getAttribute("cy"))).toBeGreaterThanOrEqual(55); expect(Number(circle.getAttribute("cy"))).toBeLessThanOrEqual(384 - 55);
  }
});

test("a map's words are escaped and its form is strict about counts, ranges, kinds and addresses", () => {
  const attack = '<img src="https://example.test/a" onerror="alert(1)"><script>x</script>';
  const root = mapCard({ title: attack, points: [{ label: attack, kind: "pin", lat: 1, lng: 2, line: attack, from: [{ label: attack, km: 3 }] }], source: attack });
  expect(root.querySelector(".message-map")).not.toBeNull();
  const resources = [...root.querySelectorAll("img,script,iframe,[onerror],[src]")];
  expect(resources.length).toBeGreaterThan(0);
  for (const node of resources) {
    expect(node.matches(".map-tiles > img:not([onerror])")).toBe(true);
    expect(node.getAttribute("src")).toMatch(/^https:\/\/tile\.openstreetmap\.org\/\d+\/\d+\/\d+\.png$/);
  }
  expect(root.querySelector(".map-row")!.textContent).toContain(attack);
  const point = places.points[3]!;
  const invalid = [
    { ...places, extra: true },
    { ...places, points: [] },
    { ...places, points: Array(13).fill(point) },
    { ...places, points: [{ ...point, lat: 91 }] },
    { ...places, points: [{ ...point, lng: "120.66" }] },
    { ...places, points: [{ ...point, kind: "gym" }] },
    { ...places, points: [{ ...point, url: "http://example.com/a" }] },
    { ...places, points: [{ ...point, url: "https://example.com/a b" }] },
    { ...places, points: [{ ...point, url: 'https://example.com/"onmouseover="x' }] },
    { ...places, points: [{ ...point, from: [] }] },
    { ...places, points: [{ ...point, from: [{ label: "Home", km: -1 }] }] },
    { ...places, points: [{ ...point, zoom: 3 }] },
  ];
  for (const data of invalid) expect(replyContentHTML(fence("map", data))).toContain("<pre>");
});

test("a map reads as plain lines: the fixed places, the numbered pins with their distances and addresses, then the source", () => {
  expect(formsPlainText(fence("map", places))).toBe(
    "Gyms\nHome\nOffice\n1. Gym A — Open 24 hours · Home 0.8 km · Office 2.1 km\n   https://example.com/gym-a\n2. Gym B\nSource: OpenStreetMap");
  expect(messagePlainText(fence("map:", places), true)).not.toContain('{"');
  expect(replyContentHTML("```map\n" + JSON.stringify(places).slice(0, 20), "", true)).toContain("answer-form-pending");
});

test("a form's own name stands quietly in its card's head row: the forecast's place, the chart's and the map's title, and a board has none", () => {
  const caption = (kind: string, data: unknown): string | null => {
    const root = document.createElement("div"); root.innerHTML = replyContentHTML(fence(kind, data));
    return root.querySelector(".rich-form > .rich-head:first-child > span")?.textContent ?? null;
  };
  expect(caption("forecast", examples.forecast)).toBe("Harbor");
  expect(caption("chart", examples.chart)).toBe("Visitors");
  expect(caption("map", places)).toBe("Gyms");
  expect(caption("board", examples.board)).toBeNull();
  const css = readFileSync(join(__dirname, "message-rich.css"), "utf8");
  expect(css).toContain(".rich-head { display: flex; justify-content: space-between; align-items: center; gap: var(--sp-2); min-height: var(--h-ctl); margin: 0 0 var(--sp-2); color: var(--text-2); font-size: var(--fs-xs); }");
});

test("reply cards share one frame, spacing and the text bubble's limit and corner, and a block inside a bubble has no frame of its own", () => {
  const css = readFileSync(join(__dirname, "message-rich.css"), "utf8"), cards = readFileSync(join(__dirname, "card.css"), "utf8"), agent = readFileSync(join(__dirname, "agent.css"), "utf8");
  const frame = "border: var(--hair) solid var(--edge-rim); border-radius: var(--sp-5); background: var(--rise); box-shadow: var(--card-shadow);";
  expect(cards).toContain(`.chat-message > .rich-block { padding: var(--sp-4); ${frame} }`);
  expect(cards).toMatch(/\.conversation-card\.connector-card \{[^}]*padding: var\(--sp-4\);/);
  expect(cards.split(".conversation-card.connector-card {")[1]!.split("}")[0]).toContain(frame);
  expect(cards).toContain("width: var(--reply-width, min(560px, 100%)); max-width: 100%;");
  expect(agent).toContain(`.media-card { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--sp-3); justify-self: start; box-sizing: border-box; width: min(440px, 100%); padding: var(--sp-4); ${frame}`);
  expect(css).not.toContain("480px");
  expect(css).toContain(".chat-message:has(> .rich-block) > .rich-block { width: var(--reply-width, 100%); max-width: 100%; }");
  expect(css).toMatch(/\.wx-hours \{[^}]*display: flex;[^}]*overflow-x: auto;/);
  expect(css).toMatch(/\.wx-hour \{[^}]*flex: 1 0 48px;/);
  expect(css).toMatch(/\.wx-day \{[^}]*grid-template-columns: [^;]*minmax\(60px, 1fr\) 3em;/);
  expect(css).toContain(".chat-message > :is(.ans, .ans-line, .rich-block) + .rich-block, .chat-message > .rich-block + :is(.ans, .ans-line) { margin-top: var(--sp-3); }");
  expect(css).toContain(".chat-message:has(> .rich-block) > .message-actions { grid-column: 1; grid-row: auto; margin-block: var(--sp-1) 0; }");
  const frameless = [...css.matchAll(/([^{}]+)\{[^}]*border: 0; border-radius: 0; background: transparent/g)].map(([, selector]) => selector!.trim());
  expect(frameless).toEqual([".ans .message-text .rich-block:is(.message-table, .message-tasks, .message-details, .message-code:not(.message-diagram))"]);
  expect(css).toContain(".rich-block .btn:not(.icon) { border-radius: var(--r-pill); }");
  expect(cards).toContain("min-height: var(--h-field); padding: 0 calc(var(--sp-3) - 1px); border-radius: var(--r-pill); font-size: var(--fs-sm); line-height: calc(var(--h-field) - 2px); }");
});

test("the words inside a toggle wear the type of the bubble around it", () => {
  const css = readFileSync(join(__dirname, "message-rich.css"), "utf8");
  const classes = (selector: string): number => selector.match(/\.[a-z-]+/g)!.length;
  const own = ".rich-block.message-details .details-body .message-text", inBubble = ".ans .message-text .message-details .details-body .message-text";
  expect(css).toContain(`${own} { font: var(--fs-md)/1.6 var(--voice);`);
  expect(css).toContain(`${inBubble} { font: inherit; }`);
  expect(classes(inBubble)).toBeGreaterThan(classes(own));
});

test("a block, a link card and a waiting card are one raised surface, their fills and hairlines mixed from it, and a bubble keeps its own", () => {
  const css = readFileSync(join(__dirname, "message-rich.css"), "utf8"), cards = readFileSync(join(__dirname, "card.css"), "utf8");
  const rule = cards.slice(cards.indexOf(":is(.chat-message > .rich-block, .media-card, .conversation-card) {")).split("}")[0]!;
  expect(rule).toContain("--panel: var(--rise);");
  expect(rule).toContain("--surface-2: var(--rise-wash);");
  for (const token of ["hover", "pressed"]) expect(rule, token).toMatch(new RegExp(`--${token}: color-mix\\(in srgb, var\\(--text\\) \\d+%, var\\(--rise\\)\\);`));
  expect(rule).toContain("--line: var(--row-line); --edge: var(--row-line); --field: var(--well);");
  const bubble = css.slice(css.indexOf("\n.page-agent .ans {")).split("}")[0]!;
  expect(bubble).toContain("--panel: var(--reply-surface);");
  for (const token of ["surface-2", "hover", "pressed", "line"]) expect(bubble, token).toMatch(new RegExp(`--${token}: color-mix\\(in srgb, var\\(--text\\) \\d+%, var\\(--reply-surface\\)\\);`));
  expect(bubble).toContain("--edge: var(--line); border-color: var(--ans-edge);");
  expect(css).toContain(':root[data-theme="dark"] .page-agent .ans { --btn: color-mix(');
});

test("forecasts and picture rows use the bubble width before their contents scroll", () => {
  const css = readFileSync(join(__dirname, "message-rich.css"), "utf8");
  expect(css).toContain(".chat-message:has(> .rich-block) { grid-template-columns: minmax(0, 1fr); }");
  expect(css).toContain(".chat-message:has(> .rich-block) > .rich-block { width: var(--reply-width, 100%); max-width: 100%; }");
  expect(css).not.toMatch(/\.chat-message:has\(> \.message-forecast[^{}]*\{[^}]*width:/);
  for (const [file, rail] of [["cards-shop.css", ".shop-rail"], ["cards-travel.css", ".trip-rail"]]) {
    const sheet = readFileSync(join(__dirname, file), "utf8");
    expect(sheet.slice(sheet.indexOf(rail)).split("}")[0]).toContain("overflow-x: auto");
  }
});

test("map rows keep their inset inside the list", () => {
  const css = readFileSync(join(__dirname, "message-rich.css"), "utf8");
  const row = css.match(/\.map-row \{([^}]+)\}/)?.[1];
  expect(row).toContain("padding: var(--sp-1) var(--sp-2);");
  expect(row).not.toContain("margin-inline:");
});

const pointed = (root: HTMLElement): { label: string; text: string }[] => {
  const seen: { label: string; text: string }[] = [];
  root.addEventListener(RICH_POINT, event => seen.push((event as CustomEvent<{ label: string; text: string }>).detail));
  return seen;
};

test("pointing at a map row or mark hands its place and the row's words to whoever listens, and its link still opens", () => {
  const root = mapCard(), seen = pointed(root);
  const rows = [...root.querySelectorAll<HTMLElement>(".map-row")];
  rows[2]!.querySelector<HTMLElement>(".map-from")!.click();
  expect(seen).toEqual([{ label: "Gym A", text: "1. Gym A — Open 24 hours · Home 0.8 km · Office 2.1 km" }]);
  root.addEventListener("click", event => event.preventDefault(), true);
  rows[2]!.querySelector<HTMLElement>("a")!.click();
  expect(seen).toHaveLength(1);
  root.querySelector('.map-mark[data-point="Gym B"] > circle')!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  expect(seen[seen.length - 1]).toEqual({ label: "Gym B", text: "2. Gym B" });
  rows[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(seen[seen.length - 1]).toEqual({ label: "Home", text: "Home" });
  expect(rows.every(row => row.tabIndex === 0)).toBe(true);
  const marks = [...root.querySelectorAll<SVGGElement>(".map-mark")];
  expect(marks.every(mark => mark.getAttribute("tabindex") === "0")).toBe(true);
  marks.find(mark => mark.dataset.point === "Office")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(seen[seen.length - 1]).toEqual({ label: "Office", text: "Office" });
  const plain = messagePlainText(fence("map", places), true);
  for (const part of root.querySelectorAll("[data-point-text]")) expect(plain).toContain(part.getAttribute("data-point-text"));
});

test("pointing at a chart's bar or point and at a board card names the label and the series when there are two, quoting the line the reply reads as", () => {
  const root = document.createElement("div"); document.body.append(root);
  const reply = fence("chart", examples.chart) + "\n\n" + fence("chart", { ...examples.chart, type: "line", series: [{ name: "A", values: [1, 2] }, { name: "B", values: [3, 4] }] }) + "\n\n" + fence("board", examples.board);
  root.innerHTML = replyContentHTML(reply);
  mountRichContent(root);
  const seen = pointed(root);
  root.querySelector<SVGElement>(".message-chart rect")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  root.querySelectorAll<SVGElement>(".message-chart circle")[3]!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  root.querySelector<HTMLElement>(".board-card p")!.click();
  expect(seen).toEqual([
    { label: "Mon", text: "Mon: Visits 3 people" },
    { label: "B · Tue", text: "Tue: A 2 people; B 4 people" },
    { label: "Review draft", text: "Review draft — Check dates (Alex)" },
  ]);
  const plain = messagePlainText(reply, true);
  for (const part of root.querySelectorAll("[data-point-text]")) expect(plain).toContain(part.getAttribute("data-point-text"));
});

test("a long label is cut for the tag while the whole words still go along", () => {
  const long = "Gym ".repeat(30).trim();
  const root = mapCard({ ...places, points: [{ ...places.points[3], label: long }] }), seen = pointed(root);
  root.querySelector<HTMLElement>(".map-row")!.click();
  expect([...seen[0]!.label]).toHaveLength(60);
  expect(seen[0]!.text).toBe(`1. ${long}`);
});

test("a bar chart's legend is marked as bars, a line chart's is not", () => {
  const bar = replyContentHTML(fence("chart", examples.chart));
  expect(bar).toContain('class="chart-legend chart-legend-bar"');
  const line = replyContentHTML(fence("chart", { ...examples.chart, type: "line" }));
  expect(line).toContain('class="chart-legend"');
  expect(line).not.toContain("chart-legend-bar");
});

test("drawing and splitting a completed form each parse it once even when it stays code", () => {
  const read = vi.spyOn(forms, "parseAnswerForm");
  try {
    for (const data of [examples.board, { columns: [] }]) {
      const text = "Before\n\n" + fence("board", data) + "\n\nAfter";
      const times = () => read.mock.calls.filter(([, source]) => source === JSON.stringify(data)).length;
      for (const streaming of [false, true]) {
        read.mockClear();
        expect(replyContentHTML(text, "", streaming).includes("message-board")).toBe(data === examples.board);
        expect(times()).toBe(1);
        read.mockClear();
        expect(replyTextParts(text, streaming)).toHaveLength(data === examples.board ? 2 : 1);
        expect(times()).toBe(1);
      }
    }
  } finally { read.mockRestore(); }
});
