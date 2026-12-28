// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { quoteMatch, selectionQuote, showQuoted } from "./message-quote";

afterEach(() => { document.getSelection()?.removeAllRanges(); document.body.innerHTML = ""; vi.restoreAllMocks(); });

function mount(side?: (quote: { text: string; author: string }) => void) {
  document.body.innerHTML = '<section><div class="thread"><div class="message-text">しかねません</div><div class="bubble">Owner words</div></div><textarea></textarea></section>';
  const host = document.querySelector("section")!, thread = host.querySelector<HTMLElement>(".thread")!, input = host.querySelector("textarea")!;
  const quote = vi.fn();
  const { hide, dispose } = selectionQuote({ host, thread, active: () => host.isConnected, author: element => element.matches(".bubble") ? "You" : "Teacher", onQuote: value => quote(value), side });
  const select = (element: Element) => {
    const range = document.createRange(); range.selectNodeContents(element);
    range.getClientRects = () => [{ left: 100, right: 210, top: 100, bottom: 120, width: 110, height: 20 }] as unknown as DOMRectList;
    const selection = document.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  };
  return { host, thread, input, quote, hide, dispose, select, pill: () => host.querySelector<HTMLButtonElement>(".quote-pill")! };
}

test("only message selections offer a quote, preserving full text and author", () => {
  const m = mount(); m.select(m.thread.querySelector(".message-text")!);
  expect(m.pill().hidden).toBe(false);
  m.pill().querySelector<HTMLButtonElement>('[data-quote-action="quote"]')!.click();
  expect(m.quote).toHaveBeenCalledExactlyOnceWith({ text: "しかねません", author: "Teacher" });
  expect(m.pill().hidden).toBe(true);
  m.select(m.thread.querySelector(".bubble")!); m.pill().querySelector<HTMLButtonElement>('[data-quote-action="quote"]')!.click();
  expect(m.quote).toHaveBeenLastCalledWith({ text: "Owner words", author: "You" });
  m.select(m.input); expect(m.pill().hidden).toBe(true);
});

test("Tab reaches the selection bar and only a private selection has a side action", () => {
  const side = vi.fn(), m = mount(side);
  m.select(m.thread.querySelector(".bubble")!);
  const buttons = m.pill().querySelectorAll("button");
  expect(buttons).toHaveLength(2);
  expect(buttons[0]!.dataset.quoteAction).toBe("side");
  expect(buttons[1]!.dataset.quoteAction).toBe("quote");
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", cancelable: true }));
  expect(document.activeElement).toBe(buttons[0]);
  buttons[0]!.click();
  expect(side).toHaveBeenCalledExactlyOnceWith({ author: "You", text: "Owner words" });
  expect(m.quote).not.toHaveBeenCalled();
  expect(m.pill().hidden).toBe(true);
  m.dispose();
  const alone = mount();
  alone.select(alone.thread.querySelector(".bubble")!);
  expect(alone.pill().querySelectorAll("button")).toHaveLength(1);
  alone.dispose();
});

test("scroll, Escape, outside click and cleared selections dismiss the pill", () => {
  const m = mount(), message = m.thread.querySelector(".message-text")!;
  for (const dismiss of [
    () => m.thread.dispatchEvent(new Event("scroll")),
    () => window.dispatchEvent(new Event("resize")),
    () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })),
    () => document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })),
    () => { document.getSelection()!.removeAllRanges(); document.dispatchEvent(new Event("selectionchange")); },
  ]) { m.select(message); expect(m.pill().hidden).toBe(false); dismiss(); expect(m.pill().hidden).toBe(true); }
});

test("typing selections never query document selection or message geometry", () => {
  const m = mount(); m.input.focus();
  const selection = vi.spyOn(document, "getSelection"), geometry = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
  document.dispatchEvent(new Event("selectionchange"));
  expect(selection).not.toHaveBeenCalled(); expect(geometry).not.toHaveBeenCalled();
  expect(m.pill().hidden).toBe(true);
});

test("a table quote prefers matching cells to newer prose and keeps punctuation on one line", () => {
  const said = [["Fees: 988"], ["Part, Cost\nFrame, 120\nWheels, 80"], ["Frame 120 | Wheels 80, again"], ["OKR plan"]];
  const at = (quote: string): number => said.indexOf(quoteMatch(said, texts => texts, quote)?.turn as string[]);
  expect(at("Frame\t120\nWheels\t80")).toBe(1);
  expect(at("Cost\nFrame\t120")).toBe(1);
  expect(at("Fees: 988")).toBe(0);
  expect(at("OK.")).toBe(-1);
  expect(at("Wheels, 80")).toBe(1);
  expect(at("\n")).toBe(1);
  expect(at("\t")).toBe(-1);
});

test("a quote that runs over cells or paragraphs finds its message by its letters, a quote of one line only by its exact words", () => {
  const text = "First: apple, second: pear";
  expect(quoteMatch([text], item => [item], "First\tapple\nsecond\tpear")?.turn).toBe(text);
  expect(quoteMatch([text], item => [item], "First apple")).toBeUndefined();
});

test("exact quotes beat normalized separators and loose words never change an amount", () => {
  const quote = "Frame\t−$1.20%\nWheels\t80";
  const lines = [quote, "Frame, −$1.20%\nWheels, 80", "Frame: −$1.20% / Wheels: 80"];
  const match = (texts: string[]) => quoteMatch(texts, text => [text], quote)?.turn;
  expect(match(lines)).toBe(lines[0]);
  expect(match(lines.slice(1))).toBe(lines[1]);
  expect(match(lines.slice(2))).toBe(lines[2]);
  for (const mark of ["−", "$", ".", "%"]) expect(match([lines[2]!.replace(mark, "")])).toBeUndefined();
  expect(match([lines[1]! + "%"])).toBeUndefined();
  for (const amount of ["12,30", "12.30", "1230%", "1230−", "1230€", "12300"]) {
    expect(quoteMatch(["Price: " + amount], text => [text], "Price\t1230")).toBeUndefined();
  }
  expect(quoteMatch(["first   second"], word => [word], "first second")?.turn).toBe("first   second");
});

test("a quote can cross into an open toggle in its bubble but cannot cross bubbles", () => {
  const m = mount();
  m.thread.innerHTML = '<div class="ans"><div class="message-text"><p>First</p><details open><summary>More</summary><div class="message-text">Last</div></details></div></div><div class="ans">Other</div>';
  const selectTo = (end: Element) => {
    const range = document.createRange();
    range.setStart(m.thread.querySelector("p")!.firstChild!, 0);
    range.setEnd(end.firstChild!, 4);
    range.getClientRects = () => [new DOMRect(100, 100, 100, 20)] as unknown as DOMRectList;
    const selection = getSelection()!;
    selection.removeAllRanges(); selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  };
  selectTo(m.thread.querySelector("details .message-text")!);
  expect(m.pill().hidden).toBe(false);
  m.pill().querySelector<HTMLButtonElement>('[data-quote-action="quote"]')!.click();
  expect(m.quote).toHaveBeenCalledWith({ author: "Teacher", text: "FirstMoreLast" });
  selectTo(m.thread.lastElementChild!);
  expect(m.pill().hidden).toBe(true);
  m.dispose();
  expect(m.pill()).toBeNull();
});

test("loose table quotes preserve every boundary between neighbouring numbers", () => {
  const match = (text: string, quote = "A\t1\t23") => quoteMatch([text], item => [item], quote);
  for (const candidate of ["A, 12, 3", "A: 123", "A | 12 | 3", "A\n12\n3", "A: 1.23", "A: 1,23"]) expect(match(candidate)).toBeUndefined();
  expect(match("A: 1 / 23")?.turn).toBe("A: 1 / 23");
  expect(match("A: １２ / ３", "A\t１\t２３")).toBeUndefined();
  expect(match("A: 12 / 3 / 4", "A\t1\t23\t4")).toBeUndefined();
});

test("a pressed quote brings the paragraph it was taken from into view, and the whole turn when its words are gone", () => {
  document.body.innerHTML = '<li class="tn"><div class="bubble">Rent and food</div><div class="message-text"><p>Rent is 900.</p><p>Food is 300.</p></div><div class="message-text"><p>Files follow.</p></div></li>';
  const shown = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
  const turn = document.querySelector(".tn")!, [rent, food] = turn.querySelectorAll("p");
  for (const [words, place] of [["Food is", food], ["Rent is", rent], ["900.Food", rent!.parentElement], ["Rent and", turn.querySelector(".bubble")], ["Water", turn]] as const) {
    showQuoted(turn, words);
    expect(shown.mock.contexts[shown.mock.contexts.length - 1]).toBe(place);
  }
  showQuoted(null, "Food");
  expect(shown).toHaveBeenCalledTimes(5);
});
