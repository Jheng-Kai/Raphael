export type KeyFieldEvent =
  | { type: "keydown"; key: string; isComposing: boolean }
  | {
      type: "focusout";
      toPasteButton: boolean;
      documentHasFocus: boolean;
    };

export type KeyFieldAction = "submit" | "clear" | "none";

export function keyFieldAction(event: KeyFieldEvent): KeyFieldAction {
  if (event.type === "keydown") {
    return event.key === "Enter" && !event.isComposing ? "submit" : "none";
  }
  return event.toPasteButton || !event.documentHasFocus ? "none" : "clear";
}

export interface KeyFieldOptions {
  inputId: string;
  pasteSelector: string;
  submit(value: string): void;
  hasFocus?: () => boolean;
  signal?: AbortSignal;
}

export function wireKeyField(host: HTMLElement, options: KeyFieldOptions): void {
  const hasFocus = options.hasFocus ?? (() => document.hasFocus());

  host.addEventListener("keydown", (e) => {
    const input = e.target as HTMLInputElement | null;
    if (input?.id !== options.inputId) return;
    if (keyFieldAction({ type: "keydown", key: e.key, isComposing: e.isComposing }) === "submit") {
      e.preventDefault();
      options.submit(input.value);
    }
  }, { signal: options.signal });

  host.addEventListener("mousedown", (e) => {
    if ((e.target as Element | null)?.closest?.(options.pasteSelector)) e.preventDefault();
  }, { signal: options.signal });

  host.addEventListener("focusout", (e) => {
    const input = e.target as HTMLInputElement | null;
    if (input?.id !== options.inputId) return;
    const to = e.relatedTarget as Element | null;
    const action = keyFieldAction({
      type: "focusout",
      toPasteButton: !!to?.closest?.(options.pasteSelector) || !!to?.closest?.("[data-reveal]"),
      documentHasFocus: hasFocus(),
    });
    if (action === "clear") input.value = "";
  }, { signal: options.signal });
}
