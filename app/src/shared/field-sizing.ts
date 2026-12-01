export const CONTENT_SIZED = [
  ".cmp-input", ".conversation-card textarea", ".au-pop .mb-ta",
  ".ms-list > .mb-ta.ms-field", ".owner-profile textarea.field:focus",
].join(", ");

export function fitToContent(field: HTMLTextAreaElement): void {
  const style = getComputedStyle(field);
  field.style.height = "auto";
  const length = (value: string): number => parseFloat(value) || 0;
  const border = length(style.borderTopWidth) + length(style.borderBottomWidth);
  const padding = length(style.paddingTop) + length(style.paddingBottom);
  const height = style.boxSizing === "border-box" ? field.scrollHeight + border : field.scrollHeight - padding;
  field.style.height = `${Math.max(0, height)}px`;
}

export function sizeFieldsByScript(doc: Document = document, supported = CSS.supports("field-sizing", "content")): boolean {
  if (supported) return false;
  const fit = (target: EventTarget | null): void => {
    if (target instanceof HTMLTextAreaElement && target.matches(CONTENT_SIZED)) fitToContent(target);
  };
  doc.addEventListener("input", event => fit(event.target), true);
  doc.addEventListener("focusin", event => fit(event.target), true);
  const view = doc.defaultView;
  if (view) {
    const prototype = view.HTMLTextAreaElement.prototype;
    const value = Object.getOwnPropertyDescriptor(prototype, "value");
    if (value?.set && value.get) {
      Object.defineProperty(prototype, "value", {
        ...value,
        set(this: HTMLTextAreaElement, text: string) {
          value.set!.call(this, text);
          if (this.isConnected && this.matches(CONTENT_SIZED)) queueMicrotask(() => fitToContent(this));
        },
      });
    }
  }
  doc.documentElement.dataset.fieldSizing = "script";
  return true;
}
