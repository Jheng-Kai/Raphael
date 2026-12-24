type Field = HTMLInputElement | HTMLTextAreaElement;
const isField = (node: Element | null): node is Field => node?.tagName === "INPUT" || node?.tagName === "TEXTAREA";

export function keepView(root: HTMLElement, keys: readonly string[] | string, lists: readonly string[] = [], active = document.activeElement) {
  const focused = active && root.contains(active) ? active as HTMLElement : null;
  const key = typeof keys === "string" ? null : keys.find(name => focused?.hasAttribute(name));
  const selector = typeof keys === "string" ? keys : key ? `[${key}="${CSS.escape(focused!.getAttribute(key)!)}"]` : null;
  const range = isField(focused) && focused.selectionStart !== null
    ? { start: focused.selectionStart, end: focused.selectionEnd!, direction: focused.selectionDirection ?? undefined } : null;
  const positions = lists.map(name => {
    const list = root.querySelector(name);
    return { name, top: list?.scrollTop, left: list?.scrollLeft };
  });
  return (next = root) => {
    const control = selector ? next.querySelector<HTMLElement>(selector) : null;
    if (control && control !== document.activeElement) control.focus({ preventScroll: true });
    if (range && isField(control) && control.selectionStart !== null) control.setSelectionRange(range.start, range.end, range.direction);
    for (const { name, top, left } of positions) {
      const list = next.querySelector(name);
      if (list && top !== undefined && left !== undefined) { list.scrollTop = top; list.scrollLeft = left; }
    }
    return control;
  };
}

export function repaintKeepingFocus(list: HTMLElement, active: Element | null, paint: () => void): void {
  const restore = keepView(list, ["data-pane"], [], active);
  paint();
  restore();
}
