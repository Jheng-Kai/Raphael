// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { setLocale } from "./i18n";
import { messageHTML, messagePlainText, messageUrls, parseMessageBlocks, rememberedUrls, replyContentHTML, tablePlainText } from "./message-content";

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

test("a finished reply drawn again follows the language and the search, and a reply still arriving is never kept", () => {
  const source = `Sample word\n\n${table}`;
  setLocale("en");
  const english = replyContentHTML(source), found = replyContentHTML(source, "Sample");
  expect(replyContentHTML(source)).toBe(english);
  expect(found).not.toBe(english);
  expect(found).toContain("<mark");
  setLocale("zh-TW");
  expect(replyContentHTML(source)).not.toBe(english);
  expect(replyContentHTML("```board\n{", "", true)).toContain("answer-form-pending");
  expect(replyContentHTML("```board\n{")).not.toContain("answer-form-pending");
  const urls = "See https://example.com/a and https://example.com/b";
  expect(rememberedUrls(urls)).toEqual(messageUrls(urls));
  expect(rememberedUrls(urls)).toEqual(["https://example.com/a", "https://example.com/b"]);
  expect(rememberedUrls("No address")).toEqual([]);
});

test("unclosed fences and streaming table cuts retain usable source until complete", () => {
  const unclosed = parseMessageBlocks('Intro\n```mermaid\nflowchart LR\nA-->');
  expect(unclosed[1]).toMatchObject({ type: "diagram", complete: false, source: "flowchart LR\nA-->" });
  expect(replyContentHTML('```mermaid\nflowchart LR\nA-->')).toContain('data-complete="false"');
  expect(replyContentHTML('```mermaid\nflowchart LR\nA-->B\n```')).not.toContain('rich-language">mermaid<');
  expect(parseMessageBlocks('| A | B |\n| --- | --- |\n| cut', true)[0].type).toBe("text");
  expect(parseMessageBlocks('| A | B |\n| --- | --- |\n| cut | row |\n', true)[0].type).toBe("table");
  expect(parseMessageBlocks('| A | B |\n| --- | --- |\n| final | row |')[0].type).toBe("table");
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
    el.innerHTML = replyContentHTML(tag, "", true);
    expect(el.querySelector("img, .message-image, a"), tag).toBeNull();
    expect(el.textContent, tag).toBe(tag);
    expect(messageUrls(tag), tag).toEqual([]);
  }
});
