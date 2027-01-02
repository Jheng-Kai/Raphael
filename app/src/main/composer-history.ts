import { textPositionRect } from "./text-position";
import { menuIsOpenFor } from "./ui";

export const RECALL = "historyRecall";

interface Entry { text: string; pageId?: string }
const walks = new WeakMap<HTMLTextAreaElement, () => Entry | undefined>();
export const unsentEntry = (input: HTMLTextAreaElement, pageId?: string): Entry => walks.get(input)?.() ?? { text: input.value, pageId };

export function bindComposerHistory(input: HTMLTextAreaElement, sent: () => Promise<readonly string[]>, page?: { pageId?: string; restore(id?: string): void }): void {
  let texts: readonly string[] = [], at = -1, draft: Entry = { text: "" }, loading = false, writing = false, revision = 0;
  const edits = new Map<number, Entry>(), recalled = new Map<number, string>();
  const reset = (): void => { at = -1; draft = { text: "" }; edits.clear(); recalled.clear(); revision++; loading = false; };
  walks.set(input, () => at >= 0 && input.value === recalled.get(at) ? draft : undefined);

  const own = Object.getOwnPropertyDescriptor(input, "value") ?? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!;
  Object.defineProperty(input, "value", { configurable: true, get: () => own.get!.call(input), set: (value: string) => { own.set!.call(input, value); if (!writing) reset(); } });

  const put = ({ text: value, pageId }: Entry): void => {
    writing = true;
    try { input.value = value; } finally { writing = false; }
    page?.restore(pageId);
    input.setSelectionRange(value.length, value.length);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: RECALL }));
  };
  const walk = (to: number): void => {
    if (at >= 0) edits.set(at, { text: input.value, pageId: page?.pageId });
    at = to;
    if (to < 0) { const back = draft; reset(); put(back); return; }
    put(edits.get(to) ?? { text: texts[to] });
    if (!recalled.has(to)) recalled.set(to, input.value);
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
    const before = input.value, mine = revision;
    void sent().then(found => {
      if (mine !== revision || !found.length || input.value !== before) return;
      texts = found; draft = { text: before, pageId: page?.pageId }; edits.clear(); recalled.clear();
      walk(0);
    }, () => { }).finally(() => { if (mine === revision) loading = false; });
  });
}
