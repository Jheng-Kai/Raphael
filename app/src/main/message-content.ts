// One typed reply parser for history, streaming, search and copy. Only generated tags enter HTML.
import { highlightHTML } from "./conversation";
import { IS_MAC } from "../shared/platform";
import { getLocale, t } from "./i18n";
import { mentionsHTML, type MentionTarget } from "./mention-text";
import { esc, ico, iconBtn } from "./ui";
import { answerFormHTML } from "./message-forms";
import { answerFormText, isAnswerFormKind, parseAnswerForm } from "../shared/answer-forms";
import { publicEventText } from "./public-event";
import { composioText } from "./composio-result";
import { BLOCK_HTML, MARKDOWN_FENCE, bareUrl, decodeEntities, entityAt, fenceClose, htmlAttribute, htmlElementAt, htmlTagAt, inlineHtmlName, linkDestination, markdownCodeEnd, mathEnd, messageLinkUrl, messageUrl, tableCells, type HtmlElement } from "./markdown-text";
import { mathHTML } from "./math-html";
import { SERVICE_ICONS, brandStyle, hasLogo, serviceIconOf, serviceIconSVG, serviceLogoHTML } from "./service-icons";

export { bareUrl, linkDestination, messageUrl, tableCells } from "./markdown-text";

// Team file chips keep their own opener. Other paths can become links after the core checks them.
const TEAM_FILE = /^\/home\/cua\/team\/[^\s<>"'`]+$/;
export function fileChipHTML(label: string, attrs: string, title = t("agent.openFile")): string {
  return `<button type="button" class="btn team-file"${attrs} title="${esc(title)}">${ico("file")}<span>${label}</span></button>`;
}
const LOCAL_PATH = /^(?:\/(?!\/)|[A-Za-z]:[\\/])/;
const drivePath = (path: string): string => !IS_MAC && /^\/?[A-Za-z]:[\\/]/.test(path)
  ? path.replace(/^\/(?=[A-Za-z]:)/, "").replace(/\//g, "\\") : path;

/** Decode only the local path. Line references can change its label, never its opening target. */
function fileUrlPath(target: string): { path: string; hasSuffix: boolean; lines: string } | null {
  const match = /^file:\/\/(?:localhost)?(\/[^?#]*)(\?[^#]*)?(?:#(.*))?$/i.exec(target);
  if (!match) return null;
  const [, pathname, search, fragment] = match;
  try {
    const path = decodeURIComponent(pathname);
    if (!LOCAL_PATH.test(path) || /[\u0000-\u001f]/.test(path)) return null;
    const line = /^L(\d+)(?:C\d+)?(?:-L(\d+)(?:C\d+)?)?$/.exec(fragment ?? "");
    const lines = line ? `:${line[1]}${line[2] ? `-${line[2]}` : ""}` : "";
    return { path: path.replace(/^\/(?=[A-Za-z]:[\\/])/, ""), hasSuffix: search !== undefined || fragment !== undefined, lines };
  } catch { return null; }
}

/** A path as inline code, pressable once checked; `name` shows it by its name instead, with the whole path as its title. */
function pathHTML(path: string, query: string, teamChip = true, name?: string, lines = ""): string {
  if (teamChip && TEAM_FILE.test(path)) {
    const base = (lines && name) || path.slice(path.lastIndexOf("/") + 1);
    return fileChipHTML(highlightHTML(base + lines, query), ` data-act="team-file-open" data-path="${esc(path)}"`, lines ? path : undefined);
  }
  const shown = drivePath(path);
  const candidate = LOCAL_PATH.test(path) && path.length <= 4096 && !/[\u0000-\u001f]/.test(path);
  return `<code${candidate ? ` data-message-path="${esc(shown)}"` : ""}${name || lines ? ` title="${esc(shown)}"` : ""}>${highlightHTML((name ?? shown) + lines, query)}</code>`;
}

function barePath(text: string, at: number): string {
  if (at && !/[\s([{"'“‘（「『]/.test(text[at - 1])) return "";
  const char = text[at];
  if (char !== "/" && text[at + 1] !== ":") return "";
  const path = /^(?:\/(?!\/)(?:[A-Za-z]:[\\/])?|[A-Za-z]:[\\/])[^\s<>"'`()[\]{}，。！？；：、）】」』]+/.exec(text.slice(at))?.[0];
  return path?.replace(/[.,;!?]+$/, "") ?? "";
}

/**
 * The files a conversation knows, by stored id: the only ids an `attachment:<id>` link may open. A model writes such a link to a
 * file it delivered (the core reads the same form, members/library.py); the app opens it only when that file is the conversation's
 * own, and never by a path.
 */
export type KnownFiles = ReadonlyMap<string, { name: string }>;
const ATTACHMENT_LINK = /^(?:attachment:(?:attachments\/)?|attachments\/)([a-f0-9]{32}\.[a-z0-9]{1,12})$/;
/** The stored id a link's target names, or null for any other target. */
export const attachmentTarget = (target: string): string | null => ATTACHMENT_LINK.exec(target.trim())?.[1] ?? null;
/** The known ids that words mention: a kept reply stays as drawn only while they are the same. */
export function fileLinkStamp(text: string, files: KnownFiles | undefined): string {
  if (!files?.size || !text.includes("attachment")) return "";
  const ids = new Set<string>();
  for (const found of text.matchAll(/[a-f0-9]{32}\.[a-z0-9]{1,12}/g)) if (files.has(found[0])) ids.add(found[0]);
  return [...ids].sort().join(",");
}
/** Whether a link's target is of the `attachment:` kind, whatever follows: it never shows as raw text. */
const isAttachmentLink = (target: string): boolean => attachmentTarget(target) !== null || /^attachments?:/i.test(target.trim());
/** A link to a file of the conversation is its chip, which opens the file as every other chip of a file does; any other is its words alone. */
function attachmentLinkHTML(target: string, label: string, files: KnownFiles | undefined, query: string): string {
  const id = attachmentTarget(target);
  const known = id ? files?.get(id) : undefined;
  const words = label.trim();
  if (!known) return words ? highlightHTML(label, query) : "";
  return fileChipHTML(highlightHTML(words || known.name, query), ` data-act="attachment-open" data-id="${esc(id!)}" data-attachment-link`);
}
/**
 * A picture a model links by its stored id, `![words](attachment:<id>)`, is the same chip as a plain link to it (R-MSG-LINK-02):
 * the picture itself is the message the member sent it in, so it is not drawn twice. One the conversation does not have says,
 * in words, that it cannot be shown; a renderer that is not given the files (a group, search, copy) has only the words.
 */
function pictureLinkHTML(target: string, label: string, files: KnownFiles | undefined, query: string): string {
  const id = attachmentTarget(target);
  if (!files || (id && files.has(id))) return attachmentLinkHTML(target, label, files, query);
  const words = label.trim();
  return highlightHTML(words ? t("chat.pictureMissing", { p0: words }) : t("chat.pictureMissingBare"), query);
}
/** Where an image's markdown `![words](target)` starting at `at` ends, with its words and target; null when it is not whole. */
function imageAt(text: string, at: number): { label: string; target: string; end: number } | null {
  const middle = text.indexOf("](", at + 2);
  if (middle < 0) return null;
  let end = middle + 2, level = 1;
  for (; end < text.length && level; end++) { if (text[end] === "(") level++; if (text[end] === ")") level--; }
  return level ? null : { label: text.slice(at + 2, middle), target: text.slice(middle + 2, end - 1), end };
}

export function urlLabel(url: string): string {
  const parsed = new URL(url);
  // A path in another script reads as the words it is, not as its percent codes.
  let path = parsed.pathname;
  try { path = decodeURI(path); } catch { /* A broken code stays as it came. */ }
  return parsed.host + (path === "/" ? "" : path);
}

export function shortUrl(url: string): string {
  const label = urlLabel(url);
  return label.length > 32 ? label.slice(0, 31) + "…" : label;
}

/**
 * Plain words as HTML for the places that show text which is not a message (an event's notes, a card's words, a
 * routine's instructions): every character escaped, and each http or https address a link whose words are the address
 * itself, as it was written, never other words, so no text can show one address and open another. It opens in the
 * owner's browser through the window's one link opener (`link-opener.ts`); it has no tooltip, which would only repeat it.
 */
export function linkedText(text: string): string {
  const start = /https?:\/\//gi;
  let out = "", from = 0;
  for (let found = start.exec(text); found; found = start.exec(text)) {
    const raw = bareUrl(text.slice(found.index));
    const url = raw ? messageUrl(raw) : null;
    if (!url) continue;
    out += esc(text.slice(from, found.index)) +
      `<a class="message-link" href="${esc(url)}" data-act="open-url" data-url="${esc(url)}" rel="noreferrer noopener">${esc(raw)}</a>`;
    from = start.lastIndex = found.index + raw.length;
  }
  return out + esc(text.slice(from));
}

/** Owner messages keep their literal URLs and the slash names offered by the member. */
export function ownerTextHTML(text: string, query: string, mentions: readonly MentionTarget[], skills?: ReadonlyMap<string, number>): string {
  const tokens = /https?:\/\/|(?<!\S)\/\S+/gi;
  const words = (plain: string): string => mentionsHTML(plain, mentions, value => highlightHTML(value, query));
  let html = "", from = 0;
  for (let match = tokens.exec(text); match; match = tokens.exec(text)) {
    const start = match.index;
    const raw = /^https?:/i.test(match[0]) ? bareUrl(text.slice(start)) : match[0];
    const url = /^https?:/i.test(raw) ? messageUrl(raw) : null;
    const id = raw.startsWith("/") ? skills?.get(raw.slice(1).toLowerCase()) : undefined;
    if (!url && id === undefined) continue;
    html += words(text.slice(from, start));
    const label = highlightHTML(raw, query);
    html += url
      ? `<a class="message-link" href="${esc(url)}" data-act="open-url" data-url="${esc(url)}" rel="noreferrer noopener">${label}</a>`
      : `<a class="message-link" href="#skill-${id}" data-act="open-owner-skill" data-skill="${id}">${label}</a>`;
    from = tokens.lastIndex = start + raw.length;
  }
  return html + words(text.slice(from));
}

/** An address only this machine or its network can open: no public page, so no title to read and no preview. */
export function isLocalAddress(url: string): boolean {
  const host = new URL(url).hostname;
  return !host.includes(".") || /\.(?:local|internal|lan)$/.test(host) || /^(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host);
}

/** The mark before a link's name: the site's own mark when the app knows it, else a plain link. */
function siteMark(url: string): string {
  const id = serviceIconOf({ name: "", url });
  if (id && hasLogo(id)) return `<span class="link-mark logo-art" aria-hidden="true">${serviceLogoHTML(id)}</span>`;
  if (id && id in SERVICE_ICONS) return `<span class="link-mark logo-mono" aria-hidden="true"${brandStyle(id as keyof typeof SERVICE_ICONS)}>${serviceIconSVG(id as keyof typeof SERVICE_ICONS)}</span>`;
  return `<span class="link-mark" aria-hidden="true">${ico("link")}</span>`;
}

/**
 * A link  source chips: the site's
 * mark and the link's name, in the link colour, inside the words; the page's preview shows under the pointer
 * (`link-previews.ts`). A link with words of its own says them; a bare address says its site until the page's own
 * title is read (`data-link-title`), and an address of this machine says itself in full.
 */
function linkChipHTML(url: string, labelHTML: string | null, query: string): string {
  const web = messageUrl(url), local = web && isLocalAddress(web);
  const name = labelHTML ?? highlightHTML(local ? urlLabel(url) : web ? new URL(web).host.replace(/^www\./, "") : new URL(url).pathname, query);
  return `<a class="message-link link-chip" href="${esc(url)}" data-act="open-url" data-url="${esc(url)}"` +
    `${web ? ` data-link-url="${esc(url)}"` : ""}${labelHTML === null ? ` data-link-bare${web && !local ? " data-link-title" : ""}` : ""} rel="noreferrer noopener">${siteMark(url)}<span class="link-name">${name}</span></a>`;
}

/** A letter or digit of any script: what an underscore must not sit between to be emphasis. */
const WORD_CHAR = /[\p{L}\p{N}]/u;

/**
 * The owner's own words, drawn as Markdown the way a reply's are: but an address is a plain link in the words (not a chip with its
 * site's mark), a /name the owner's skill, an @ a mention, and a path just words, since it is the owner who wrote them.
 */
export interface OwnerWords { mentions: readonly MentionTarget[]; skills?: ReadonlyMap<string, number>; /** A group draws an address as the chip a reply's is (R-UI-82). */ chips?: boolean }

function inline(text: string, query: string, markdown: boolean, urls: Set<string>, depth = 0, mentions: readonly MentionTarget[] = [], files?: KnownFiles, owner?: OwnerWords, inLink = false): string {
  let out = "", at = 0, plain = "";
  const flush = (): void => {
    out += owner ? ownerTextHTML(plain, query, owner.mentions, owner.skills) : mentions.length ? mentionsHTML(plain, mentions, words => highlightHTML(words, query)) : highlightHTML(plain, query);
    plain = "";
  };
  const link = (raw: string, label?: string, labelHTML?: string): string | null => {
    const url = owner ? messageUrl(raw) : messageLinkUrl(raw);
    if (!url || inLink) return null;
    if (messageUrl(url)) urls.add(url);
    if (owner && !owner.chips) return `<a class="message-link" href="${esc(url)}" data-act="open-url" data-url="${esc(url)}" rel="noreferrer noopener">${label === undefined || !label.trim() ? esc(raw) : highlightHTML(label, query)}</a>`;
    return linkChipHTML(url, label === undefined || !label.trim() ? null : labelHTML ?? highlightHTML(label, query), query);
  };
  while (at < text.length) {
    if (markdown && text.startsWith("\\![", at)) {
      const end = text.indexOf(")", at + 3);
      plain += text.slice(at + 1, end < 0 ? text.length : end + 1); at = end < 0 ? text.length : end + 1; continue;
    }
    if (markdown && text[at] === "\\" && /[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/.test(text[at + 1] ?? "")) {
      plain += text[at + 1]; at += 2; continue;
    }
    if (markdown && text[at] === "`") {
      const marker = /^`+/.exec(text.slice(at))![0];
      const end = text.indexOf(marker, at + marker.length);
      if (end > at + marker.length) {
        let code = text.slice(at + marker.length, end);
        if (code.length > 2 && code.startsWith(" ") && code.endsWith(" ") && code.trim()) code = code.slice(1, -1);
        flush(); out += owner || inLink ? `<code>${highlightHTML(code, query)}</code>` : pathHTML(code, query); at = end + marker.length; continue;
      }
    }
    // An unfinished image must never become an automatic link preview while streaming.
    if (markdown && text.startsWith("![", at)) {
      const image = imageAt(text, at);
      if (!inLink && image && isAttachmentLink(image.target)) { flush(); out += pictureLinkHTML(image.target, image.label, files, query); at = image.end; continue; }
      // One to a stored file still arriving shows its words, never the part of its target that has come.
      const middle = text.indexOf("](", at + 2);
      if (!image && middle >= 0 && /^attachments?[:/]/i.test(text.slice(middle + 2))) { plain += text.slice(at + 2, middle); at = text.length; continue; }
      const end = text.indexOf(")", at + 2);
      plain += text.slice(at, end < 0 ? text.length : end + 1); at = end < 0 ? text.length : end + 1; continue;
    }
    if (markdown && !inLink && text[at] === "[") {
      // A later link starts its own label even when an earlier opening bracket was never closed.
      let middle = at + 1, brackets = 1;
      for (; middle < text.length; middle++) {
        if (text[middle] === "\\" && middle + 1 < text.length) middle++;
        else if (text[middle] === "[") brackets++;
        else if (text[middle] === "]" && --brackets === 0) break;
      }
      if (brackets) { at++; continue; }
      if (text[middle + 1] === "(") {
        let end = middle + 2, level = 1;
        for (; end < text.length && level; end++) { if (text[end] === "(") level++; if (text[end] === ")") level--; }
        if (!level) {
          const destination = linkDestination(text.slice(middle + 2, end - 1));
          const file = fileUrlPath(destination);
          const target = file?.path ?? destination;
          const label = text.slice(at + 1, middle);
          if (!file && /^file:\/\//i.test(destination)) {
            flush(); out += inline(label, query, true, urls, depth + 1, mentions, files, owner, true); at = end; continue;
          }
          const html = link(target, owner ? label : decodeEntities(label));
          if (html) { flush(); out += html; at = end; continue; }
          if (isAttachmentLink(target)) { flush(); out += attachmentLinkHTML(target, label, files, query); at = end; continue; }
          // A local destination keeps a distinct label beside the path. A matching file name or a URL with a query
          // or fragment uses the file name as the path's display, with the whole path a hover away (R-UI-185).
          if (LOCAL_PATH.test(target) || target.startsWith("/")) {
            flush();
            const said = drivePath(label.trim().replace(/^(`+)(.+)\1$/, "$2").trim());
            const folder = target.replace(/[\\/]+$/, ""), base = folder.slice(Math.max(folder.lastIndexOf("/"), folder.lastIndexOf("\\")) + 1);
            const name = (file?.hasSuffix || said === base) && base ? base : undefined;
            const words = said && said !== base && said !== drivePath(target) ? inline(label, query, true, urls, depth + 1, mentions, files, owner) + " " : "";
            out += words + pathHTML(target, query, true, name, file?.lines); at = end; continue;
          }
        }
        else { plain += text.slice(at + 1, middle) + " "; at = middle + 2; continue; }
      }
    }
    const raw = /^https?:\/\//i.test(text.slice(at, at + 8)) ? bareUrl(text.slice(at)) : "";
    if (raw) {
      // The owner's address stays words (the owner's text links it): its underscores and stars are not emphasis.
      if (owner && !owner.chips && markdown && messageUrl(raw)) { urls.add(messageUrl(raw)!); plain += raw; at += raw.length; continue; }
      const html = link(raw);
      if (html) { flush(); out += html; at += raw.length; continue; }
    }
    if (markdown && text[at] === "$" && depth < 8) {
      const end = mathEnd(text, at);
      if (end > 0) { flush(); out += `<span class="math-inline" data-math="${esc(text.slice(at + 1, end))}">${mathHTML(text.slice(at + 1, end))}</span>`; at = end + 1; continue; }
    }
    if (markdown && !owner && !inLink) {
      const path = barePath(text, at);
      if (path) { flush(); out += pathHTML(path, query, false); at += path.length; continue; }
    }
    if (markdown && text[at] === "<") {
      // Angle-bracket autolinks predate the HTML forms and keep their own syntax.
      const rest = owner ? "" : text.slice(at);
      const auto = /^<(https?:\/\/[^\s<>]+)>/i.exec(rest);
      const html = auto ? link(auto[1]) : null;
      if (auto && html) { flush(); out += html; at += auto[0].length; continue; }
      const mail = /^<([^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)>/.exec(rest);
      if (mail) { plain += mail[1]; at += mail[0].length; continue; }
      const tag = htmlTagAt(text, at);
      if (tag) {
        const name = tag.name, drawn = inlineHtmlName(name);
        if (!owner && !tag.closing && name === "br") { flush(); out += "<br>"; at = tag.end; continue; }
        const pair = depth < 8 && drawn && (!owner || name === "u") ? htmlElementAt(text, tag) : null;
        if (pair) {
          flush();
          if (name === "code") out += inLink ? `<code>${highlightHTML(decodeEntities(pair.inner), query)}</code>` : pathHTML(decodeEntities(pair.inner), query, false);
          else {
            const label = inline(pair.inner, query, true, urls, depth + 1, mentions, files, owner, inLink || name === "a");
            out += name === "a" ? link(htmlAttribute(pair, "href")?.trim() ?? "", pair.inner, label) ?? label
              : `<${drawn}${drawn === "mark" ? ' class="message-mark"' : ""}>${label}</${drawn}>`;
          }
          at = pair.end; continue;
        }
        // The whole literal tag is escaped together, including anything that looks like a URL or Markdown.
        flush(); out += highlightHTML(text.slice(at, tag.end), query); at = tag.end; continue;
      }
      if (!owner && /^<\/?[a-z][\w:-]*\s/i.test(rest)) {
        // An unfinished tag can arrive with a partial URL in one of its attributes.
        const close = text.indexOf(">", at);
        const end = close < 0 ? text.length : close + 1;
        flush(); out += highlightHTML(text.slice(at, end), query); at = end; continue;
      }
    }
    if (markdown && depth < 8 && text.startsWith("==", at) && text[at + 2] !== "=" && text[at - 1] !== "=") {
      const edge = text[at + 2] ?? " ";
      let end = /\s/.test(edge) ? -1 : text.indexOf("==", at + 2);
      while (end > at + 2 && (/\s/.test(text[end - 1]!) || text[end + 2] === "=" || text[end - 1] === "=")) end = text.indexOf("==", end + 1);
      if (end > at + 2) { flush(); out += `<mark class="message-mark">${inline(text.slice(at + 2, end), query, true, urls, depth + 1, mentions, files, owner, inLink)}</mark>`; at = end + 2; continue; }
    }
    if (markdown && depth < 8 && /[*_~]/.test(text[at])) {
      const marker = text[at + 1] === text[at] ? text.slice(at, at + 2) : text[at];
      if (marker === "~") { plain += text[at++]; continue; }
      // An underscore run touching a letter, digit or CJK character is part of the word (GFM): `connections_list` is no emphasis.
      const intraword = (index: number, step: 1 | -1): boolean => {
        if (text[at] !== "_") return false;
        while (text[index] === "_") index += step;
        return WORD_CHAR.test(text[index] ?? "");
      };
      if (intraword(at - 1, -1)) { plain += text[at++]; continue; }
      // A star or underscore followed by a space opens nothing (2 * 3 * 4), and one after a space closes nothing.
      if (/\s/.test(text[at + marker.length] ?? " ")) { plain += marker; at += marker.length; continue; }
      let end = text.indexOf(marker, at + marker.length);
      while (end > at + marker.length && (intraword(end + marker.length, 1) || /\s/.test(text[end - 1]))) end = text.indexOf(marker, end + marker.length);
      if (end > at + marker.length) {
        flush(); const tag = marker === "~~" ? "del" : marker.length === 2 ? "strong" : "em";
        out += `<${tag}>${inline(text.slice(at + marker.length, end), query, true, urls, depth + 1, mentions, files, owner, inLink)}</${tag}>`;
        at = end + marker.length; continue;
      }
    }
    if (markdown && !owner && text[at] === "&") {
      const entity = entityAt(text, at);
      if (entity) { plain += entity.char; at += entity.length; continue; }
    }
    plain += text[at++];
  }
  flush(); return out;
}

export type MessageBlock =
  | { type: "text"; source: string }
  | { type: "html"; source: string; element: HtmlElement }
  | { type: "table"; source: string; headers: string[]; align: ("left" | "center" | "right")[]; rows: string[][]; htmlRows?: { head: TableCell[][]; body: TableCell[][] } }
  | { type: "code" | "diagram"; source: string; language: string; info: string; complete: boolean }
  | { type: "image"; source: string; alt: string; url: string }
  /** A toggle, `<details>` with its `<summary>`: `body` is Markdown of its own. */
  | { type: "details"; source: string; summary: string; body: string; open: boolean; complete: boolean };

type TableCell = { tag: "th" | "td"; source: string };

const DETAILS_OPEN = /^\s*<details(\s[^>]*)?>/i;

/** Direct children of a structural HTML container, or null if its content has another shape. */
function htmlChildren(text: string, names: readonly string[]): HtmlElement[] | null {
  const children: HtmlElement[] = [], next = /\S/g;
  for (let match = next.exec(text); match; match = next.exec(text)) {
    const tag = htmlTagAt(text, match.index);
    if (!tag || !names.includes(tag.name)) return null;
    const child = htmlElementAt(text, tag);
    if (!child) return null;
    children.push(child);
    next.lastIndex = child.end;
  }
  return children;
}

function htmlTable(source: string, inner: string): MessageBlock | null {
  const children = htmlChildren(inner, ["thead", "tbody", "tr"]);
  if (!children?.length) return null;
  const head: TableCell[][] = [], body: TableCell[][] = [];
  for (const child of children) {
    const rows = child.name === "tr" ? [child] : htmlChildren(child.inner, ["tr"]);
    if (!rows) return null;
    for (const row of rows) {
      const cells = htmlChildren(row.inner, ["th", "td"]);
      if (!cells) return null;
      (child.name === "thead" ? head : body).push(cells.map(cell => ({
        tag: cell.name === "th" ? "th" : "td", source: cell.inner.trim(),
      })));
    }
  }
  const words = [...head, ...body].map(row => row.map(cell => cell.source));
  const width = words.reduce((max, row) => Math.max(max, row.length), 0);
  return { type: "table", source, headers: words[0] ?? [], rows: words.slice(1),
    align: Array.from({ length: width }, () => "left"), htmlRows: { head, body } };
}

function htmlBlock(source: string, element: HtmlElement): MessageBlock {
  const { name, inner, complete } = element;
  if (name === "pre") {
    const code = htmlChildren(inner, ["code"]);
    return { type: "code", source: decodeEntities(code?.length === 1 ? code[0].inner : inner), language: "", info: "", complete };
  }
  if (name === "details") {
    const tag = htmlTagAt(inner, inner.search(/\S/));
    const summary = tag?.name === "summary" ? htmlElementAt(inner, tag) : null;
    return { type: "details", source, summary: (summary?.inner ?? "").replace(/\s*\n\s*/g, " ").trim(),
      body: inner.slice(summary?.end ?? 0).trim(), open: false, complete };
  }
  if (name === "table") return htmlTable(source, inner) ?? { type: "html", source, element };
  return { type: "html", source, element };
}

export function parseMessageBlocks(text: string, streaming = false, owner = false): MessageBlock[] {
  const normalized = text.replace(/\r\n?/g, "\n"), lines = normalized.split("\n");
  let offset = 0;
  const offsets = lines.map(line => { const start = offset; offset += line.length + 1; return start; });
  const blocks: MessageBlock[] = [], pending: string[] = [];
  const flush = (): void => { const source = pending.join("\n").trim(); if (source) blocks.push({ type: "text", source }); pending.length = 0; };
  for (let i = 0; i < lines.length; i++) {
    const fence = MARKDOWN_FENCE.exec(lines[i]);
    if (fence) {
      flush(); const source: string[] = [];
      const end = fenceClose(fence[1]);
      while (++i < lines.length && !end.test(lines[i])) source.push(lines[i]);
      const language = fence[3].toLowerCase();
      blocks.push({ type: language === "mermaid" ? "diagram" : "code", source: source.join("\n"), language, info: fence[2].trimEnd(), complete: i < lines.length }); continue;
    }
    if (owner && DETAILS_OPEN.test(lines[i])) {
      flush();
      let level = 0, end = i;
      for (; end < lines.length; end++) {
        level += (lines[end].match(/(?<!\\)<details[\s>]/gi) ?? []).length - (lines[end].match(/(?<!\\)<\/details>/gi) ?? []).length;
        if (level <= 0) break;
      }
      const complete = end < lines.length, region = lines.slice(i, complete ? end + 1 : lines.length).join("\n");
      const open = DETAILS_OPEN.exec(region)!;
      const inner = region.slice(open[0].length).replace(/<\/details>\s*$/i, "");
      const summary = /^\s*<summary(?:\s[^>]*)?>([\s\S]*?)<\/summary>/i.exec(inner);
      blocks.push({ type: "details", source: region, summary: (summary?.[1] ?? "").replace(/\s*\n\s*/g, " ").trim(), body: (summary ? inner.slice(summary[0].length) : inner).trim(), open: /\bopen\b/i.test(open[1] ?? ""), complete });
      i = complete ? end : lines.length; continue;
    }
    const separators = i + 1 < lines.length ? tableCells(lines[i + 1]) : [];
    const headers = tableCells(lines[i]);
    if (lines[i].includes("|") && headers.length === separators.length && separators.every(cell => /^:?-+:?$/.test(cell))) {
      const start = i, rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        const cells = tableCells(lines[i]); rows.push(headers.map((_, index) => cells[index] ?? "")); i++;
      }
      const source = lines.slice(start, i).join("\n");
      // A cut row is provisional until its newline or the final stored reply arrives.
      if (streaming && i === lines.length && !text.endsWith("\n")) pending.push(source);
      else { flush(); blocks.push({ type: "table", source, headers, rows, align: separators.map(cell => cell.endsWith(":") ? cell.startsWith(":") ? "center" : "right" : "left") }); }
      i--; continue;
    }
    const tokens = /[<`\\]|!\[/g;
    let from = 0;
    for (let token = tokens.exec(lines[i]); token; token = tokens.exec(lines[i])) {
      const start = token.index, at = offsets[i] + start;
      let block: MessageBlock | null = null, end = at;
      if (token[0] === "\\") { tokens.lastIndex++; continue; }
      if (token[0] === "`") {
        tokens.lastIndex = markdownCodeEnd(lines[i], start);
        continue;
      }
      if (token[0] === "![") {
        const image = imageAt(lines[i], start);
        const url = image && messageUrl(image.target);
        if (image && url) {
          end = offsets[i] + image.end;
          block = { type: "image", source: normalized.slice(at, end), alt: image.label, url };
        }
      } else if (!owner) {
        const tag = htmlTagAt(normalized, at);
        if (!tag) continue;
        // Even discarded attributes and raw code spans are opaque to the image and block scanner.
        tokens.lastIndex = tag.end - offsets[i];
        if (tag.closing) continue;
        if (tag.name === "img") {
          const url = messageUrl(htmlAttribute(tag, "src")?.trim());
          if (url) {
            end = tag.end;
            block = { type: "image", source: normalized.slice(at, end), alt: htmlAttribute(tag, "alt") ?? "", url };
          }
        } else if (BLOCK_HTML.has(tag.name) || tag.name === "hr") {
          const element = htmlElementAt(normalized, tag, streaming);
          if (element) {
            end = element.end;
            block = htmlBlock(normalized.slice(at, end), element);
          }
        } else if (inlineHtmlName(tag.name)) {
          const element = htmlElementAt(normalized, tag);
          if (element && element.end > offsets[i] + lines[i].length) {
            end = element.end;
            block = { type: "html", source: normalized.slice(at, end), element };
          } else if (element && (tag.name === "a" || tag.name === "code")) {
            tokens.lastIndex = element.end - offsets[i];
          }
        }
      }
      if (!block) continue;
      pending.push(lines[i].slice(from, start)); flush(); blocks.push(block);
      while (i + 1 < lines.length && offsets[i + 1] <= end) i++;
      from = tokens.lastIndex = end - offsets[i];
    }
    pending.push(lines[i].slice(from));
  }
  flush(); return blocks;
}

function textHTML(text: string, query: string, urls: Set<string>, depth = 0, files?: KnownFiles, owner?: OwnerWords): string {
  const lines = text.split("\n");
  let out = "", paragraph: string[] = [];
  const lists: { tag: string; indent: number }[] = [];
  const flush = (): void => { if (paragraph.length) out += `<p>${paragraph.join("<br>")}</p>`; paragraph = []; };
  const closeList = (): void => { while (lists.length) out += `</li></${lists.pop()!.tag}>`; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const item = /^(\s*)(?:([-+*])|([0-9]+)[.)])\s+(.+)$/.exec(line);
    if (item) {
      flush(); const tag = item[2] ? "ul" : "ol", indent = item[1].length;
      while (lists.length && (lists[lists.length - 1].indent > indent || (lists[lists.length - 1].indent === indent && lists[lists.length - 1].tag !== tag))) out += `</li></${lists.pop()!.tag}>`;
      if (!lists.length || lists[lists.length - 1].indent < indent) { lists.push({ tag, indent }); out += `<${tag}${item[3] ? ` start="${Number(item[3])}"` : ""}>`; }
      else out += "</li>";
      const task = /^\[([ xX])\]\s+(.*)$/.exec(item[4]);
      out += `<li${task ? ' class="message-task"' : ""}>${task ? `<input type="checkbox" disabled${task[1] !== " " ? " checked" : ""} aria-label="${esc(task[2])}">` : ""}${inline(task ? task[2] : item[4], query, true, urls, 0, [], files, owner)}`;
    } else if (lists.length && /^ {2,}\S/.test(line)) {
      // Indented words under an item carry on that item.
      out += "<br>" + inline(line.trim(), query, true, urls, 0, [], files, owner);
    } else {
      closeList();
      const heading = /^\s{0,3}(#{1,6})\s+(.+?)(?:\s+#+)?$/.exec(line);
      const display = /^\s*\$\$(.*)$/.exec(line);
      if (display && (/^\s*$/.test(display[1]) || /^.+\$\$\s*$/.test(display[1]))) {
        flush();
        let latex = display[1].replace(/\$\$\s*$/, "");
        if (!latex.trim()) {
          const body: string[] = [];
          while (++i < lines.length && !/^\s*\$\$\s*$/.test(lines[i])) body.push(lines[i]);
          latex = body.join("\n");
        }
        out += `<div class="math-display" data-math="${esc(latex.trim())}">${mathHTML(latex.trim(), true)}</div>`;
      }
      else if (heading) { flush(); out += `<h${heading[1].length}>${inline(heading[2], query, true, urls, 0, [], files, owner)}</h${heading[1].length}>`; }
      else if (/^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line) || (!owner && /^\s*<hr\s*\/?>\s*$/i.test(line))) { flush(); out += "<hr>"; }
      else if (depth < 8 && /^\s*>/.test(line)) {
        flush(); const quote: string[] = [line.replace(/^\s*> ?/, "")];
        while (i + 1 < lines.length && /^\s*>/.test(lines[i + 1])) quote.push(lines[++i].replace(/^\s*> ?/, ""));
        out += `<blockquote>${textHTML(quote.join("\n"), query, urls, depth + 1, files, owner)}</blockquote>`;
      }
      else if (!line.trim()) flush();
      else paragraph.push(inline(line, query, true, urls, 0, [], files, owner));
    }
  }
  flush(); closeList(); return out;
}

/** The most characters a cell may show for its column to count as short words (a number, a level, a label). */
const SHORT_CELL = 12;
/** The words a table cell shows, near enough to tell a short one: a link by its words, code and emphasis without their marks. */
const shownWords = (cell: string): string => cell.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*_~]/g, "").trim();

/** The toggles of messages the owner opened or closed by hand: a thread is drawn again at every change, and they stay as left. */
export const toggleStates = new Map<string, boolean>();

function blockHTML(block: MessageBlock, query: string, urls: Set<string>, streaming = false, files?: KnownFiles, depth = 0): string {
  const draw = (inner: MessageBlock): string => blockHTML(inner, query, urls, streaming, files, depth + 1);
  if (block.type === "text") return textHTML(block.source, query, urls, 0, files);
  if (block.type === "html") {
    const { name, inner } = block.element;
    if (name === "hr") return "<hr>";
    if (inlineHtmlName(name)) return `<p>${inline(block.source, query, true, urls, 0, [], files)}</p>`;
    if (depth >= 24 || name === "table") return `<p>${highlightHTML(block.source, query)}</p>`;
    if (name === "ul" || name === "ol") {
      const items = htmlChildren(inner, ["li"]);
      if (!items) return `<p>${highlightHTML(block.source, query)}</p>`;
      return `<${name}>${items.map(item => `<li>${parseMessageBlocks(item.inner, streaming).map(draw).join("")}</li>`).join("")}</${name}>`;
    }
    const children = parseMessageBlocks(inner, streaming);
    if (name === "p" || /^h[1-6]$/.test(name)) {
      const words = (text: string): string => `<${name}>${inline(text.trim().replace(/\s*\n\s*/g, " "), query, true, urls, 0, [], files)}</${name}>`;
      if (!children.length) return words(inner);
      return children.map(child => child.type === "text" ? words(child.source) : draw(child)).join("");
    }
    // These flow containers can hold both Markdown and other generated blocks.
    return `<${name}>${children.map(draw).join("")}</${name}>`;
  }
  if (block.type === "table") {
    // A column of short words keeps each on one line, and the long text wraps in the room left (R-UI-167).
    const short = block.align.map((_, i) => [block.headers, ...block.rows].every(row => [...shownWords(row[i] ?? "")].length <= SHORT_CELL));
    const cell = (source: string, tag: "th" | "td", i: number): string => {
      const words = (text: string): string => inline(text, query, true, urls, 0, [], files);
      const content = block.htmlRows && depth < 24
        ? parseMessageBlocks(source, streaming).map(inner => inner.type === "text" ? words(inner.source) : draw(inner)).join("")
        : words(source);
      return `<${tag} class="align-${block.align[i]}${short[i] ? " short" : ""}">${content}</${tag}>`;
    };
    const htmlRows = (rows: TableCell[][]): string => rows.map(row => `<tr>${row.map(({ source, tag }, i) => cell(source, tag, i)).join("")}</tr>`).join("");
    const head = block.htmlRows ? htmlRows(block.htmlRows.head) : `<tr>${block.headers.map((source, i) => cell(source, "th", i)).join("")}</tr>`;
    const body = block.htmlRows ? htmlRows(block.htmlRows.body) : block.rows.map(row => `<tr>${row.map((source, i) => cell(source, "td", i)).join("")}</tr>`).join("");
    return `<section class="rich-block message-table" data-source="${esc(block.source)}"><header class="rich-head"><span>${esc(t("chat.table"))}</span>${iconBtn("copy", t("chat.copyTable"), ' data-rich-act="copy-table"')}</header><div class="rich-scroll" tabindex="0" role="region" aria-label="${esc(t("chat.table"))}"><table${block.align.length > 6 ? ` style="min-width:${block.align.length * 96}px"` : ""}>${head ? `<thead>${head}</thead>` : ""}<tbody>${body}</tbody></table></div></section>`;
  }
  if (block.type === "details") {
    if (depth >= 24) return `<p>${highlightHTML(block.source, query)}</p>`;
    const found = !!query && block.source.toLocaleLowerCase().includes(query.toLocaleLowerCase());
    const body = parseMessageBlocks(block.body, streaming).map(inner => inner.type === "text" || inner.type === "html"
      ? `<div class="message-text">${draw(inner)}</div>` : draw(inner)).join("");
    return `<details class="rich-block message-details" data-source="${esc(block.source)}"${(toggleStates.get(block.source) ?? (block.open || !block.complete || found)) ? " open" : ""}><summary>${inline(block.summary, query, true, urls, 0, [], files)}</summary><div class="details-body">${body}</div></details>`;
  }
  if (block.type === "image") return `<section class="rich-block message-image" data-image-url="${esc(block.url)}"><header class="rich-head"><span>${esc(block.alt || t("chat.image"))}</span><span>${esc(new URL(block.url).host)}</span></header><div class="rich-image-body"><button type="button" class="btn sm" data-rich-act="load-image">${esc(t("chat.loadImage"))}</button></div></section>`;
  const diagram = block.type === "diagram";
  // A form still arriving is half a JSON document: the owner sees that a card is coming, not its source.
  if (!diagram && !block.complete && streaming && isAnswerFormKind(block.info)) return `<section class="rich-block answer-form-pending" role="status"><header class="rich-head"><span>${esc(t("chat.formPending"))}</span></header></section>`;
  if (!diagram && block.complete) {
    const form = parseAnswerForm(block.info, block.source);
    if (form) return answerFormHTML(form, block.source);
  }
  const showSource = diagram && !!query && block.source.toLocaleLowerCase().includes(query.toLocaleLowerCase());
  return `<section class="rich-block message-code${diagram ? " message-diagram" : ""}" data-source="${esc(block.source)}" data-language="${esc(block.language)}" data-complete="${block.complete}" data-query="${esc(query)}"><header class="rich-head"><span class="rich-language">${esc(diagram ? t("chat.diagram") : block.language || t("chat.code"))}</span><div>${iconBtn("copy", t(diagram ? "chat.copySource" : "chat.copyCode"), ' data-rich-act="copy-source" data-act="copy-code"')}${diagram ? iconBtn("steps", t("chat.viewSource"), ` data-rich-act="view-source" aria-expanded="${showSource}"`) + iconBtn("external", t("chat.expandBlock"), ' data-rich-act="expand" hidden') : ""}</div></header><div class="diagram-view"${diagram ? "" : " hidden"}></div><pre><code>${highlightHTML(block.source, query)}</code></pre>${diagram ? `<p class="rich-note">${esc(t(block.complete ? "chat.diagramFallback" : "chat.diagramStreaming"))}</p>` : ""}</section>`;
}

/** `mentions` are the addresses of the owner's words, drawn as chips (a reply's `@` is just text). */
export const messageHTML = (text: string, query = "", markdown = false, mentions: readonly MentionTarget[] = [], files?: KnownFiles): string => markdown
  ? parseMessageBlocks(composioText(text)).map(block => blockHTML(block, query, new Set(), false, files)).join("") : inline(text, query, false, new Set(), 0, mentions);

/** One block of the owner's Markdown: in the owner's bubble a block is the plain thing itself (no card), drawn in the bubble's own colours. */
function ownerBlockHTML(block: MessageBlock, query: string, owner: OwnerWords): string {
  switch (block.type) {
    case "html": return `<p>${highlightHTML(block.source, query)}</p>`;
    case "text": return textHTML(block.source, query, new Set(), 0, undefined, owner);
    case "code": case "diagram": return `<pre class="owner-code"${block.language ? ` data-language="${esc(block.language)}"` : ""}><code>${highlightHTML(block.source, query)}</code></pre>`;
    case "image": return `<p>${highlightHTML(block.source, query)}</p>`;
    case "table": {
      const cells = (row: string[], tag: string): string => row.map((cell, i) => `<${tag} class="align-${block.align[i]}">${inline(cell, query, true, new Set(), 0, [], undefined, owner)}</${tag}>`).join("");
      return `<div class="owner-table"><table><thead><tr>${cells(block.headers, "th")}</tr></thead><tbody>${block.rows.map(row => `<tr>${cells(row, "td")}</tr>`).join("")}</tbody></table></div>`;
    }
    case "details": {
      const found = !!query && block.source.toLocaleLowerCase().includes(query.toLocaleLowerCase());
      return `<details class="owner-details" data-source="${esc(block.source)}"${(toggleStates.get(block.source) ?? (block.open || found)) ? " open" : ""}><summary>${inline(block.summary, query, true, new Set(), 0, [], undefined, owner)}</summary><div class="details-body">${parseMessageBlocks(block.body, false, true).map(inner => ownerBlockHTML(inner, query, owner)).join("")}</div></details>`;
    }
  }
}

/**
 * The owner's own message as Markdown, the way a reply is drawn (headings, lists, tasks, quotes, code, tables, equations, toggles):
 * what the composer showed is what the bubble shows. Its addresses, /skills and @mentions are the owner's (OwnerWords).
 */
export function ownerMessageHTML(text: string, query: string, mentions: readonly MentionTarget[], skills?: ReadonlyMap<string, number>, chips = false): string {
  const owner: OwnerWords = { mentions, skills, chips };
  return parseMessageBlocks(text, false, true).map(block => ownerBlockHTML(block, query, owner)).join("");
}

/** A thread is drawn again on every change, and a reply that has finished reads the same each time. */
const finished = new Map<string, string>();
function remembered(key: string, make: () => string): string {
  const known = finished.get(key);
  if (known !== undefined) return known;
  const made = make();
  if (finished.size >= 500) finished.delete(finished.keys().next().value!);
  finished.set(key, made);
  return made;
}

/** Rich cards are siblings of text bubbles, including in authored multi-message replies. */
export function replyContentHTML(text: string, query = "", streaming = false, renderText?: (source: string) => string, files?: KnownFiles): string {
  const draw = (): string => {
    let html = "", words = "";
    const flush = (): void => { if (words) html += `<div class="ans"><div class="message-text">${words}</div></div>`; words = ""; };
    for (const block of parseMessageBlocks(composioText(text), streaming)) {
      if (block.type === "text" || block.type === "html") {
        words += block.type === "text" && renderText ? renderText(block.source) : blockHTML(block, query, new Set(), streaming, files);
      } else {
        flush();
        html += blockHTML(block, query, new Set(), streaming, files);
      }
    }
    flush(); return html;
  };
  // A forecast card marks today, so a kept reply lasts the day.
  return streaming || renderText ? draw() : remembered(`reply\0${new Date().toDateString()}\0${getLocale()}\0${query}\0${fileLinkStamp(text, files)}\0${text}`, draw);
}
export function messageUrls(text: string): string[] {
  const urls = new Set<string>(); parseMessageBlocks(text).forEach(block => { if (block.type === "text" || block.type === "html" || block.type === "table") blockHTML(block, "", urls); }); return [...urls];
}
/** The addresses of finished words, one per line, for the cards under a reply. */
export const rememberedUrls = (text: string): string[] => {
  const known = remembered(`urls\0${text}`, () => messageUrls(text).join("\n"));
  return known ? known.split("\n") : [];
};

/** Copy rendered Markdown as text, preserving full addresses even when their labels are short. */
export function messagePlainText(text: string, markdown = false, action?: string, spoken = false): string {
  text = publicEventText(text);
  if (!markdown) return text;
  return parseMessageBlocks(composioText(text, action)).map(block => {
    if (block.type === "text" || block.type === "html") return plainTextBlock(block, spoken);
    if (spoken && block.type === "table") return [block.headers, ...block.rows].map(row => row.map(source => plainTextBlock({ type: "text", source }, true)).join(", ")).join("\n");
    if (block.type === "code" && block.complete) {
      const form = parseAnswerForm(block.info, block.source);
      if (form) return answerFormText(form);
    }
    return block.source;
  }).join("\n");
}

function plainTextBlock(block: MessageBlock, spoken: boolean): string {
  const el = document.createElement("div"); el.innerHTML = blockHTML(block, "", new Set());
  el.querySelectorAll("button").forEach(button => button.remove());
  for (const math of el.querySelectorAll<HTMLElement>("[data-math]")) math.replaceWith(document.createTextNode(spoken ? math.dataset.math ?? "" : math.classList.contains("math-display") ? `$$\n${math.dataset.math}\n$$` : `$${math.dataset.math}$`));
  for (const link of el.querySelectorAll<HTMLAnchorElement>("a")) {
    if (spoken) continue;
    const url = link.dataset.url!;
    // A bare address copies as itself, whatever its chip says on screen (its site, or the page's title once read).
    link.textContent = link.hasAttribute("data-link-bare") || link.textContent === url || (messageUrl(url) && link.textContent === shortUrl(url)) ? url : `${link.textContent} (${url})`;
  }
  const read = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
    if (!(node instanceof Element)) return "";
    if (node.tagName === "BR" || node.tagName === "HR") return "\n";
    if (node.tagName === "INPUT") return spoken ? "" : node.hasAttribute("checked") ? "[x] " : "[ ] ";
    const content = [...node.childNodes].map(read).join("");
    if (node.tagName === "LI") {
      if (spoken) return content + "\n";
      const parent = node.parentElement;
      const number = parent?.tagName === "OL" ? Number(parent.getAttribute("start") || 1) + [...parent.children].indexOf(node) : null;
      return `${number === null ? "-" : `${number}.`} ${content}\n`;
    }
    if (/^(UL|OL)$/.test(node.tagName) && node.parentElement?.tagName === "LI") return "\n" + content;
    return /^(P|LI|PRE|H[1-6]|BLOCKQUOTE)$/.test(node.tagName) ? content + "\n" : content;
  };
  return read(el).trimEnd();
}

export function tablePlainText(source: string): string {
  const block = parseMessageBlocks(source).find(block => block.type === "table");
  if (!block || block.type !== "table") return source;
  return [block.headers, ...block.rows].map(row => row.map(cell => messagePlainText(cell, true).replace(/[\t\r\n]+/g, " ")).join("\t")).join("\n");
}
