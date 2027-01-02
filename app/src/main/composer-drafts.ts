import type { SentAnswer } from "./page-answers";
import type { DictationBaseline } from "./composer-learning";
import type { MessageQuote, TurnAttachment, WireAttachment } from "./types";
import { plainWords } from "./composer-rich-markdown";
import { DRAFT_STORAGE_KEY, removedDraft } from "./startup-snapshot";

export { DRAFT_STORAGE_KEY };
export interface DraftWords<Q> { text: string; quote?: Q; pageId?: string }

function stored(): Record<string, DraftWords<unknown>> {
  try {
    const value = JSON.parse(localStorage.getItem(DRAFT_STORAGE_KEY) ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

export function readDraftWords<Q>(key: string): DraftWords<Q> | undefined {
  const value = stored()[key];
  return value && typeof value.text === "string" && (value.text.trim() || value.quote) ? { text: value.text, ...(value.quote && typeof value.quote === "object" ? { quote: value.quote as Q } : {}), ...(typeof value.pageId === "string" ? { pageId: value.pageId } : {}) } : undefined;
}

export const DRAFT_EVENT = "raphael:composer-draft";

export function writeDraftWords<Q>(key: string, draft?: DraftWords<Q>): void {
  try {
    const values = stored();
    if (draft && !removedDraft(key) && (draft.text.trim() || draft.quote)) values[key] = draft; else delete values[key];
    if (Object.keys(values).length) localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(values));
    else localStorage.removeItem(DRAFT_STORAGE_KEY);
  } catch { }
  globalThis.dispatchEvent?.(new CustomEvent(DRAFT_EVENT, { detail: key }));
}

let read: { raw: string | null; words: Map<string, string> } = { raw: null, words: new Map() };

export function unsentWords(scope: "member" | "room", id: number): string {
  let raw: string | null = null;
  try { raw = localStorage.getItem(DRAFT_STORAGE_KEY); } catch { }
  if (raw !== read.raw) {
    const words = new Map<string, string>();
    for (const [key, value] of Object.entries(stored())) if (typeof value?.text === "string" && value.text.trim()) words.set(key, plainWords(value.text));
    read = { raw, words };
  }
  if (scope === "room") return read.words.get(`room:${id}`) ?? "";
  const main = read.words.get(`member:${id}:main`);
  if (main) return main;
  for (const [key, text] of read.words) if (key.startsWith(`member:${id}:`)) return text;
  return "";
}

export interface ComposerFile extends WireAttachment {
  id: number;
  size?: number;
  pending?: boolean;
}

export interface ComposerDraft {
  answer?: SentAnswer;
  dictation?: DictationBaseline;
  pageId?: string;
  text: string;
  files: ComposerFile[];
  missing: TurnAttachment[];
  quote?: MessageQuote;
}

export function mergeDrafts(first: ComposerDraft | undefined, second: ComposerDraft | undefined): ComposerDraft | undefined {
  if (!first || !second) return first ?? second;
  const apart = first.quote && second.quote && first.quote.text !== second.quote.text ? second.quote.text.replace(/^/gm, "> ") : "";
  return {
    text: [first.text, apart, second.text].filter(Boolean).join("\n\n"), files: [...first.files, ...second.files], missing: [...first.missing, ...second.missing],
    answer: first.answer ?? second.answer, quote: first.quote ?? second.quote, dictation: first.dictation, pageId: first.pageId,
  };
}
