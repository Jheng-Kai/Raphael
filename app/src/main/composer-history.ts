import { textPositionRect } from "./text-position";
import { menuIsOpenFor } from "./ui";

export const RECALL = "historyRecall";

export function bindComposerHistory(input: HTMLTextAreaElement, sent: () => Promise<readonly string[]>): void {
  let texts: readonly string[] = [], at = -1, draft = "", loading = false, writing = false;
  const edits = new Map<number, string>();
  const reset = (): void => { at = -1; draft = ""; edits.clear(); };

  const own = Object.getOwnPropertyDescriptor(input, "value") ?? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!;
  Object.defineProperty(input, "value", { configurable: true, get: () => own.get!.call(input), set: (value: string) => { own.set!.call(input, value); if (!writing) reset(); } });

  const put = (value: string): void => {
    writing = true;
    try { input.value = value; } finally { writing = false; }
    input.setSelectionRange(value.length, value.length);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: RECALL }));
  };
  const walk = (to: number): void => {
    if (at >= 0) { if (input.value === texts[at]) edits.delete(at); else edits.set(at, input.value); }
    at = to;
    if (to < 0) { const back = draft; reset(); put(back); return; }
    put(edits.get(to) ?? texts[to]);
  };
  const rowOf = (position: number): number => Math.round(textPositionRect(input, position).top);
  const firstLine = (): boolean => !input.value.slice(0, input.selectionStart).includes("\n") && rowOf(input.selectionStart) === rowOf(0);
  const lastLine = (): boolean => !input.value.slice(input.selectionEnd).includes("\n") && rowOf(input.selectionEnd) === rowOf(input.value.length);

  input.addEventListener("keydown", event => {
    if ((event.key !== "ArrowUp" && event.key !== "ArrowDown") || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || input.selectionStart !== input.selectionEnd || menuIsOpenFor(input)) return;
    if (event.key === "ArrowDown") {
      if (at < 0 || !lastLine()) return;
      event.preventDefault(); walk(at - 1);
      return;
    }
    if (!firstLine()) return;
    if (at >= 0) {
      if (at + 1 >= texts.length) return;
      event.preventDefault(); walk(at + 1);
      return;
    }
    event.preventDefault();
    if (loading) return;
    loading = true;
    const before = input.value;
    void sent().then(found => {
      if (!found.length || input.value !== before) return;
      texts = found; draft = before; edits.clear();
      walk(0);
    }, () => { }).finally(() => { loading = false; });
  });
}
