import type { Editor } from "@tiptap/core";
import type { EditorView } from "prosemirror-view";

export interface RichChip {
  start: number; end: number; kind: "url" | "skill" | "mention";
  mention?: string; icon?: string; accent?: string;
}

export interface RichField {
  readonly view: EditorView;
  readonly editor: Editor;
  caretRect(offset: number): DOMRect;
  setChips(chips: readonly RichChip[]): void;
  setPrediction(text: string): void;
  destroy(): void;
}

export const RICH: unique symbol = Symbol.for("raphael.richField") as never;

export function richFieldOf(element: Element | null | undefined): RichField | undefined {
  return (element as unknown as { [RICH]?: RichField } | null | undefined)?.[RICH];
}
