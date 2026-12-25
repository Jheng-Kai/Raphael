export const KEYS_ATTRIBUTE = "data-keys";
export const POINTER_ATTRIBUTE = "data-pointing";
const MODIFIERS = new Set(["Shift", "Control", "Alt", "AltGraph", "Meta"]);

export const pointerMoved = (event: PointerEvent): boolean => !!(event.movementX || event.movementY);

export function installFocusKeys(doc: Document = document): () => void {
  const root = doc.documentElement;
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === "Tab") root.setAttribute(KEYS_ATTRIBUTE, "");
    if (!MODIFIERS.has(event.key)) root.removeAttribute(POINTER_ATTRIBUTE);
  };
  const reveal = (event: FocusEvent): void => {
    const target = event.target;
    if (!root.hasAttribute(KEYS_ATTRIBUTE) || !(target instanceof HTMLElement)) return;
    let area = target.parentElement?.closest<HTMLElement>(".ms-scroll, .mb-det-scroll, .peer-scroll, .mb-dlg-body, .mc-source-list, .mc-scroll, .mc-pane, .bgq-list, .mb-scroll, .lang-list, .ra-scroll, .room-side-scroll, .rp-scroll");
    if (area?.matches(".mc-scroll") && getComputedStyle(area).overflowY === "visible") area = area.closest(".mc-pane");
    if (!area || area.scrollHeight <= area.clientHeight) return;
    const style = getComputedStyle(area);
    if (!style.maskImage || style.maskImage === "none") return;
    const box = area.getBoundingClientRect(), focus = target.getBoundingClientRect();
    const top = box.top + (parseFloat(style.scrollPaddingTop) || 0);
    const bottom = box.bottom - (parseFloat(style.scrollPaddingBottom) || 0);
    if (focus.top < top) area.scrollTop += focus.top - top;
    else if (focus.bottom > bottom) area.scrollTop += Math.min(focus.top - top, focus.bottom - bottom);
  };
  const onPointer = (): void => {
    root.removeAttribute(KEYS_ATTRIBUTE);
    root.setAttribute(POINTER_ATTRIBUTE, "");
  };
  const onMove = (event: PointerEvent): void => {
    if (!pointerMoved(event)) return;
    if (!root.hasAttribute(POINTER_ATTRIBUTE) && event.target instanceof Element && event.target.closest("button")) root.setAttribute(POINTER_ATTRIBUTE, "");
  };
  doc.addEventListener("keydown", onKey, true);
  doc.addEventListener("focusin", reveal, true);
  doc.addEventListener("pointerdown", onPointer, true);
  doc.addEventListener("pointermove", onMove, true);
  return () => {
    doc.removeEventListener("keydown", onKey, true);
    doc.removeEventListener("focusin", reveal, true);
    doc.removeEventListener("pointerdown", onPointer, true);
    doc.removeEventListener("pointermove", onMove, true);
    root.removeAttribute(KEYS_ATTRIBUTE);
    root.removeAttribute(POINTER_ATTRIBUTE);
  };
}
