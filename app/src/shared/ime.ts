export const fromIme = (event: Pick<KeyboardEvent, "isComposing" | "keyCode">): boolean =>
  event.isComposing || event.keyCode === 229;

const ACTION_KEYS = new Set([
  "Enter", "Escape", "Tab", " ", "Backspace", "Delete",
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown",
]);

function editable(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.matches("input, textarea") || target.isContentEditable);
}

export function guardImeKeys(target: Window = window): () => void {
  const guard = (event: KeyboardEvent): void => {
    if (fromIme(event) && ACTION_KEYS.has(event.key) && editable(event.target)) event.stopImmediatePropagation();
  };
  target.addEventListener("keydown", guard, true);
  return () => target.removeEventListener("keydown", guard, true);
}
