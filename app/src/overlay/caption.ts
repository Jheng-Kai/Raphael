import type { UiLanguage } from "./overlay";
import { formsPlainText } from "../shared/answer-forms";

export const PAGE_CHARS: Record<UiLanguage, number> = {
  "zh-TW": 52, ja: 52, en: 110, "zh-CN": 52, ko: 52, th: 80,
  es: 110, fr: 110, de: 110, "pt-BR": 110, it: 110, ru: 110, vi: 110, id: 110, tr: 110,
};

const LINK = /\[([^\]\n]*)\]\((?:https?:\/\/|www\.)[^)\s]*\)/gi;
const ADDRESS = /[（(]?\s*(?:https?:\/\/|www\.)[\x21-\x28\x2a-\x7e]*\s*[)）]?/gi;
const MARKS = /\*\*|__|`+|^#{1,6}\s+|^>\s*/gm;
const SPACE_BEFORE_MARK = /\s+(?=[，。！？、：；）」』》,.!?:;)])/g;

export function captionText(text: string): string {
  return formsPlainText(text).replace(LINK, "$1").replace(ADDRESS, " ").replace(MARKS, "").replace(/\s+/g, " ").replace(SPACE_BEFORE_MARK, "").trim();
}

const length = (text: string): number => [...text].length;

function pieces(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  const cut = (end: number): void => {
    const piece = text.slice(start, end).trim();
    if (piece) out.push(piece);
    start = end;
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if ("。！？!?".includes(char) || (char === "." && (i + 1 === text.length || text[i + 1] === " ") && !/\d/.test(text[i - 1] ?? ""))) {
      let end = i + 1;
      while (end < text.length && "」』》）)\"'".includes(text[end]!)) end++;
      cut(end);
      i = end - 1;
    } else if (/\s/.test(char) && /^\d{1,2}[.)]\s/.test(text.slice(i + 1, i + 5))) cut(i);
  }
  cut(text.length);
  return out;
}

function split(piece: string, limit: number): string[] {
  const out: string[] = [];
  let rest = [...piece];
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    const comma = Math.max(...["，", "、", "；", ",", ";", "："].map((mark) => window.lastIndexOf(mark)));
    const space = window.lastIndexOf(" ");
    const end = comma >= 0 ? comma + 1 : space > 0 ? space : limit;
    out.push(rest.slice(0, end).join("").trim());
    rest = rest.slice(end);
  }
  if (rest.length) out.push(rest.join("").trim());
  return out.filter(Boolean);
}

const LIST_ITEM = /^\d{1,2}[.)]\s/;
const SHORT = 6;

export function pagesOf(text: string, limit: number): string[] {
  const pages: string[] = [];
  let page = "";
  for (const piece of pieces(text).flatMap((piece) => split(piece, limit))) {
    const joined = page ? `${page}${/[\u3000-\u9fff\uff00-\uffef]$/.test(page) ? "" : " "}${piece}` : piece;
    if (page && length(page) > SHORT && (LIST_ITEM.test(piece) || length(joined) > limit)) {
      pages.push(page);
      page = piece;
    } else page = joined;
  }
  if (page) pages.push(page);
  return pages;
}

export function captionLines(line: string, language: UiLanguage): string[] {
  const framed = line.startsWith("《") && line.endsWith("》");
  const body = captionText(framed ? line.slice(1, -1) : line);
  const pages = pagesOf(body, PAGE_CHARS[language] - (framed ? 1 : 0));
  if (!framed) return pages;
  if (!pages.length) return [line];
  return pages.map((page, i) => `${i === 0 ? "《" : ""}${page}${i === pages.length - 1 ? "》" : ""}`);
}
