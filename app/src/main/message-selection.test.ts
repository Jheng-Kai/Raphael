// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { replyContentHTML } from "./message-content";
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
