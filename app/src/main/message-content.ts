import { highlightHTML } from "./conversation";
import { IS_MAC } from "../shared/platform";
import { getLocale, t } from "./i18n";
import { mentionNameHTML, mentionsHTML, teammateOf, type MentionTarget } from "./mention-text";
import { esc, ico, iconBtn } from "./ui";
import { answerFormHTML } from "./message-forms";
import { tableChart, tableChartHTML } from "./message-table";
import { alignPlacePins, answerFormText, parseAnswerForm, type AnswerForm } from "../shared/answer-forms";
import { composioText } from "./composio-result";
import { BLOCK_HTML, MARKDOWN_FENCE, bareUrl, decodeEntities, entityAt, fenceClose, htmlAttribute, htmlElementAt, htmlTagAt, inlineHtmlName, linkDestination, markdownCodeEnd, mathEnd, messageLinkUrl, messageUrl, tableCells, type HtmlElement } from "./markdown-text";
import { mathHTML } from "./math-html";
import { SERVICE_ICONS, brandStyle, hasLogo, serviceIconOf, serviceIconSVG, serviceLogoHTML } from "./service-icons";

export { bareUrl, linkDestination, messageUrl, tableCells } from "./markdown-text";

const TEAM_FILE = /^\/home\/cua\/team\/[^\s<>"'`]+$/;
export function fileChipHTML(label: string, attrs: string, title = t("agent.openFile")): string {
  return `<button type="button" class="btn team-file"${attrs} title="${esc(title)}">${ico("file")}<span>${label}</span></button>`;
}
const LOCAL_PATH = /^(?:\/(?!\/)|[A-Za-z]:[\\/])/;
const LEADING_CHIP = /(^|<br>)<button type="button" class="btn team-file"/g;
const drivePath = (path: string): string => !IS_MAC && /^\/?[A-Za-z]:[\\/]/.test(path)
  ? path.replace(/^\/(?=[A-Za-z]:)/, "").replace(/\//g, "\\") : path;

function fileUrlPath(target: string): { path: string; lines: string } | null {
  const match = /^file:\/\/(?:localhost)?(\/[^?#]*)(?:\?[^#]*)?(?:#(.*))?$/i.exec(target);
  if (!match) return null;
  const [, pathname, fragment] = match;
  try {
    const path = decodeURIComponent(pathname);
    if (!LOCAL_PATH.test(path) || /[\u0000-\u001f]/.test(path)) return null;
    const line = /^L(\d+)(?:C\d+)?(?:-L(\d+)(?:C\d+)?)?$/.exec(fragment ?? "");
    const lines = line ? `:${line[1]}${line[2] ? `-${line[2]}` : ""}` : "";
    return { path: path.replace(/^\/(?=[A-Za-z]:[\\/])/, ""), lines };
  } catch { return null; }
}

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

export type KnownFiles = ReadonlyMap<string, { name: string }>;
const ATTACHMENT_LINK = /^(?:attachment:(?:attachments\/)?|attachments\/)([a-f0-9]{32}\.[a-z0-9]{1,12})$/;
export const attachmentTarget = (target: string): string | null => ATTACHMENT_LINK.exec(target.trim())?.[1] ?? null;
export function fileLinkStamp(text: string, files: KnownFiles | undefined): string {
  if (!files?.size || !text.includes("attachment")) return "";
  const ids = new Set<string>();
  for (const found of text.matchAll(/[a-f0-9]{32}\.[a-z0-9]{1,12}/g)) if (files.has(found[0])) ids.add(found[0]);
  return ids.size ? JSON.stringify([...ids].sort().map(id => [id, files.get(id)!.name])) : "";
}
const isAttachmentLink = (target: string): boolean => attachmentTarget(target) !== null || /^attachments?:/i.test(target.trim());
function attachmentLinkHTML(target: string, label: string, files: KnownFiles | undefined, query: string): string {
  const id = attachmentTarget(target);
  const known = id ? files?.get(id) : undefined;
  const words = label.trim();
  if (!known) return words ? highlightHTML(label, query) : "";
  return fileChipHTML(highlightHTML(words || known.name, query), ` data-act="attachment-open" data-id="${esc(id!)}" data-attachment-link`);
}
function pictureLinkHTML(target: string, label: string, files: KnownFiles | undefined, query: string): string {
  const id = attachmentTarget(target);
  if (!files || (id && files.has(id))) return attachmentLinkHTML(target, label, files, query);
  const words = label.trim();
  return highlightHTML(words ? t("chat.pictureMissing", { p0: words }) : t("chat.pictureMissingBare"), query);
}
function imageAt(text: string, at: number): { label: string; target: string; end: number } | null {
  const middle = text.indexOf("](", at + 2);
  if (middle < 0) return null;
  let end = middle + 2, level = 1;
  for (; end < text.length && level; end++) { if (text[end] === "(") level++; if (text[end] === ")") level--; }
  return level ? null : { label: text.slice(at + 2, middle), target: text.slice(middle + 2, end - 1), end };
}

export function urlLabel(url: string): string {
  const parsed = new URL(url);
  let path = parsed.pathname;
  try { path = decodeURI(path); } catch { }
  return parsed.host + (path === "/" ? "" : path);
}

export function shortUrl(url: string): string {
  const label = urlLabel(url);
  return label.length > 32 ? label.slice(0, 31) + "…" : label;
}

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

const WHOLE_WORD = /<[^>]*>|(?<![\w.-])(?=[\w.-]{1,24}(?![\w.-]))(?=[\w.-]*\d)\w[\w.]*(?:-[\w.]+)+/g;
function plainHTML(text: string, query: string): string {
  return highlightHTML(text, query).replace(WHOLE_WORD, part => part.startsWith("<") ? part : `<span class="whole-word">${part}</span>`);
}

export function ownerTextHTML(text: string, query: string, mentions: readonly MentionTarget[], skills?: ReadonlyMap<string, number>): string {
  const tokens = /https?:\/\/|(?<!\S)\/\S+/gi;
  const words = (plain: string): string => mentionsHTML(plain, mentions, value => plainHTML(value, query));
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

export function isLocalAddress(url: string): boolean {
  const host = new URL(url).hostname;
  return !host.includes(".") || /\.(?:local|internal|lan)$/.test(host) || /^(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host);
}

function siteMark(url: string): string {
  const id = serviceIconOf({ name: "", url });
  if (id && hasLogo(id)) return `<span class="link-mark logo-art" aria-hidden="true">${serviceLogoHTML(id)}</span>`;
  if (id && id in SERVICE_ICONS) return `<span class="link-mark logo-mono" aria-hidden="true"${brandStyle(id as keyof typeof SERVICE_ICONS)}>${serviceIconSVG(id as keyof typeof SERVICE_ICONS)}</span>`;
  return `<span class="link-mark" aria-hidden="true">${ico("link")}</span>`;
}

function linkChipHTML(url: string, labelHTML: string | null, query: string): string {
  const web = messageUrl(url), local = web && isLocalAddress(web);
  const name = labelHTML ?? highlightHTML(local ? urlLabel(url) : web ? new URL(web).host.replace(/^www\./, "") : new URL(url).pathname, query);
  return `<a class="message-link link-chip" href="${esc(url)}" data-act="open-url" data-url="${esc(url)}"` +
    `${web ? ` data-link-url="${esc(url)}"` : ""}${labelHTML === null ? ` data-link-bare${web && !local ? " data-link-title" : ""}` : ""} rel="noreferrer noopener">${siteMark(url)}<span class="link-name">${name}</span></a>`;
}

const WORD_CHAR = /[\p{L}\p{N}]/u;

export interface OwnerWords { mentions: readonly MentionTarget[]; skills?: ReadonlyMap<string, number> }

function inline(text: string, query: string, markdown: boolean, urls: Set<string>, depth = 0, mentions: readonly MentionTarget[] = [], files?: KnownFiles, owner?: OwnerWords, inLink = false): string {
  let out = "", at = 0, plain = "";
  const flush = (): void => {
    out += owner && !inLink ? ownerTextHTML(plain, query, owner.mentions, owner.skills) : mentions.length ? mentionsHTML(plain, mentions, words => plainHTML(words, query)) : plainHTML(plain, query);
    plain = "";
  };
  const link = (raw: string, label?: string, labelHTML?: string): string | null => {
    const url = messageLinkUrl(raw);
    if (!url || inLink) return null;
    if (messageUrl(url)) urls.add(url);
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
        flush(); out += inLink ? `<code>${highlightHTML(code, query)}</code>` : pathHTML(code, query); at = end + marker.length; continue;
      }
    }
    if (markdown && text.startsWith("![", at)) {
      const image = imageAt(text, at);
      if (!inLink && image && isAttachmentLink(image.target)) { flush(); out += pictureLinkHTML(image.target, image.label, files, query); at = image.end; continue; }
      const middle = text.indexOf("](", at + 2);
      if (!image && middle >= 0 && /^attachments?[:/]/i.test(text.slice(middle + 2))) { plain += text.slice(at + 2, middle); at = text.length; continue; }
      const end = text.indexOf(")", at + 2);
      plain += text.slice(at, end < 0 ? text.length : end + 1); at = end < 0 ? text.length : end + 1; continue;
    }
    if (markdown && !inLink && text[at] === "[") {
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
          const teammate = teammateOf(destination, mentions);
          if (teammate !== undefined) {
            flush(); out += teammate ? mentionNameHTML(decodeEntities(label), teammate) : inline(label, query, true, urls, depth + 1, mentions, files, owner, true); at = end; continue;
          }
          if (!file && /^file:\/\//i.test(destination)) {
            flush(); out += inline(label, query, true, urls, depth + 1, mentions, files, owner, true); at = end; continue;
          }
          const html = link(target, decodeEntities(label), inline(label, query, true, urls, depth + 1, mentions, files, owner, true));
          if (html) { flush(); out += html; at = end; continue; }
          if (isAttachmentLink(target)) { flush(); out += attachmentLinkHTML(target, label, files, query); at = end; continue; }
          if (LOCAL_PATH.test(target) || target.startsWith("/")) {
            flush();
            const said = drivePath(label.trim().replace(/^(`+)(.+)\1$/, "$2").trim());
            const folder = target.replace(/[\\/]+$/, ""), base = folder.slice(Math.max(folder.lastIndexOf("/"), folder.lastIndexOf("\\")) + 1);
            const words = said && said !== base && said !== drivePath(target) ? inline(label, query, true, urls, depth + 1, mentions, files, owner) + " " : "";
            out += words + pathHTML(target, query, true, base || undefined, file?.lines); at = end; continue;
          }
        }
        else { plain += text.slice(at + 1, middle) + " "; at = middle + 2; continue; }
      }
    }
    const raw = /^https?:\/\//i.test(text.slice(at, at + 8)) ? bareUrl(text.slice(at)) : "";
    if (raw) {
      const html = link(raw);
      if (html) { flush(); out += html; at += raw.length; continue; }
    }
    if (markdown && text[at] === "$" && depth < 8) {
      const end = mathEnd(text, at);
      if (end > 0) { flush(); out += `<span class="math-inline" data-math="${esc(text.slice(at + 1, end))}">${mathHTML(text.slice(at + 1, end))}</span>`; at = end + 1; continue; }
    }
    if (markdown && !inLink) {
      const path = barePath(text, at);
      if (path && !owner?.skills?.has(path.slice(1).toLowerCase())) { flush(); out += pathHTML(path, query, false); at += path.length; continue; }
    }
    if (markdown && text[at] === "<") {
      const rest = text.slice(at);
      const auto = /^<(https?:\/\/[^\s<>]+)>/i.exec(rest);
      const html = auto ? link(auto[1]) : null;
      if (auto && html) { flush(); out += html; at += auto[0].length; continue; }
      const mail = /^<([^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)>/.exec(rest);
      if (mail) { plain += mail[1]; at += mail[0].length; continue; }
      const tag = htmlTagAt(text, at);
      if (tag) {
        const name = tag.name, drawn = inlineHtmlName(name);
        if (!tag.closing && name === "br") { flush(); out += "<br>"; at = tag.end; continue; }
        const pair = depth < 8 && drawn ? htmlElementAt(text, tag) : null;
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
        flush(); out += highlightHTML(text.slice(at, tag.end), query); at = tag.end; continue;
      }
      if (/^<\/?[a-z][\w:-]*\s/i.test(rest)) {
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
      const intraword = (index: number, step: 1 | -1): boolean => {
        if (text[at] !== "_") return false;
        while (text[index] === "_") index += step;
        return WORD_CHAR.test(text[index] ?? "");
      };
      if (intraword(at - 1, -1)) { plain += text[at++]; continue; }
      if (/\s/.test(text[at + marker.length] ?? " ")) { plain += marker; at += marker.length; continue; }
      let end = text.indexOf(marker, at + marker.length);
      while (end > at + marker.length && (intraword(end + marker.length, 1) || /\s/.test(text[end - 1]))) end = text.indexOf(marker, end + marker.length);
      if (end > at + marker.length) {
        flush(); const tag = marker === "~~" ? "del" : marker.length === 2 ? "strong" : "em";
        out += `<${tag}>${inline(text.slice(at + marker.length, end), query, true, urls, depth + 1, mentions, files, owner, inLink)}</${tag}>`;
        at = end + marker.length; continue;
      }
    }
    if (markdown && text[at] === "&") {
      const entity = entityAt(text, at);
      if (entity) { plain += entity.char; at += entity.length; continue; }
    }
    plain += text[at++];
  }
  flush(); return depth ? out : out.replace(LEADING_CHIP, '$1<button type="button" class="btn team-file is-leading"');
}

export type MessageBlock =
  | { type: "text"; source: string }
  | { type: "html"; source: string; element: HtmlElement }
  | { type: "table"; source: string; headers: string[]; align: ("left" | "center" | "right")[]; rows: string[][]; htmlRows?: { head: TableCell[][]; body: TableCell[][] } }
  | { type: "code" | "diagram"; source: string; language: string; info: string; form?: AnswerForm | null }
  | { type: "image"; source: string; alt: string; url: string }
  | { type: "details"; source: string; summary: string; body: string; open: boolean }
  | { type: "tasks"; source: string; items: { done: boolean; words: string }[] };

type TableCell = { tag: "th" | "td"; source: string };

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
  const { name, inner } = element;
  if (name === "pre") {
    const code = htmlChildren(inner, ["code"]);
    return { type: "code", source: decodeEntities(code?.length === 1 ? code[0].inner : inner), language: "", info: "" };
  }
  if (name === "details") {
    const tag = htmlTagAt(inner, inner.search(/\S/));
    const summary = tag?.name === "summary" ? htmlElementAt(inner, tag) : null;
    return { type: "details", source, summary: (summary?.inner ?? "").replace(/\s*\n\s*/g, " ").trim(),
      body: inner.slice(summary?.end ?? 0).trim(), open: false };
  }
  if (name === "table") return htmlTable(source, inner) ?? { type: "html", source, element };
  return { type: "html", source, element };
}

const TASK_LINE = /^\s{0,3}[-+*]\s+\[([ xX])\]\s+(\S.*)$/;
const LIST_LINE = /^\s*(?:[-+*]|[0-9]+[.)])\s+\S/;
function taskRun(lines: readonly string[], start: number): { block: MessageBlock; end: number } | null {
  if (!TASK_LINE.test(lines[start]) || (start > 0 && LIST_LINE.test(lines[start - 1]))) return null;
  let end = start;
  while (end + 1 < lines.length && TASK_LINE.test(lines[end + 1])) end++;
  const next = lines[end + 1];
  if (end === start || (next !== undefined && (LIST_LINE.test(next) || /^\s+\S/.test(next)))) return null;
  const run = lines.slice(start, end + 1);
  return { end, block: { type: "tasks", source: run.join("\n"), items: run.map(line => {
    const [, mark, words] = TASK_LINE.exec(line)!;
    return { done: mark !== " ", words: words.trim() };
  }) } };
}

export function parseMessageBlocks(text: string): MessageBlock[] {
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
      blocks.push({ type: language === "mermaid" ? "diagram" : "code", source: source.join("\n"), language, info: fence[2].trimEnd() }); continue;
    }
    const tasks = taskRun(lines, i);
    if (tasks) { flush(); blocks.push(tasks.block); i = tasks.end; continue; }
    const separators = i + 1 < lines.length ? tableCells(lines[i + 1]) : [];
    const headers = tableCells(lines[i]);
    if (lines[i].includes("|") && headers.length === separators.length && separators.every(cell => /^:?-+:?$/.test(cell))) {
      const start = i, rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        const cells = tableCells(lines[i]); rows.push(headers.map((_, index) => cells[index] ?? "")); i++;
      }
      flush(); blocks.push({ type: "table", source: lines.slice(start, i).join("\n"), headers, rows, align: separators.map(cell => cell.endsWith(":") ? cell.startsWith(":") ? "center" : "right" : "left") });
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
      } else {
        const tag = htmlTagAt(normalized, at);
        if (!tag) continue;
        tokens.lastIndex = tag.end - offsets[i];
        if (tag.closing) continue;
        if (tag.name === "img") {
          const url = messageUrl(htmlAttribute(tag, "src")?.trim());
          if (url) {
            end = tag.end;
            block = { type: "image", source: normalized.slice(at, end), alt: htmlAttribute(tag, "alt") ?? "", url };
          }
        } else if (BLOCK_HTML.has(tag.name) || tag.name === "hr") {
          const element = htmlElementAt(normalized, tag);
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
  flush();
  if (/places/i.test(text) && /map/i.test(text)) {
    const forms: AnswerForm[] = [];
    for (const block of blocks) {
      if (block.type !== "code" || !/^(map|places):?$/i.test(block.info)) continue;
      const form = formOf(block);
      if (form) forms.push(form);
    }
    alignPlacePins(forms);
  }
  return blocks;
}

const LIST_ITEM = /^(\s*)(?:([-+*])|([0-9]+)[.)])\s+(.+)$/;
interface OpenList { tag: string; indent: number; count: number }

function listGoesOn(lists: readonly OpenList[], next: string | undefined): boolean {
  const item = LIST_ITEM.exec(next ?? ""), last = lists[lists.length - 1];
  if (!item || !last) return false;
  if (item[1].length > last.indent) return true;
  const list = lists.find(open => open.indent === item[1].length);
  return !!list && list.tag === (item[2] ? "ul" : "ol") && (!!item[2] || Number(item[3]) === list.count + 1);
}

function textHTML(text: string, query: string, urls: Set<string>, depth = 0, files?: KnownFiles, owner?: OwnerWords, mentions: readonly MentionTarget[] = []): string {
  const lines = text.split("\n");
  let out = "", paragraph: string[] = [];
  const lists: OpenList[] = [];
  let apart = false;
  const flush = (): void => { if (paragraph.length) out += `<p>${paragraph.join("<br>")}</p>`; paragraph = []; };
  const closeList = (): void => { while (lists.length) out += `</li></${lists.pop()!.tag}>`; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const item = LIST_ITEM.exec(line);
    if (item) {
      flush(); const tag = item[2] ? "ul" : "ol", indent = item[1].length;
      while (lists.length && (lists[lists.length - 1].indent > indent || (lists[lists.length - 1].indent === indent && lists[lists.length - 1].tag !== tag))) out += `</li></${lists.pop()!.tag}>`;
      const opens = !lists.length || lists[lists.length - 1].indent < indent;
      if (opens) { lists.push({ tag, indent, count: Number(item[3]) }); out += `<${tag}${item[3] ? ` start="${Number(item[3])}"` : ""}>`; }
      else { lists[lists.length - 1].count++; out += "</li>"; }
      const task = /^\[([ xX])\]\s+(.*)$/.exec(item[4]);
      const classes = [task && "message-task", apart && !opens && "is-apart"].filter(Boolean).join(" ");
      apart = false;
      out += `<li${classes ? ` class="${classes}"` : ""}>${task ? `<input type="checkbox" disabled${task[1] !== " " ? " checked" : ""} aria-label="${esc(task[2])}">` : ""}${inline(task ? task[2] : item[4], query, true, urls, 0, mentions, files, owner)}`;
    } else if (lists.length && /^ {2,}\S/.test(line)) {
      out += "<br>" + inline(line.trim(), query, true, urls, 0, mentions, files, owner);
    } else if (!line.trim() && listGoesOn(lists, lines.slice(i + 1).find(after => after.trim()))) apart = true;
    else {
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
      else if (heading) { flush(); out += `<h${heading[1].length}>${inline(heading[2], query, true, urls, 0, mentions, files, owner)}</h${heading[1].length}>`; }
      else if (/^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line) || /^\s*<hr\s*\/?>\s*$/i.test(line)) { flush(); out += "<hr>"; }
      else if (depth < 8 && /^\s*>/.test(line)) {
        flush(); const quote: string[] = [line.replace(/^\s*> ?/, "")];
        while (i + 1 < lines.length && /^\s*>/.test(lines[i + 1])) quote.push(lines[++i].replace(/^\s*> ?/, ""));
        out += `<blockquote>${textHTML(quote.join("\n"), query, urls, depth + 1, files, owner, mentions)}</blockquote>`;
      }
      else if (!line.trim()) flush();
      else paragraph.push(inline(line, query, true, urls, 0, mentions, files, owner));
    }
  }
  flush(); closeList(); return out;
}

const SHORT_CELL = 12;
let cellHost: HTMLTemplateElement | undefined;
const shownWords = (html: string): string => {
  const host = cellHost ??= document.createElement("template");
  host.innerHTML = html;
  return (host.content.textContent ?? "").trim();
};

export const toggleStates = new Map<string, boolean>();

function blockHTML(block: MessageBlock, query: string, urls: Set<string>, files?: KnownFiles, depth = 0, owner?: OwnerWords, mentions: readonly MentionTarget[] = []): string {
  const draw = (inner: MessageBlock): string => blockHTML(inner, query, urls, files, depth + 1, owner, mentions);
  if (block.type === "text") return textHTML(block.source, query, urls, 0, files, owner, mentions);
  if (block.type === "html") {
    const { name, inner } = block.element;
    if (name === "hr") return "<hr>";
    if (inlineHtmlName(name)) return `<p>${inline(block.source, query, true, urls, 0, mentions, files, owner)}</p>`;
    if (depth >= 24 || name === "table") return `<p>${highlightHTML(block.source, query)}</p>`;
    if (name === "ul" || name === "ol") {
      const items = htmlChildren(inner, ["li"]);
      if (!items) return `<p>${highlightHTML(block.source, query)}</p>`;
      return `<${name}>${items.map(item => `<li>${parseMessageBlocks(item.inner).map(draw).join("")}</li>`).join("")}</${name}>`;
    }
    const children = parseMessageBlocks(inner);
    if (name === "p" || /^h[1-6]$/.test(name)) {
      const words = (text: string): string => `<${name}>${inline(text.trim().replace(/\s*\n\s*/g, " "), query, true, urls, 0, mentions, files, owner)}</${name}>`;
      if (!children.length) return words(inner);
      return children.map(child => child.type === "text" ? words(child.source) : draw(child)).join("");
    }
    return `<${name}>${children.map(draw).join("")}</${name}>`;
  }
  if (block.type === "table") {
    const words = (text: string): string => inline(text, query, true, urls, 0, mentions, files, owner);
    const drawn = new Map<string, string>(), drawnWords = (source: string): string => drawn.get(source) ?? drawn.set(source, words(source)).get(source)!;
    const text = (source: string): string => shownWords(drawnWords(source));
    const short = block.align.map((_, i) => [block.headers, ...block.rows].every(row => [...text(row[i] ?? "")].length <= SHORT_CELL));
    const shown = block.rows.map(row => block.align.map((_, i) => text(row[i] ?? "")));
    const cell = (source: string, tag: "th" | "td", i: number): string => {
      const content = block.htmlRows && depth < 24
        ? parseMessageBlocks(source).map(inner => inner.type === "text" ? words(inner.source) : draw(inner)).join("")
        : drawnWords(source);
      return `<${tag} class="align-${block.align[i]}${short[i] ? " short" : ""}">${content}</${tag}>`;
    };
    const htmlRows = (rows: TableCell[][]): string => rows.map(row => `<tr>${row.map(({ source, tag }, i) => cell(source, tag, i)).join("")}</tr>`).join("");
    const head = block.htmlRows ? htmlRows(block.htmlRows.head) : `<tr>${block.headers.map((source, i) => cell(source, "th", i)).join("")}</tr>`;
    const body = block.htmlRows ? htmlRows(block.htmlRows.body) : block.rows.map(row => `<tr>${row.map((source, i) => cell(source, "td", i)).join("")}</tr>`).join("");
    const chart = block.htmlRows ? null : tableChart(block.headers.map(text), shown);
    const toggle = chart ? iconBtn("barChart", t("chat.tableChart"), ' data-rich-act="table-chart" aria-pressed="false"') : "";
    return `<section class="rich-block message-table" data-source="${esc(block.source)}"><header class="rich-head"><div>${toggle}${iconBtn("copy", t("chat.copyTable"), ' data-rich-act="copy-table"')}</div></header>` +
      `<div class="rich-scroll" tabindex="0" role="region" aria-label="${esc(t("chat.table"))}"><table>${head ? `<thead>${head}</thead>` : ""}<tbody>${body}</tbody></table></div>` +
      `${chart ? `<div class="table-chart" hidden>${tableChartHTML(chart, block.rows.map(row => row.map(text).join(", ")))}</div>` : ""}</section>`;
  }
  if (block.type === "details") {
    if (depth >= 24) return `<p>${highlightHTML(block.source, query)}</p>`;
    const found = !!query && block.source.toLocaleLowerCase().includes(query.toLocaleLowerCase());
    const body = parseMessageBlocks(block.body).map(inner => inner.type === "text" || inner.type === "html"
      ? `<div class="message-text">${draw(inner)}</div>` : draw(inner)).join("");
    return `<details class="rich-block message-details" data-source="${esc(block.source)}"${(toggleStates.get(block.source) ?? (block.open || found)) ? " open" : ""}><summary>${inline(block.summary, query, true, urls, 0, mentions, files, owner)}</summary><div class="details-body">${body}</div></details>`;
  }
  if (block.type === "tasks") return `<section class="rich-block message-tasks" data-source="${esc(block.source)}"><ul>${block.items.map(item =>
    `<li class="message-task"><input type="checkbox" disabled${item.done ? " checked" : ""} aria-label="${esc(item.words)}"><span>${inline(item.words, query, true, urls, 0, mentions, files, owner)}</span></li>`).join("")}</ul></section>`;
  if (block.type === "image") return `<section class="rich-block message-image" data-image-url="${esc(block.url)}"><header class="rich-head"><span>${esc(block.alt || t("chat.image"))}</span><span>${esc(new URL(block.url).host)}</span></header><div class="rich-image-body"><button type="button" class="btn sm" data-rich-act="load-image">${esc(t("chat.loadImage"))}</button></div></section>`;
  const diagram = block.type === "diagram";
  const form = formOf(block);
  if (form) return answerFormHTML(form, block.source);
  const showSource = diagram && !!query && block.source.toLocaleLowerCase().includes(query.toLocaleLowerCase());
  return `<section class="rich-block message-code${diagram ? " message-diagram" : ""}" data-source="${esc(block.source)}" data-language="${esc(block.language)}" data-query="${esc(query)}"><header class="rich-head"><span class="rich-language">${esc(diagram ? t("chat.diagram") : block.language || t("chat.code"))}</span><div>${iconBtn("copy", t(diagram ? "chat.copySource" : "chat.copyCode"), ' data-rich-act="copy-source" data-act="copy-code"')}${diagram ? iconBtn("steps", t("chat.viewSource"), ` data-rich-act="view-source" aria-expanded="${showSource}"`) + iconBtn("external", t("chat.expandBlock"), ' data-rich-act="expand" hidden') : ""}</div></header><div class="diagram-view"${diagram ? "" : " hidden"}></div><pre><code>${highlightHTML(block.source, query)}</code></pre>${diagram ? `<p class="rich-note">${esc(t("chat.diagramFallback"))}</p>` : ""}</section>`;
}

export const messageHTML = (text: string, query = "", markdown = false, mentions: readonly MentionTarget[] = [], files?: KnownFiles): string => markdown
  ? parseMessageBlocks(composioText(text)).map(block => blockHTML(block, query, new Set(), files)).join("") : inline(text, query, false, new Set(), 0, mentions);

export const inlineMarkdownHTML = (text: string): string => inline(text, "", true, new Set());

export function ownerMessageHTML(text: string, query: string, mentions: readonly MentionTarget[], skills?: ReadonlyMap<string, number>): string {
  return parseMessageBlocks(text).map(block => blockHTML(block, query, new Set(), undefined, 0, { mentions, skills })).join("");
}

const finished = new Map<string, string>();
function remembered(key: string, make: () => string): string {
  const known = finished.get(key);
  if (known !== undefined) return known;
  const made = make();
  if (finished.size >= 500) finished.delete(finished.keys().next().value!);
  finished.set(key, made);
  return made;
}

const rosterIds = new WeakMap<readonly MentionTarget[], number>();
let rosters = 0;
const rosterId = (roster: readonly MentionTarget[]): number => {
  if (!roster.length) return 0;
  if (!rosterIds.has(roster)) rosterIds.set(roster, ++rosters);
  return rosterIds.get(roster)!;
};

function formOf(block: MessageBlock): AnswerForm | null {
  if (block.type !== "code") return null;
  if (block.form === undefined) block.form = parseAnswerForm(block.info, block.source);
  return block.form;
}

const standsAlone = (block: MessageBlock): boolean => block.type === "diagram" || block.type === "image" || !!formOf(block);

const roomBlocks = new Map<string, MessageBlock[]>();

function replyBlocks(text: string): MessageBlock[] {
  const words = composioText(text);
  const known = roomBlocks.get(words);
  if (known) return known;
  const blocks = parseMessageBlocks(words);
  if (roomBlocks.size >= 100) roomBlocks.delete(roomBlocks.keys().next().value!);
  roomBlocks.set(words, blocks);
  return blocks;
}

export function replyBubbleEdges(text: string): { first: boolean; last: boolean } {
  const blocks = replyBlocks(text);
  const first = blocks[0], last = blocks[blocks.length - 1];
  return { first: !!first && !standsAlone(first), last: !!last && !standsAlone(last) };
}

export function replyContentHTML(text: string, query = "", renderText?: (source: string) => string, files?: KnownFiles, partActions = "", firstActions = "", mentions: readonly MentionTarget[] = []): string {
  const draw = (): string => {
    let html = "", words = "";
    const flush = (): void => {
      const bubble = `<div class="ans"><div class="message-text">${words}</div></div>`, actions = html ? partActions : firstActions;
      if (words) html += actions ? `<div class="ans-line">${bubble}${actions}</div>` : bubble;
      words = "";
    };
    for (const block of replyBlocks(text)) {
      const drawn = block.type === "text" && renderText ? renderText(block.source) : blockHTML(block, query, new Set(), files, 0, undefined, mentions);
      if (standsAlone(block)) { flush(); html += drawn; }
      else words += drawn;
    }
    flush(); return html;
  };
  return renderText ? draw() : remembered(`reply\0${new Date().toDateString()}\0${getLocale()}\0${rosterId(mentions)}\0${query}\0${fileLinkStamp(text, files)}\0${partActions}\0${firstActions}\0${text}`, draw);
}
function fenced(block: { source: string; info: string }): string {
  const longest = Math.max(2, ...[...block.source.matchAll(/`+/g)].map(([run]) => run.length)), fence = "`".repeat(longest + 1);
  return `${fence}${block.info}\n${block.source}\n${fence}`;
}
export function replyTextParts(text: string): string[] {
  const parts: string[] = [];
  let words: string[] = [], drawn = "";
  const flush = (): void => { if (drawn) parts.push(words.join("\n\n")); words = []; drawn = ""; };
  for (const block of parseMessageBlocks(composioText(text))) {
    if (standsAlone(block)) { flush(); continue; }
    words.push(block.type === "code" ? fenced(block) : block.source);
    drawn += blockHTML(block, "", new Set());
  }
  flush(); return parts;
}
export function pressedPart(control: Element, text: string): string | undefined {
  const bubble = control.closest(".ans-line")?.querySelector(":scope > .ans"), box = bubble?.closest(".chat-message");
  return bubble && box ? replyTextParts(text)[[...box.querySelectorAll(".ans")].indexOf(bubble)] : undefined;
}
export function partOfReply(piece: Element | null, message: Element | null): boolean {
  const box = piece?.closest(".rich-block, .ans-line"), words = box?.closest(".ans, .bubble")?.querySelector(":scope > .message-text");
  if (!box || !message) return false;
  return message.querySelectorAll(":scope > :is(.ans-line, .rich-block)").length > 1 || !!words && !(box.parentElement === words && words.childElementCount === 1);
}
export function messageUrls(text: string): string[] {
  const urls = new Set<string>(); parseMessageBlocks(text).forEach(block => { if (block.type === "text" || block.type === "html" || block.type === "table" || block.type === "tasks") blockHTML(block, "", urls); }); return [...urls];
}
export const rememberedUrls = (text: string): string[] => {
  const known = remembered(`urls\0${text}`, () => messageUrls(text).join("\n"));
  return known ? known.split("\n") : [];
};

function taskStates(scope?: Element | null): Iterator<boolean> | undefined {
  return scope && [...scope.querySelectorAll<HTMLInputElement>(".message-task > input")].map(input => input.checked).values() || undefined;
}

function setTaskStates(el: Element, states?: Iterator<boolean>): void {
  if (!states) return;
  for (const box of el.querySelectorAll<HTMLInputElement>('.message-task > input[type="checkbox"]')) {
    const state = states.next();
    if (!state.done) box.toggleAttribute("checked", state.value);
  }
}

export function messagePlainText(text: string, markdown = false, action?: string, spoken = false, scope?: Element | null): string {
  if (!markdown) return text;
  const states = taskStates(scope), blocks = parseMessageBlocks(composioText(text, action));
  const words = blocks.map(block => {
    if (block.type === "text" || block.type === "html" || block.type === "tasks" || block.type === "details" || block.type === "table" && block.htmlRows) return plainTextBlock(block, spoken, states);
    if (spoken && block.type === "table") return [block.headers, ...block.rows].map(row => row.map(source => plainTextBlock({ type: "text", source }, true)).join(", ")).join("\n");
    const form = formOf(block);
    return form ? answerFormText(form) : block.source;
  });
  return words.map((word, i) => i && !spoken && (blocks[i - 1]!.type === "table" || blocks[i]!.type === "table") ? "\n" + word : word).join("\n");
}

export function disclosureQuoteTexts(text: string, action?: string): string[] {
  if (!/<details\b/i.test(text)) return [];
  const el = document.createElement("div");
  el.innerHTML = messageHTML(composioText(text, action), "", true);
  if (!el.querySelector(".message-details")) return [];
  const words = new Set<string>();
  const collect = (): void => {
    const lines = plainElement(el.cloneNode(true) as HTMLElement, true).replace(/\n+/g, "\n");
    words.add(lines);
    words.add(lines.replace(/(?<!\p{N})\n|\n(?!\p{N})/gu, ""));
  };
  collect();
  el.querySelectorAll("details:not([open]) > .details-body").forEach(body => body.remove());
  collect();
  if (el.querySelector(".details-body")) {
    el.querySelectorAll(".details-body").forEach(body => body.remove());
    collect();
  }
  return [...words];
}

function plainTextBlock(block: MessageBlock, spoken: boolean, states?: Iterator<boolean>, tabs = false): string {
  const el = document.createElement("div"); el.innerHTML = blockHTML(block, "", new Set());
  setTaskStates(el, states);
  return plainElement(el, spoken, tabs);
}

export function plainElement(el: HTMLElement, spoken = false, tabs = false): string {
  el.querySelectorAll(".rich-head, .diagram-view, .rich-note, .table-chart, button").forEach(button => button.remove());
  for (const math of el.querySelectorAll<HTMLElement>("[data-math]")) math.replaceWith(document.createTextNode(spoken ? math.dataset.math ?? "" : math.classList.contains("math-display") ? `$$\n${math.dataset.math}\n$$\n` : `$${math.dataset.math}$`));
  for (const link of el.querySelectorAll<HTMLAnchorElement>("a")) {
    const url = link.dataset.url;
    if (spoken || !url) continue;
    link.textContent = link.hasAttribute("data-link-bare") || link.textContent === url || (messageUrl(url) && link.textContent === shortUrl(url)) ? url : `${link.textContent} (${url})`;
  }
  const read = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
    if (!(node instanceof Element)) return "";
    if (node instanceof HTMLTableElement) {
      const rows = [...node.rows].map(row => [...row.cells].map(cell => read(cell).trim().replace(/[\t\r\n]+/g, " ")));
      if (!rows.length) return "";
      const previous = (node.closest(".message-table") ?? node).previousElementSibling;
      const gap = previous && !previous.matches(".message-table, table") ? "\n" : "";
      if (tabs || !node.tHead?.querySelector("tr")) return gap + rows.map(cells => cells.join("\t")).join("\n") + "\n\n";
      rows.splice(1, 0, rows[0]!.map(() => "---"));
      return gap + rows.map(cells => "| " + cells.map(cell => cell.replace(/\|/g, "\\|")).join(" | ") + " |").join("\n") + "\n\n";
    }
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
    return /^(P|LI|PRE|H[1-6]|SUMMARY|BLOCKQUOTE)$/.test(node.tagName) ? content + "\n" : content;
  };
  return read(el).replace(/\n+$/, "");
}

const CLIPBOARD_ATTRIBUTES = new Set(["href", "colspan", "rowspan", "start"]);

export function messageClipboardHTML(text: string, scope?: Element | null): string {
  return clipboardHTML(parseMessageBlocks(composioText(text)).map(block => {
    if (block.type === "image") return `<p><a href="${esc(block.url)}">${esc(block.alt || block.url)}</a></p>`;
    const form = formOf(block);
    if (form) return `<p>${esc(answerFormText(form)).replace(/\n/g, "<br>")}</p>`;
    return blockHTML(block, "", new Set());
  }).join(""), scope);
}

export function clipboardHTML(html: string, scope?: Element | null): string {
  const el = document.createElement("div");
  el.innerHTML = html;
  setTaskStates(el, taskStates(scope));
  el.querySelectorAll(".rich-head, .diagram-view, .rich-note, .table-chart, button").forEach(node => node.remove());
  for (const math of el.querySelectorAll<HTMLElement>("[data-math]")) {
    if (math.classList.contains("math-display")) {
      const line = document.createElement("p");
      line.textContent = `$$${math.dataset.math}$$`;
      math.replaceWith(line);
    } else math.replaceWith(`$${math.dataset.math}$`);
  }
  el.querySelectorAll("section, div").forEach(box => box.replaceWith(...box.childNodes));
  for (const node of el.querySelectorAll("*")) {
    const checkbox = node.matches('input[type="checkbox"]');
    for (const name of node.getAttributeNames()) {
      if (checkbox && (name === "type" || name === "checked" || name === "disabled")) continue;
      if (!CLIPBOARD_ATTRIBUTES.has(name)) node.removeAttribute(name);
    }
  }
  return el.innerHTML;
}

const tableOf = (source: string): Extract<MessageBlock, { type: "table" }> | undefined => parseMessageBlocks(source).find(block => block.type === "table");

export function tableClipboardHTML(source: string, scope?: Element | null): string {
  const block = tableOf(source);
  return block ? clipboardHTML(blockHTML(block, "", new Set()), scope) : messageClipboardHTML(source, scope);
}

export function tablePlainText(source: string, scope?: Element | null): string {
  const block = tableOf(source);
  return block ? plainTextBlock(block, false, taskStates(scope), true) : source;
}
