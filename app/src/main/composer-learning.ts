/// <reference lib="es2022.intl" />
import * as api from "./api";
export interface Correction { before: string; after: string }

export function composerCorrections(before: string, after: string): Correction[] {
  return before && before !== after && before.length <= 20_000 && after.length <= 20_000
    ? [{ before, after }] : [];
}

function surrounds(baseline: DictationBaseline, text: string): boolean {
  return text.length <= 20_000 && text.length >= baseline.prefix.length + baseline.suffix.length
    && text.startsWith(baseline.prefix) && text.endsWith(baseline.suffix);
}

export class ComposerLearning {
  private baseline?: DictationBaseline;
  private timer?: ReturnType<typeof setTimeout>;
  seed(text: string, dictated = text): void {
    const start = text.lastIndexOf(dictated);
    this.clear();
    if (!dictated || start < 0 || text.length > 20_000) return;
    this.restore({ text: dictated, prefix: text.slice(0, start), suffix: text.slice(start + dictated.length), at: Date.now() });
  }
  snapshot(): DictationBaseline | undefined { return this.baseline; }
  restore(baseline?: DictationBaseline): void {
    if (baseline && this.baseline === baseline) return;
    this.clear();
    if (!baseline?.text || baseline.text.length + baseline.prefix.length + baseline.suffix.length > 20_000
      || baseline.at > Date.now() || Date.now() - baseline.at >= 60_000) return;
    this.baseline = baseline;
    this.timer = setTimeout(() => {
      baseline.text = baseline.prefix = baseline.suffix = "";
      if (this.baseline === baseline) { this.baseline = undefined; this.timer = undefined; }
    }, 60_000 - (Date.now() - baseline.at));
  }
  clear(): void {
    clearTimeout(this.timer);
    if (this.baseline) this.baseline.text = this.baseline.prefix = this.baseline.suffix = "";
    this.baseline = undefined; this.timer = undefined;
  }
  observe(text: string): void {
    const baseline = this.baseline;
    if (!baseline) return;
    if (!surrounds(baseline, text)) this.clear();
  }
  take(text: string): Correction[] {
    const baseline = this.baseline;
    this.baseline = undefined; this.timer = undefined;
    if (!baseline || Date.now() - baseline.at >= 60_000 || !surrounds(baseline, text)) return [];
    const after = text.slice(baseline.prefix.length, text.length - baseline.suffix.length);
    return after.trim() ? composerCorrections(baseline.text, after) : [];
  }
}

export const PASTE_WAIT_MS = 3_000;

export function bindComposerLearning(input: HTMLTextAreaElement): ComposerLearning {
  const learning = new ComposerLearning();
  let awaited: { text: string; until: number } | undefined;
  const seedWhenShown = () => {
    if (!awaited) return;
    if (Date.now() > awaited.until) awaited = undefined;
    else if (input.value.includes(awaited.text)) { learning.seed(input.value, awaited.text); awaited = undefined; }
  };
  input.addEventListener("compositionend", () => { seedWhenShown(); learning.observe(input.value); });
  input.addEventListener("input", event => {
    if ((event as InputEvent).isComposing) return;
    seedWhenShown(); learning.observe(input.value);
  });
  input.addEventListener("dictation-pasted", event => {
    const text: unknown = (event as CustomEvent).detail;
    if (typeof text !== "string" || !text) return;
    awaited = { text, until: Date.now() + PASTE_WAIT_MS };
    seedWhenShown();
  });
  return learning;
}

export interface DictationBaseline { text: string; prefix: string; suffix: string; at: number }

export async function learnComposerCorrections(corrections: Correction[]): Promise<void> {
  if (!corrections.length) return;
  try {
    await api.core("dictionary.correct", { edits: corrections });
  } catch { }
}
