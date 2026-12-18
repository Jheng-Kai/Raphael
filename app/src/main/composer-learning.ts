/// <reference lib="es2022.intl" />
import * as api from "./api";
export interface Correction { before: string; after: string }

export const WATCH_LIMIT_MS = 180_000;

export function composerCorrections(before: string, after: string): Correction[] {
  return before && before !== after && before.length <= 20_000 && after.length <= 20_000
    ? [{ before, after }] : [];
}

function surrounds(baseline: DictationBaseline, text: string): boolean {
  return text.length <= 20_000 && text.length >= baseline.prefix.length + baseline.suffix.length
    && text.startsWith(baseline.prefix) && text.endsWith(baseline.suffix);
}

export class ComposerLearning {
  private static active?: ComposerLearning;
  private baseline?: DictationBaseline;
  private timer?: ReturnType<typeof setTimeout>;
  private size = 0;
  private stretches(): DictationBaseline[] {
    const parts: DictationBaseline[] = [];
    const now = Date.now();
    for (let part = this.baseline; part; part = part.previous) {
      if (part.text && now - part.at < WATCH_LIMIT_MS) parts.push(part);
    }
    return parts.reverse();
  }
  seed(text: string, dictated = text): void {
    const start = text.lastIndexOf(dictated);
    if (!dictated || start < 0 || text.length > 20_000) { this.clear(); return; }
    const active = ComposerLearning.active;
    if (active && active !== this && active.snapshot() !== this.baseline) active.clear();
    const prefix = text.slice(0, start), suffix = text.slice(start + dictated.length);
    this.observe(prefix + suffix);
    for (const part of this.stretches()) {
      const end = prefix.length + suffix.length - part.suffix.length;
      if (start <= part.prefix.length) part.prefix = text.slice(0, part.prefix.length + dictated.length);
      else if (start >= end) {
        const boundary = start === end && !/\s$/.test(part.text) ? prefix.trimEnd().length : end;
        part.suffix = text.slice(boundary);
      } else {
        this.clear();
        break;
      }
    }
    const previous = this.baseline;
    this.detach();
    this.restore({ text: dictated, prefix, suffix, at: Date.now(), previous });
    ComposerLearning.active = this;
  }
  snapshot(): DictationBaseline | undefined { return this.baseline; }
  restore(baseline?: DictationBaseline): void {
    if (baseline && this.baseline === baseline) return;
    this.clear();
    if (!baseline?.text || baseline.text.length + baseline.prefix.length + baseline.suffix.length > 20_000
      || baseline.at > Date.now() || Date.now() - baseline.at >= WATCH_LIMIT_MS) return;
    this.baseline = baseline;
    this.size = baseline.text.length + baseline.prefix.length + baseline.suffix.length;
    this.timer = setTimeout(() => {
      baseline.text = baseline.prefix = baseline.suffix = "";
      if (this.baseline === baseline) this.detach();
    }, WATCH_LIMIT_MS - (Date.now() - baseline.at));
  }
  private detach(): void {
    if (ComposerLearning.active === this) ComposerLearning.active = undefined;
    this.baseline = undefined; this.timer = undefined;
  }
  clear(): void {
    clearTimeout(this.timer);
    for (let part = this.baseline; part; part = part.previous) part.text = part.prefix = part.suffix = "";
    this.detach();
  }
  observe(text: string): void {
    if (!this.baseline) return;
    const parts = this.stretches();
    const matches = parts.filter(part => surrounds(part, text));
    if (!matches.length) { this.clear(); return; }
    if (matches.length !== parts.length) {
      if (matches.length !== 1) { this.clear(); return; }
      const [changed] = matches;
      for (const part of parts) {
        if (part === changed) continue;
        if (part.prefix.length < changed.prefix.length) part.suffix = text.slice(this.size - part.suffix.length);
        else part.prefix = text.slice(0, text.length - this.size + part.prefix.length);
      }
    }
    this.size = text.length;
  }
  take(text: string): Correction[] {
    this.observe(text);
    const parts = this.stretches();
    this.detach();
    return parts.flatMap(part => {
      const after = text.slice(part.prefix.length, text.length - part.suffix.length);
      return after.trim() ? composerCorrections(part.text, after) : [];
    });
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

export interface DictationBaseline { text: string; prefix: string; suffix: string; at: number; previous?: DictationBaseline }

export async function learnComposerCorrections(corrections: Correction[]): Promise<void> {
  for (const edit of corrections) {
    try {
      await api.core("dictionary.correct", { edits: [edit] });
    } catch { }
  }
}
