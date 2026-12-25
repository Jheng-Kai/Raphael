import { guardImeKeys } from "../../shared/ime";

guardImeKeys();

export function startComposition(field: HTMLInputElement, text: string): () => void {
  field.focus();
  field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  field.value = text;
  field.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, isComposing: true }));
  for (const key of ["Enter", "Escape", "ArrowDown", "Home", "End", "Tab"]) {
    const event = new KeyboardEvent("keydown", { key, isComposing: true, bubbles: true, cancelable: true });
    if (!field.dispatchEvent(event) || document.activeElement !== field) throw new Error(`Composition lost ${key}`);
  }
  return () => field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: field.value }));
}
