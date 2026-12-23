// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";
import { messagePlainText, ownerMessageHTML, replyContentHTML } from "./message-content";
import { mountRichContent, richScrollFollows, RICH_POINT, TASKS_KEY } from "./message-rich";
import { cellNumber, nextSort, sortedOrder, tableChart, tableCharts, tableSorts } from "./message-table";

const frame = async (): Promise<void> => { await Promise.resolve(); await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(undefined)))); };
const TABLE = "| Gym | Fee | Distance |\n| --- | ---: | --- |\n| Gym B | 988 | 2.2 km |\n| Gym A | 1,288 | 0.7 km |\n| Gym C | 1680 | 3.4 km |";
const turn = (text: string, id = 1): string => `<li class="tn" data-id="${id}"><div class="chat-message" data-reply="true">${replyContentHTML(text)}</div></li>`;
const mounted = (text: string): HTMLElement => {
  const root = document.createElement("div"); document.body.append(root);
  root.innerHTML = turn(text);
  mountRichContent(root);
  return root;
};
const column = (root: HTMLElement, col = 0): string[] => [...root.querySelectorAll("tbody tr")].map(row => row.querySelectorAll("td")[col]!.textContent!);

afterEach(() => { document.body.replaceChildren(); tableSorts.clear(); tableCharts.clear(); localStorage.clear(); });

test("a number is read from the cell's shape alone: digits, one sign, grouped thousands, a decimal point, a percent", () => {
  expect(["988", "1,288", "-3.5", "+2", "12%", ".5", "1e3", "−4", "1 288"].map(cellNumber)).toEqual([988, 1288, -3.5, 2, 12, 0.5, 1000, -4, 1288]);
  expect(["2.2 km", "1,5", "12,34", "NT$100", "", "—", "v2", "1.2.3"].map(cellNumber)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
});

test("a column sorts up, then down, then back to the written order, numbers by value and words naturally", () => {
  const rows = [["b", "10"], ["a", "9"], ["c", "100"]];
  expect(sortedOrder(rows, { col: 1, dir: "ascending" })).toEqual([1, 0, 2]);
  expect(sortedOrder(rows, { col: 1, dir: "descending" })).toEqual([2, 0, 1]);
  expect(sortedOrder([["item 10"], ["item 9"]], { col: 0, dir: "ascending" })).toEqual([1, 0]);
  expect(nextSort(undefined, 1)).toEqual({ col: 1, dir: "ascending" });
  expect(nextSort({ col: 1, dir: "ascending" }, 1)).toEqual({ col: 1, dir: "descending" });
  expect(nextSort({ col: 1, dir: "descending" }, 1)).toBeUndefined();
  expect(nextSort({ col: 1, dir: "descending" }, 0)).toEqual({ col: 0, dir: "ascending" });
});

test("pressing a column's name sorts the table, marks the column, and the order survives the reply being drawn again", async () => {
  const root = mounted(TABLE);
  const head = (col: number): HTMLElement => root.querySelector<HTMLElement>(`th[data-col="${col}"]`)!;
  expect(head(1).tabIndex).toBe(0);
  head(1).click();
  expect(column(root, 1)).toEqual(["988", "1,288", "1680"]);
  expect(head(1).getAttribute("aria-sort")).toBe("ascending");
  head(1).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(column(root, 1)).toEqual(["1680", "1,288", "988"]);
  expect(head(1).getAttribute("aria-sort")).toBe("descending");
  root.innerHTML = turn(TABLE); await frame();
  expect(column(root, 1)).toEqual(["1680", "1,288", "988"]);
  expect(head(1).getAttribute("aria-sort")).toBe("descending");
  head(0).click();
  expect(column(root)).toEqual(["Gym A", "Gym B", "Gym C"]);
  expect(head(1).hasAttribute("aria-sort")).toBe(false);
  head(0).click(); head(0).click();
  expect(column(root)).toEqual(["Gym B", "Gym A", "Gym C"]);
});

test("a table with a column of numbers can be shown as a bar chart of that column, labelled by its words, and back", async () => {
  const root = mounted(TABLE);
  const toggle = root.querySelector<HTMLButtonElement>('.message-table .rich-head [data-rich-act="table-chart"]')!;
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  expect(root.querySelector<HTMLElement>(".table-chart")!.hidden).toBe(true);
  toggle.click();
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  expect(root.querySelector<HTMLElement>(".rich-scroll")!.hidden).toBe(true);
  expect(root.querySelector<HTMLElement>(".table-chart")!.hidden).toBe(false);
  expect([...root.querySelectorAll(".table-chart rect title")].map(title => title.textContent)).toEqual(["Fee · Gym B: 988", "Fee · Gym A: 1288", "Fee · Gym C: 1680"]);
  root.innerHTML = turn(TABLE); await frame();
  expect(root.querySelector<HTMLElement>(".table-chart")!.hidden).toBe(false);
  const seen: string[] = [];
  root.addEventListener(RICH_POINT, event => seen.push((event as CustomEvent<{ label: string }>).detail.label));
  root.querySelector(".table-chart rect")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  expect(seen).toEqual(["Gym B"]);
  root.querySelector<HTMLButtonElement>('[data-rich-act="table-chart"]')!.click();
  expect(root.querySelector<HTMLElement>(".rich-scroll")!.hidden).toBe(false);
});

test("a table in a reply is a card with quiet column names, rows parted by hairlines and no column lines, only its chart and copy icons above", () => {
  const root = mounted(TABLE);
  const head = root.querySelector<HTMLElement>(".message-table > .rich-head")!;
  expect(head.querySelector("span")).toBeNull();
  expect(head.textContent).toBe("");
  expect([...head.querySelectorAll("[data-rich-act]")].map(button => button.getAttribute("data-rich-act"))).toEqual(["table-chart", "copy-table"]);
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "message-rich.css"), "utf8");
  expect(css).toContain(".message-table th { color: var(--text-2); font-size: var(--fs-xs); font-weight: var(--weight-regular); }");
  expect(css).toContain(".message-table th, .message-table td { padding: var(--sp-2) var(--sp-3); vertical-align: top; overflow-wrap: break-word; border-bottom: 1px solid var(--line); }");
  expect(css).not.toContain("border-inline-end: 1px solid var(--line)");
});

test("a table with no chart to switch to keeps no empty row for Copy: it lies over the corner, shown under the pointer, with the focus or on a touch screen", () => {
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "message-rich.css"), "utf8");
  const alone = '.message-table > .rich-head:not(:has([data-rich-act="table-chart"]))';
  expect(css).toMatch(/\.message-table \{ position: relative; \}/);
  const rule = css.slice(css.indexOf(`${alone} {`)).split("}")[0]!;
  for (const part of ["position: absolute;", "inset: var(--sp-1) var(--sp-1) auto auto;", "background: var(--panel);", "opacity: 0;"]) expect(rule).toContain(part);
  expect(css.indexOf(".message-table:is(:hover, :focus-within) > .rich-head { opacity: 1; }")).toBeGreaterThan(css.indexOf(`${alone} {`));
  expect(css).toContain(`@media (hover: none) { ${alone} { opacity: 1; } }`);
  expect(mounted(TABLE).querySelector('.message-table > .rich-head [data-rich-act="table-chart"]')).not.toBeNull();
  expect(mounted("| A | B |\n| - | - |\n| x | y |").querySelector('.message-table > .rich-head [data-rich-act="copy-table"]')).not.toBeNull();
});

test("a table with seven short columns stays compact instead of reserving a fixed width per column", () => {
  const root = mounted("| A | B | C | D | E | F | G |\n| - | - | - | - | - | - | - |\n| 1 | 2 | 3 | 4 | 5 | 6 | 7 |");
  const table = root.querySelector<HTMLTableElement>(".message-table .rich-scroll > table")!;
  expect(table.querySelectorAll("td.short")).toHaveLength(7);
  expect(table.style.minWidth).toBe("");
});

test("long text columns keep room for several words while short labels stay compact and overflow scrolls inside the table card", () => {
  const row = "| 1 | 清晨出門前記得先確認整天的降雨機率 | 雨勢最明顯的時段在下午三點之後 |";
  const root = mounted("| # | 建議 | 原因 |\n| --- | --- | --- |\n" + row);
  const card = root.querySelector(".chat-message > .message-table")!;
  expect([...card.querySelectorAll(".rich-scroll > table tr")].map(tr =>
    [...tr.children].map(cell => cell.classList.contains("short")))).toEqual([[true, false, false], [true, false, false]]);
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "message-rich.css"), "utf8");
  expect(css).toContain(".message-table :is(th, td):not(.short) { min-width: 12em; }");
  expect(css).toContain(".chat-message > .rich-block.message-table:has(> .rich-scroll:not([hidden])) { width: fit-content; min-width: var(--reply-width, 0px); }");
  expect(css).not.toMatch(/\.rich-head > div \{[^}]*margin-inline-end: calc\(-/);
  expect(css).toContain('.message-table .rich-head > div:has([data-rich-act="table-chart"]) { flex: 1; justify-content: space-between; }');
  expect(css).toContain(".message-table .short { word-break: keep-all; }");
  expect(css).toContain(".rich-scroll { overflow-x: auto; max-width: 100%; }");
});

test("switching a table to a taller chart holds the reading position until the bottom returns", () => {
  const root = mounted(TABLE);
  const chart = root.querySelector<HTMLElement>(".table-chart")!;
  const toggle = root.querySelector<HTMLButtonElement>('[data-rich-act="table-chart"]')!;
  let top = 200;
  Object.defineProperties(root, {
    clientHeight: { get: () => 600 },
    scrollHeight: { get: () => chart.hidden ? 800 : 805 },
    scrollTop: { get: () => top, set: value => { top = Math.min(value, root.scrollHeight - root.clientHeight); } },
  });
  expect(richScrollFollows(root)).toBe(true);
  toggle.click();
  expect(chart.hidden).toBe(false);
  expect(root.scrollTop).toBe(200);
  expect(richScrollFollows(root)).toBe(false);
  toggle.click();
  expect(chart.hidden).toBe(true);
  expect(root.scrollTop).toBe(200);
  expect(richScrollFollows(root)).toBe(true);
});

test("the chart follows the table's order once a column is sorted, and shows the sorted column of numbers", () => {
  const root = mounted(TABLE);
  root.querySelector<HTMLElement>('th[data-col="1"]')!.click();
  root.querySelector<HTMLElement>('th[data-col="1"]')!.click();
  expect([...root.querySelectorAll(".table-chart rect title")].map(title => title.textContent)).toEqual(["Fee · Gym C: 1680", "Fee · Gym A: 1288", "Fee · Gym B: 988"]);
  const two = mounted("| Gym | Fee | Km |\n| --- | --- | --- |\n| A | 988 | 2.2 |\n| B | 1288 | 0.7 |");
  expect([...two.querySelectorAll(".table-chart .chart-key")].map(key => key.textContent)).toEqual(["Fee"]);
  two.querySelector<HTMLElement>('th[data-col="2"]')!.click();
  expect([...two.querySelectorAll(".table-chart .chart-key")].map(key => key.textContent)).toEqual(["Km"]);
  expect([...two.querySelectorAll(".table-chart rect title")].map(title => title.textContent)).toEqual(["Km · B: 0.7", "Km · A: 2.2"]);
});

test("two identical tables, in one reply or in two, keep their own order and chart when drawn again", async () => {
  const root = mounted(`${TABLE}\n\nBetween.\n\n${TABLE}`);
  root.insertAdjacentHTML("beforeend", turn(TABLE, 2));
  const tables = (): HTMLElement[] => [...root.querySelectorAll<HTMLElement>(".message-table")];
  const fees = (table: HTMLElement): string[] => [...table.querySelectorAll("tbody tr")].map(row => row.querySelectorAll("td")[1]!.textContent!);
  const charted = (): boolean[] => tables().map(table => !table.querySelector<HTMLElement>(".table-chart")!.hidden);
  tables()[0]!.querySelector<HTMLElement>('th[data-col="0"]')!.click();
  tables()[1]!.querySelector<HTMLButtonElement>('[data-rich-act="table-chart"]')!.click();
  root.innerHTML = turn(`${TABLE}\n\nBetween.\n\n${TABLE}`) + turn(TABLE, 2); await frame();
  expect(tables().map(fees)).toEqual([["1,288", "988", "1680"], ["988", "1,288", "1680"], ["988", "1,288", "1680"]]);
  expect(tables().map(table => table.querySelector("th[aria-sort]")?.getAttribute("data-col") ?? null)).toEqual(["0", null, null]);
  expect(charted()).toEqual([false, true, false]);
  tables()[2]!.querySelector<HTMLElement>('th[data-col="1"]')!.click(); tables()[2]!.querySelector<HTMLElement>('th[data-col="1"]')!.click();
  root.innerHTML = turn(`${TABLE}\n\nBetween.\n\n${TABLE}`) + turn(TABLE, 2); await frame();
  expect(tables().map(fees)).toEqual([["1,288", "988", "1680"], ["988", "1,288", "1680"], ["1680", "1,288", "988"]]);
  expect(charted()).toEqual([false, true, false]);
});

test("a cell is read as it is drawn, so marks that stay on screen keep labels apart and numbers inexact, before and after a sort", async () => {
  const text = "| Plan | Fee | About |\n| --- | --- | --- |\n| Plan_A | 2 | ~100 |\n| PlanA | 1 | 200 |\n| **Plan B** | 3 | 300 |";
  const root = mounted(text);
  const bars = (): (string | null)[] => [...root.querySelectorAll(".table-chart rect title")].map(title => title.textContent);
  expect(bars()).toEqual(["Fee · Plan_A: 2", "Fee · PlanA: 1", "Fee · Plan B: 3"]);
  root.querySelector<HTMLElement>('th[data-col="2"]')!.click();
  expect([...root.querySelectorAll(".table-chart .chart-key")].map(key => key.textContent)).toEqual(["Fee"]);
  root.querySelector<HTMLElement>('th[data-col="1"]')!.click();
  expect(bars()).toEqual(["Fee · PlanA: 1", "Fee · Plan_A: 2", "Fee · Plan B: 3"]);
  root.innerHTML = turn(text); await frame();
  expect(bars()).toEqual(["Fee · PlanA: 1", "Fee · Plan_A: 2", "Fee · Plan B: 3"]);
});

test("only a table that has a whole column of numbers and two to twenty-four rows offers the chart, and one row or HTML rows do not sort", () => {
  expect(tableChart(["a", "b"], [["x", "y"], ["z", "w"]])).toBeNull();
  expect(tableChart(["a", "b"], [["x", "1"]])).toBeNull();
  expect(tableChart(["a", "b"], Array.from({ length: 25 }, (_, i) => [`r${i}`, String(i)]))).toBeNull();
  expect(tableChart(["n", "m"], [["1", "2"], ["3", "4"]])!.labels).toEqual(["1", "2"]);
  const rows = [["x", "1", "200", "3"], ["y", "4", "500", "6"]];
  expect(tableChart(["Name", "A", "B", "C"], rows)!.series.map(series => series.name)).toEqual(["A"]);
  expect(tableChart(["Name", "A", "B", "C"], rows, 2)!.series).toEqual([{ name: "B", values: [200, 500] }]);
  expect(tableChart(["Name", "A", "B", "C"], rows, 0)!.series.map(series => series.name)).toEqual(["A"]);
  expect(replyContentHTML("| a | b |\n| --- | --- |\n| x | y |\n| z | w |")).not.toContain("table-chart");
  expect(replyContentHTML("| a | b |\n| --- | --- |\n| x | 1 |")).not.toContain("data-col");
});

test("a checklist in a reply can be ticked and is remembered for that reply when it is drawn again, and the owner's own list stays read-only", async () => {
  const text = "- [ ] Passport\n- [x] Charger\n- [ ] Yen";
  const root = document.createElement("div"); document.body.append(root);
  const reply = (): string => `<li class="tn" data-id="7"><div class="chat-message" data-reply="true" data-seq="0"><div class="ans"><div class="message-text">${replyContentHTML(text)}</div></div></div></li>`;
  root.innerHTML = reply();
  mountRichContent(root);
  const boxes = (): HTMLInputElement[] => [...root.querySelectorAll<HTMLInputElement>(".message-task > input")];
  expect(boxes().map(box => box.disabled)).toEqual([false, false, false]);
  boxes()[0]!.click(); boxes()[1]!.click();
  expect(JSON.parse(localStorage.getItem(TASKS_KEY)!)).toEqual({ "7:0:0": true, "7:0:1": false });
  root.innerHTML = reply(); await frame();
  expect(boxes().map(box => box.checked)).toEqual([true, false, false]);
  const owner = document.createElement("li"); owner.className = "tn"; owner.dataset.id = "8";
  owner.innerHTML = `<div class="chat-message"><div class="bubble">${ownerMessageHTML(text, "", [])}</div></div>`;
  root.append(owner); await frame();
  expect([...owner.querySelectorAll<HTMLInputElement>("input")].map(box => box.disabled)).toEqual([true, true, true]);
});

test("two or more tasks in a row are drawn as their own checklist card, while a lone task or a task inside a longer list stays in the words", () => {
  const card = mounted("Before you go:\n- [ ] Passport\n- [x] Charger");
  const tasks = card.querySelector<HTMLElement>(".rich-block.message-tasks")!;
  expect([...tasks.querySelectorAll("li.message-task")].map(item => [item.textContent, item.querySelector("input")!.checked])).toEqual([["Passport", false], ["Charger", true]]);
  expect(card.querySelector(".ans")!.textContent).toBe("Before you go:");
  expect(mounted("- [ ] Only one").querySelector(".message-tasks")).toBeNull();
  expect(mounted("- Milk\n- [ ] Eggs\n- [ ] Bread").querySelector(".message-tasks")).toBeNull();
  expect(mounted("- [ ] Eggs\n- [ ] Bread\n- Milk").querySelector(".message-tasks")).toBeNull();
  expect(messagePlainText("Before you go:\n- [ ] Passport\n- [x] Charger", true)).toBe("Before you go:\n- [ ] Passport\n- [x] Charger");
});

test("a tick belongs to the version of the reply it was made in, an earlier version shows its ticks read-only, and a side thread's checklist can be ticked", async () => {
  const text = "- [ ] Kyoto hotel\n- [ ] Osaka hotel";
  const root = document.createElement("div"); document.body.append(root);
  const reply = (version: string): string => `<li class="tn" data-id="7"${version}><div class="chat-message" data-reply="true" data-seq="0">${replyContentHTML(text)}</div></li>`;
  const boxes = (scope: HTMLElement): HTMLInputElement[] => [...scope.querySelectorAll<HTMLInputElement>(".message-task > input")];
  root.innerHTML = reply(' data-version="2"'); mountRichContent(root);
  boxes(root)[0]!.click();
  expect(JSON.parse(localStorage.getItem(TASKS_KEY)!)).toEqual({ "7:0@2:0": true });
  root.innerHTML = reply(' data-version="1" data-earlier'); await frame();
  expect(boxes(root).map(box => [box.checked, box.disabled])).toEqual([[false, true], [false, true]]);
  root.innerHTML = reply(' data-version="2"'); await frame();
  expect(boxes(root).map(box => [box.checked, box.disabled])).toEqual([[true, false], [false, false]]);
  const side = document.createElement("div"); document.body.append(side);
  side.innerHTML = `<li class="tn" data-side-message="41"><div class="ra"><div class="ra-body"><div class="chat-message">${replyContentHTML(text)}</div></div></div></li>`;
  mountRichContent(side);
  expect(boxes(side).map(box => box.disabled)).toEqual([false, false]);
  boxes(side)[1]!.click();
  expect((JSON.parse(localStorage.getItem(TASKS_KEY)!) as Record<string, boolean>)["room:41::1"]).toBe(true);
});

test("the remembered ticks keep only the most recent five hundred", async () => {
  const many = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`old:${i}`, true]));
  localStorage.setItem(TASKS_KEY, JSON.stringify(many));
  const root = document.createElement("div"); document.body.append(root);
  root.innerHTML = `<li class="tn" data-id="9"><div class="chat-message" data-reply="true"><div class="message-text">${replyContentHTML("- [ ] One")}</div></div></li>`;
  mountRichContent(root);
  root.querySelector<HTMLInputElement>(".message-task > input")!.click();
  const kept = JSON.parse(localStorage.getItem(TASKS_KEY)!) as Record<string, boolean>;
  expect(Object.keys(kept)).toHaveLength(500);
  expect(kept["old:0"]).toBeUndefined();
  expect(kept["9::0"]).toBe(true);
});
