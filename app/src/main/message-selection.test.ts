// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { markFindRuns } from "./conversation-find-text";
import { ownerMessageHTML, plainElement, replyContentHTML } from "./message-content";
import { withReactions } from "./message-metadata";
import { mountRichContent } from "./message-rich";
import { messageSelection } from "./message-selection";
import { normalizePastedHTML } from "./composer-rich-paste";

afterEach(() => { getSelection()?.removeAllRanges(); document.body.replaceChildren(); });

function mount(text: string) {
  const message = document.body.appendChild(document.createElement("div"));
  message.className = "chat-message";
  message.innerHTML = replyContentHTML(text);
  const range = document.createRange();
  const select = (element: Element) => {
    range.selectNodeContents(element);
    getSelection()!.removeAllRanges(); getSelection()!.addRange(range);
    return messageSelection(message)!;
  };
  return { message, select, range };
}

test("copying selected tasks keeps only those tasks and their live ticks in both formats", () => {
  const { message, select } = mount("Before\n\n- [x] Done\n- [ ] Next\n\nAfter");
  mountRichContent(message);
  const boxes = message.querySelectorAll<HTMLInputElement>("input");
  boxes[0]!.checked = false; boxes[1]!.checked = true;
  const selected = select(message.querySelector(".message-tasks")!);
  expect(selected.text).toBe("- [ ] Done\n- [x] Next");
  expect(selected.partial).toBe(true);
  expect(normalizePastedHTML(selected.html)).toContain('data-task="true"');
  expect(normalizePastedHTML(selected.html)).toContain('data-task="false"');
  expect(selected.html).not.toMatch(/Before|After|class=|aria-label/);
  const setData = vi.fn();
  const copy = new Event("copy", { cancelable: true, bubbles: true });
  Object.defineProperty(copy, "clipboardData", { value: { setData } });
  message.querySelector("ul")!.dispatchEvent(copy);
  expect(copy.defaultPrevented).toBe(true);
  expect(setData).toHaveBeenCalledWith("text/plain", selected.text);
  expect(setData).toHaveBeenCalledWith("text/html", selected.html);
});

test("selecting a full bubble with two tables copies separate tables without a second whole reply choice", () => {
  const table = "| Key | Fee |\n| --- | --- |\n| Item | 40 |";
  const { message, select } = mount([table, table, "Read a | b here"].join("\n\n"));
  const selected = select(message.querySelector(".message-text")!);
  expect(selected.partial).toBe(false);
  expect(selected.text).toBe([table, table, "Read a | b here"].join("\n\n"));
  expect(selected.html.match(/<table>/g)).toHaveLength(2);
  expect(selected.html).not.toMatch(/button|svg|class=|data-/);
});

test("the range determines whether a formatted selection covers every word", () => {
  const { message, range, select } = mount("One **two** three");
  expect(select(message.querySelector("strong")!).partial).toBe(true);
  const paragraph = message.querySelector("p")!;
  getSelection()!.removeAllRanges();
  range.setStart(paragraph.firstChild!, 0); range.setEnd(paragraph.lastChild!, 6);
  getSelection()!.addRange(range);
  expect(messageSelection(message)).toMatchObject({ partial: false, text: "One two three" });
});

test("a drag from the first task label keeps its tick while a fragment stays plain", () => {
  const { message, range } = mount("- [ ] First\n- [x] Second");
  const [first, second] = [...message.querySelectorAll(".message-task span")].map(span => span.firstChild!);
  message.querySelector<HTMLInputElement>("input")!.checked = true;
  range.setStart(first!, 0); range.setEnd(second!, 6);
  getSelection()!.addRange(range);
  const all = messageSelection(message)!;
  expect(all).toMatchObject({ text: "- [x] First\n- [x] Second", partial: false });
  expect(normalizePastedHTML(all.html).match(/data-task="true"/g)).toHaveLength(2);
  getSelection()!.removeAllRanges();
  range.setEnd(first!, 5); getSelection()!.addRange(range);
  expect(messageSelection(message)).toMatchObject({ text: "- [x] First", partial: true });
  getSelection()!.removeAllRanges();
  range.setStart(first!, 1); getSelection()!.addRange(range);
  expect(messageSelection(message)).toMatchObject({ text: "irst", partial: true, structured: false });
});

test("a selection includes only visible disclosure words, table rows and diagram source", () => {
  const table = "| Item | Cost |\n| --- | --- |\n| Frame | 120 |\n| Wheel | 80 |";
  const { message, select } = mount(["Before", "<details><summary>More</summary>\n\n- [x] Secret\n- [ ] Hidden\n</details>", table, "```mermaid\nflowchart LR\nA-->B\n```", "- [ ] Visible\n- [ ] Last"].join("\n\n"));
  const tableView = message.querySelector<HTMLElement>(".rich-scroll")!;
  const source = message.querySelector("pre")!;
  tableView.hidden = source.hidden = true;
  message.querySelector<HTMLElement>(".table-chart")!.hidden = false;
  message.querySelectorAll("input")[3]!.checked = true;
  const closed = select(message);
  expect(closed.text).toBe("Before\nMore\n- [ ] Visible\n- [x] Last");
  expect(closed.html).toContain("More");
  expect(closed.html).not.toMatch(/Secret|Hidden|Frame|Wheel|flowchart|<table/);
  expect(normalizePastedHTML(closed.html)).toMatch(/data-task="false".*Visible.*data-task="true".*Last/);
  message.querySelector("details")!.open = true;
  tableView.hidden = source.hidden = false;
  message.querySelector<HTMLElement>("tbody tr")!.hidden = true;
  const open = select(message);
  for (const copy of [open.text, open.html]) {
    expect(copy).toContain("Secret");
    expect(copy).toContain("Wheel");
    expect(copy).toContain("flowchart");
    expect(copy).not.toContain("Frame");
  }
});

test("a closed disclosure between paragraphs only contributes its summary without a table or task", () => {
  const { message, select } = mount("First\n\n<details><summary>More</summary>\n\nSecret\n</details>\n\nLast");
  const selected = select(message.querySelector(".message-text")!);
  expect(selected.text).toBe("First\nMore\nLast");
  expect(selected.html).not.toContain("Secret");
});

test("selected body rows stay tab separated and never acquire a header", () => {
  const { message, range } = mount("| Item | Cost |\n| --- | --- |\n| A | 45 |\n| B | 12 |\n| C | 3 |");
  const rows = message.querySelectorAll("tbody tr");
  range.setStart(rows[1]!.firstElementChild!.firstChild!, 0);
  range.setEnd(rows[2]!.lastElementChild!.firstChild!, 1);
  getSelection()!.addRange(range);
  const selected = messageSelection(message)!;
  expect(selected.text).toBe("B\t12\nC\t3");
  expect(selected.html).toBe("<table><tbody><tr><td>B</td><td>12</td></tr><tr><td>C</td><td>3</td></tr></tbody></table>");
});

test("the first selected item keeps its displayed number with or without a following table", () => {
  const { message, range } = mount("7. First\n8. Next\n9. Last\n\n| Item |\n| --- |\n| A |");
  const items = message.querySelectorAll("li");
  range.setStart(items[1]!.firstChild!, 0);
  for (const end of [items[2]!, message.querySelector("section")!]) {
    getSelection()!.removeAllRanges();
    range.setEndAfter(end); getSelection()!.addRange(range);
    const selected = messageSelection(message)!;
    expect(selected.text).toMatch(/^8\. Next\n9\. Last/);
    expect(selected.html).toContain('<ol start="8"><li>Next</li><li>Last</li></ol>');
  }
});

test("both clipboard formats keep inline and block formula source without renderer text", () => {
  const { message, select } = mount("Here $x^2$\n\n$$\ny^3\n$$\n\nAfter\n\n- [x] Ready");
  const selected = select(message.querySelector(".message-text")!);
  expect(selected.text).toBe("Here $x^2$\n$$\ny^3\n$$\nAfter\n- [x] Ready");
  expect(selected.html).toContain("Here $x^2$");
  expect(selected.html).toContain("$$y^3$$");
  expect(selected.html).not.toMatch(/<math|<annotation|katex/);
  expect(select(message.querySelector(".math-display")!).text).toBe("$$\ny^3\n$$");
});

test("an owner selection with a skill and tasks writes only the exact selected words", () => {
  const { message, select } = mount("");
  message.classList.add("owner-message");
  message.innerHTML = `<div class="bubble"><div class="message-text">${ownerMessageHTML("/outline  next\n\n- [ ] First\n- [x] Second", "", [], new Map([["outline", 7]]))}</div></div>`;
  const stop = mountRichContent(message);
  const selected = select(message.querySelector(".message-text")!);
  const text = getSelection()!.toString();
  expect(text).toContain("/outline  next");
  expect(selected.text).toBe(text);
  const setData = vi.fn(), copy = new Event("copy", { cancelable: true, bubbles: true });
  Object.defineProperty(copy, "clipboardData", { value: { setData } });
  message.querySelector("ul")!.dispatchEvent(copy);
  expect(copy.defaultPrevented).toBe(true);
  expect(setData).toHaveBeenCalledExactlyOnceWith("text/plain", text);
  expect(plainElement(message.querySelector("p")!)).toBe("/outline  next");
  stop();
});

test("a single selected numbered item keeps its number while part of a word stays plain", () => {
  const { message, range, select } = mount("3. First\n4. Another\n5. Last");
  const item = message.querySelectorAll("li")[1]!;
  expect(select(item)).toMatchObject({ text: "4. Another", html: '<ol start="4"><li>Another</li></ol>' });
  getSelection()!.removeAllRanges();
  range.setStart(item.firstChild!, 2); range.setEnd(item.firstChild!, 7); getSelection()!.addRange(range);
  expect(messageSelection(message)).toMatchObject({ text: "other", structured: false });
});

test("an open disclosure keeps its lines in both formats without a table or a list", () => {
  const { message, select } = mount("First\n\n<details><summary>More</summary>\n\nInside\n</details>\n\nLast");
  message.querySelector("details")!.open = true;
  const selected = select(message.querySelector(".message-text")!);
  expect(selected.text).toBe("First\nMore\nInside\nLast");
  expect(selected.html).toBe("<p>First</p><p>More</p><p>Inside</p><p>Last</p>");
});

test("a chart selected alone cannot fall back to copying the hidden table", () => {
  const { message, range } = mount("| Item | Cost |\n| --- | --- |\n| Frame | 120 |\n| Wheel | 80 |");
  const stop = mountRichContent(message);
  message.querySelector<HTMLElement>(".rich-scroll")!.hidden = true;
  message.querySelector<HTMLElement>(".table-chart")!.hidden = false;
  range.selectNodeContents(message.querySelector(".message-table")!);
  getSelection()!.addRange(range);
  const setData = vi.fn(), copy = new Event("copy", { cancelable: true, bubbles: true });
  Object.defineProperty(copy, "clipboardData", { value: { setData } });
  message.dispatchEvent(copy);
  expect(copy.defaultPrevented).toBe(true);
  expect(setData).not.toHaveBeenCalled();
  stop();
});

test("successive block formulas stay separate when pasted as formatted text", () => {
  const { message, select } = mount("$$x^2$$\n\n$$y^3$$");
  const selected = select(message.querySelector(".message-text")!);
  expect(selected.html).toBe("<p>$$x^2$$</p><p>$$y^3$$</p>");
  expect(selected.text).toBe("$$\nx^2\n$$\n$$\ny^3\n$$");
});

test("chart and diagram labels alone count as no selection in replies and owner messages", () => {
  for (const drawing of ["table-chart", "message-chart", "diagram-view"]) {
    for (const owner of [false, true]) {
      const { message, select } = mount("Before");
      message.classList.toggle("owner-message", owner);
      message.innerHTML = `<div class="message-text"><section class="${drawing}"><span>Label</span><svg><text>Value</text></svg></section></div>`;
      const stop = mountRichContent(message);
      const label = message.querySelector("span")!;
      expect(select(label)).toBeUndefined();
      const setData = vi.fn(), copy = new Event("copy", { cancelable: true, bubbles: true });
      Object.defineProperty(copy, "clipboardData", { value: { setData } });
      label.dispatchEvent(copy);
      expect(copy.defaultPrevented).toBe(true);
      expect(setData).not.toHaveBeenCalled();
      stop();
    }
  }
});

test("a single selection across drawings copies the words on both sides and no hidden rows", () => {
  const { message, range } = mount("Start here\n\n| Key | Cost |\n| --- | --- |\n| A | 80 |\n| B | 120 |\n\nfinish there");
  message.querySelector<HTMLElement>(".rich-scroll")!.hidden = true;
  message.querySelector<HTMLElement>(".table-chart")!.hidden = false;
  const [start, end] = message.querySelectorAll("p");
  end!.insertAdjacentHTML("beforebegin", '<section class="message-chart"><span>Legend</span></section><div class="diagram-view">Drawing</div>');
  range.setStart(start!.firstChild!, 6);
  range.setEnd(end!.firstChild!, 6);
  getSelection()!.addRange(range);
  const selected = messageSelection(message)!;
  expect(selected.text).toBe("here\nfinish");
  expect(selected.html).toBe("<p>here</p><p>finish</p>");
  expect(selected.partial).toBe(true);
});

test("keyboard and menu copy drop search marks and keep the writer's highlights", () => {
  const text = "A ==bright word== and **word**";
  for (const query of ["", "word"]) {
    const { message, select } = mount(text);
    const stop = mountRichContent(message);
    message.innerHTML = replyContentHTML(text, query);
    const found = query ? undefined : markFindRuns(message, "word");
    const paragraph = message.querySelector("p")!;
    const live = paragraph.innerHTML;
    expect(paragraph.querySelectorAll("mark")).toHaveLength(3);
    const check = (part: Element, html: string) => {
      const selected = select(part);
      expect(selected.html).toBe(html);
      const setData = vi.fn(), copy = new Event("copy", { cancelable: true, bubbles: true });
      Object.defineProperty(copy, "clipboardData", { value: { setData } });
      part.dispatchEvent(copy);
      expect(copy.defaultPrevented).toBe(true);
      expect(setData).toHaveBeenCalledWith("text/plain", selected.text);
      expect(setData).toHaveBeenCalledWith("text/html", html);
      expect(paragraph.innerHTML).toBe(live);
    };
    check(paragraph, "A <mark>bright word</mark> and <strong>word</strong>");
    check(paragraph.querySelector(".message-mark mark")!, "<mark>word</mark>");
    check(paragraph.querySelector("strong mark")!, "<strong>word</strong>");
    found?.clear();
    stop();
  }
});

test("copying a code hit across colours leaves only the code and its formatting", () => {
  const { message, select } = mount("");
  message.innerHTML = '<section class="message-code"><pre><code>size = <span class="hljs-number">42</span></code></pre></section>';
  const found = markFindRuns(message, "= 42");
  expect(message.querySelectorAll("mark")).toHaveLength(2);
  const selected = select(message.querySelector("code")!);
  expect(selected.text).toBe("size = 42");
  expect(selected.html).toBe("<pre><code>size = <span>42</span></code></pre>");
  found.clear();
});

test("reaction rows never add labels or counts to a copy or change its coverage", () => {
  const { message, select } = mount("Only these words");
  message.innerHTML = withReactions(message.innerHTML, ["👍"]);
  const row = message.querySelector(".message-reactions")!;
  row.append(" 1");
  const stop = mountRichContent(message);
  expect(select(row)).toBeUndefined();
  expect(select(message.querySelector("p")!).partial).toBe(false);
  expect(select(message)).toMatchObject({ text: "Only these words", html: "<p>Only these words</p>", partial: false });
  for (const owner of [false, true]) {
    message.classList.toggle("owner-message", owner);
    select(message);
    const setData = vi.fn(), copy = new Event("copy", { cancelable: true, bubbles: true });
    Object.defineProperty(copy, "clipboardData", { value: { setData } });
    message.dispatchEvent(copy);
    expect(copy.defaultPrevented).toBe(true);
    expect(setData).toHaveBeenCalledWith("text/plain", "Only these words");
  }
  stop();
});
