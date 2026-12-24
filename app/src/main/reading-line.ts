import { pixelScale } from "./pixel-grid";
import { readingArea } from "./reading-area";

export interface Line {
  text: Text;
  offset: number;
  position: number;
  key?: string;
  thread: HTMLElement;
  turn: HTMLElement;
}

const PIXEL_TRIES = 4;

function* words(item: HTMLElement): Generator<Text> {
  const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
    if (!text.data.length || text.parentElement?.closest("[aria-hidden='true'], svg, textarea, button")) continue;
    yield text;
  }
}

export function resolveLine(line: Line): boolean {
  if (line.text.isConnected && line.offset < line.text.length) return true;
  const turn = line.turn.isConnected ? line.turn : line.key === undefined ? null : line.thread.querySelector<HTMLElement>(`:scope > [data-key="${CSS.escape(line.key)}"]`);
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

export function holdPixel(scroller: HTMLElement, column: HTMLElement | null, line: Line | HTMLElement, want: number, nudge: number, room?: number): number {
  const scale = pixelScale(), target = Math.round(want * scale);
  for (let tries = 0; tries < PIXEL_TRIES; tries++) {
    const at = lineTop(line);
    if (at === null) break;
    const bare = Math.round((at - nudge) * scale) - target;
    const balance = room !== undefined;
    const steps = balance ? at - want : Math.ceil(bare / scale);
    const close = balance ? tries > 0 : column && bare <= 0 && bare >= -Math.ceil(scale);
    if (close || !steps) {
      if (!column) return 0;
      const next = balance ? want - at : Math.max(0, -bare) / scale;
      if (balance && Math.abs(next) > Math.max(2, room)) return 0;
      if (next !== nudge) nudgeBy(column, next, balance);
      return next;
    }
    const before = scroller.scrollTop;
    scroller.scrollTop = before + steps;
    if (!balance && scroller.scrollTop === before) break;
  }
  return nudge;
}

export function nudgeBy(column: HTMLElement, px: number, balance = false): void {
  if (px) column.style.marginTop = `${px}px`;
  else column.style.removeProperty("margin-top");
  if (balance && px) column.style.marginBottom = `${-px}px`;
  else if (balance) column.style.removeProperty("margin-bottom");
}

export function lineTop(line: Line | HTMLElement): number | null {
  if (line instanceof HTMLElement) return line.isConnected ? line.getBoundingClientRect().top : null;
  if (!resolveLine(line)) return null;
  const range = document.createRange();
  range.setStart(line.text, line.offset);
  range.setEnd(line.text, line.offset + 1);
  const box = range.getBoundingClientRect();
  return box.height > 0 ? box.top : null;
}

export function firstTurn(turns: ArrayLike<Element>, top: number, touching = false): number {
  let first = 0, end = turns.length;
  while (first < end) {
    const middle = (first + end) >> 1;
    const bottom = turns[middle].getBoundingClientRect().bottom;
    if (touching ? bottom < top : bottom <= top) first = middle + 1;
    else end = middle;
  }
  return first;
}

interface Clip { top: number; bottom: number; left: number; right: number }

function clippedTo(parent: HTMLElement, turn: HTMLElement, view: Clip, known: Map<HTMLElement, Clip>): Clip {
  const cached = known.get(parent);
  if (cached) return cached;
  const outer = parent === turn ? view : clippedTo(parent.parentElement!, turn, view, known);
  const style = getComputedStyle(parent);
  const clips = (value: string) => /^(hidden|clip|scroll|auto)$/.test(value || style.overflow);
  const x = clips(style.overflowX), y = clips(style.overflowY);
  let clip = outer;
  if (style.visibility === "hidden" || style.contentVisibility === "hidden") clip = { ...outer, bottom: -Infinity };
  else if (x || y) {
    const box = parent.getBoundingClientRect();
    const left = box.left + parent.clientLeft, top = box.top + parent.clientTop;
    clip = {
      left: x ? Math.max(outer.left, left) : outer.left,
      right: x ? Math.min(outer.right, parent.clientWidth ? left + parent.clientWidth : box.right) : outer.right,
      top: y ? Math.max(outer.top, top) : outer.top,
      bottom: y ? Math.min(outer.bottom, parent.clientHeight ? top + parent.clientHeight : box.bottom) : outer.bottom,
    };
  }
  known.set(parent, clip);
  return clip;
}

function visibleCharacter(range: Range, text: Text, turn: HTMLElement, view: Clip, known: Map<HTMLElement, Clip>): number | null {
  const at = (offset: number): DOMRect => {
    range.setStart(text, offset);
    range.setEnd(text, offset + 1);
    return range.getBoundingClientRect();
  };
  const first = at(0);
  if (first.top >= view.bottom) return null;
  if (first.top < view.top - 0.5 && at(text.length - 1).bottom < view.top) return null;
  const clip = clippedTo(text.parentElement!, turn, view, known);
  if (clip.bottom <= clip.top || clip.right <= clip.left) return null;
  let low = 0, high = text.length;
  if (first.top < clip.top - 0.5) {
    while (low < high) {
      const mid = (low + high) >> 1;
      const box = at(mid);
      if (box.height && box.top < clip.top - 0.5) low = mid + 1;
      else high = mid;
    }
  }
  while (low < text.length) {
    const box = low ? at(low) : first;
    if (box.bottom > clip.bottom || !box.height) return null;
    if (box.height > 4 && box.width > 0 && box.top >= clip.top - 0.5 && box.right > clip.left && box.left < clip.right) return low;
    if (!box.width) { low++; continue; }
    const left = box.right <= clip.left;
    high = text.length;
    low++;
    while (low < high) {
      const mid = (low + high) >> 1, next = at(mid);
      if (next.top > box.top + 0.5 || (left ? next.right > clip.left : next.left < clip.right)) high = mid;
      else low = mid + 1;
    }
  }
  return null;
}

export function readLine(scroller: HTMLElement, items: string | HTMLCollection, fallback?: (item: HTMLElement, top: number) => void, skip?: (element: HTMLElement) => boolean): Line | null {
  const view = readingArea(scroller);
  const turns = typeof items === "string" ? scroller.querySelectorAll<HTMLElement>(items) : items;
  const first = firstTurn(turns, view.top);
  const range = document.createRange();
  const known = new Map<HTMLElement, Clip>();
  for (let i = first; i < turns.length; i++) {
    const item = turns[i] as HTMLElement;
    const box = item.getBoundingClientRect();
    if (box.bottom <= view.top) continue;
    if (box.top >= view.bottom) break;
    if (i === first) fallback?.(item, box.top - view.top);
    let position = 0;
    for (const text of words(item)) {
      const before = position;
      position += text.length;
      if (!text.data.trim() || text.parentElement!.closest("[hidden]") || skip?.(text.parentElement!)) continue;
      const offset = visibleCharacter(range, text, item, view, known);
      if (offset !== null) return { text, offset, turn: item, key: item.dataset.key, thread: item.parentElement!, position: before + offset };
    }
  }
  return null;
}
