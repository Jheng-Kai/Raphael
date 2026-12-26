export function isLocalAddress(url: string): boolean {
  const host = new URL(url).hostname.replace(/\.$/, "");
  return !host.includes(".") || /\.(?:local|localhost|internal|lan)$/.test(host) || /^(?:0\.|127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host);
}

export function messageUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 8192 || /[\u0000-\u0020\u007f]/.test(raw)) return null;
  try {
    const url = new URL(raw);
    return /^(https?:)$/.test(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export function messageLinkUrl(raw: string): string | null {
  if (!/^mailto:/i.test(raw)) return messageUrl(raw);
  if (raw.length > 8192 || /[\s\u0000-\u001f\u007f]|%0[ad]/i.test(raw)) return null;
  try {
    const url = new URL(raw);
    return url.pathname && !url.pathname.startsWith("/") && !url.host ? url.href : null;
  } catch { return null; }
}

const SPACELESS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u;
const PART_START = "/=?#&@";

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

const MAIL = /[a-z0-9._%+-]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?![a-z0-9_@-]|\.[a-z0-9]|\/|:\S)/iy;
const MAIL_JOINED = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}._%+\-@\/\\]/u;

export function bareMail(text: string, at: number): string {
  if (MAIL_JOINED.test(text[at - 1] ?? "")) return "";
  MAIL.lastIndex = at;
  const address = MAIL.exec(text)?.[0] ?? "";
  if (!address || /(?:mailto:|\/\/[^\s<>"']*)$/i.test(text.slice(Math.max(0, at - 2048), at))) return "";
  return address;
}

export function linkDestination(raw: string): string {
  const value = raw.trim();
  const angled = /^<([^<>\n]*)>(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?$/.exec(value);
  if (angled) return angled[1].trim();
  return value.replace(/\s+(?:"[^"]*"|'[^']*'|\([^()]*\))$/, "");
}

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

const INLINE_HTML: Readonly<Record<string, string>> = {
  b: "strong", strong: "strong", i: "em", em: "em", u: "u", s: "del", del: "del", strike: "del", ins: "ins", mark: "mark",
  sub: "sub", sup: "sup", kbd: "kbd", small: "small", code: "code", a: "a",
};
export const inlineHtmlName = (name: string): string | undefined =>
  Object.prototype.hasOwnProperty.call(INLINE_HTML, name) ? INLINE_HTML[name] : undefined;

export const BLOCK_HTML = new Set("p h1 h2 h3 h4 h5 h6 ul ol blockquote div section pre table details".split(" "));
const VOID_HTML = new Set(["br", "hr", "img"]);
const PAIRED_HTML = new Set([...Object.keys(INLINE_HTML), ...BLOCK_HTML, "li", "thead", "tbody", "tr", "th", "td", "summary"]);

interface HtmlTag { name: string; closing: boolean; selfClosing: boolean; attributes: string; end: number }
export interface HtmlElement extends HtmlTag { inner: string }

export function htmlTagAt(text: string, at: number): HtmlTag | null {
  const tag = /<(\/?)([a-z][\w:-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*?)\s*(\/?)>/iy;
  tag.lastIndex = at;
  const match = tag.exec(text);
  if (!match) return null;
  const [, slash, name, attributes, selfClosing] = match;
  return { name: name.toLowerCase(), closing: !!slash, selfClosing: !!selfClosing, attributes, end: tag.lastIndex };
}

export function htmlAttribute(tag: HtmlTag, name: string): string | undefined {
  for (const [, key, double, single, bare] of tag.attributes.matchAll(/([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+)))?/g)) {
    if (key.toLowerCase() === name) return decodeEntities(double ?? single ?? bare ?? "");
  }
}

export const MARKDOWN_FENCE = /^\s*(`{3,}|~{3,})\s*(([^\s`]*)[^`]*)$/;
export const fenceClose = (marker: string): RegExp => new RegExp(`^\\s*${marker[0]}{${marker.length},}\\s*$`);

export function markdownCodeEnd(text: string, at: number): number {
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  const lineEnd = text.indexOf("\n", at);
  const fence = !text.slice(lineStart, at).trim() && MARKDOWN_FENCE.exec(text.slice(at, lineEnd < 0 ? text.length : lineEnd));
  if (fence) {
    const close = new RegExp(fenceClose(fence[1]).source.replace(/\\s/g, "[^\\S\\n]"), "gm");
    close.lastIndex = lineEnd < 0 ? text.length : lineEnd + 1;
    return close.exec(text) ? close.lastIndex : text.length;
  }
  if (text[at] !== "`") return at + 1;
  const marker = /^`+/.exec(text.slice(at))![0];
  const end = text.indexOf(marker, at + marker.length);
  return end > at + marker.length ? end + marker.length : at + marker.length;
}

export function htmlElementAt(text: string, open: HtmlTag, paired: ReadonlySet<string> = PAIRED_HTML): HtmlElement | null {
  if (open.closing) return null;
  if (VOID_HTML.has(open.name)) return { ...open, inner: "" };
  if (!paired.has(open.name) || open.selfClosing) return null;
  const stack = [open.name], next = /[<`~\\]/g;
  next.lastIndex = open.end;
  for (let match = next.exec(text); match; match = next.exec(text)) {
    const index = match.index, parent = stack[stack.length - 1];
    if (match[0] !== "<") {
      if (parent !== "pre" && parent !== "code") next.lastIndex = match[0] === "\\" ? index + 2 : markdownCodeEnd(text, index);
      continue;
    }
    const tag = htmlTagAt(text, index);
    if (!tag) continue;
    next.lastIndex = tag.end;
    if (parent === "pre" || parent === "code") {
      if (!tag.closing || tag.name !== parent) continue;
    } else if (!paired.has(tag.name) || tag.selfClosing) continue;
    if (tag.closing) {
      if (tag.attributes || tag.name !== parent) return null;
      stack.pop();
      if (!stack.length) return { ...open, inner: text.slice(open.end, index), end: tag.end };
    } else {
      if (stack.length >= 24) return null;
      stack.push(tag.name);
    }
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

export function entityAt(text: string, at: number): { char: string; length: number } | null {
  const match = /^&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,9}));/.exec(text.slice(at, at + 14));
  if (!match) return null;
  if (match[3]) return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, match[3]) ? { char: NAMED_ENTITIES[match[3]], length: match[0].length } : null;
  const code = match[1] ? Number(match[1]) : parseInt(match[2], 16);
  const printable = code >= 0x20 && code <= 0x10ffff && !(code >= 0x7f && code <= 0x9f) && !(code >= 0xd800 && code <= 0xdfff);
  return printable ? { char: String.fromCodePoint(code), length: match[0].length } : null;
}

export function decodeEntities(text: string): string {
  let out = "";
  for (let at = 0; at < text.length;) {
    const entity = text[at] === "&" ? entityAt(text, at) : null;
    out += entity ? entity.char : text[at];
    at += entity ? entity.length : 1;
  }
  return out;
}
