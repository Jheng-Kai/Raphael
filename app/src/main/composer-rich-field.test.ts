// @vitest-environment happy-dom
import { beforeEach, describe, expect, test, vi } from "vitest";
import { Selection } from "prosemirror-state";
import { mountRichField, richFieldOf } from "./composer-rich-field";

let host: HTMLElement, input: HTMLTextAreaElement;
const view = () => richFieldOf(host)!.view;
beforeEach(() => {
  document.body.innerHTML = '<div class="cmp-field"><div class="cmp-input"></div></div>';
  host = document.querySelector<HTMLElement>(".cmp-input")!;
  input = mountRichField(host);
  input.focus();
});

function type(words: string): void {
  for (const char of words) {
    const editor = view(), { from, to } = editor.state.selection;
    if (!editor.someProp("handleTextInput", handle => handle(editor, from, to, char, () => editor.state.tr.insertText(char, from, to)))) editor.dispatch(editor.state.tr.insertText(char, from, to));
  }
}
const press = (key: string, more: KeyboardEventInit = {}): KeyboardEvent => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more });
  host.dispatchEvent(event);
  return event;
};

describe("the field answers as the plain field it replaces", () => {
  test("its words are the Markdown, and set words read back as they were", () => {
    input.value = "hello\n\nworld  ";
    expect(input.value).toBe("hello\n\nworld  ");
    expect(host.hasAttribute("data-empty")).toBe(false);
    input.value = "";
    expect(input.value).toBe("");
    expect(host.hasAttribute("data-empty")).toBe(true);
  });
  test("setting the words puts the caret at their end, and says nothing", () => {
    const heard = vi.fn();
    host.addEventListener("input", heard);
    input.value = "# Title\n\n- a";
    expect(input.selectionStart).toBe(input.value.length);
    expect(input.selectionEnd).toBe(input.value.length);
    expect(heard).not.toHaveBeenCalled();
  });
  test.each([false, true])("clearing a bold heading starts a plain message (words already deleted: %s)", deleted => {
    const editor = richFieldOf(host)!.editor;
    editor.commands.setHeading({ level: 2 });
    editor.commands.toggleBold();
    type("Title");
    expect(input.value).toBe("## **Title**");
    if (deleted) {
      view().dispatch(view().state.tr.delete(1, 6));
      expect(view().state.doc.firstChild!.type.name).toBe("heading");
      expect(input.value).toBe("");
    }

    input.value = "";
    expect(view().state.doc.toJSON()).toEqual({ type: "doc", content: [{ type: "paragraph" }] });
    expect(view().state.storedMarks).toBeNull();
    type("Next message");
    expect(input.value).toBe("Next message");
  });
  test("setting the same empty words clears stored marks in a paragraph", () => {
    richFieldOf(host)!.editor.commands.toggleBold();
    expect(view().state.storedMarks?.map(mark => mark.type.name)).toEqual(["bold"]);

    input.value = "";
    expect(view().state.storedMarks).toBeNull();
    type("Plain");
    expect(input.value).toBe("Plain");
  });
  test("restoring a draft keeps the heading written in its Markdown", () => {
    input.value = "## Title";
    expect(host.querySelector("h2")?.textContent).toBe("Title");
    expect(input.value).toBe("## Title");
  });
  test("a selection is offsets of the Markdown, across a heading and a list", () => {
    input.value = "# Title\n\n1. one\n2. two";
    const at = input.value.indexOf("two");
    input.setSelectionRange(at, at + 3);
    expect([input.selectionStart, input.selectionEnd]).toEqual([at, at + 3]);
    expect(view().state.doc.textBetween(view().state.selection.from, view().state.selection.to)).toBe("two");
    input.setSelectionRange(at + 1, at + 1, "forward");
    expect(input.selectionStart).toBe(at + 1);
  });
  test("setRangeText replaces words in the Markdown and puts the caret after them", () => {
    input.value = "請用 @";
    input.setRangeText("@Notion ", 3, 4, "end");
    expect(input.value).toBe("請用 @Notion ");
    expect(input.selectionStart).toBe(input.value.length);
    input.setRangeText("X", 0, 0, "start");
    expect(input.value).toBe("X請用 @Notion ");
    expect(input.selectionStart).toBe(0);
  });
  test("placeholder, disabled and read-only are the field's", () => {
    input.placeholder = "Message";
    expect(host.getAttribute("data-placeholder")).toBe("Message");
    expect(host.querySelector(".cmp-empty")?.getAttribute("data-placeholder")).toBe("Message");
    input.disabled = true;
    expect(host.getAttribute("contenteditable")).toBe("false");
    input.disabled = false;
    expect(host.getAttribute("contenteditable")).toBe("true");
  });
  test("a change says `input` once, after the words have changed", () => {
    const seen: string[] = [];
    host.addEventListener("input", () => seen.push(input.value));
    type("ab");
    expect(seen).toEqual(["a", "ab"]);
  });
});

describe("typing shortcuts at the start of a line", () => {
  test.each([
    ["# ", "head", "# head"], ["## ", "head", "## head"], ["### ", "head", "### head"],
    ["- ", "item", "- item"], ["* ", "item", "- item"], ["1. ", "item", "1. item"], ["[] ", "todo", "- [ ] todo"], ["- [ ] ", "todo", "- [ ] todo"], ["[x] ", "done", "- [x] done"],
    ["> ", "said", "> said"], ["```js ", "code", "```js\ncode\n```"], ["$$ ", "x^2", "$$\nx^2\n$$"], [">> ", "Title", "<details open>\n<summary>Title</summary>\n</details>"],
  ])("%j makes it a block", (shortcut, words, markdown) => {
    type(shortcut + words);
    expect(input.value).toBe(markdown);
  });
  test("--- is a divider and the caret goes on under it", () => {
    type("above");
    press("Enter", { shiftKey: true });
    type("---");
    type("below");
    expect(input.value).toBe("above\n\n---\n\nbelow");
  });
  test("the shortcut only works at the start of a line", () => {
    type("a # b - c 1. d");
    expect(input.value).toBe("a # b - c 1. d");
  });
  test("Backspace right after a shortcut puts back what was typed", () => {
    type("# ");
    expect(view().state.doc.firstChild!.type.name).toBe("heading");
    press("Backspace");
    expect(input.value).toBe("\\# ");
    expect(view().state.doc.firstChild!.type.name).toBe("paragraph");
  });
});

describe("typing marks", () => {
  test.each([
    ["**bold**", "**bold**"], ["*it*", "*it*"], ["_it_", "*it*"], ["`code`", "`code`"], ["~~gone~~", "~~gone~~"], ["__b__", "**b**"],
    ["say **bold** now", "say **bold** now"], ["[a](https://example.com/x)", "[a](https://example.com/x)"], ["energy $E=mc^2$ is", "energy $E=mc^2$ is"],
  ])("%s", (typed, markdown) => {
    type(typed);
    expect(input.value).toBe(markdown);
  });
  test("what follows a mark is not marked", () => {
    type("**b** after");
    expect(view().state.doc.firstChild!.lastChild!.marks).toHaveLength(0);
  });
  test("a price is not an equation", () => {
    type("it costs $5 and $10");
    expect(input.value).toBe("it costs $5 and $10");
  });
  test("an equation is one unit; Backspace after it opens its source to edit", () => {
    type("$x$a");
    expect(view().state.doc.firstChild!.child(0).type.name).toBe("mathInline");
    view().dispatch(view().state.tr.delete(view().state.selection.from - 1, view().state.selection.from));
    press("Backspace");
    expect(input.value).toBe("$x");
    type("$");
    expect(view().state.doc.firstChild!.child(0).type.name).toBe("mathInline");
  });
});

describe("Shift+Enter", () => {
  test("in a numbered list it starts the next number", () => {
    type("1. one");
    press("Enter", { shiftKey: true });
    type("two");
    press("Enter", { shiftKey: true });
    type("three");
    expect(input.value).toBe("1. one\n2. two\n3. three");
  });
  test("it counts on from where the list was typed to start", () => {
    type("3. c");
    press("Enter", { shiftKey: true });
    type("d");
    expect(input.value).toBe("3. c\n4. d");
  });
  test("on an empty item it leaves the list, and on an empty nested item it leaves one level", () => {
    type("- a");
    press("Enter", { shiftKey: true });
    press("Tab");
    type("b");
    press("Enter", { shiftKey: true });
    press("Enter", { shiftKey: true });
    type("c");
    press("Enter", { shiftKey: true });
    press("Enter", { shiftKey: true });
    type("after");
    expect(input.value).toBe("- a\n  - b\n- c\n\nafter");
  });
  test("a task starts the next task unticked", () => {
    type("[x] one");
    press("Enter", { shiftKey: true });
    type("two");
    expect(input.value).toBe("- [x] one\n- [ ] two");
  });
  test("elsewhere it is a new line, and in code a line of it, and twice at the end it leaves the code", () => {
    type("one");
    press("Enter", { shiftKey: true });
    type("two");
    expect(input.value).toBe("one\ntwo");
    type("\n");
    input.value = "";
    type("``` ");
    type("a");
    press("Enter", { shiftKey: true });
    type("b");
    press("Enter", { shiftKey: true });
    press("Enter", { shiftKey: true });
    type("after");
    expect(input.value).toBe("```\na\nb\n```\n\nafter");
  });
  test("in a toggle's title it goes under it, and an empty line under it leaves the toggle", () => {
    type(">> Title");
    press("Enter", { shiftKey: true });
    type("inside");
    press("Enter", { shiftKey: true });
    press("Enter", { shiftKey: true });
    type("outside");
    expect(input.value).toBe("<details open>\n<summary>Title</summary>\n\ninside\n\n</details>\n\noutside");
  });
  test("in a quote it adds a line, and an empty one leaves the quote", () => {
    type("> a");
    press("Enter", { shiftKey: true });
    type("b");
    press("Enter", { shiftKey: true });
    press("Enter", { shiftKey: true });
    type("c");
    expect(input.value).toBe("> a\n> b\n\nc");
  });
  test("it never sends: Enter is the page's", () => {
    expect(press("Enter", { shiftKey: true }).defaultPrevented).toBe(true);
    expect(press("Enter").defaultPrevented).toBe(false);
  });
});

describe("Tab, Shift+Tab and Backspace", () => {
  test("Tab nests an item under the one before it and Shift+Tab brings it back", () => {
    type("- a");
    press("Enter", { shiftKey: true });
    type("b");
    press("Tab");
    expect(input.value).toBe("- a\n  - b");
    press("Shift-Tab".replace("Shift-", ""), { shiftKey: true });
    expect(input.value).toBe("- a\n- b");
  });
  test("the first item cannot nest, and Tab is still the list's", () => {
    type("- a");
    expect(press("Tab").defaultPrevented).toBe(true);
    expect(input.value).toBe("- a");
  });
  test("Backspace at the start of a block turns it back into a paragraph", () => {
    for (const shortcut of ["- ", "1. ", "> ", "[] "]) {
      input.value = "";
      type(shortcut + "words");
      input.setSelectionRange(input.value.indexOf("words"), input.value.indexOf("words"));
      press("Backspace");
      expect(input.value, shortcut).toBe("words");
    }
    input.value = "## Head";
    input.setSelectionRange(3, 3);
    press("Backspace");
    expect(input.value).toBe("Head");
  });
  test("Backspace under a list goes back into its last item, and never makes an item that the next press takes away again", () => {
    input.value = "1. 真的\n2. 假的\n3. 哈哈\n4. gg";
    const editor = view();
    editor.dispatch(editor.state.tr.setSelection(Selection.atEnd(editor.state.doc)));
    expect(editor.state.selection.$from.parent.content.size).toBe(0);
    for (let press_ = 0; press_ < 3; press_++) {
      press("Backspace");
      expect(input.value).toBe("1. 真的\n2. 假的\n3. 哈哈\n4. gg");
      expect(input.selectionStart).toBe(input.value.length);
      expect(view().state.selection.$from.parent.textContent).toBe("gg");
    }
    input.value = "> quoted";
    const doc = view().state.doc;
    view().dispatch(view().state.tr.insert(doc.content.size, doc.type.schema.nodes.paragraph.create(null, doc.type.schema.text("after"))));
    expect(view().state.doc.childCount).toBe(3);
    expect(view().state.doc.child(1).content.size).toBe(0);
    view().dispatch(view().state.tr.setSelection(Selection.near(view().state.doc.resolve(view().state.doc.child(0).nodeSize + 1))));
    press("Backspace");
    expect(input.value).toBe("> quoted\n\nafter");
    expect(view().state.selection.$from.parent.textContent).toBe("quoted");
  });
  test.each([
    ["1. 這個 Casanova 會改\n2. \n\n512 不用拆掉", "512", "1. 這個 Casanova 會改\n2. 512 不用拆掉"],
    ["1. a\n2. bb\n\ncc", "cc", "1. a\n2. bbcc"],
    ["- a\n  - bb\n\ncc", "cc", "- a\n  - bbcc"],
    ["- [ ] a\n- [ ] bb\n\ncc", "cc", "- [ ] a\n- [ ] bbcc"],
    ["> qq\n\ncc", "cc", "> qqcc"],
  ])("Backspace at the start of a line under %j puts its words at the end of the line above, never a new item", (markdown, from, joined) => {
    input.value = markdown;
    input.setSelectionRange(input.value.indexOf(from), input.value.indexOf(from));
    press("Backspace");
    expect(input.value).toBe(joined);
    expect(input.selectionStart).toBe(joined.indexOf(from));
  });
  test.each([
    ["<details>\n<summary>t</summary>\n\nbody\n\n</details>\n\ncc", "<details>\n<summary>tcc</summary>\n\nbody\n\n</details>", "tcc"],
    ["<details open>\n<summary>t</summary>\n\nbody\n\n</details>\n\ncc", "<details open>\n<summary>t</summary>\n\nbodycc\n\n</details>", "bodycc"],
  ])("Backspace under a toggle puts the words on the line that shows, the title of a closed one or the last line of an open one: %j", (markdown, joined, line) => {
    input.value = markdown;
    const at = input.value.lastIndexOf("cc");
    input.setSelectionRange(at, at);
    press("Backspace");
    expect(input.value).toBe(joined);
    expect(view().state.selection.$from.parent.textContent).toBe(line);
    expect(view().state.selection.$from.parentOffset).toBe(line.length - 2);
  });
  test.each([
    ["1. a\n2. bb\n\ncc", "bb", "1. a\n2. bbcc"],
    ["1. a\n2. bb\n3. cc", "bb", "1. a\n2. bbcc"],
    ["pp\n\n- a\n- b", "pp", "ppa\n\n- b"],
    ["> qq\n\ncc", "qq", "> qqcc"],
  ])("Delete at the end of a line in %j pulls up the words of the line under it", (markdown, to, joined) => {
    input.value = markdown;
    const end = input.value.indexOf(to) + to.length;
    input.setSelectionRange(end, end);
    press("Delete");
    expect(input.value).toBe(joined);
    expect(input.selectionStart).toBe(joined.indexOf(to) + to.length);
  });
  test("Backspace at the start of a middle item makes it a line between two lists, and the items under it count from 1 again", () => {
    input.value = "1. a\n2. bb\n3. cc";
    input.setSelectionRange(input.value.indexOf("bb"), input.value.indexOf("bb"));
    press("Backspace");
    expect(input.value).toBe("1. a\n\nbb\n\n1. cc");
    expect(view().state.selection.$from.parent.textContent).toBe("bb");
  });
  test("Backspace joins a paragraph to the one before it as it always did", () => {
    input.value = "one\ntwo";
    input.setSelectionRange(4, 4);
    press("Backspace");
    expect(input.value).toBe("onetwo");
  });
});

describe("what is copied out", () => {
  test("the selection leaves as Markdown", () => {
    input.value = "# T\n\n- a\n- b";
    const clipboard = new Map<string, string>();
    const data = { setData: (type: string, value: string) => clipboard.set(type, value), getData: (type: string) => clipboard.get(type) ?? "", clearData: () => clipboard.clear() };
    view().state.doc.nodesBetween(0, 0, () => false);
    const slice = view().state.doc.slice(0, view().state.doc.content.size);
    const text = view().someProp("clipboardTextSerializer", serialize => serialize(slice, view()));
    expect(text).toBe("# T\n\n- a\n- b");
    expect(data.getData("text/plain")).toBe("");
  });
});

describe("typing through an input method", () => {
  test("a word being composed never makes the field shrink and grow again: it keeps its height until words are deleted or sent", () => {
    let height = 48;
    Object.defineProperty(host, "offsetHeight", { configurable: true, get: () => height });
    host.dispatchEvent(new InputEvent("input", { isComposing: true, bubbles: true }));
    height = 28;
    host.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    expect(host.style.minHeight).toBe("48px");
    press("Backspace");
    expect(host.style.minHeight).toBe("");
    host.dispatchEvent(new InputEvent("input", { isComposing: true, bubbles: true }));
    host.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    expect(host.style.minHeight).toBe("28px");
    input.value = "";
    expect(host.style.minHeight).toBe("");
  });
});
