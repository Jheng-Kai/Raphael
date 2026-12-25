// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";
import { messageClipboardHTML, messagePlainText, ownerMessageHTML, replyContentHTML, tableClipboardHTML, tablePlainText } from "./message-content";
import { mountRichContent, richScrollFollows, RICH_POINT, TASKS_KEY } from "./message-rich";
import { cellNumber, tableChart, tableCharts } from "./message-table";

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

afterEach(() => { document.body.replaceChildren(); tableCharts.clear(); localStorage.clear(); });

test("a number is read from the cell's shape alone: digits, one sign, grouped thousands, a decimal point, a percent", () => {
  expect(["988", "1,288", "-3.5", "+2", "12%", ".5", "1e3", "−4", "1 288"].map(cellNumber)).toEqual([988, 1288, -3.5, 2, 12, 0.5, 1000, -4, 1288]);
  expect(["2.2 km", "1,5", "12,34", "NT$100", "", "—", "v2", "1.2.3"].map(cellNumber)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
});

test("a table keeps the order it was written in: no column name can be pressed and nothing marks an order", () => {
  const root = mounted(TABLE);
  const heads = [...root.querySelectorAll<HTMLElement>(".message-table th")];
  expect(heads.map(head => head.textContent)).toEqual(["Gym", "Fee", "Distance"]);
  for (const head of heads) {
    expect(head.matches("[tabindex], [aria-sort], [data-col], [role], :has(button, svg)")).toBe(false);
    head.click();
  }
  expect(column(root)).toEqual(["Gym B", "Gym A", "Gym C"]);
  expect(root.querySelector(".message-table [aria-sort]")).toBeNull();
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

test("a table in a reply stands plain in its bubble: column names in the words' ink, grey cells, rows parted by hairlines, no frame, no column lines", () => {
  const root = mounted(TABLE);
  const head = root.querySelector<HTMLElement>(".message-table > .rich-head")!;
  expect(head.querySelector("span")).toBeNull();
  expect(head.textContent).toBe("");
  expect([...head.querySelectorAll("[data-rich-act]")].map(button => button.getAttribute("data-rich-act"))).toEqual(["table-chart", "copy-table"]);
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "message-rich.css"), "utf8");
  expect(root.querySelector(".ans > .message-text > .message-table")).not.toBeNull();
  expect(css).toContain(".message-table th { color: var(--text); font-weight: var(--weight-medium); }");
  expect(css).toContain(".message-table td { color: var(--text-2); }");
  expect(css).toMatch(/\.ans \.message-text \.rich-block:is\(\.message-table, [^{]*\{ padding: 0; border: 0; border-radius: 0; background: transparent; overflow: visible; \}/);
  expect(css).toContain(".message-table th, .message-table td { padding: var(--sp-2); vertical-align: top; overflow-wrap: break-word; border-bottom: var(--hair) solid var(--line); }");
  expect(css).not.toContain("border-inline-end: 1px solid var(--line)");
});

test("a table's icons take no row: they lie over its corner, shown under the pointer or with the keyboard, and stand in a row only above its chart or on a touch screen", () => {
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "message-rich.css"), "utf8");
  const resting = '.message-table > .rich-head:not(:has([aria-pressed="true"]))';
  expect(css).toMatch(/\.message-table \{ position: relative; \}/);
  const rule = css.slice(css.indexOf(`:where(${resting}`)).split("}")[0]!;
  for (const part of ["position: absolute;", "inset: var(--sp-1) var(--sp-1) auto auto;", "background: var(--panel);", "opacity: 0;"]) expect(rule).toContain(part);
  expect(css).toContain(`${resting} { right: 0; min-height: var(--h-menu); }`);
  expect(css).toContain(":is(.message-table, .message-code):is(:hover, :has(:focus-visible)) > .rich-head { opacity: 1; }");
  expect(css).toContain("@media (hover: none) { :is(.message-table, .message-code) > .rich-head { position: static; opacity: 1; } }");
  expect(css).not.toMatch(/\.message-table [^{]*\[aria-pressed="true"\][^{]*\{[^}]*justify-content/);
  expect(css).toContain(".rich-head > div:only-child { margin-inline-start: auto; }");
  expect(css).toContain(".ans .message-text .message-code:not(.message-diagram) > .rich-head > .rich-language { display: none; }");
  expect(css).toContain(".ans:has(.message-table:not(details:not([open]) .message-table)) { width: var(--reply-width, 100%); }");
  expect(mounted(TABLE).querySelector('.message-table > .rich-head [data-rich-act="table-chart"]')).not.toBeNull();
  expect(mounted("| A | B |\n| - | - |\n| x | y |").querySelector('.message-table > .rich-head [data-rich-act="copy-table"]')).not.toBeNull();
});

test("a table with seven short columns stays compact instead of reserving a fixed width per column", () => {
  const root = mounted("| A | B | C | D | E | F | G |\n| - | - | - | - | - | - | - |\n| 1 | 2 | 3 | 4 | 5 | 6 | 7 |");
  const table = root.querySelector<HTMLTableElement>(".message-table .rich-scroll > table")!;
  expect(table.querySelectorAll("td.short")).toHaveLength(7);
  expect(table.style.minWidth).toBe("");
  expect(table.querySelectorAll("tr:has(> :not(.short)) > .short")).toHaveLength(0);
});

test("long text columns keep room for several words while short labels stay compact and overflow scrolls inside the table card", () => {
  const row = "| 1 | 清晨出門前記得先確認整天的降雨機率 | 雨勢最明顯的時段在下午三點之後 |";
  const root = mounted("| # | 建議 | 原因 |\n| --- | --- | --- |\n" + row);
  const card = root.querySelector(".message-text > .message-table")!;
  expect([...card.querySelectorAll(".rich-scroll > table tr")].map(tr =>
    [...tr.children].map(cell => cell.classList.contains("short")))).toEqual([[true, false, false], [true, false, false]]);
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "message-rich.css"), "utf8");
  expect(css).toContain(".message-table :is(th, td):not(.short) { min-width: 6em; }");
  expect(css).toContain(".ans .message-table tr:has(> :not(.short)) > .short { width: 1%; }");
  expect(css).not.toContain("100cqi - 82px");
  expect(css).not.toMatch(/\.rich-head > div \{[^}]*margin-inline-end: calc\(-/);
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

test("two identical tables, in one reply or in two, keep their own chart when drawn again", async () => {
  const root = mounted(`${TABLE}\n\nBetween.\n\n${TABLE}`);
  root.insertAdjacentHTML("beforeend", turn(TABLE, 2));
  const tables = (): HTMLElement[] => [...root.querySelectorAll<HTMLElement>(".message-table")];
  const charted = (): boolean[] => tables().map(table => !table.querySelector<HTMLElement>(".table-chart")!.hidden);
  tables()[1]!.querySelector<HTMLButtonElement>('[data-rich-act="table-chart"]')!.click();
  root.innerHTML = turn(`${TABLE}\n\nBetween.\n\n${TABLE}`) + turn(TABLE, 2); await frame();
  expect(charted()).toEqual([false, true, false]);
  tables()[2]!.querySelector<HTMLButtonElement>('[data-rich-act="table-chart"]')!.click();
  root.innerHTML = turn(`${TABLE}\n\nBetween.\n\n${TABLE}`) + turn(TABLE, 2); await frame();
  expect(charted()).toEqual([false, true, true]);
});

test("a cell is read as it is drawn, so marks that stay on screen keep labels apart and numbers inexact", () => {
  const root = mounted("| Plan | Fee | About |\n| --- | --- | --- |\n| Plan_A | 2 | ~100 |\n| PlanA | 1 | 200 |\n| **Plan B** | 3 | 300 |");
  expect([...root.querySelectorAll(".table-chart rect title")].map(title => title.textContent)).toEqual(["Fee · Plan_A: 2", "Fee · PlanA: 1", "Fee · Plan B: 3"]);
  expect([...root.querySelectorAll(".table-chart .chart-key")].map(key => key.textContent)).toEqual(["Fee"]);
});

test("only a table that has a whole column of numbers and two to twenty-four rows offers the chart, of its first such column", () => {
  expect(tableChart(["a", "b"], [["x", "y"], ["z", "w"]])).toBeNull();
  expect(tableChart(["a", "b"], [["x", "1"]])).toBeNull();
  expect(tableChart(["a", "b"], Array.from({ length: 25 }, (_, i) => [`r${i}`, String(i)]))).toBeNull();
  expect(tableChart(["n", "m"], [["1", "2"], ["3", "4"]])!.labels).toEqual(["1", "2"]);
  const rows = [["x", "1", "200", "3"], ["y", "4", "500", "6"]];
  expect(tableChart(["Name", "A", "B", "C"], rows)!.series.map(series => series.name)).toEqual(["A"]);
  expect(replyContentHTML("| a | b |\n| --- | --- |\n| x | y |\n| z | w |")).not.toContain("table-chart");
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
  expect([...card.querySelectorAll(".ans > .message-text > :not(.rich-block)")].map(words => words.textContent)).toEqual(["Before you go:"]);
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

test("a chart belongs to its version, segment and message when the same table recurs", async () => {
  const root = document.body.appendChild(document.createElement("div"));
  const draw = (version: number, seq: number) => {
    root.innerHTML = ["turn:8", "turn:8:after:9"].map(key =>
      '<li class="tn" data-id="8" data-version="' + version + '" data-key="' + key + '"><div data-seq="' + seq + '">' + replyContentHTML(TABLE) + '</div></li>').join("");
  };
  draw(1, 2); mountRichContent(root);
  root.querySelectorAll<HTMLButtonElement>('[data-rich-act="table-chart"]')[1]!.click();
  for (const [version, seq, visible] of [[2, 2, false], [1, 3, false], [1, 2, true]] as const) {
    draw(version, seq); await frame();
    expect([...root.querySelectorAll<HTMLElement>(".table-chart")].map(chart => !chart.hidden)).toEqual([false, visible]);
  }
});

test("ticks follow the rendered tasks through a disclosure, a quote and a table cell", () => {
  const table = "<table><tr><td>Items</td><td><details><summary>More</summary>\n\n- [ ] Blue\n- [x] Red\n</details></td></tr></table>";
  const source = ["<details><summary>Start</summary>\n\n- [ ] First\n</details>", "> - [x] Second", table, "- [ ] Last"].join("\n\n");
  const root = mounted(source);
  const boxes = root.querySelectorAll("input");
  expect(boxes).toHaveLength(5);
  for (const box of [...boxes].slice(0, 4)) box.click();
  const plain = messagePlainText(source, true, undefined, false, root);
  expect(plain.match(/\[[ x]\] \w+/g)).toEqual(["[x] First", "[ ] Second", "[x] Blue", "[ ] Red", "[ ] Last"]);
  expect(plain).not.toMatch(/<details|<table/);
  const copy = document.createElement("div");
  copy.innerHTML = messageClipboardHTML(source, root);
  expect([...copy.querySelectorAll("input")].map(box => box.checked)).toEqual([true, false, true, false, false]);
  const block = root.querySelector(".message-table")!;
  expect(tablePlainText("| A | B |\n| --- | --- |\n| Row | |")).toBe("A\tB\nRow\t");
  expect(tablePlainText(table, block)).toBe("Items\tMore - [x] Blue - [ ] Red");
  copy.innerHTML = tableClipboardHTML(table, block);
  expect([...copy.querySelectorAll("input")].map(box => box.checked)).toEqual([true, false]);
});

test("only the box of an enabled checklist suppresses text selection", () => {
  const root = mounted("- [ ] First\n- [x] Second");
  const label = root.querySelector<HTMLElement>(".message-task > span")!;
  const box = root.querySelector("input")!;
  expect(box.disabled).toBe(false);
  const sheet = document.createElement("style");
  sheet.textContent = readFileSync("src/main/message-rich.css", "utf8").replace(/\r\n/g, "\n");
  root.append(sheet);
  expect(getComputedStyle(label.parentElement!).userSelect).not.toBe("none");
  expect(getComputedStyle(label).userSelect).not.toBe("none");
  expect(getComputedStyle(box).userSelect).toBe("none");
  label.click();
  expect(box.checked).toBe(false);
  box.click();
  expect(box.checked).toBe(true);
});
