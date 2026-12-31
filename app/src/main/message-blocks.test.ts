// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { setLocale } from "./i18n";
import { findTexts, markFindRuns } from "./conversation-find-text";
import { chartSVG } from "./message-forms";
import { continuesRoomMessage } from "./room-message";
import type { AgentTurn, RoomMessage } from "./types";
import { emptyTimelineState, pendingTurnHTML, turnHTML, type TurnLook } from "./timeline";
import { messageClipboardHTML, messageHTML, messagePlainText, ownerMessageHTML, messageUrls, parseMessageBlocks, replyTextParts, rememberedUrls, replyContentHTML, tablePlainText } from "./message-content";

const table = '| Name | Value | Notes |\n| :--- | :---: | ---: |\n| **Alpha** | `a|b` | [site](https://example.com) |\n| <img src=x onerror=alert(1)> | a\\|b | 中文長句 |';
test("typed replies preserve order: words, tables and code run on in one bubble, and a diagram and a picture stand between bubbles", () => {
  const source = `Before\n\n${table}\n\nAfter\n\n\`\`\`bash\necho hello\n\`\`\`\n\n\`\`\`mermaid\nflowchart LR\nA-->B\n\`\`\`\n![preview](https://images.example/a.png?secret=synthetic)\nDone`;
  const blocks = parseMessageBlocks(source);
  expect(blocks.map(block => block.type)).toEqual(["text", "table", "text", "code", "diagram", "image", "text"]);
  const el = document.createElement("div"); el.innerHTML = replyContentHTML(source);
  expect([...el.children].map(node => node.className)).toEqual(["ans", "rich-block message-code message-diagram", "rich-block message-image", "ans"]);
  expect([...el.querySelectorAll(".ans > .message-text > .rich-block")].map(node => node.className)).toEqual(["rich-block message-table", "rich-block message-code"]);
  expect(el.querySelectorAll(".message-table th")).toHaveLength(3);
  expect([...el.querySelectorAll("th")].map(cell => cell.className)).toEqual(["align-left", "align-center short", "align-right short"]);
  expect(el.querySelector("td code")?.textContent).toBe("a|b");
  expect(el.querySelectorAll(".message-table strong, .message-table a")).toHaveLength(2);
  expect(el.querySelector("img,script,[onerror]")).toBeNull();
  expect(el.textContent).toContain("<img src=x onerror=alert(1)>");
  expect(el.querySelector("[src]")).toBeNull();
  expect(messageUrls(source)).toEqual(["https://example.com/"]);
  expect(messagePlainText(source, true)).toContain(table);
  expect(messagePlainText(source, true)).toContain("flowchart LR\nA-->B");
  expect(tablePlainText(table)).toContain("Alpha\ta|b\tsite (https://example.com/)");
});

test("a table column of short words keeps them on one line, counted as shown, and a column with long text wraps", () => {
  const review = "| # | 等級 | 位置 | 問題 |\n| --- | --- | --- | --- |\n| 1 | 🟠 MUST（資安） | [報告](https://example.com/a/very/long/path/to/report.md) | 範例把動態 JSON 值放在 shell 單引號裡，只教人做 JSON 跳脫。 |\n| 2 | 🟡 SHOULD | `report.md:80` | 附件路徑直接塞進 Python 原始碼的雙引號字串。 |";
  const el = document.createElement("div"); el.innerHTML = replyContentHTML(review);
  const shortColumns = [...el.querySelectorAll("thead th")].map(cell => cell.classList.contains("short"));
  expect(shortColumns).toEqual([true, true, true, false]);
  for (const row of el.querySelectorAll("tbody tr")) {
    expect([...row.children].map(cell => cell.classList.contains("short"))).toEqual(shortColumns);
  }
});

test("a finished reply drawn again follows the language and the search, and recalls its addresses", () => {
  const source = `Sample word\n\n${table}`;
  setLocale("en");
  const english = replyContentHTML(source), found = replyContentHTML(source, "Sample");
  expect(replyContentHTML(source)).toBe(english);
  expect(found).not.toBe(english);
  expect(found).toContain("<mark");
  setLocale("zh-TW");
  expect(replyContentHTML(source)).not.toBe(english);
  const urls = "See https://example.com/a and https://example.com/b";
  expect(rememberedUrls(urls)).toEqual(messageUrls(urls));
  expect(rememberedUrls(urls)).toEqual(["https://example.com/a", "https://example.com/b"]);
  expect(rememberedUrls("No address")).toEqual([]);
});

test("an unclosed fence keeps its source and a table needs neither a row nor a last newline", () => {
  const unclosed = parseMessageBlocks('Intro\n```mermaid\nflowchart LR\nA-->');
  expect(unclosed[1]).toMatchObject({ type: "diagram", source: "flowchart LR\nA-->" });
  expect(replyContentHTML('```mermaid\nflowchart LR\nA-->B\n```')).not.toContain('rich-language">mermaid<');
  for (const text of ["| A | B |\n| --- | --- |", "| A | B |\n| --- | --- |\n", "| A | B |\n| --- | --- |\n| cut", "| A | B |\n| --- | --- |\n| final | row |"]) {
    expect(parseMessageBlocks(text).map(block => block.type), text).toEqual(["table"]);
  }
});

test("headings, quotes, rules, tasks and nested lists remain escaped text inside a bubble", () => {
  const el = document.createElement("div");
  el.innerHTML = replyContentHTML('# Heading\n\n> Quoted **text**\n\n---\n\n- [x] Done\n  - nested\n- [ ] Next\n\n~~old~~ <script>bad()</script>', "nested");
  expect(el.querySelector(".ans h1")?.textContent).toBe("Heading");
  expect(el.querySelector("blockquote strong")?.textContent).toBe("text");
  expect(el.querySelector("hr")).not.toBeNull();
  expect(el.querySelector("ul ul li mark")?.textContent).toBe("nested");
  expect(el.querySelectorAll('input[type="checkbox"]:disabled')).toHaveLength(2);
  expect(el.querySelector("del")?.textContent).toBe("old");
  expect(el.querySelector("script")).toBeNull();
  expect(messageHTML(table, "Alpha", true)).toContain("<mark>Alpha</mark>");
});

test("owner messages retain literal Markdown and never gain rich cards", () => {
  const el = document.createElement("div"); el.innerHTML = messageHTML(table + '\n![alt](https://example.com/a.png)');
  expect(el.querySelector("table,img,.rich-block,strong")).toBeNull();
  expect(el.textContent).toContain("| Name | Value | Notes |");
});

test("image syntax in code and unfinished image URLs never become link-preview requests", () => {
  expect(parseMessageBlocks('`![alt](https://images.example/a.png)`')[0].type).toBe("text");
  expect(messageUrls('`![alt](https://images.example/a.png)`')).toEqual([]);
  expect(messageUrls('![alt](https://images.example/private?secret=partial')).toEqual([]);
  expect(parseMessageBlocks('![alt](https://images.example/a_(b).png)')[0]).toMatchObject({ type: "image", url: "https://images.example/a_(b).png" });
  expect(parseMessageBlocks('\\![alt](https://images.example/a.png)')[0].type).toBe("text");
  expect(messageUrls('\\![alt](https://images.example/a.png)')).toEqual([]);
});

test("reply HTML renders all flow tags alongside Markdown in the same bubble", () => {
  const headings = Array.from({ length: 6 }, (_, i) => `<h${i + 1} id="heading">Heading ${i + 1}</h${i + 1}>`);
  const source = ["**Before**", '<div class="sample">', '<section data-example="x">',
    ...headings, "<p>HTML with **Markdown** and <i>emphasis</i></p>",
    "<ul><li>One<ol><li>Nested</li></ol></li><li>Two</li></ul>",
    "<blockquote>", "- Markdown item", "</blockquote>", "</section>", "</div>",
    "After <small>again</small>"].join("\n");
  const el = document.createElement("div");
  el.innerHTML = replyContentHTML(source);
  expect(el.querySelectorAll(".ans")).toHaveLength(1);
  const section = el.querySelector(".message-text > div > section")!;
  expect(section.attributes).toHaveLength(0);
  expect(section.parentElement?.attributes).toHaveLength(0);
  expect([...section.querySelectorAll("h1, h2, h3, h4, h5, h6")].map(h => h.textContent)).toEqual(headings.map((_, i) => `Heading ${i + 1}`));
  expect(section.querySelector("p strong")?.textContent).toBe("Markdown");
  expect(section.querySelector("p em")?.textContent).toBe("emphasis");
  expect(section.querySelector("ul > li > ol > li")?.textContent).toBe("Nested");
  expect(section.querySelector("blockquote li")?.textContent).toBe("Markdown item");
  expect(el.querySelector(".message-text > p strong")?.textContent).toBe("Before");
  expect(el.querySelector(".message-text > p small")?.textContent).toBe("again");
  expect(messagePlainText("<p>One</p><p>Two</p>", true)).toBe("One\nTwo");
  expect(messagePlainText("<p>Copy <a href='mailto:help@example.com'>Mail</a></p>", true)).toBe("Copy Mail (mailto:help@example.com)");
});

test("reply HTML builds the shared table and code blocks in one bubble and keeps source code literal", () => {
  const source = [
    '<table class="sample"><thead><tr><th>Name</th><th>Notes</th></tr></thead>',
    '<tbody><tr><th scope="row">Example</th><td><a href="https://example.com/">Site</a><br>**More**</td></tr></tbody></table>',
    '<pre class="sample"><code>&lt;p&gt;**literal**&lt;/p&gt;\n<img src="https://example.com/sample.png">\n</code></pre>',
    '<details open="false" title="sample"><summary>More</summary><p>Inside</p></details>',
    '`<table><tr><td>literal</td></tr></table>`',
    '```html\n<p>fenced</p>\n<img src="https://example.com/other.png">\n```',
  ].join("\n");
  const el = document.createElement("div");
  el.innerHTML = replyContentHTML(source);
  expect([...el.children].map(node => node.className)).toEqual(["ans"]);
  expect([...el.querySelectorAll(".ans > .message-text > .rich-block")].map(node => node.className)).toEqual([
    "rich-block message-table", "rich-block message-code", "rich-block message-details", "rich-block message-code",
  ]);
  expect(el.querySelector("thead > tr > th")?.textContent).toBe("Name");
  expect(el.querySelector("tbody > tr > th")?.textContent).toBe("Example");
  expect(el.querySelector("tbody > tr > th")?.hasAttribute("scope")).toBe(false);
  expect(el.querySelector("tbody > tr > td a")?.getAttribute("href")).toBe("https://example.com/");
  expect(el.querySelector("tbody > tr > td > strong")?.textContent).toBe("More");
  expect(el.querySelector("details:not([open]) summary")?.textContent).toBe("More");
  expect(el.querySelector("details p")?.textContent).toBe("Inside");
  expect([...el.querySelectorAll("pre code")].map(code => code.textContent)).toEqual([
    '<p>**literal**</p>\n<img src="https://example.com/sample.png">\n',
    '<p>fenced</p>\n<img src="https://example.com/other.png">',
  ]);
  expect(el.querySelector(".message-text > p > code")?.textContent).toBe("<table><tr><td>literal</td></tr></table>");
  expect(el.querySelector(".message-image, img")).toBeNull();
  expect(tablePlainText(source)).toBe("Name\tNotes\nExample\tSite (https://example.com/) More");
  expect(messageUrls(source)).toEqual(["https://example.com/"]);
});

test("reply HTML keeps multiline code opaque and supports blocks inside table cells", () => {
  const source = '<code>\n<img src="https://example.com/literal.png">\n</code>\n' +
    '<a\n href="https://example.com/guide">A multiline link</a>\n' +
    '<table><tr><td><p>A paragraph</p><ul><li>An item</li></ul></td></tr></table>';
  const el = document.createElement("div");
  el.innerHTML = replyContentHTML(source);
  expect(el.querySelector(".message-text code")?.textContent).toContain('<img src="https://example.com/literal.png">');
  expect(el.querySelector(".message-image, img")).toBeNull();
  expect(el.querySelector<HTMLAnchorElement>("a.link-chip")?.dataset.url).toBe("https://example.com/guide");
  expect(el.querySelector("td > p")?.textContent).toBe("A paragraph");
  expect(el.querySelector("td > ul > li")?.textContent).toBe("An item");
});

test("reply HTML never turns unsafe or incomplete image sources into a card or a preview", () => {
  for (const tag of [
    '<img src="data:image/png,example">',
    '<img src="javascript:alert(1)">',
    '<img src="mailto:help@example.com">',
    '<img src="//example.com/sample.png">',
    '<img src="https://user:password@example.com/sample.png">',
    '<img src="https://example.com/sample.png',
  ]) {
    const el = document.createElement("div");
    el.innerHTML = replyContentHTML(tag);
    expect(el.querySelector("img, .message-image, a"), tag).toBeNull();
    expect(el.textContent, tag).toBe(tag);
    expect(messageUrls(tag), tag).toEqual([]);
  }
});

const sheet = (name: string): string => readFileSync(`src/main/${name}`, "utf8").replace(/\r\n/g, "\n");

test("a table's copy and chart buttons stand as a pill centred on the bubble's side, so they cover no column name (R-UI-205)", () => {
  const rich = sheet("agent.css"), pill = '.ans .message-text .message-table > .rich-head:not(:has([aria-pressed="true"]))';
  expect(rich).toContain(`${pill} { inset: calc(var(--sp-2) - 2px) calc(-1 * var(--pa-bpx)) auto auto; translate: 50% 0; min-height: 0; padding: 2px; border: var(--hair) solid var(--float-edge); border-radius: var(--r-pill); background: var(--float); box-shadow: var(--pop); }`);
  expect(rich).toContain(`${pill} > div { flex-direction: column; gap: 2px; }`);
  expect(rich).toContain(`${pill}::before { content: ""; position: absolute; inset: 0 100% 0 auto; width: var(--sp-2); }`);
  expect(rich).toContain(".ans-line:has(> .ans .message-table) > .message-actions { margin-inline-start: var(--sp-3); }");
  expect(rich).toContain(".owner-message .message-table > .rich-head { position: static; opacity: 1; }");
});

test("a bubble's edge is a hairline, stronger at its head, and a card beside it takes the same width (R-UI-186)", () => {
  expect(sheet("agent.css")).toContain("box-shadow: inset 0 var(--hair) color-mix(in srgb, var(--text) 1%, transparent), inset 0 0 0 var(--hair) var(--wash-soft); }");
  expect(sheet("card.css")).toContain(".chat-message > .rich-block { padding: var(--sp-4); border: var(--hair) solid var(--edge-rim);");
  expect(sheet("styles.css")).toContain("--hair: 0.5px;");
});

test("one gap stands between the parts of a reply, more around a heading and a rule, whatever their type size (R-UI-186)", () => {
  const rich = sheet("message-rich.css"), own = rich.split("\n").filter(line => line.startsWith(":is(.ans, .message-details) .message-text") && line.includes("margin-block"));
  expect(rich).toContain(":is(.ans, .message-details) .message-text :where(p:not(.rich-note), ul, ol, blockquote, ");
  expect(rich).toContain(":is(.ans, .message-details) .message-text > * + :is(*, .rich-block), ");
  expect(rich).toContain(":is(.ans, .message-details) .message-text * + :is(h1, h2, h3, h4, h5, h6, hr):not(.rich-block) { margin-block-start: var(--sp-4); }");
  expect(rich).toContain(":is(.ans, .message-details) .message-text hr:not(.rich-block) + :is(*, .rich-block) { margin-block-start: var(--sp-4); }");
  expect(rich).toContain(":is(.ans, .message-details) .message-text :is(h1, h2, h3, h4, h5, h6):not(.rich-block) + :is(*, .rich-block) { margin-block-start: 11px; }");
  expect(own.join("\n")).not.toMatch(/\d(?:\.\d+)?em/);
  expect(rich).toContain(".message-text .message-task:not(.message-tasks *) { position: relative; margin-inline-start: calc(-1 * var(--list-indent, 1.6em)); padding-inline-start: calc(18px + var(--sp-3)); }");
});

test("a code block's Copy keeps the end of its row on touch, and a table's last row draws no line under either kind of cell", () => {
  const rich = sheet("message-rich.css");
  expect(rich).toContain(".ans .message-text .message-code:not(.message-diagram) > .rich-head > div { margin-inline-start: auto; }");
  expect(rich).toContain(".message-table tbody tr:last-child :is(th, td) { border-bottom: 0; }");
});

test("the buttons and faces beside a bubble stand level with its last line, whatever it ends with (R-UI-206)", () => {
  const agent = sheet("agent.css"), rooms = sheet("automations.css");
  expect(agent).toContain(".ans-line { display: flex; align-items: last baseline; gap: var(--sp-1); }");
  expect(agent).toContain(".owner-message > :is(.bubble, .message-actions) { align-self: last baseline; }");
  expect(agent).toContain(':is(.ans-line, .owner-message) > .message-actions::after { content: "\\200b"; margin-inline-start: calc(-1 * var(--sp-1)); font: var(--pa-fs-a)/var(--pa-lh-a) var(--voice); }');
  expect(agent).toContain(':is(.ans, .owner-message) .message-table > :is(.rich-scroll, .table-chart)::after { content: "\\200b"; display: block; height: 0; margin-block: calc(-1 * (var(--sp-2) + var(--pa-lh-a))) calc(var(--sp-2) + var(--pa-lh-a));');
  expect(agent).toContain(":is(.ans, .owner-message) .message-table > .table-chart::after { margin-block: calc(var(--sp-1) * 1.5 - var(--pa-lh-a) - 3.5714%) calc(var(--pa-lh-a) + 3.5714% - var(--sp-1) * 1.5); }");
  expect(chartSVG({ kind: "chart", type: "bar", title: "T", units: "", labels: ["a"], series: [{ name: "n", values: [1] }] })).toMatch(/viewBox="0 0 560 242"[^]*y="222" text-anchor="middle"/);
  expect(rooms).toContain(".au-room-thread .tn > .ra > .ra-face, .room-side-thread .tn > .ra > .ra-face { position: absolute; margin: 0; bottom: anchor(--speaker-line center, calc(var(--face-foot) + var(--pa-ra-face) / 2)); translate: 0 50%; }");
  expect(rooms).toContain(".au-room-thread .tn > .me > .owner-face { margin-block: 0; bottom: anchor(--speaker-line center, var(--pa-br)); translate: 0 50%; }");
  expect(rooms).toContain(".au-room-pane .room-side-thread { --room-face: 24px; }");
});

test("one speaker's run of messages stands close, with small corners between and one face, and a reaction keeps its room (R-UI-207)", () => {
  const agent = sheet("agent.css");
  expect(agent).toContain(".thread > .tn.is-continued { margin-top: calc(var(--sp-1) - var(--pa-gap)); }");
  expect(agent).toContain(".thread > .tn:has(+ .tn.is-continued) :is(.ra > .ra-face, .me > .owner-face) { visibility: hidden; }");
  expect(agent).toContain(".chat-message > :not(.message-reactions, .message-actions) + :is(.ans, .ans-line):has(.message-reactions) { margin-top: var(--sp-5); }");
  expect(agent).toContain(".ra-body > :not(.au-room-author, .chat-message, [data-desktop-slot]) + .chat-message, .ra-body > :not(.au-room-author, .chat-message, [data-desktop-slot]) + [data-seq] > .chat-message:first-child");
});

test("a checklist inside a reply reads as any other list, at the words' size and line with items 8 px apart and no lines between", () => {
  const rich = readFileSync("src/main/message-rich.css", "utf8").replace(/\r\n/g, "\n");
  expect(rich).toContain(".ans .message-text .rich-block.message-tasks { font: inherit; }");
  expect(rich).toContain(".ans .message-text .message-tasks .message-task { align-items: flex-start; min-height: 0; padding: 0; }");
  expect(rich).toContain(".ans .message-text .message-tasks .message-task + .message-task { margin-block-start: var(--sp-2); box-shadow: none; }");
});

test("a hit of Find along a long line of code stops clear of the faded right edge", () => {
  const rich = readFileSync("src/main/message-rich.css", "utf8").replace(/\r\n/g, "\n");
  const pre = /\n\.ans \.message-text \.message-code:not\(\.message-diagram\) > pre \{([^}]*)\}/.exec(rich)![1]!;
  const fade = /calc\(100% - (var\(--sp-\d\))\)/.exec(pre)![1]!;
  expect(pre).toContain(`scroll-padding-inline-end: ${fade};`);
});

test("a reply's first three heading levels each stand larger than the words, and the others are only bolder", () => {
  const rich = readFileSync("src/main/message-rich.css", "utf8").replace(/\r\n/g, "\n");
  const sizes = [...rich.matchAll(/\n([^\n{]*\.message-text[^\n{]*\bh[1-6]\b[^\n{]*) \{[^}]*font-size: ([^;]+);/g)].map(([, selector, size]) => [/h1, \.message-text h2/.test(selector!) ? "every level" : selector!.split(" ").pop(), size]);
  expect(sizes).toEqual([["every level", "inherit"], ["h1", "var(--fs-h1)"], ["h2", "var(--fs-xl)"], ["h3", "var(--fs-lg)"]]);
  const px = (name: string): number => Number(new RegExp(`--${name}: (\\d+)px`).exec(readFileSync("src/main/styles.css", "utf8"))![1]);
  expect(["fs-h1", "fs-xl", "fs-lg", "fs-md"].map(px)).toEqual([22, 20, 17, 15]);
});

test("the current hit of Find is the strongest mark in both themes and takes the system's highlight pair with forced colours", () => {
  const agent = readFileSync("src/main/agent.css", "utf8").replace(/\r\n/g, "\n");
  expect(agent).toContain(".thread mark.is-current { background: var(--find-hit); color: var(--find-hit-ink); box-shadow: 0 0 0 2px var(--find-hit); }");
  expect(agent).toContain("@media (forced-colors: active) { .thread mark[data-find-match] { outline: 1px solid CanvasText; } .thread mark.is-current { forced-color-adjust: none; background: Highlight; color: HighlightText; outline-color: Highlight; } }");
});

test("two bubbles join only where their edges face each other, in a member's conversation as in a room", () => {
  const rules = sheet("agent.css").split("\n");
  const top = rules.find(line => line.includes("border-start-end-radius: var(--pa-bj)"))!;
  const bottom = rules.find(line => line.includes("border-end-end-radius: var(--pa-bj)"))!;
  const upper = ".thread > .tn.bubble-last:not(.has-slot-card)";
  expect(top.startsWith(`${upper} + .tn.bubble-first > .me > .owner-message .bubble, `)).toBe(true);
  expect(bottom.startsWith(`${upper}:has(+ .bubble-first) > .me > .owner-message .bubble, `)).toBe(true);
  const look: TurnLook = { face: () => "<i></i>" };
  const owner = (more: Partial<AgentTurn> = {}, drawn: Partial<TurnLook> = {}): string => turnHTML({ id: 1, created_at_ms: 1, question: "Sample", route: "owner_input", prefix: "", text: "", detail: null, status: "done", session_id: "s1", source: "app", cost_usd: 0, model: "", steps: [], task: null, ...more }, emptyTimelineState(), false, { ...look, ...drawn });
  const marks = (html: string): string[] => {
    const host = document.createElement("template");
    host.innerHTML = html;
    return ["bubble-first", "bubble-last"].filter(mark => host.content.firstElementChild!.classList.contains(mark));
  };
  const both = ["bubble-first", "bubble-last"], first = ["bubble-first"], last = ["bubble-last"];
  const file = { id: "a.txt", name: "a.txt", mime: "text/plain", size: 1 };
  expect(marks(owner())).toEqual(both);
  expect(marks(owner({ reactions: { owner: ["👍"] } }))).toEqual(both);
  expect(marks(owner({ route: "answer", text: "Sample reply" }))).toEqual(first);
  expect(marks(owner({ status: "queued" }))).toEqual(first);
  expect(marks(owner({ versions: 2, version: 2 }))).toEqual(first);
  expect(marks(owner({ route: "answer", status: "running" }))).toEqual(first);
  expect(marks(owner({ handoffs: [{ task_id: 1, member_id: 1, member_name: "Sample", title: "Sample", state: "done", evidence: [], result: "" }] as unknown as AgentTurn["handoffs"] }))).toEqual(first);
  expect(marks(owner({ attachments: [file] }))).toEqual(last);
  expect(marks(owner({ quote: { text: "Sample", author: "Sample" } }))).toEqual(last);
  expect(marks(owner({ question: "", attachments: [file] }))).toEqual([]);
  expect(marks(pendingTurnHTML("Sample", "app", look, [], { id: "p", time: 1 }, 0, false, false))).toEqual(both);
  expect(marks(pendingTurnHTML("Sample", "app", look, [], { time: 1, quote: { text: "Earlier", author: "You" } }, 0, false, false))).toEqual(last);
  expect(marks(pendingTurnHTML("Sample", "app", look, [], { id: "p", time: 1 }, 0, false, true))).toEqual(first);
  const joinsBelow = top.slice(0, top.indexOf(" > .me"));
  const joined = (...rows: string[]): number => {
    const host = document.createElement("div");
    host.innerHTML = `<ol class="thread">${rows.join("")}</ol>`;
    return host.querySelectorAll(joinsBelow).length;
  };
  expect(joined(owner(), owner())).toBe(1);
  expect(joined(owner({ attachments: [file] }), owner())).toBe(1);
  expect(joined(owner({ status: "queued" }), owner())).toBe(0);
  expect(joined(owner(), owner({ quote: { text: "Sample", author: "Sample" } }))).toBe(0);
  expect(joined(owner(), `<li class="day"></li>`, owner())).toBe(0);
  expect(joined(owner().replace('class="tn', 'class="has-slot-card tn'), owner())).toBe(0);
  const step = owner({ route: "routine", source: "routine", status: "running", member_id: 0, conversation_id: 40, task_step: { task_id: 5, conversation_id: 40, member_id: 3, member_name: "Sample" } });
  expect(step).toContain('class="routine-origin"');
  expect(marks(step)).toEqual([]);
  expect(joined(step, owner(), step)).toBe(0);
  const said = (id: number, extra: Partial<RoomMessage> = {}): RoomMessage => ({ id, member_id: null, kind: "message", text: "Sample", status: "done", created: id, ...extra } as RoomMessage);
  expect(continuesRoomMessage(said(1), said(2))).toBe(true);
  expect(continuesRoomMessage(said(1), said(2, { attachments: [{ id: "a.png" }] as RoomMessage["attachments"] }))).toBe(false);
  expect(continuesRoomMessage(said(1, { reply_count: 1 }), said(2))).toBe(false);
  expect(continuesRoomMessage(said(1), said(2, { reply_reference: { message_id: 1 } as RoomMessage["reply_reference"] }))).toBe(false);
});


const parts = (list: string): string[] => {
  const found = [""];
  let depth = 0;
  for (const letter of list) {
    depth += letter === "(" ? 1 : letter === ")" ? -1 : 0;
    if (letter === "," && !depth) found.push("");
    else found[found.length - 1] += letter;
  }
  return found.map(item => item.trim());
};
const inner = (text: string, from: number): number => {
  let depth = 1, at = from;
  while (depth) depth += text[at] === "(" ? 1 : text[at] === ")" ? -1 : 0, at++;
  return at;
};
const weigh = (selector: string): number => {
  let total = 0;
  for (let at = 0; at < selector.length;) {
    const rest = selector.slice(at);
    const group = /^:(is|not|has|where)\(/.exec(rest);
    if (group) {
      const end = inner(selector, at + group[0].length);
      if (group[1] !== "where") total += Math.max(...parts(selector.slice(at + group[0].length, end - 1)).map(weigh));
      at = end; continue;
    }
    const simple = /^(\.[\w-]+|\[[^\]]*\]|::?[\w-]+)/.exec(rest) ?? /^([a-z][\w-]*)/i.exec(rest);
    if (simple) total += /^[.[:]/.test(simple[0]) ? 100 : 1;
    at += simple?.[0].length ?? 1;
  }
  return total;
};

test("the gap between nested parts never outweighs the room a heading or a rule asks for (R-UI-186)", () => {
  const lines = sheet("message-rich.css").split("\n").filter(line => line.startsWith(":is(.ans, .message-details) .message-text") && line.includes("margin-block-start"));
  const selectors = (line: string): string[] => parts(line.slice(0, line.indexOf(" {")));
  const general = lines.find(line => line.includes("> * + :is(*, .rich-block)"))!;
  const special = lines.filter(line => /h6\b|\bhr\b/.test(line.slice(0, line.indexOf(" {"))));
  expect(special).toHaveLength(3);
  expect(weigh(":is(.a, .b) p:not(.c) :where(.d)")).toBe(201);
  for (const loose of selectors(general)) for (const line of special) {
    expect(lines.indexOf(line)).toBeGreaterThan(lines.indexOf(general));
    for (const strict of selectors(line)) expect(weigh(strict), `${strict} over ${loose}`).toBeGreaterThanOrEqual(weigh(loose));
  }
});

test("an opened disclosure in a reply takes the reply's own gaps, and one elsewhere keeps its own (R-UI-186)", () => {
  const rich = sheet("message-rich.css").split("\n");
  const own = rich.filter(line => line.startsWith(".rich-block.message-details") && line.includes("margin-top: var(--sp-2)"));
  expect(own).toEqual([".rich-block.message-details:not(.ans *) .details-body .message-text + .message-text, .rich-block.message-details:not(.ans *) .details-body .rich-block { margin-top: var(--sp-2); }"]);
  expect(rich).toContain(".ans .message-text .message-details > .details-body { padding: var(--sp-2) 0 0; }");
  expect(rich).toContain(":is(.ans, .message-details) .message-text .details-body > * + :is(*, .rich-block) { margin-block-start: var(--part-gap); }");
});

test("a displayed formula in a reply takes the gap of every other part, none at the bubble's edges, and is not cut (R-UI-186)", () => {
  const rich = sheet("message-rich.css").split("\n");
  expect(rich).toContain(".message-text .math-display { overflow-x: auto; text-align: center; }");
  expect(rich).toContain(".message-text .math-display:where(:not(.ans *)) { margin: 0.5em 0; }");
  expect(rich).toContain(".ans .message-text .math-display { position: relative; top: calc(-1 * var(--sp-2)); margin-block-end: calc(-2 * var(--sp-2)); padding-block: var(--sp-2); overflow-y: hidden; }");
  expect(rich).toContain(".ans .message-text .math-display > .katex-display { margin: 0; }");
  expect(rich.indexOf(".ans .message-text .math-display:last-child { margin-bottom: calc(-2 * var(--sp-2)); }"))
    .toBeGreaterThan(rich.findIndex(line => line.includes(".message-text > :last-child { margin-bottom: 0; }")));
});

test("a clipped button of a wrapped row is shown, with its whole row, while the keyboard is on the row", () => {
  const rich = sheet("message-rich.css").split("\n").map(line => line.trim());
  const row = ".au-room-pane .ra-body > .chat-message > .ans-line > .shared-actions";
  expect(rich).toContain(`${row}:has(:focus-visible) { z-index: 1; clip-path: none; }`);
  expect(rich).toContain(`${row}:has(:focus-visible) > .btn:not(:hover, :active) { background: var(--rise); }`);
});

test("a reaction on a group's first message stands below the fade at the top of the thread, and no other row moves", () => {
  const css = sheet("automations.css");
  const rule = css.split("\n").find(line => line.startsWith(".au-room-thread > .tn:first-child:has("))!;
  expect(rule.endsWith(" { margin-top: calc(var(--sp-5) - var(--sp-1)); }")).toBe(true);
  const row = (inside: string): string => `<li class="tn"><div class="me"><span></span><div class="chat-message">${inside}</div></div></li>`;
  const reacted = '<div class="bubble"><div class="message-reactions"></div></div>';
  const member = '<li class="tn"><div class="ra"><div class="ra-body"><b></b><div class="chat-message"><div class="ans-line"><div class="ans"><div class="message-reactions"></div></div></div></div></div></div></li>';
  const hits = (...rows: string[]): number => {
    const host = document.createElement("div");
    host.innerHTML = `<ol class="thread au-room-thread">${rows.join("")}</ol>`;
    return host.querySelectorAll(rule.split(" {")[0]!).length;
  };
  expect(hits(row(reacted))).toBe(1);
  expect(hits(member)).toBe(1);
  const quoted = '<div class="bubble"><button class="message-quote">Earlier</button><div class="message-reactions"></div></div>';
  expect(hits(row(quoted))).toBe(1);
  expect(hits(row('<div class="bubble">Words</div>'), row(quoted))).toBe(0);
});

test("a checklist with levels has the circle, the colours and the space of a flat one (R-FORM-05)", () => {
  const rich = readFileSync("src/main/message-rich.css", "utf8").replace(/\r\n/g, "\n");
  expect(rich).toContain("width: 18px; height: 18px; margin: 0; font: inherit; border: 1.5px solid var(--text-3); border-radius: var(--r-pill);");
  expect(rich).toContain(".message-task input:checked { border-color: transparent; background: var(--ok); }");
  expect(rich).not.toMatch(/\.message-tasks \.message-task > input[^{]*\{[^}]*(?:width|height|background)/);
  expect(rich).toContain(".message-text .message-task:not(.message-tasks *) > input { position: absolute; inset-inline-start: 0; top: calc((1lh - 18px) / 2); }");
  expect(rich).toContain(":is(.ans, .message-details) .message-text .message-task:not(.message-tasks *) > input:checked ~ :is(span, p) { color: var(--text-2); }");
  const el = document.createElement("div");
  el.innerHTML = messageHTML("- [x] a\n  - [ ] b\n- [ ] c", "", true);
  expect([...el.querySelectorAll(".message-task")].map(item => item.querySelector(":scope > input + span")?.textContent)).toEqual(["a", "b", "c"]);
});

test("a formula that ends a quote, a list item or a toggle's part stays inside it", () => {
  const rule = sheet("message-rich.css").split("\n").find(line => line.endsWith('::after { content: ""; display: table; }'));
  expect(rule).toBeDefined();
  const holds = rule!.slice(0, rule!.indexOf("::after"));
  const source = "> a\n> $$\n> x\n> $$\n\n> > b\n> > $$\n> > y\n> > $$\n\n- c\n\n  $$\n  z\n  $$\n- d\n\n<details>\n<summary>more</summary>\n\n$$\nw\n$$\n</details>";
  const el = document.createElement("div"); el.innerHTML = replyContentHTML(source);
  const formulas = [...el.querySelectorAll(".math-display:last-child")];
  expect(formulas).toHaveLength(4);
  expect(formulas.map(formula => formula.parentElement!.matches(holds))).toEqual([true, true, true, true]);
});

test("words after a picture or a diagram in a list item go on in that item, under no marker of their own", () => {
  const source = "1. look ![view](https://example.com/a.png) then decide\n2. ship\n\n- [x] done ![view](https://example.com/b.png) afterwards\n\n> - quoted\n>\n>   ```mermaid\n>   graph TD; A-->B\n>   ```\n>\n>   more";
  const el = document.createElement("div"); el.innerHTML = replyContentHTML(source);
  const items = [...el.querySelectorAll("li")];
  expect(items.map(item => [item.textContent!.trim(), item.classList.contains("goes-on")])).toEqual([["look", false], ["then decide", true], ["ship", false], ["done", false], ["afterwards", true], ["quoted", false], ["more", true]]);
  expect(el.querySelectorAll("ol")[1]!.getAttribute("start")).toBe("1");
  expect(items[4]!.className).toContain("message-task");
  expect(items[4]!.classList.contains("is-done")).toBe(true);
  expect(el.querySelectorAll("input")).toHaveLength(1);
  expect(sheet("message-rich.css")).toContain(".message-text li.goes-on { list-style: none; }");
  expect(replyTextParts(source)[1]).toBe("then decide\n2. ship\n\n- [x] done");
  const found = document.createElement("div"); found.innerHTML = replyContentHTML(source, "afterwards");
  expect([...found.querySelectorAll("li.goes-on mark")].map(mark => mark.textContent)).toEqual(["afterwards"]);
});

test("a list item split by a picture is copied as one item, as words and as formatted text", () => {
  const source = "1. look ![view](https://example.com/a.png) then decide\n2. ship\n\n> - quoted\n>\n>   ![view](https://example.com/b.png)\n>\n>   more";
  const rich = document.createElement("div"); rich.innerHTML = messageClipboardHTML(source);
  expect([...rich.querySelectorAll("li")].map(item => item.textContent)).toEqual(["lookviewthen decide", "ship", "quotedviewmore"]);
  expect(rich.querySelectorAll("ol, ul")).toHaveLength(2);
  expect(messagePlainText(source, true).split("\n").filter(line => /^(\d+\.|-) /.test(line))).toEqual(["1. look", "2. ship", "- quoted"]);
});

test("two dollar signs open a formula only when a closing pair follows", () => {
  const types = (source: string) => parseMessageBlocks(source).map(block => block.type);
  expect(types("price\n$$\nstill words\n\n- still a list")).toEqual(["text", "list"]);
  expect(messagePlainText("price\n$$\nstill words", true)).toBe("price\n$$\nstill words");
  expect(types("$$ 5 off\n\nwords\n$$\ny\n$$")).toEqual(["text", "math"]);
  expect(types("$$\nx\n```\n$$\n```")).toEqual(["text", "code"]);
  const open = parseMessageBlocks("$$ a + b\n= c\n$$\n\nafter");
  expect(open.map(block => block.type)).toEqual(["math", "text"]);
  expect(open[0]).toMatchObject({ latex: "a + b\n= c", source: "$$ a + b\n= c\n$$" });
  expect(parseMessageBlocks("$$\n\ny\n$$")[0]).toMatchObject({ type: "math", latex: "y" });
});

test("items all written with the first number count on across blank lines, and a new count starts a new list", () => {
  const starts = (source: string) => parseMessageBlocks(source).map(block => block.type === "list" ? [block.start, block.items.length] : block.type);
  expect(starts("1. a\n\n1. b\n\n1. c")).toEqual([[1, 3]]);
  expect(starts("5. a\n\n5. b")).toEqual([[5, 2]]);
  expect(starts("1. a\n2. b\n\n1. c\n2. d")).toEqual([[1, 2], [1, 2]]);
  expect(starts("1. a\n2. b\n\n1. c")).toEqual([[1, 2], [1, 1]]);
  expect(starts("1. a\n\n3. b")).toEqual([[1, 1], [3, 1]]);
});

test("a rule written with spaces is a horizontal rule, never nested bullets, and it ends a list", () => {
  for (const rule of ["* * *", "- - -", "_ _ _", " *  *  *", "---", "- - - -"]) {
    const el = document.createElement("div"); el.innerHTML = replyContentHTML(`- one\n${rule}\n- two\n\n${rule}`);
    expect([...el.querySelectorAll(".message-text > *")].map(node => node.tagName), rule).toEqual(["UL", "HR", "UL", "HR"]);
    expect(el.querySelectorAll("li"), rule).toHaveLength(2);
  }
  expect(parseMessageBlocks("- - one").map(block => block.type)).toEqual(["list"]);
  expect(parseMessageBlocks("* *").map(block => block.type)).toEqual(["list"]);
});

test("a short cell stays on one line in any column, and a number never leaves its unit", () => {
  const el = document.createElement("div");
  el.innerHTML = replyContentHTML("| Item | Before | Part |\n| --- | --- | --- |\n| The main disk of this computer | 130.8 GB (121.8 GiB) | CAN 收發器 |\n| Share | −4.88 GB | +2.0 個百分點 |\n| Speed | about 18 km/h on the measured road | The long description of a part |");
  const cell = (row: number, column: number) => el.querySelectorAll("tbody tr")[row]!.children[column] as HTMLElement;
  const whole = (node: HTMLElement) => [...node.querySelectorAll(".whole-word")].map(span => span.textContent);
  expect(cell(0, 2).hasAttribute("data-brief")).toBe(true);
  expect(cell(1, 1).hasAttribute("data-brief")).toBe(true);
  expect(cell(0, 1).hasAttribute("data-brief")).toBe(false);
  expect(whole(cell(0, 1))).toEqual(["130.8 GB", "121.8 GiB"]);
  expect(whole(cell(2, 1))).toEqual(["18 km/h"]);
  expect(cell(0, 1).textContent).toBe("130.8 GB (121.8 GiB)");
  el.innerHTML = replyContentHTML("| Item |\n| --- |\n| The virtual disk (`disk.raw`) of the computer |");
  expect([...el.querySelectorAll("td .with-marks")].map(span => span.innerHTML.replace(/<code[^>]*>/, "<code>"))).toEqual(["(<code>disk.raw</code>)"]);
  expect(readFileSync("src/main/message-rich.css", "utf8").replace(/\r\n/g, "\n")).toContain(".message-table :is(.short, [data-brief], .whole-word) { white-space: nowrap; }");
});

test.each([
  ["a paragraph", "請開啟設定檔（`disk.raw`）然後，打開 `config.toml`，再看。"],
  ["a list item", "- 請開啟設定檔（`disk.raw`）然後，打開 `config.toml`，再看。"],
  ["a quote", "> 請開啟設定檔（`disk.raw`）然後，打開 `config.toml`，再看。"],
])("in %s the marks around a short code stay on its line, and its words stay as they were", (_, source) => {
  const el = document.createElement("div"); el.innerHTML = replyContentHTML(source);
  expect([...el.querySelectorAll(".with-marks")].map(span => span.textContent)).toEqual(["（disk.raw）", "config.toml，"]);
  expect(el.textContent).toContain("請開啟設定檔（disk.raw）然後，打開 config.toml，再看。");
});

test("a long code in a nested list keeps its marks and flows on from the words before it", () => {
  const held = "（" + "設定檔的名稱非常長".repeat(3) + "），";
  const el = document.createElement("div"); el.innerHTML = replyContentHTML(`- one\n  - 請開啟（\`${"設定檔的名稱非常長".repeat(3)}\`），然後儲存。`);
  expect([...el.querySelectorAll(".with-marks")].map(span => span.textContent)).toEqual([held]);
  expect(el.querySelector(".whole-word, .link-hold")).toBeNull();
  const css = readFileSync("src/main/agent.css", "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain(".with-marks { white-space: nowrap; }\n.with-marks > code { white-space: normal; }");
});

test("a bare address breaks after a slash and before a question mark or an at sign, and copies as it was", () => {
  const el = document.createElement("div");
  el.innerHTML = replyContentHTML("信箱是 reading.club@example.com，網址是 https://example.com/reading-club/venues");
  expect([...el.querySelectorAll(".link-name")].map(name => name.innerHTML)).toEqual(["reading.club<wbr>@example.com", "example.com/<wbr>reading-club/<wbr>venues"]);
  el.innerHTML = '<div class="message-text">' + replyContentHTML("先看 https://example.com/reading-club/venues 再說") + "</div>";
  expect(findTexts(el.innerHTML).join("|")).toContain("example.com/reading-club/venues");
});

test("a link's marks hold to its icon and last word, and its name flows on as words", () => {
  const el = document.createElement("div"); el.innerHTML = replyContentHTML(`請看（[${"說明頁面的名稱很長".repeat(3)}](https://example.com/help)）。`);
  const hold = el.querySelector(".link-hold")!;
  expect(hold.textContent).toBe("（" + "說明頁面的名稱很長".repeat(3) + "）。");
  expect(hold.querySelector("a.link-chip > .link-mark + .link-name")).not.toBeNull();
  expect(el.querySelector(".with-marks")).toBeNull();
  const css = readFileSync("src/main/agent.css", "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain(".link-hold { white-space: nowrap; }\n.link-hold .link-name { white-space: normal; }");
  expect(css).toContain(".link-chip .link-mark { position: relative; display: inline; padding-inline-start: 21px; }");
  expect(css).toContain(".link-chip .link-mark > * { position: absolute; top: 50%; left: 2.5px; width: 11px; height: 11px; margin-top: -5.5px; }");
});

test("two full-width marks side by side close up, in a reply and in the owner's bubble, and never in code or before a chip", () => {
  const pairs = (el: HTMLElement) => [...el.querySelectorAll(".mark-pair")].map(mark => mark.textContent! + (mark.nextSibling?.textContent ?? "").slice(0, 1));
  const words = "選「晚一點」，選「早一點」。「可以」「不行」（共 3 位（含我））。他說「『好』」，「好。」";
  const reply = document.createElement("div"), owner = document.createElement("div");
  reply.innerHTML = replyContentHTML(words); owner.innerHTML = ownerMessageHTML(words, "", []);
  for (const el of [reply, owner]) {
    expect(pairs(el)).toEqual(["」，", "」。", "。「", "」「", "」（", "））", "）。", "「『", "』」", "」，", "，「"]);
    expect(el.textContent).toBe(words);
  }
  reply.innerHTML = replyContentHTML("用 `「」，「」` 就好，`a`。");
  expect(pairs(reply)).toEqual([]);
  reply.innerHTML = replyContentHTML("**「好」**，（`a`），「[書](https://example.com/a)」。");
  expect([...reply.querySelectorAll(".mark-pair")].map(mark => mark.textContent)).toEqual(["」", "，", "）", "，", "」"]);
  expect(reply.querySelector(".mark-pair .mark-pair, .link-mark .mark-pair")).toBeNull();
});

test("a closed shopping list keeps the price as written and the list for copying and speech", () => {
  const lines = [
    "- [藍色](https://example.org/a)，NT$240-290，柔軟",
    "- [Noir](https://example.org/b), 1 200,50 € par paire, léger",
    "- [Green](https://example.org/c), USD 24 per set, slim",
    "- [Pair](https://example.org/d), 200 kr, thick",
    "- [白](https://example.org/e), 50元, 薄",
    "- [Silver](https://example.org/f), ask at store",
  ].join("\n");
  const source = "Here are the options.\n\n" + lines;
  const el = document.createElement("div");
  el.innerHTML = replyContentHTML(source);
  const card = el.querySelector<HTMLElement>(".message-products")!;
  expect(card.previousElementSibling?.textContent).toBe("Here are the options.");
  expect(card.dataset.source).toBe(lines);
  expect(card.querySelectorAll(".shop-rail .shop-item")).toHaveLength(6);
  expect([...card.querySelectorAll(".shop-price")].map(p => p.textContent)).toEqual(["NT$240-290", "1 200,50 € par paire", "USD 24 per set", "200 kr", "50元"]);
  expect([...card.querySelectorAll(".shop-about")].map(p => p.textContent)).toEqual(["柔軟", "léger", "slim", "thick", "薄", "ask at store"]);
  expect(card.querySelectorAll("img")).toHaveLength(0);
  expect(card.querySelectorAll("[data-product-page]")).toHaveLength(6);
  expect(replyTextParts(source + "\n\nMore.")).toEqual(["Here are the options.", "More."]);
  expect(messageClipboardHTML(source)).toContain("<ul");
  expect(messagePlainText(source, true, undefined, true)).toContain("NT$240-290");
  expect(messageUrls(source)).toHaveLength(6);
  expect(findTexts(el.innerHTML)).toContain("Silver");
  expect(markFindRuns(el, "NT$240-290").marks).toHaveLength(1);
  expect(messageHTML(source)).not.toContain("message-products");
  expect(replyContentHTML(source)).toContain("message-products");
});

test("one price beside a page link makes an ordered comparison with two or three items", () => {
  for (const price of ["£9", "￥２００", "US$24", "US$1,000 – US$1,500 per pair", "250 kr", "50–75 €", "45元", "15 CHF", "EUR 9", "NT$240-290"]) {
    const list = `1. [Blue](https://example.org/a(2)), ${price}, thick\n2. [Red](https://example.org/b)`;
    const html = replyContentHTML(list);
    expect(html, price).toContain("shop-compare");
    expect(html).toContain(`<b>${price}</b>`);
    expect(replyContentHTML(list + "\n3. [Other](https://example.org/c)")).toContain("shop-compare");
  }
});

test("articles tasks steps files local links and nested or unpriced lists keep their structure", () => {
  const first = "- [One](https://example.org/a), $5";
  const next = "- [Two](https://example.org/b), $6";
  for (const source of [
    first, [first, next].join("\n").replace(/\$/g, ""), "- [Read](https://example.org/a)\n- [News](https://example.org/b)",
    "- $5\n- $6", first + "\n- Read [more](https://example.org/b)",
    first + "\n- [ ] " + next.slice(2), "- [x] " + first.slice(2) + "\n- [ ] " + next.slice(2),
    first + "\n  - nested\n" + next, first + "\n  More\n" + next, first + "\n" + next + "\n  ![x](https://example.org/p)",
    ...["http://example.org", "https://localhost", "https://127.1", "https://a.local", "file:///x", "https://example.org/a.pdf?x=1", "https://a:b@example.org"].map(url => first + "\n" + next.replace("https://example.org/b", url)),
    Array(13).fill(first).join("\n"), "- [One](https://example.org/a), free delivery on orders over $5\n- [Two](https://example.org/b), $ later",
  ]) expect(replyContentHTML(source), source).not.toContain("message-products");
});
