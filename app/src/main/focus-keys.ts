export const KEYS_ATTRIBUTE = "data-keys";
export const POINTER_ATTRIBUTE = "data-pointing";
const MODIFIERS = new Set(["Shift", "Control", "Alt", "AltGraph", "Meta"]);

export function installFocusKeys(doc: Document = document): () => void {
  const root = doc.documentElement;
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === "Tab") root.setAttribute(KEYS_ATTRIBUTE, "");
    if (!MODIFIERS.has(event.key)) root.removeAttribute(POINTER_ATTRIBUTE);
  };
  const onPointer = (): void => {
    root.removeAttribute(KEYS_ATTRIBUTE);
    root.setAttribute(POINTER_ATTRIBUTE, "");
  };
  const onMove = (event: PointerEvent): void => {
    if (!event.movementX && !event.movementY) return;
    if (!root.hasAttribute(POINTER_ATTRIBUTE) && event.target instanceof Element && event.target.closest("button")) root.setAttribute(POINTER_ATTRIBUTE, "");
  };
  doc.addEventListener("keydown", onKey, true);
  doc.addEventListener("pointerdown", onPointer, true);
  doc.addEventListener("pointermove", onMove, true);
  return () => {
    doc.removeEventListener("keydown", onKey, true);
    doc.removeEventListener("pointerdown", onPointer, true);
    doc.removeEventListener("pointermove", onMove, true);
    root.removeAttribute(KEYS_ATTRIBUTE);
    root.removeAttribute(POINTER_ATTRIBUTE);
  };
}
