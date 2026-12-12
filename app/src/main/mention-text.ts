import { esc } from "./ui";

export interface MentionTarget {
  name: string;
  kind: "everyone" | "member" | "group" | "app";
  aliases?: readonly string[];
  accent?: string;
  mark(size: number): string;
}

export interface MentionRange { start: number; end: number; target: MentionTarget; bare?: true }

const WORD = String.raw`[\p{L}\p{N}_]`;
const LATIN = String.raw`[\p{Script=Latin}\p{N}_]`;
const LATIN_START = new RegExp(`^${LATIN}`, "u"), LATIN_END = new RegExp(`${LATIN}$`, "u");
const CODE = /```[\s\S]*?```|`[^`\n]*`/gmu;
const QUOTED = /```[\s\S]*?```|`[^`\n]*`|^\s*>.*$|[“「][^”」]*[”」]|"[^"\n]*"/gmu;
const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
type Pattern = { target: MentionTarget; pattern: RegExp; bare?: true };
const rosters = new WeakMap<readonly MentionTarget[], { patterns: Pattern[]; names: Pattern[]; texts: Map<string, MentionRange[]> }>();
const bareName = (name: string): RegExp =>
  new RegExp(`${LATIN_START.test(name) ? `(?<!${LATIN})` : ""}${escapeRegExp(name)}${LATIN_END.test(name) ? `(?!${LATIN})` : ""}`, "gu");

export function mentionRanges(text: string, targets: readonly MentionTarget[], names = false): MentionRange[] {
  if (!targets.length || (!names && !/[@＠]/u.test(text))) return [];
  let roster = rosters.get(targets);
  if (!roster) {
    roster = { patterns: targets.flatMap(target => [target.name, ...(target.aliases ?? [])].filter(Boolean).map(name => ({
      target, pattern: new RegExp(`(?<!${WORD})[@＠]${escapeRegExp(name)}(?!${WORD})`, "giu"),
    }))), names: targets.filter(target => target.kind === "member" && [...target.name].length >= 2).map(target => ({ target, pattern: bareName(target.name), bare: true as const })), texts: new Map() };
    rosters.set(targets, roster);
  }
  const key = names ? `\u0001${text}` : text;
  const known = roster.texts.get(key);
  if (known) return known;
  const open = text.replace(names ? CODE : QUOTED, quoted => " ".repeat(quoted.length));
  const hits: MentionRange[] = [];
  for (const { target, pattern, bare } of names ? [...roster.patterns, ...roster.names] : roster.patterns) for (const match of open.matchAll(pattern)) hits.push({ start: match.index, end: match.index + match[0].length, target, ...(bare ? { bare } : {}) });
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: MentionRange[] = [];
  let end = 0;
  for (const hit of hits) if (hit.start >= end) { kept.push(hit); end = hit.end; }
  if (text.length <= 65536) {
    if (roster.texts.size >= 512) roster.texts.delete(roster.texts.keys().next().value!);
    roster.texts.set(key, kept);
  }
  return kept;
}

const accentStyle = (target: MentionTarget): string => target.accent ? ` style="--mention-accent:${esc(target.accent)}"` : "";

export const mentionChipHTML = (typed: string, target: MentionTarget, size = 14): string =>
  `<span class="mention-chip" data-mention="${target.kind}"${accentStyle(target)}><span class="mention-at">${esc(typed.slice(0, 1))}<span class="mention-ico" aria-hidden="true">${target.mark(size)}</span></span>${esc(typed.slice(1))}</span>`;

export const mentionNameHTML = (typed: string, target: MentionTarget, size = 14): string =>
  `<span class="mention-name"${accentStyle(target)}><span class="mention-ico" aria-hidden="true">${target.mark(size)}</span>${esc(typed)}</span>`;

export function mentionsHTML(text: string, targets: readonly MentionTarget[], plain: (words: string) => string, names = false): string {
  let out = "", at = 0;
  for (const range of mentionRanges(text, targets, names)) {
    const typed = text.slice(range.start, range.end);
    out += plain(text.slice(at, range.start)) + (range.bare ? mentionNameHTML(typed, range.target) : mentionChipHTML(typed, range.target));
    at = range.end;
  }
  return out + plain(text.slice(at));
}
