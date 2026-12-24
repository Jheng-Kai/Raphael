import { pixelScale } from "./pixel-grid";
import { readingArea } from "./reading-area";

export interface Line {
  text: Text;
  offset: number;
  position: number;
  key?: string;
  thread: HTMLElement;
}

const PIXEL_TRIES = 4;

function* words(item: HTMLElement): Generator<Text> {
  const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
    if (!text.data.length || text.parentElement?.closest("[hidden], [aria-hidden='true'], svg, textarea, button")) continue;
    yield text;
  }
}

export function resolveLine(line: Line): boolean {
  if (line.text.isConnected && line.offset < line.text.length) return true;
  if (line.key === undefined) return false;
  const turn = line.thread.querySelector<HTMLElement>(`:scope > [data-key="${CSS.escape(line.key)}"]`);
  if (!turn) return false;
  let at = line.position;
  for (const text of words(turn)) {
    if (at < text.length) {
      line.text = text;
      line.offset = at;
      return true;
    }
    at -= text.length;
  }
  return false;
}

export function holdPixel(scroller: HTMLElement, column: HTMLElement | null, line: Line, want: number, nudge: number): number {
  const scale = pixelScale(), target = Math.round(want * scale);
  let added = nudge;
  for (let tries = 0; tries < PIXEL_TRIES; tries++) {
    const at = lineTop(line);
    if (at === null) break;
    const bare = Math.round(at * scale) - added - target;
    const short = column && bare <= 0 && bare >= -Math.ceil(scale);
    const steps = bare > 0 ? Math.ceil(bare / scale) : -Math.floor(-bare / scale);
    if (short || !steps) {
      const next = column ? Math.max(0, -bare) : 0;
      if (next !== added) nudgeBy(column!, next / scale);
      return next;
    }
    const before = scroller.scrollTop;
    scroller.scrollTop = before + steps;
    if (scroller.scrollTop === before) break;
  }
  return added;
}

export function nudgeBy(column: HTMLElement, px: number): void {
  if (px) column.style.marginTop = `${px}px`;
  else column.style.removeProperty("margin-top");
}

export function lineTop(line: Line): number | null {
  if (!resolveLine(line)) return null;
  const range = document.createRange();
  range.setStart(line.text, line.offset);
  range.setEnd(line.text, line.offset + 1);
  const box = range.getBoundingClientRect();
  return box.height > 0 ? box.top : null;
}

export function firstTurn(turns: ArrayLike<HTMLElement>, top: number): number {
  let first = 0, end = turns.length;
  while (first < end) {
    const middle = (first + end) >> 1;
    if (turns[middle].getBoundingClientRect().bottom <= top) first = middle + 1;
    else end = middle;
  }
  return first;
}

export function readLine(scroller: HTMLElement, items: string, fallback?: (item: HTMLElement, top: number) => void): Line | null {
  const view = readingArea(scroller);
  const turns = scroller.querySelectorAll<HTMLElement>(items);
  const first = firstTurn(turns, view.top);
  const range = document.createRange();
  const charTop = (text: Text, at: number): number | null => {
    range.setStart(text, at); range.setEnd(text, at + 1);
    const box = range.getBoundingClientRect();
    return box.height > 0 ? box.top : null;
  };
  for (let i = first; i < turns.length; i++) {
    const item = turns[i];
    const box = item.getBoundingClientRect();
    if (box.bottom <= view.top) continue;
    if (box.top >= view.bottom) break;
    if (i === first) fallback?.(item, box.top - view.top);
    let position = 0;
    for (const text of words(item)) {
      const before = position;
      position += text.length;
      if (!text.data.trim()) continue;
      range.selectNodeContents(text);
      const line = [...range.getClientRects()].find(rect => rect.width > 2 && rect.height > 4 && rect.top >= view.top - 0.5 && rect.bottom <= view.bottom);
      if (!line) continue;
      let low = 0, high = text.length - 1;
      while (low < high) {
        const middle = (low + high) >> 1;
        let probe = middle, top = charTop(text, probe);
        while (top === null && probe < high) top = charTop(text, ++probe);
        if (top === null || top >= line.top - 0.5) high = middle; else low = middle + 1;
      }
      if (charTop(text, low) !== null) return { text, offset: low, key: item.dataset.key, thread: item.parentElement!, position: before + low };
    }
  }
  return null;
}
