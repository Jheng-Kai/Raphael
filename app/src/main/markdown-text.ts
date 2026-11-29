// The pure text rules the message renderer (message-content.ts) and the composer's Markdown (composer-rich-markdown.ts) share:
// what an address is, where it ends, where a link's destination and a table's cells are. No DOM, no app state.

export function messageUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 8192 || /[\u0000-\u0020\u007f]/.test(raw)) return null;
  try {
    const url = new URL(raw);
    return /^(https?:)$/.test(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

/** Letters of the scripts written without spaces between words. */
const SPACELESS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u;
/** What starts a part of an address (a path segment, a query value, a fragment, a handle): a page or a person named in Chinese starts after one. */
const PART_START = "/=?#&@";

/**
 * Where an address that starts at the beginning of `text` ends. It stops at a space, a quote, CJK punctuation and at
 * Chinese, Japanese or Korean words that follow it directly (`https://example.com看這裡`), unless those words start a part of
 * the address of their own (`https://zh.wikipedia.org/wiki/臺北`). A full stop, comma or closing bracket that ends the
 * sentence around it is not part of it; a bracket the address opened itself is.
 */
export function bareUrl(text: string): string {
  let raw = /^https?:\/\/[^\s<>"'`\u2018-\u201f\u2026\u3000-\u303f\uff00-\uffef]+/i.exec(text)?.[0] ?? "";
  let at = 0, previous = "", inPart = false;
  for (const char of raw) {
    if (SPACELESS.test(char)) {
      if (!inPart && !PART_START.includes(previous)) { raw = raw.slice(0, at); break; }
      inPart = true;
    } else if (PART_START.includes(char)) inPart = false;
    previous = char; at += char.length;
  }
  for (let before = ""; before !== raw;) {
    before = raw;
    raw = raw.replace(/[.,;:!?*_]+$/, "");
    for (const [open, close] of [["(", ")"], ["[", "]"], ["{", "}"]]) {
      while (raw.endsWith(close) && raw.split(close).length > raw.split(open).length) raw = raw.slice(0, -1);
    }
  }
  return raw;
}

/**
 * A markdown link's destination as CommonMark reads it: the <...> around it (how a path with spaces or backslashes is
 * written) is dropped, and so is a title after it ("...", '...' or (...)). Every model writes these forms.
 */
export function linkDestination(raw: string): string {
  const value = raw.trim();
  const angled = /^<([^<>\n]*)>(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?$/.exec(value);
  if (angled) return angled[1].trim();
  return value.replace(/\s+(?:"[^"]*"|'[^']*'|\([^()]*\))$/, "");
}

/** Split only structural pipes; code spans and escaped pipes belong to the cell. */
export function tableCells(line: string): string[] {
  const cells: string[] = []; let cell = "", ticks = 0;
  const value = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "\\" && value[i + 1] === "|") { cell += "|"; i++; continue; }
    if (value[i] === "`") {
      const run = /^`+/.exec(value.slice(i))![0];
      ticks = ticks === run.length ? 0 : ticks || run.length;
      cell += run; i += run.length - 1; continue;
    }
    if (value[i] === "|" && !ticks) { cells.push(cell.trim()); cell = ""; }
    else cell += value[i];
  }
  cells.push(cell.trim()); return cells;
}


/** An inline equation `$…$` starting at `at` (Pandoc's rule: no space inside its edges, no digit straight after it): where it ends, or -1. */
export function mathEnd(text: string, at: number): number {
  const next = text[at + 1];
  if (!next || /\s/.test(next) || next === "$") return -1;
  for (let end = at + 1; end < text.length; end++) {
    if (text[end] === "\\") { end++; continue; }
    if (text[end] !== "$") continue;
    return end > at + 1 && !/\s/.test(text[end - 1]!) && !/\d/.test(text[end + 1] ?? "") ? end : -1;
  }
  return -1;
}

/**
 * The inline HTML a reply may use, by the tag a model writes: the tag the renderer draws for it. Nothing else of HTML is
 * read (a tag outside this list stays the words it was), and every attribute is dropped, so only a tag written here is
 * ever drawn.
 */
const INLINE_HTML: Readonly<Record<string, string>> = {
  b: "strong", strong: "strong", i: "em", em: "em", u: "u", s: "del", del: "del", strike: "del", ins: "ins", mark: "mark",
  sub: "sub", sup: "sup", kbd: "kbd", small: "small", code: "code",
};

/** `<br>` in any of its spellings (`<br/>`, `<BR />`) at the start of `text`: its length, or 0. */
export function lineBreakLength(text: string): number {
  return /^<br\s*\/?>/i.exec(text.slice(0, 16))?.[0].length ?? 0;
}

/**
 * A paired inline tag of the list above that opens at `at` and closes later in `text`: the tag to draw, the words between
 * (with nested pairs of the same tag kept whole) and where the closing tag ends. Null for an unpaired tag, an unknown
 * one, a closing tag with no opener and anything with a `<` inside its attributes.
 */
export function inlineHtmlAt(text: string, at: number): { tag: string; inner: string; end: number } | null {
  const open = /<([a-z]+)(?:\s[^<>]*)?>/iy;
  open.lastIndex = at;
  const found = open.exec(text);
  const name = found?.[1].toLowerCase();
  if (!found || !name || !Object.prototype.hasOwnProperty.call(INLINE_HTML, name)) return null;
  const pair = new RegExp(`<${name}(?:\s[^<>]*)?>|</${name}\s*>`, "gi");
  pair.lastIndex = open.lastIndex;
  for (let level = 1, next = pair.exec(text); next; next = pair.exec(text)) {
    level += next[0][1] === "/" ? -1 : 1;
    if (level === 0) return { tag: INLINE_HTML[name], inner: text.slice(open.lastIndex, next.index), end: pair.lastIndex };
  }
  return null;
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ensp: " ", emsp: " ", thinsp: " ",
  mdash: "—", ndash: "–", hellip: "…", bull: "•", middot: "·", copy: "©", reg: "®", trade: "™",
  laquo: "«", raquo: "»", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", times: "×", divide: "÷",
  deg: "°", plusmn: "±", larr: "←", rarr: "→", uarr: "↑", darr: "↓", harr: "↔", euro: "€",
  pound: "£", yen: "¥", cent: "¢", sect: "§", para: "¶", check: "✓", hearts: "♥", le: "≤", ge: "≥", ne: "≠",
};

/** An HTML entity (`&amp;`, `&nbsp;`, `&#39;`, `&#x2014;`) that starts at `at`: the character it names and its length, or null. */
export function entityAt(text: string, at: number): { char: string; length: number } | null {
  const match = /^&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,9}));/.exec(text.slice(at, at + 14));
  if (!match) return null;
  if (match[3]) return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, match[3]) ? { char: NAMED_ENTITIES[match[3]], length: match[0].length } : null;
  const code = match[1] ? Number(match[1]) : parseInt(match[2], 16);
  const printable = code >= 0x20 && code <= 0x10ffff && !(code >= 0x7f && code <= 0x9f) && !(code >= 0xd800 && code <= 0xdfff);
  return printable ? { char: String.fromCodePoint(code), length: match[0].length } : null;
}

/** Every entity of `text` as its character: the words of a link's label, which are drawn as written otherwise. */
export function decodeEntities(text: string): string {
  let out = "";
  for (let at = 0; at < text.length;) {
    const entity = text[at] === "&" ? entityAt(text, at) : null;
    out += entity ? entity.char : text[at];
    at += entity ? entity.length : 1;
  }
  return out;
}
