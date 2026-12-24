import { filesReady, keepFileReads } from "./composer-files";
import type { WireAttachment } from "./types";

export function appendSpeech(input: HTMLTextAreaElement, speech: string): void {
  const end = input.value.length;
  input.setRangeText((end ? " " : "") + speech, end, end, "end");
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

export function withSpeech<T extends { text: string }>(draft: T, speech: string): T {
  return { ...draft, text: [draft.text, speech].filter(Boolean).join(" ") };
}

export function handOverSpeech<T extends { text: string; files: WireAttachment[] }>(
  draft: T, send: (words: T) => void, restore: (words: T) => void,
): (speech: string) => void {
  let unreadable = false;
  keepFileReads(draft, () => { unreadable = true; });
  const ready = filesReady(draft.files);
  return speech => {
    void ready.then(() => {
      const words = withSpeech(draft, speech);
      if (speech && !unreadable) send(words);
      else restore(words);
    });
  };
}
