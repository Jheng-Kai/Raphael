// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { findTexts, markFindRuns } from "./conversation-find-text";
import { plainLine } from "./members";
import { messageClipboardHTML, messageHTML, messagePlainText, messageUrls, ownerMessageHTML, pressedPart, replyContentHTML, replyTextParts } from "./message-content";

const table = "| Name | Score |\n| --- | --- |\n| [North](https://example.com/n) | 2 |";
const code = "```js\nrun()\n  next()\n```";
const picture = "![Hill](https://example.com/hill.png)";
const diagram = "```mermaid\nflowchart LR\nA-->B\n```";
const chart = '```chart\n{"title":"Growth","type":"bar","units":"m","labels":["A","B"],"series":[{"name":"Size","values":[3,4]}]}\n```';
const prefix = (lines: string, indent: string) => lines.split("\n").map(line => indent + line).join("\n");
const dom = (html: string) => {
  const el = document.createElement("div");
  el.className = "chat-message";
  el.innerHTML = html;
  return el;
};

test("quoted blocks keep their source and links in the quote for display, Find and copy", () => {
  const text = prefix(["## Steps", code, table, "> - Finish", "---", "$$x^2$$"].join("\n\n"), "> ");
  const html = replyContentHTML(text);
  for (const root of [dom(html), dom(ownerMessageHTML(text, "", []))]) {
    const quote = root.querySelector("blockquote")!;
    expect([...quote.children].map(node => node.tagName)).toEqual(["H2", "SECTION", "SECTION", "BLOCKQUOTE", "HR", "DIV"]);
    expect(quote.querySelector(".message-code")?.getAttribute("data-source")).toBe("run()\n  next()");
    expect(quote.querySelector(".message-table")?.getAttribute("data-source")).toBe(table);
    expect(quote.querySelector("blockquote ul li")?.textContent).toBe("Finish");
    expect(quote.querySelector(".math-display")?.getAttribute("data-math")).toBe("x^2");
    expect(markFindRuns(root, "next").marks[0]?.closest("pre")).toBeTruthy();
  }
  expect(findTexts(html)).toContain("run()\n  next()");
  expect(messageUrls(text)).toEqual(["https://example.com/n"]);
  expect(messagePlainText(text, true)).toContain("Steps\nrun()\n  next()\n\n| Name | Score |");
  expect(messagePlainText(text, true, undefined, true)).toContain("Name, Score\nNorth, 2");
  expect(plainLine(text)).toBe("Steps Name Score North 2 Finish x^2");
  const copy = dom(messageClipboardHTML(text));
  expect(copy.querySelector("blockquote > pre > code")?.textContent).toBe("run()\n  next()");
  expect(copy.querySelector("blockquote > table a")?.getAttribute("href")).toBe("https://example.com/n");
});

test("an item holds its paragraphs, code, table, formula, quote and sublist under one number", () => {
  const body = ["First", "More **words**", code, table, "$$\nx + y\n$$", "> ## Note\n> ---\n> - [ ] Ready", "- Later"].join("\n\n");
  const text = "9. " + body.replace(/\n/g, "\n   ") + "\n\n10. Last";
  const html = replyContentHTML(text);
  for (const root of [dom(html), dom(ownerMessageHTML(text, "", [])), dom(messageHTML(text, "", true))]) {
    const list = root.querySelector("ol")!;
    expect(list.start).toBe(9);
    expect(list.children).toHaveLength(2);
    const first = list.firstElementChild!;
    expect([...first.children].map(node => node.tagName)).toEqual(["P", "P", "SECTION", "SECTION", "DIV", "BLOCKQUOTE", "UL"]);
    expect(first.querySelector("p strong")?.textContent).toBe("words");
    expect(first.querySelector("blockquote h2")?.textContent).toBe("Note");
    expect(first.querySelector("blockquote input")).toBeTruthy();
    expect(first.querySelector("pre code")?.textContent).toBe("run()\n  next()");
    expect(first.querySelector(".message-table")?.getAttribute("data-source")).toBe(table);
    expect(first.querySelector(".math-display")?.getAttribute("data-math")).toBe("x + y");
    expect(list.lastElementChild!.innerHTML).toBe("Last");
  }
  const part = replyTextParts(text)[0]!;
  expect(replyContentHTML(part)).toBe(html);
  expect(messageUrls(part)).toEqual(["https://example.com/n"]);
  const copy = dom(messageClipboardHTML(part));
  expect(copy.querySelectorAll("ol > li")).toHaveLength(2);
  expect(copy.querySelector("li > pre > code")?.textContent).toBe("run()\n  next()");
  expect(copy.querySelector("li > table td")?.textContent).toBe("North");
  expect(messagePlainText(part, true)).toContain("9. First\nMore words\nrun()\n  next()");
  expect(messagePlainText(part, true)).toContain("   - Later\n10. Last");
  expect(plainLine(part)).toContain("First More words Name Score North 2");
  expect(findTexts(html)).toContain("North");
});

test("cards split a numbered list at the right item and stay inside a quote", () => {
  for (const [card, selector] of [[diagram, ".message-diagram"], [picture, ".message-image"], [chart, ".message-chart"]] as const) {
    const text = "8. First\n   " + card.replace(/\n/g, "\n   ") + "\n9. Last";
    const row = '<div class="message-actions"><button></button></div>';
    const reply = dom(replyContentHTML(text, "", undefined, undefined, row, row));
    expect([...reply.children].map(box => box.matches(selector) ? "card" : box.querySelector("ol")?.start)).toEqual([8, "card", 9]);
    expect([...reply.querySelectorAll("button:not([type])")].map(button => messagePlainText(pressedPart(button, text)!, true))).toEqual(["8. First", "9. Last"]);
    const quote = prefix(text, "> ");
    const root = dom(replyContentHTML(quote));
    expect(root.children).toHaveLength(1);
    expect(root.querySelector(`blockquote > ${selector}`)).toBeTruthy();
    expect(replyTextParts(quote)).toHaveLength(1);
    expect(messageClipboardHTML(quote)).toContain(card === chart ? "Growth" : card === picture ? "hill.png" : "flowchart LR");
  }
  const middle = dom(replyContentHTML("3. One\n4. " + picture + "\n5. Three"));
  expect([...middle.querySelectorAll("ol")].map(list => list.start)).toEqual([3, 5]);
});

test("hard breaks consume one backslash only between lines and leave code literal", () => {
  expect(messageHTML("one\\\ntwo\\\\\nthree\\", "", true)).toBe("<p>one<br>two\\<br>three\\</p>");
  expect(messageHTML("- one\\\n  two", "", true)).toBe("<ul><li>one<br>two</li></ul>");
  expect(messagePlainText("> one\\\n> two", true)).toBe("one\ntwo");
  expect(messagePlainText("- one\n  ```sh\n  cmd \\\n    more", true)).toBe("- one\ncmd \\\n  more");
  const long = dom(replyContentHTML("> ".repeat(20) + "End"));
  expect(long.querySelectorAll("blockquote")).toHaveLength(8);
  expect(long.textContent).toContain("> End");
});

test("an item with blocks uses the reply gap and a tight sublist keeps the list gap", () => {
  const sheet = readFileSync("src/main/message-rich.css", "utf8").replace(/\r\n/g, "\n");
  const root = dom(replyContentHTML("- **First**\n\n  More\n- **Next**\n  - Child"));
  expect(root.querySelector("li.has-blocks > p + p")?.textContent).toBe("More");
  expect(root.querySelector("li:not(.has-blocks) > strong + ul")?.textContent).toBe("Child");
  expect(sheet).toMatch(/:where\(blockquote, [^\n]*li\.has-blocks[^\n]*margin-block-start: var\(--part-gap\)/);
  expect(sheet).toContain("li:where(:not(.has-blocks)) > :is(ul, ol, .rich-block):nth-child(n) { margin-block: var(--sp-2) 0; }");
});

test("nested tasks keep their levels and live checks while a flat run stays a checklist", () => {
  const tasks = "- [ ] Pack\n  - [x] Shoes\n  - [ ] Coat\n    - [x] Keys\n- [x] Leave";
  const root = dom(replyContentHTML(tasks));
  expect(root.querySelector(".message-tasks")).toBeNull();
  expect(root.querySelectorAll(".message-text > ul > li")).toHaveLength(2);
  expect(root.querySelectorAll("li > ul > li")).toHaveLength(3);
  expect(root.querySelector("ul ul ul > li")?.textContent).toBe("Keys");
  const boxes = [...root.querySelectorAll("input")];
  boxes[0]!.checked = true;
  boxes[1]!.checked = false;
  expect(messagePlainText(tasks, true, undefined, false, root)).toBe(tasks.replace("[ ] Pack", "[x] Pack").replace("[x] Shoes", "[ ] Shoes"));
  const copy = dom(messageClipboardHTML(tasks, root));
  expect(copy.querySelectorAll("li > ul > li")).toHaveLength(3);
  expect([...copy.querySelectorAll("input")].map(box => box.checked)).toEqual([true, false, false, true, true]);
  expect(dom(ownerMessageHTML("- [ ] First\n  - [x] Next", "", [])).querySelector("li > ul > li > input:checked:disabled")).toBeTruthy();
  expect(dom(replyContentHTML("- [ ] First\n- [x] Next")).querySelectorAll(".message-tasks > ul > li")).toHaveLength(2);
  expect(dom(replyContentHTML("- [ ] First\n- [x] Next\n\n  More")).querySelector("li:last-child > p + p")?.textContent).toBe("More");
});

test("a block in a single-line task uses the item parser even beside another task", () => {
  const text = "- [ ] > Check this\n- [x] ## Approved\n- [ ] $$x^2$$";
  for (const html of [replyContentHTML(text), ownerMessageHTML(text, "", []), messageClipboardHTML(text)]) {
    const list = dom(html);
    expect(list.querySelector("li > blockquote")?.textContent).toBe("Check this");
    expect(list.querySelector("li > h2")?.textContent).toBe("Approved");
    expect(list.querySelectorAll("li > input")).toHaveLength(3);
  }
  expect(messagePlainText(text, true)).toBe("- [ ] Check this\n- [x] Approved\n- [ ] $$\nx^2\n$$");
  const proof = "- [ ] Evidence " + picture + "\n- [x] Done";
  expect(replyTextParts(proof).map(part => messagePlainText(part, true))).toEqual(["- [ ] Evidence", "- [x] Done"]);
  expect(dom(replyContentHTML(prefix(proof, "> "))).querySelector("blockquote > .message-image")).toBeTruthy();
});
