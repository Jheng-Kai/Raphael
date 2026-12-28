import { cancelGesture } from "../shared/cancel-gesture";
import { patchHTML, sendGlyph } from "./ui";

interface Draft {
  files: readonly { id: number; pending?: boolean }[];
  text: string;
  visit: number;
  destination?: string;
  quote?: unknown;
  draftPage?: string;
  openPage?: string;
}

export function pendingSend(button: HTMLButtonElement, draft: () => Draft) {
  let waiting: Draft | undefined;
  const cancel = (): void => {
    if (!waiting) return;
    waiting = undefined;
    button.removeAttribute("aria-busy");
    button.removeAttribute("aria-disabled");
    patchHTML(button, sendGlyph());
  };
  const sync = (): void => {
    if (!waiting) return;
    const now = draft();
    if (button.disabled || now.visit !== waiting.visit || now.destination !== waiting.destination ||
        now.text !== waiting.text || now.quote !== waiting.quote || now.draftPage !== waiting.draftPage || now.openPage !== waiting.openPage ||
        now.files.length !== waiting.files.length || now.files.some((file, i) => file.id !== waiting!.files[i].id)) cancel();
  };
  return {
    cancel, sync,
    get busy() { return !!waiting; },
    defer(reads: Promise<void>, submit: () => void, idle?: Promise<void>): boolean {
      if (waiting) return true;
      const pressed = draft();
      if (!idle && !pressed.files.some(file => file.pending)) return false;
      waiting = pressed;
      button.setAttribute("aria-busy", "true");
      button.setAttribute("aria-disabled", "true");
      patchHTML(button, '<span class="spin" aria-hidden="true"></span>');
      cancelGesture(button.ownerDocument).sync();
      void Promise.all([reads, idle]).then(() => {
        sync();
        if (waiting !== pressed) return;
        cancel();
        if (button.isConnected && !button.closest("[hidden]") && !draft().files.some(file => file.pending)) submit();
      }, () => { if (waiting === pressed) cancel(); });
      return true;
    },
  };
}
