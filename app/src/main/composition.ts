const composing = new WeakMap<Element, Set<() => void>>();

if (typeof window !== "undefined") {
  window.addEventListener("compositionstart", event => {
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) composing.set(event.target, new Set());
  }, true);
  window.addEventListener("compositionend", event => {
    const field = event.target;
    if (!(field instanceof Element)) return;
    const pending = composing.get(field);
    composing.delete(field);
    if (pending?.size) queueMicrotask(() => {
      for (const update of pending) if (field.isConnected) update();
    });
  }, true);
  window.addEventListener("keydown", event => {
    const field = event.target;
    if ((field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) &&
        (event.isComposing || event.keyCode === 229 || composing.has(field))) event.stopPropagation();
  }, true);
}

export function deferRepaint(update: () => void, ...roots: (Element | null)[]): boolean {
  const field = document.activeElement;
  const pending = field && composing.get(field);
  if (!pending || !roots.some(root => root?.contains(field))) return false;
  pending.add(update);
  return true;
}

export function searchOnCommit(field: HTMLInputElement, search: () => void): void {
  field.addEventListener("input", event => {
    if (!(event as InputEvent).isComposing && !composing.has(field)) search();
  });
  field.addEventListener("compositionend", search);
}
