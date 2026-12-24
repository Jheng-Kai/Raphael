import { richFieldOf, type RichField } from "./composer-rich-handle";
import { fromIme } from "../shared/ime";

const KEEPS_ENTER = [
  "button", "a[href]", "input", "select", "textarea", "summary", "iframe", "audio", "video", '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]:not([tabindex="-1"])', '[role="button"]', '[role="link"]', '[role="menu"]', '[role^="menuitem"]', '[role="listbox"]', '[role="option"]',
  '[role="tab"]', '[role="switch"]', '[role="checkbox"]', '[role="radio"]', '[role="slider"]', '[role="combobox"]', '[role="textbox"]', '[role="dialog"]', ".pgv",
].join(",");
const SCROLLS_A_CONVERSATION = ".ra-scroll, .room-side-scroll";
const COVERS = '[aria-modal="true"], .mb-scrim, .modal-scrim, [role="menu"]';
const bound = new WeakSet<Document>();

function boxWithCursor(doc: Document): RichField | undefined {
  const at = doc.getSelection()?.anchorNode;
  const host = (at instanceof Element ? at : at?.parentElement)?.closest(".cmp-input");
  return host && !host.closest("[hidden], [inert]") ? richFieldOf(host) : undefined;
}

export function bindComposerEnter(doc: Document = document): void {
  if (bound.has(doc)) return;
  bound.add(doc);
  doc.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.defaultPrevented || fromIme(event)) return;
    const held = doc.activeElement;
    if (!held?.matches(SCROLLS_A_CONVERSATION) && held?.closest(KEEPS_ENTER)) return;
    const field = boxWithCursor(doc);
    if (!field) return;
    event.preventDefault();
    if ([...doc.querySelectorAll(COVERS)].some(layer => !layer.closest("[hidden], [inert]"))) return;
    const { key, code, shiftKey, ctrlKey, metaKey, altKey, repeat } = event;
    if (shiftKey) field.view.focus();
    field.view.dom.dispatchEvent(new KeyboardEvent("keydown", { key, code, shiftKey, ctrlKey, metaKey, altKey, repeat, bubbles: true, cancelable: true }));
  });
}
