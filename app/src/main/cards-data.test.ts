// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { formsPlainText, parseAnswerForm } from "../shared/answer-forms";
import { getLocale, LOCALES, setLocale, t } from "./i18n";
import { messagePlainText, replyContentHTML } from "./message-content";
import { mountRichContent, RICH_POINT, type RichPoint } from "./message-rich";

const fixtures = JSON.parse(readFileSync("scripts/look/fixture.json", "utf8")).richContent;
const fence = (kind: string): string => fixtures["form-" + kind];
const data = (kind: string) => JSON.parse(fence(kind).split("\n")[1]);
function draw(kind: string, value = data(kind)) {
  const root = document.createElement("div");
  root.innerHTML = replyContentHTML("```" + kind + "\n" + JSON.stringify(value) + "\n```");
  mountRichContent(root);
  return root;
}

for (const kind of ["stock", "holdings", "spending", "balances", "transactions", "scores"]) {
  test(kind + " uses the shared frame, quotes its row and keeps bad fences as code", () => {
    const text = fence(kind), source = text.split("\n")[1], root = draw(kind);
    const card = root.querySelector<HTMLElement>(".rich-form.message-" + kind);
    expect(card?.dataset.source).toBe(source);
    expect(card?.querySelector(".rich-head")?.textContent).toBeTruthy();
    expect(card?.querySelector("pre, [data-rich-act=copy-source]")).toBeNull();
    const plain = formsPlainText(text);
    expect(plain).not.toContain("{");
    expect(messagePlainText(text, true)).toContain(plain);
    const points: RichPoint[] = [];
    root.addEventListener(RICH_POINT, e => points.push((e as CustomEvent<RichPoint>).detail));
    const point = card!.querySelector<HTMLElement>("[data-point]")!;
    point.click();
    point.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    expect(points).toHaveLength(2);
    expect(plain).toContain(points[0].text);
    expect(replyContentHTML(text.slice(0, -3))).toContain(`message-${kind}`);
    expect(replyContentHTML(text.slice(0, -6))).toContain("<pre>");
    expect(parseAnswerForm(kind, source + " ".repeat(24000))).toBeNull();
    expect(parseAnswerForm(kind, JSON.stringify({ ...data(kind), extra: 1 }))).toBeNull();
    const invalid = data(kind), rows = invalid.rows ?? invalid.games ?? invalid.quotes;
    rows[0].extra = "<script>x</script>";
    expect(draw(kind, invalid).querySelector("pre")?.textContent).toContain(rows[0].extra);
    expect(draw(kind, invalid).querySelector("script")).toBeNull();
    delete rows[0].extra;
    rows.push(...Array(101).fill(rows[0]));
    expect(parseAnswerForm(kind, JSON.stringify(invalid))).toBeNull();
  });
}

test("the finance scenes use Traditional Chinese examples and keep the league's team names", () => {
  const spending = draw("spending"), balances = draw("balances"), transactions = draw("transactions");
  expect([...spending.querySelectorAll("[data-category]")].map(node => node.textContent)).toEqual(["房租", "交通", "餐飲", "書籍", "音樂", "其他"]);
  expect(balances.textContent).toContain("日常帳戶");
  expect(transactions.textContent).toContain("工作室");
  expect(transactions.textContent).toContain("薪資");
  for (const root of [spending, balances, transactions]) expect(root.textContent).not.toMatch(/[a-z]{3,}/);
  expect(draw("scores").textContent).toContain("New York Knicks");
});

test("finance controls use each window language without translating the owner's words", () => {
  const original = getLocale(), form = data("spending");
  form.rows[0].category = "Other projects";
  try {
    for (const { id } of LOCALES) {
      setLocale(id);
      const balances = draw("balances"), transactions = draw("transactions");
      expect([...balances.querySelectorAll(".data-row small")].map(node => node.textContent)).toEqual([
        t("forms.checking"), t("forms.savings"), t("forms.credit_card"), t("forms.cash"),
      ]);
      expect(transactions.querySelector("[data-rich-act=card-more]")?.textContent).toBe(t("forms.more"));
      expect(transactions.querySelector(".data-amount small")?.textContent).toBe(t("forms.income"));
      expect(draw("spending", form).querySelector("[data-category]")?.textContent).toBe("Other projects");
    }
  } finally { setLocale(original); }
});

test("hoverable data rows have an inset on both sides without moving the outer edges", () => {
  const style = document.createElement("style"), host = document.createElement("div");
  style.textContent = readFileSync("src/main/styles.css", "utf8") + readFileSync("src/main/cards-data.css", "utf8");
  document.head.append(style);
  document.body.append(host);
  try {
    const single = data("stock");
    single.quotes.pop();
    host.append(draw("spending"), draw("balances"), draw("transactions"), draw("scores"), draw("stock", single), draw("stock"), draw("holdings"));
    const rows = host.querySelectorAll<HTMLElement>(".data-row, .stock-price[data-point], .data-toggle");
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const css = getComputedStyle(row);
      expect(css.userSelect, row.className).toBe("none");
      expect(parseFloat(css.paddingLeft), row.className).toBeGreaterThanOrEqual(6);
      expect(parseFloat(css.paddingRight), row.className).toBeGreaterThanOrEqual(6);
      expect([css.marginLeft, css.marginRight].some(value => parseFloat(value) < 0)).toBe(false);
    }
  } finally { host.remove(); style.remove(); }
});

test("stock opens the first symbol and switches its chart locally across all five ranges", () => {
  const root = draw("stock"), plain = formsPlainText(fence("stock"));
  expect(plain).toContain("Yahoo Finance");
  expect(plain).toContain("327.68");
  const rows = root.querySelectorAll<HTMLButtonElement>("[data-rich-act=card-detail]");
  expect([...rows].map(r => r.getAttribute("aria-expanded"))).toEqual(["true", "false"]);
  expect(root.querySelectorAll(".stock-spark")).toHaveLength(2);
  const pills = root.querySelectorAll<HTMLButtonElement>(".card-detail:not([hidden]) [data-range]");
  expect([...pills].map(p => p.textContent)).toEqual(["1D", "5D", "1M", "6M", "1Y"]);
  const charts = new Set<string>();
  for (const button of pills) {
    button.click();
    expect(button.getAttribute("aria-pressed")).toBe("true");
    charts.add(root.querySelector(".stock-chart polyline")!.getAttribute("points")!);
  }
  expect(charts.size).toBe(5);
  expect(root.textContent).toMatch(/▼.*▲/);
  expect(root.textContent).toContain("360.83");
  rows[1].click();
  expect(root.querySelectorAll(".card-detail")[1].hasAttribute("hidden")).toBe(false);
  const single = data("stock");
  single.quotes.pop();
  expect(draw("stock", single).querySelector(".rich-head")?.textContent).toContain("AAPL");
  single.quotes[0].series["1D"] = [1, null];
  expect(parseAnswerForm("stock", JSON.stringify(single))).toBeNull();
});

test("holdings open the position in place with cost, shares, value and return", () => {
  const root = draw("holdings");
  expect(root.textContent).toContain("396");
  const detail = root.querySelector<HTMLElement>(".card-detail")!;
  expect(detail.hidden).toBe(true);
  root.querySelector<HTMLButtonElement>("[data-rich-act=card-detail]")!.click();
  expect(detail.hidden).toBe(false);
  for (const s of ["220", "100", "2", "20", "10%"]) expect(detail.textContent).toContain(s);
  const invalid = data("holdings");
  invalid.rows[0].gain = 200;
  expect(parseAnswerForm("holdings", JSON.stringify(invalid))).toBeNull();
});

test("spending allows five filters, keeps shares of the whole and restores all rows", () => {
  const root = draw("spending");
  const pills = root.querySelectorAll<HTMLButtonElement>(".rich-head [data-category]");
  const visible = () => root.querySelectorAll(".spending-row:not([hidden])");
  expect(pills).toHaveLength(6);
  pills[0].click();
  expect(visible()).toHaveLength(1);
  expect(visible()[0].textContent).toContain("50%");
  expect(visible()[0].querySelector<HTMLElement>("i")!.style.width).toBe("50%");
  for (const pill of [...pills].slice(1)) pill.click();
  expect(visible()).toHaveLength(5);
  for (const pill of [...pills].slice(0, 5)) pill.click();
  expect(visible()).toHaveLength(6);
  const invalid = data("spending");
  invalid.rows[0].share = 110;
  expect(parseAnswerForm("spending", JSON.stringify(invalid))).toBeNull();
});

test("a tiny fractional position keeps its significant digits and rejects a changed total", () => {
  const form = { total: 0.0000011234, rows: [{ name: "Fund", symbol: "F", shares: 0.000001, avgCost: 1, value: 0.0000011234, gain: 0.0000001234, percent: 12.34 }] };
  expect(draw("holdings", form).textContent).toContain("0.0000011234");
  expect(parseAnswerForm("holdings", JSON.stringify({ ...form, total: 0.00000112 }))).toBeNull();
});

test("balances label signed accounts and escape every name", () => {
  const form = data("balances"), attack = '"><img src=x onerror="alert(1)"><script>x</script>';
  form.rows[0].name = attack;
  const root = draw("balances", form);
  expect(root.querySelector("img,script,[onerror]")).toBeNull();
  expect(root.textContent).toContain(attack);
  expect(root.textContent).toContain("-150");
  expect(formsPlainText(fence("balances"))).toContain("credit card");
  form.total++;
  expect(parseAnswerForm("balances", JSON.stringify(form))).toBeNull();
});

test("transactions group by day, mark income and show all after ten", () => {
  const root = draw("transactions");
  expect(root.querySelectorAll(".transaction-row:not([hidden])")).toHaveLength(10);
  expect(root.querySelectorAll(".transaction-day")).toHaveLength(4);
  expect(root.querySelector(".transaction-row")?.textContent).toContain("+");
  root.querySelector<HTMLButtonElement>("[data-rich-act=card-more]")!.click();
  expect(root.querySelectorAll(".transaction-row:not([hidden])")).toHaveLength(11);
  expect(root.querySelector("[data-rich-act=card-more]:not([hidden])")).toBeNull();
  const invalid = data("transactions");
  invalid.rows[0].date = "2025-02-29";
  expect(parseAnswerForm("transactions", JSON.stringify(invalid))).toBeNull();
});

test("scores show live and final games, local starts and only lazy ESPN logos with a fallback", () => {
  const form = data("scores"), root = draw("scores");
  expect(root.querySelector(".rich-head")?.textContent).toContain("NBA");
  for (const s of ["125", "119", "4:32", "Madison Square Garden", "New York Knicks"]) expect(root.textContent).toContain(s);
  const date = new Date(form.games[2].start);
  expect(root.querySelector("time")?.textContent).toBe(date.toLocaleString(getLocale(), { dateStyle: "medium", timeStyle: "short" }));
  const image = root.querySelector<HTMLImageElement>("img")!;
  expect(image.getAttribute("loading")).toBe("lazy");
  expect(image.getAttribute("referrerpolicy")).toBe("no-referrer");
  const box = image.parentElement!;
  image.dispatchEvent(new Event("error"));
  expect(box.querySelector("img")).toBeNull();
  expect(box.textContent).toBeTruthy();
  for (const bad of ["data:image/svg+xml,hi", "http://a.espncdn.com/x.png", "https://a.espncdn.com.evil.test/i/teamlogos/a.png", "https://a.espncdn.com/i/teamlogos/x.svg"]) {
    form.games[0].teams[0].logo = bad;
    expect(parseAnswerForm("scores", JSON.stringify(form))).toBeNull();
  }
});

test("a card's rows stand on the title's line, with a rounded wash that no hairline touches", () => {
  const css = readFileSync("src/main/message-rich.css", "utf8");
  const rows = ":is(.data-row, .data-item, .wx-day, .map-row, .trip-row, .shop-item)";
  expect(css).toContain(`.rich-form ${rows} { position: relative; border-radius: var(--r-item); }`);
  expect(css).toContain(".rich-form :is(.data-row, .data-item, .stock-price[data-point], .wx-days, .map-list, .shop-row, .trip-list) { margin-inline: calc(-1 * var(--sp-2)); }");
  expect(css).toContain(".rich-block.rich-form :is(.shop-rail, .shop-compare, .trip-rail, .trip-compare) { margin-inline: calc(-1 * var(--sp-4)); padding-inline: var(--sp-2); scroll-padding-inline: var(--sp-2); }");
  expect(css).toContain(":is(:hover, :hover + *)::before");
  for (const sheet of ["cards-data", "cards-shop", "cards-travel"]) {
    expect(readFileSync(`src/main/${sheet}.css`, "utf8")).not.toMatch(/\.(data-row|data-item|shop-item|trip-row)[^{]*\{[^}]*border-(top|inline-start):/);
  }
});

test("the pill that shows more stands a row's distance under the last row, its words on the rows' line", () => {
  const css = readFileSync("src/main/cards-data.css", "utf8");
  expect(css).toContain('.rich-form :is([data-rich-act="card-more"], .trip-more):not([hidden]) { display: flex; width: max-content; margin: var(--sp-2) 0 0 calc(-1 * var(--sp-2)); padding-inline: calc(var(--sp-2) - var(--hair)); }');
  expect(readFileSync("src/main/cards-travel.css", "utf8")).not.toContain(".trip-more {");
});

test("a label of two figures never breaks before its slash or before a hyphen that belongs to its word", () => {
  const original = getLocale();
  try {
    setLocale("de");
    const names = [...draw("stock").querySelectorAll(".data-stats dt")].map(node => node.textContent);
    expect(names).toContain("52-Wochen-Hoch\u00a0/\u00a0-Tief");
    expect(names).toContain("Tageshoch\u00a0/\u00a0-tief");
  } finally { setLocale(original); }
});
