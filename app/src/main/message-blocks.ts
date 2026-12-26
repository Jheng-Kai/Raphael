import { alignPlacePins, parseAnswerForm, type AnswerForm } from "../shared/answer-forms";
import { BLOCK_HTML, MARKDOWN_FENCE, decodeEntities, fenceClose, htmlAttribute, htmlElementAt, htmlTagAt, inlineHtmlName, markdownCodeEnd, messageUrl, tableCells, type HtmlElement } from "./markdown-text";

export function imageAt(text: string, at: number): { label: string; target: string; end: number } | null {
  const middle = text.indexOf("](", at + 2);
  if (middle < 0) return null;
  let end = middle + 2, level = 1;
  for (; end < text.length && level; end++) { if (text[end] === "(") level++; if (text[end] === ")") level--; }
  return level ? null : { label: text.slice(at + 2, middle), target: text.slice(middle + 2, end - 1), end };
}

export type MessageBlock =
  | { type: "text"; source: string }
  | { type: "quote"; source: string; blocks: MessageBlock[] }
  | { type: "list"; source: string; fragment?: true; start: number | null; items: ListItem[] }
  | { type: "math"; source: string; latex: string }
  | { type: "html"; source: string; element: HtmlElement }
  | { type: "table"; source: string; headers: string[]; align: ("left" | "center" | "right")[]; rows: string[][]; htmlRows?: { head: TableCell[][]; body: TableCell[][] } }
  | { type: "code" | "diagram"; source: string; language: string; info: string; form?: AnswerForm | null }
  | { type: "image"; source: string; alt: string; url: string }
  | { type: "details"; source: string; summary: string; body: string; open: boolean }
  | { type: "tasks"; source: string; items: { done: boolean; words: string }[] };

export type TableCell = { tag: "th" | "td"; source: string };

export function htmlChildren(text: string, names: readonly string[]): HtmlElement[] | null {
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

const TOGGLE_HTML: ReadonlySet<string> = new Set(["details", "summary"]);

function htmlBlock(source: string, element: HtmlElement, paired?: ReadonlySet<string>): MessageBlock {
  const { name, inner } = element;
  if (name === "pre") {
    const code = htmlChildren(inner, ["code"]);
    return { type: "code", source: decodeEntities(code?.length === 1 ? code[0].inner : inner), language: "", info: "" };
  }
  if (name === "details") {
    const tag = htmlTagAt(inner, inner.search(/\S/));
    const summary = tag?.name === "summary" ? htmlElementAt(inner, tag, paired) : null;
    return { type: "details", source, summary: (summary?.inner ?? "").replace(/\s*\n\s*/g, " ").trim(),
      body: inner.slice(summary?.end ?? 0).trim(), open: false };
  }
  if (name === "table") return htmlTable(source, inner) ?? { type: "html", source, element };
  return { type: "html", source, element };
}

const TASK_LINE = /^\s{0,3}[-+*]\s+\[([ xX])\]\s+(\S.*)$/;
const LIST_LINE = /^\s*(?:[-+*]|[0-9]+[.)])\s+\S/;
export const RULE_LINE = /^\s{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
export function singleParagraph(block: MessageBlock): block is Extract<MessageBlock, { type: "text" }> {
  return block.type === "text" && !/\n\s*\n|^\s*#{1,6}\s/m.test(block.source) && !block.source.split("\n").some(line => RULE_LINE.test(line));
}

function taskRun(lines: readonly string[], start: number): { block: Extract<MessageBlock, { type: "tasks" }>; end: number } | null {
  if (!TASK_LINE.test(lines[start]) || (start > 0 && LIST_LINE.test(lines[start - 1]))) return null;
  const indent = lines[start].search(/\S/);
  let end = start;
  while (end + 1 < lines.length && TASK_LINE.test(lines[end + 1])) {
    if (lines[++end].search(/\S/) !== indent) return null;
  }
  if (end === start || LIST_LINE.test(lines[end + 1] ?? "")) return null;
  let next = end + 1;
  while (next < lines.length && !lines[next].trim()) next++;
  if (next < lines.length && lines[next].search(/\S/) > indent) return null;
  const run = lines.slice(start, end + 1);
  return { end, block: { type: "tasks", source: run.join("\n"), items: run.map(line => {
    const [, mark, words] = TASK_LINE.exec(line)!;
    return { done: mark !== " ", words: words.trim() };
  }) } };
}

const LIST_ITEM = /^(\s*)(?:([-+*])|(\d+)[.)])\s+(\S.*)$/;
const QUOTE = /^\s*> ?/;

interface ListItem {
  apart: boolean;
  task?: { done: boolean; words: string };
  goesOn?: { done?: boolean };
  blocks: MessageBlock[];
}

function listRun(lines: string[], start: number, first: RegExpExecArray, depth: number, owner: boolean): { blocks: MessageBlock[]; end: number } {
  const indent = first[1].length, ordered = !!first[3], blocks: MessageBlock[] = [];
  let items: ListItem[] = [], i = start, number = Number(first[3] ?? 1), apart = false;
  let from = number, oneNumber = true;
  const add = (item: ListItem): void => {
    if (!item.blocks.length) return;
    if (!items.length) from = number;
    items.push(item);
  };
  const flush = (original?: string): void => {
    if (!items.length) return;
    const source = original ?? items.map((item, index) => {
      const marker = item.goesOn ? "" : ordered ? `${from + index}. ` : "- ";
      const task = item.task ? item.task.done ? "[x] " : "[ ] " : "";
      const words = item.blocks.map(block => block.type === "code" ? fenced(block) : block.source).join("\n\n");
      return (item.apart ? "\n" : "") + marker + task + words.replace(/\n/g, "\n" + " ".repeat(marker.length));
    }).join("\n");
    blocks.push({ type: "list", source, ...(original === undefined ? { fragment: true as const } : {}), start: ordered ? from : null, items });
    items = [];
  };
  for (let match: RegExpExecArray | null = first; match; match = LIST_ITEM.exec(lines[i] ?? "")) {
    if (match[1].length !== indent || !!match[3] !== ordered || RULE_LINE.test(match.input)) break;
    const repeated: boolean = oneNumber && Number(match[3]) === Number(first[3]);
    if (apart && ((ordered && !repeated && Number(match[3]) !== number + 1) || taskRun(lines, i))) break;
    oneNumber = repeated;
    if (i > start) number++;
    const width = lines[i].length - match[4].length;
    const task = /^\[([ xX])\]\s+(.*)$/.exec(match[4]);
    const body = [task ? task[2] : match[4]];
    let end = i++;
    for (; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) continue;
      const spaces = line.search(/\S/);
      if (spaces <= indent || (spaces < indent + 2 && (!LIST_LINE.test(line) || RULE_LINE.test(line)) && line[indent] !== "\t")) break;
      while (++end < i) body.push("");
      body.push(line.slice(Math.min(width, spaces)));
    }
    if (i === lines.length && end + 1 < i) while (++end < i) body.push("");
    const children = parseMessageBlocks(body.join("\n"), depth + 1, true, owner);
    let item: ListItem = { apart: apart && !!items.length, blocks: [], task: task ? { done: task[1] !== " ", words: task[2] } : undefined };
    const goesOn = { done: item.task?.done };
    let shown = false;
    for (const child of children) {
      if (owner || !standsAlone(child)) { item.blocks.push(child); continue; }
      shown ||= !!item.blocks.length;
      add(item);
      flush();
      blocks.push(child);
      item = { apart: false, blocks: [], goesOn: shown ? goesOn : undefined };
    }
    add(item);
    apart = i > end + 1;
  }
  flush(blocks.length ? undefined : lines.slice(start, i).join("\n").trimEnd());
  return { blocks, end: i - 1 };
}

function formulaEnd(lines: readonly string[], from: number, mayHoldBlankLines: boolean): number {
  for (let i = from + 1; i < lines.length; i++) {
    if (/^\s*\$\$\s*$/.test(lines[i])) return i;
    if (MARKDOWN_FENCE.test(lines[i]) || (!mayHoldBlankLines && (!lines[i].trim() || /^\s*\$\$/.test(lines[i])))) return -1;
  }
  return -1;
}

export function wholeItems(blocks: readonly MessageBlock[]): MessageBlock[] {
  const whole: MessageBlock[] = [];
  for (const block of blocks) {
    if (block.type === "quote") { whole.push({ ...block, blocks: wholeItems(block.blocks) }); continue; }
    if (block.type !== "list") { whole.push(block); continue; }
    let at = whole.length - 1;
    while (at >= 0 && standsAlone(whole[at]!)) at--;
    const before = whole[at], [head, ...rest] = block.items;
    if (head?.goesOn && before?.type === "list") {
      const cards = whole.splice(at + 1), last = before.items[before.items.length - 1]!;
      whole[at] = { ...before, items: [...before.items.slice(0, -1), { ...last, blocks: wholeItems([...last.blocks, ...cards, ...head.blocks]) }, ...rest] };
    } else whole.push({ ...block, items: block.items.map(item => ({ ...item, blocks: wholeItems(item.blocks) })) });
  }
  return whole;
}

export function hardBreakText(line: string): string {
  return line.endsWith("\\") && /(?:^|[^\\])(?:\\\\)*\\$/.test(line) ? line.slice(0, -1) : line;
}

export function previewSource(text: string): string {
  if (!text.includes("\n")) return text;
  const words = (block: MessageBlock): string => {
    if (block.type === "quote") return block.blocks.map(words).join("\n");
    if (block.type === "list") return block.items.flatMap(item => item.blocks.map(words)).join("\n");
    if (block.type === "code" || block.type === "diagram") return "";
    if (block.type === "table" && !block.htmlRows) return [block.headers, ...block.rows].flat().join(" ");
    if (block.type === "math") return block.latex;
    return block.source.split("\n").map(hardBreakText).join("\n");
  };
  return parseMessageBlocks(text).map(words).join("\n");
}

export function parseMessageBlocks(text: string, depth = 0, inItem = false, owner = false): MessageBlock[] {
  const normalized = text.replace(/\r\n?/g, "\n"), lines = normalized.split("\n");
  let offset = 0;
  const offsets = lines.map(line => { const start = offset; offset += line.length + 1; return start; });
  const blocks: MessageBlock[] = [], pending: string[] = [];
  const flush = (): void => {
    const joined = pending.join("\n");
    const source = owner ? joined.replace(/^(?:[ \t]*\n)+/, "").trimEnd() : joined.trim();
    if (source) blocks.push({ type: "text", source });
    pending.length = 0;
  };
  for (let i = 0; i < lines.length; i++) {
    const fence = MARKDOWN_FENCE.exec(lines[i]);
    if (fence) {
      flush(); const source: string[] = [];
      const end = fenceClose(fence[1]);
      while (++i < lines.length && !end.test(lines[i])) source.push(lines[i]);
      const language = fence[3].toLowerCase();
      blocks.push({ type: language === "mermaid" ? "diagram" : "code", source: source.join("\n"), language, info: fence[2].trimEnd() }); continue;
    }
    const tasks = !inItem && taskRun(lines, i);
    if (tasks && tasks.block.items.every(item => {
      const body = parseMessageBlocks(item.words, depth + 1, true, owner);
      return body.length === 1 && singleParagraph(body[0]);
    })) {
      flush(); blocks.push(tasks.block); i = tasks.end; continue;
    }
    if (depth < 8 && QUOTE.test(lines[i])) {
      flush();
      const start = i, body = [lines[i].replace(QUOTE, "")];
      while (i + 1 < lines.length && QUOTE.test(lines[i + 1])) body.push(lines[++i].replace(QUOTE, ""));
      blocks.push({ type: "quote", source: lines.slice(start, i + 1).join("\n"), blocks: parseMessageBlocks(body.join("\n"), depth + 1, false, owner) });
      continue;
    }
    const item = depth < 8 && !RULE_LINE.test(lines[i]) && LIST_ITEM.exec(lines[i]);
    if (item) {
      flush();
      const list = listRun(lines, i, item, depth, owner);
      blocks.push(...list.blocks);
      i = list.end;
      continue;
    }
    const display = /^\s*\$\$(.*)$/.exec(lines[i]);
    if (display) {
      const head = display[1].trim(), oneLine = /^.+\$\$\s*$/.test(display[1]);
      const end = oneLine ? i : head.includes("$$") ? -1 : formulaEnd(lines, i, !head);
      if (end >= 0) {
        flush();
        const latex = (oneLine ? display[1].replace(/\$\$\s*$/, "") : [head, ...lines.slice(i + 1, end)].join("\n")).trim();
        blocks.push({ type: "math", source: lines.slice(i, end + 1).join("\n"), latex });
        i = end;
        continue;
      }
    }
    const separators = lines[i].includes("|") && i + 1 < lines.length ? tableCells(lines[i + 1]) : [];
    const headers = separators.length ? tableCells(lines[i]) : [];
    if (headers.length && headers.length === separators.length && separators.every(cell => /^:?-+:?$/.test(cell))) {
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
      if (owner) {
        const tag = token[0] === "<" && !lines[i].slice(0, start).trim() ? htmlTagAt(normalized, at) : null;
        const element = tag?.name === "details" ? htmlElementAt(normalized, tag, TOGGLE_HTML) : null;
        if (element) {
          end = element.end;
          block = htmlBlock(normalized.slice(at, end), element, TOGGLE_HTML);
        }
      } else if (token[0] === "![") {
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

export function formOf(block: MessageBlock): AnswerForm | null {
  if (block.type !== "code") return null;
  if (block.form === undefined) block.form = parseAnswerForm(block.info, block.source);
  return block.form;
}

export const standsAlone = (block: MessageBlock): boolean => block.type === "diagram" || block.type === "image" || !!formOf(block);

export function fenced(block: { source: string; info: string }): string {
  const longest = Math.max(2, ...[...block.source.matchAll(/`+/g)].map(([run]) => run.length)), fence = "`".repeat(longest + 1);
  return `${fence}${block.info}\n${block.source}\n${fence}`;
}
