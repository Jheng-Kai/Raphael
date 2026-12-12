import { esc } from "./ui";

export interface MentionTarget {
  id?: number;
  name: string;
  kind: "everyone" | "member" | "group" | "app";
  aliases?: readonly string[];
  accent?: string;
  mark(size: number): string;
}

export interface MentionRange { start: number; end: number; target: MentionTarget }

const WORD = String.raw`[\p{L}\p{N}_]`;
const QUOTED = /```[\s\S]*?```|`[^`\n]*`|^\s*>.*$|[“「][^”」]*[”」]|"[^"\n]*"/gmu;
const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
type Pattern = { target: MentionTarget; pattern: RegExp };
const rosters = new WeakMap<readonly MentionTarget[], { patterns: Pattern[]; texts: Map<string, MentionRange[]> }>();

export function mentionRanges(text: string, targets: readonly MentionTarget[]): MentionRange[] {
  if (!targets.length || !/[@＠]/u.test(text)) return [];
  let roster = rosters.get(targets);
  if (!roster) {
    roster = { patterns: targets.flatMap(target => [target.name, ...(target.aliases ?? [])].filter(Boolean).map(name => ({
      target, pattern: new RegExp(`(?<!${WORD})[@＠]${escapeRegExp(name)}(?!${WORD})`, "giu"),
    }))), texts: new Map() };
    rosters.set(targets, roster);
  }
  const known = roster.texts.get(text);
  if (known) return known;
  const open = text.replace(QUOTED, quoted => " ".repeat(quoted.length));
  const hits: MentionRange[] = [];
  for (const { target, pattern } of roster.patterns) for (const match of open.matchAll(pattern)) hits.push({ start: match.index, end: match.index + match[0].length, target });
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: MentionRange[] = [];
  let end = 0;
  for (const hit of hits) if (hit.start >= end) { kept.push(hit); end = hit.end; }
  if (text.length <= 65536) {
    if (roster.texts.size >= 512) roster.texts.delete(roster.texts.keys().next().value!);
    roster.texts.set(text, kept);
  }
  return kept;
}

const accentStyle = (target: MentionTarget): string => target.accent ? ` style="--mention-accent:${esc(target.accent)}"` : "";

export const mentionChipHTML = (typed: string, target: MentionTarget, size = 14): string =>
  `<span class="mention-chip" data-mention="${target.kind}"${accentStyle(target)}><span class="mention-at">${esc(typed.slice(0, 1))}<span class="mention-ico" aria-hidden="true">${target.mark(size)}</span></span>${esc(typed.slice(1))}</span>`;

export const mentionNameHTML = (label: string, target: MentionTarget, size = 14): string =>
  `<span class="mention-name"${accentStyle(target)}><span class="mention-ico" aria-hidden="true">${target.mark(size)}</span>${esc(label)}</span>`;

export const teammateOf = (destination: string, targets: readonly MentionTarget[]): MentionTarget | null | undefined => {
  const id = /^member:(\d+)$/i.exec(destination)?.[1];
  return id === undefined ? undefined : targets.find(target => target.kind === "member" && target.id === Number(id)) ?? null;
};

export function mentionsHTML(text: string, targets: readonly MentionTarget[], plain: (words: string) => string): string {
  let out = "", at = 0;
  for (const range of mentionRanges(text, targets)) {
    out += plain(text.slice(at, range.start)) + mentionChipHTML(text.slice(range.start, range.end), range.target);
    at = range.end;
  }
  return out + plain(text.slice(at));
}
