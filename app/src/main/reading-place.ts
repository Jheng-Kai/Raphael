import { IS_MAC } from "../shared/platform";

export const SETTLE_MS = 150;

export function repaintView(scroller: HTMLElement): () => void {
  let frame = requestAnimationFrame(() => {
    scroller.style.overflowY = "hidden";
    frame = requestAnimationFrame(() => scroller.style.removeProperty("overflow-y"));
  });
  return () => { cancelAnimationFrame(frame); scroller.style.removeProperty("overflow-y"); };
}

export function keepReadingPlace(scroller: HTMLElement, items: string, slack = 4, repaint = IS_MAC): () => void {
  const column = scroller.querySelector<HTMLElement>(":scope > .ra-col") ?? scroller;
  const lineWidth = (): number => scroller.clientWidth && column.clientWidth;
  let width = lineWidth();
  let anchor: HTMLElement | null = null, offset = 0, bottom = true, seen = 0;
  const take = (): void => {
    if (!scroller.clientWidth || !scroller.clientHeight) return;
    seen = scroller.scrollTop;
    bottom = scroller.scrollHeight - scroller.clientHeight - seen <= slack;
    const top = scroller.getBoundingClientRect().top;
    anchor = null;
    for (const item of scroller.querySelectorAll<HTMLElement>(items)) {
      const box = item.getBoundingClientRect();
      if (box.bottom > top) { anchor = item; offset = box.top - top; break; }
    }
  };
  let frame = 0, settle = 0, cancelNudge = (): void => {};
  const paint = (): void => { cancelNudge(); cancelNudge = repaintView(scroller); };
  let drag: { line: Line | null; want: number; observer: ResizeObserver | null; lines: number; settling: number; flush: (() => void) | null } | null = null;
  const moved = (): boolean => {
    const top = scroller.scrollTop;
    return Math.abs(top - seen) > 1 && !(top < seen && scroller.scrollHeight - scroller.clientHeight - top <= 1);
  };
  const resized = (): void => {
    const now = lineWidth();
    if (!now || now === width) return;
    width = now;
    if (drag || scroller.closest("[data-rz-view]")) return;
    if (moved()) take();
    else {
      const keep = anchor, want = offset, atBottom = bottom;
      const place = (): void => {
        if (atBottom) scroller.scrollTop = scroller.scrollHeight;
        else if (keep?.isConnected) {
          scroller.scrollTop += keep.getBoundingClientRect().top - scroller.getBoundingClientRect().top - want;
          scroller.dispatchEvent(new CustomEvent("conversation-hold"));
        }
        seen = scroller.scrollTop;
      };
      place();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { if (!moved()) place(); take(); });
    }
    if (repaint) { clearTimeout(settle); settle = window.setTimeout(paint, SETTLE_MS); }
  };
  const scrolled = (): void => {
    if (drag) return;
    const now = lineWidth();
    if (now && now !== width) resized(); else take();
  };
  scroller.addEventListener("scroll", scrolled, { passive: true });
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(resized) : null;
  observer?.observe(scroller);
  if (column !== scroller) observer?.observe(column);
  take();

  const press = (): (() => void) | null => {
    drag?.flush?.();
    if (drag || !scroller.clientWidth || !scroller.clientHeight) return null;
    const bottom = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= slack;
    const line = bottom ? null : readLine(scroller, items);
    if (!bottom && !line) return null;
    const wantOf = (read: Line | null): number => read ? (lineTop(read) ?? 0) - scroller.getBoundingClientRect().top : 0;
    const own = drag = { line, want: wantOf(line), observer: null as ResizeObserver | null, lines: column.getBoundingClientRect().width, settling: 0, flush: null as (() => void) | null };
    const pane = column !== scroller ? scroller.closest(".ra-stage")?.parentElement ?? null : null;
    let held: HTMLElement[] = [];
    if (pane) {
      held = [...column.querySelectorAll<HTMLElement>(".thread > li")];
      const view = scroller.getBoundingClientRect(), boxes = held.map(turn => turn.getBoundingClientRect());
      held.forEach((turn, at) => { if (boxes[at].height > 0) turn.style.setProperty("contain-intrinsic-size", `auto ${Math.round(boxes[at].height)}px`); });
      markFar(held, view, boxes);
      pane.dataset.dragging = "";
    }
    if (line) scroller.dispatchEvent(new CustomEvent("conversation-hold"));
    const keep = (): void => {
      if (drag !== own || !scroller.clientHeight) return;
      if (!own.settling && held.length) markFar(held, scroller.getBoundingClientRect(), held.map(turn => turn.getBoundingClientRect()));
      const lines = column.getBoundingClientRect().width;
      if (lines !== own.lines) { own.lines = lines; scroller.dispatchEvent(new CustomEvent("conversation-measure")); }
      if (!own.line) { scroller.scrollTop = scroller.scrollHeight; return; }
      const at = lineTop(own.line);
      if (at === null) return;
      const off = at - scroller.getBoundingClientRect().top - own.want;
      if (Math.abs(off) >= LINE_SLACK_PX) scroller.scrollTop += off;
    };
    if (typeof ResizeObserver === "function") {
      own.observer = new ResizeObserver(keep);
      own.observer.observe(scroller);
      if (column !== scroller) own.observer.observe(column);
    }
    const finish = (): void => {
      cancelAnimationFrame(own.settling);
      own.flush = null;
      if (pane) {
        delete pane.dataset.dragging;
        for (const turn of held) {
          turn.style.removeProperty("contain-intrinsic-size");
          turn.removeAttribute("data-far");
          turn.removeAttribute("data-settled");
        }
      }
      own.lines = -1;
      keep();
      drag = null;
      width = lineWidth() || width;
      take();
      if (repaint) { clearTimeout(settle); settle = window.setTimeout(paint, SETTLE_MS); }
    };
    let left = 0;
    const settleSome = (waiting: HTMLElement[], budget: number): void => {
      const start = performance.now();
      while (waiting.length && performance.now() - start < budget) {
        if (scroller.scrollTop !== left) {
          const atBottom = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= slack;
          const read = atBottom ? null : readLine(scroller, items);
          if (atBottom || read) { own.line = read; own.want = wantOf(read); }
        }
        for (const turn of waiting.splice(-SETTLE_BATCH)) { turn.removeAttribute("data-far"); turn.setAttribute("data-settled", ""); }
        own.lines = -1;
        keep();
        left = scroller.scrollTop;
      }
      if (!waiting.length) finish();
      else own.settling = requestAnimationFrame(() => settleSome(waiting, SETTLE_BUDGET_MS));
    };
    return () => {
      if (drag !== own || own.flush) return;
      own.observer?.disconnect();
      const waiting = held.filter(turn => turn.hasAttribute("data-far"));
      if (!waiting.length) return finish();
      own.settling = -1;
      left = scroller.scrollTop;
      own.flush = () => { cancelAnimationFrame(own.settling); waiting.length = 0; finish(); };
      settleSome(waiting, SETTLE_BUDGET_MS);
    };
  };
  const keeper: Keeper = { press };
  keepers.add(keeper);
  return () => { keepers.delete(keeper); drag?.observer?.disconnect(); if (drag) cancelAnimationFrame(drag.settling); drag = null; scroller.removeEventListener("scroll", scrolled); observer?.disconnect(); clearTimeout(settle); cancelNudge(); };
}

interface Keeper { press(): (() => void) | null }
const keepers = new Set<Keeper>();
const LINE_SLACK_PX = 0.5;
const SETTLE_BATCH = 2;
const SETTLE_BUDGET_MS = 6;

function markFar(turns: HTMLElement[], view: DOMRect, boxes: DOMRect[]): void {
  turns.forEach((turn, at) => {
    const box = boxes[at];
    const far = box.height > 0 && (box.bottom < view.top - view.height || box.top > view.bottom + view.height) && !turn.contains(document.activeElement);
    if (turn.hasAttribute("data-far") !== far) turn.toggleAttribute("data-far", far);
  });
}

export interface Line { text: Text; offset: number }

export function lineTop(line: Line): number | null {
  if (!line.text.isConnected || line.offset >= line.text.length) return null;
  const range = document.createRange();
  range.setStart(line.text, line.offset);
  range.setEnd(line.text, line.offset + 1);
  const box = range.getBoundingClientRect();
  return box.height > 0 ? box.top : null;
}

export function readLine(scroller: HTMLElement, items: string): Line | null {
  const view = scroller.getBoundingClientRect();
  const range = document.createRange();
  const charTop = (text: Text, at: number): number | null => {
    range.setStart(text, at); range.setEnd(text, at + 1);
    const box = range.getBoundingClientRect();
    return box.height > 0 ? box.top : null;
  };
  for (const item of scroller.querySelectorAll<HTMLElement>(items)) {
    const box = item.getBoundingClientRect();
    if (box.bottom <= view.top) continue;
    if (box.top >= view.bottom) break;
    const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
      if (!text.data.trim() || text.parentElement?.closest("[hidden], [aria-hidden='true'], svg, textarea, button")) continue;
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
      return charTop(text, low) === null ? null : { text, offset: low };
    }
  }
  return null;
}

export function followLines(): () => void {
  const released = [...keepers].map(keeper => keeper.press()).filter((release): release is () => void => release !== null);
  return () => { for (const release of released) release(); };
}

