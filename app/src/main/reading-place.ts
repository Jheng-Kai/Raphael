import { IS_MAC } from "../shared/platform";
import { readingArea } from "./reading-area";
import { pixelScale } from "./pixel-grid";

export const SETTLE_MS = 150;

export function repaintView(scroller: HTMLElement): () => void {
  let frame = requestAnimationFrame(() => {
    scroller.style.overflowY = "hidden";
    frame = requestAnimationFrame(() => scroller.style.removeProperty("overflow-y"));
  });
  return () => { cancelAnimationFrame(frame); scroller.style.removeProperty("overflow-y"); };
}

export function keepReadingPlace(scroller: HTMLElement, items: string, slack = 4, repaint = IS_MAC) {
  const column = scroller.querySelector<HTMLElement>(":scope > .ra-col") ?? scroller;
  const lineWidth = (): number => scroller.clientWidth && column.clientWidth;
  let width = lineWidth();
  let anchor: HTMLElement | null = null, offset = 0, bottom = true, seen = 0;
  const take = (): void => {
    if (!scroller.clientWidth || !scroller.clientHeight) return;
    seen = scroller.scrollTop;
    bottom = scroller.scrollHeight - scroller.clientHeight - seen <= slack;
    const { top, bottom: end } = readingArea(scroller);
    anchor = null;
    for (const item of scroller.querySelectorAll<HTMLElement>(items)) {
      const box = item.getBoundingClientRect();
      if (box.top >= end) break;
      if (box.bottom > top) { anchor = item; offset = box.top - top; break; }
    }
  };
  let frame = 0, settle = 0, cancelNudge = (): void => {};
  const paint = (): void => { cancelNudge(); cancelNudge = repaintView(scroller); };
  let drag: { onCancel?: () => void; line: Line | null; want: number; observer: ResizeObserver | null; lines: number; settling: number; stop: () => void; clear: () => void; flush: (() => void) | null } | null = null;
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
          scroller.scrollTop += keep.getBoundingClientRect().top - readingArea(scroller).top - want;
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
  let nudge = 0, rested = 0;
  const unnudge = (): void => { if (nudge) nudgeBy(column, 0); nudge = 0; };
  const scrolled = (): void => {
    if (drag) return;
    if (nudge && Math.abs(scroller.scrollTop - rested) > 1) unnudge();
    const now = lineWidth();
    if (now && now !== width) resized(); else take();
  };
  scroller.addEventListener("scroll", scrolled, { passive: true });
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(resized) : null;
  observer?.observe(scroller);
  if (column !== scroller) observer?.observe(column);
  take();

  const cancel = (): void => {
    const active = drag;
    drag = null;
    active?.clear();
    cancelAnimationFrame(frame);
    clearTimeout(settle);
    cancelNudge();
    unnudge();
    anchor = null;
    if (active && !active.settling) active.onCancel?.();
  };
  const hidden = (): boolean => document.hidden || !!scroller.closest("[hidden], [inert], [data-rz-view], [data-conversation-page]");
  const leave = (): void => { if (hidden()) cancel(); };
  const press = (onCancel?: () => void): (() => void) | null => {
    if ((drag && !drag.settling) || hidden() || !scroller.clientWidth || !scroller.clientHeight) return null;
    const atEnd = (): boolean => scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= slack;
    const bottom = atEnd();
    const line = bottom ? null : readLine(scroller, items);
    if (!bottom && !line) return null;
    drag?.stop();
    cancelAnimationFrame(frame);
    clearTimeout(settle);
    cancelNudge();
    const visibility = new MutationObserver(leave);
    for (let parent: HTMLElement | null = scroller; parent; parent = parent.parentElement) {
      visibility.observe(parent, { attributeFilter: ["hidden", "inert", "data-rz-view", "data-conversation-page"] });
    }
    document.addEventListener("visibilitychange", leave);
    const wantOf = (read: Line | null): number => read ? (lineTop(read) ?? 0) - scroller.getBoundingClientRect().top : 0;
    const own = drag = { onCancel, line, want: wantOf(line), observer: null as ResizeObserver | null, lines: column.getBoundingClientRect().width, settling: 0, stop: () => {}, clear: () => {}, flush: null as (() => void) | null };
    const pane = column !== scroller ? scroller.closest(".ra-stage")?.parentElement ?? null : null;
    let held: HTMLElement[] = [];
    if (pane) {
      held = [...column.querySelectorAll<HTMLElement>(".thread > li")];
      const view = readingArea(scroller), boxes = held.map(turn => turn.getBoundingClientRect());
      held.forEach((turn, at) => {
        turn.removeAttribute("data-settled");
        if (boxes[at].height > 0) turn.style.setProperty("contain-intrinsic-size", `auto ${boxes[at].height}px`);
      });
      markFar(held, view, boxes);
      pane.dataset.dragging = "";
    }
    if (line) scroller.dispatchEvent(new CustomEvent("conversation-hold"));
    const keep = (): void => {
      if (drag !== own || !scroller.clientHeight) return;
      if (!own.settling && held.length) markFar(held, readingArea(scroller), held.map(turn => turn.getBoundingClientRect()));
      const lines = column.getBoundingClientRect().width;
      if (lines !== own.lines) { own.lines = lines; scroller.dispatchEvent(new CustomEvent("conversation-measure")); }
      if (!own.line) { scroller.scrollTop = scroller.scrollHeight; return; }
      nudge = holdPixel(scroller, column === scroller ? null : column, own.line, scroller.getBoundingClientRect().top + own.want, nudge);
    };
    if (typeof ResizeObserver === "function") {
      own.observer = new ResizeObserver(keep);
      own.observer.observe(scroller);
      if (column !== scroller) own.observer.observe(column);
    }
    let left = 0;
    const reread = (): void => {
      if (scroller.scrollTop === left && (!own.line || own.line.text.isConnected) && held.some(turn => turn.isConnected)) return;
      const bottom = atEnd();
      const read = bottom ? null : readLine(scroller, items);
      if (bottom || read) { own.line = read; own.want = wantOf(read); }
    };
    const acted = (event: Event): void => {
      if (!(event.target instanceof Element && event.target.closest(".side-edge, .det-edge"))) own.flush?.();
    };
    own.stop = () => {
      visibility.disconnect();
      document.removeEventListener("visibilitychange", leave);
      cancelAnimationFrame(own.settling);
      own.observer?.disconnect();
      window.removeEventListener("keydown", acted, true);
      window.removeEventListener("pointerdown", acted, true);
    };
    own.clear = () => {
      own.stop();
      if (!pane) return;
      delete pane.dataset.dragging;
      for (const turn of held) {
        turn.style.removeProperty("contain-intrinsic-size");
        turn.removeAttribute("data-far");
        turn.removeAttribute("data-settled");
      }
    };
    const finish = (): void => {
      if (own.settling) reread();
      own.flush = null;
      own.clear();
      own.lines = -1;
      keep();
      drag = null;
      rested = scroller.scrollTop;
      width = lineWidth() || width;
      take();
      if (repaint) { clearTimeout(settle); settle = window.setTimeout(paint, SETTLE_MS); }
    };
    const settleSome = (waiting: HTMLElement[]): void => {
      if (drag !== own) return;
      const start = performance.now();
      if (!held.some(turn => turn.isConnected)) waiting.length = 0;
      while (waiting.length && performance.now() - start < SETTLE_BUDGET_MS) {
        reread();
        for (const turn of waiting.splice(-SETTLE_BATCH)) { turn.removeAttribute("data-far"); turn.setAttribute("data-settled", ""); }
        own.lines = -1;
        keep();
        left = scroller.scrollTop;
      }
      if (!waiting.length) finish();
      else own.settling = requestAnimationFrame(() => settleSome(waiting));
    };
    return () => {
      if (drag !== own || own.settling) return;
      own.observer?.disconnect();
      const waiting = held.filter(turn => turn.hasAttribute("data-far"));
      if (!waiting.length) return finish();
      own.settling = -1;
      left = scroller.scrollTop;
      own.flush = () => { waiting.length = 0; finish(); };
      window.addEventListener("keydown", acted, true);
      window.addEventListener("pointerdown", acted, true);
      settleSome(waiting);
    };
  };
  const keeper: Keeper = { press };
  keepers.add(keeper);
  return Object.assign(() => {
    keepers.delete(keeper);
    cancel();
    scroller.removeEventListener("scroll", scrolled);
    observer?.disconnect();
  }, { cancel });
}

interface Keeper { press(onCancel?: () => void): (() => void) | null }
const keepers = new Set<Keeper>();
const PIXEL_TRIES = 4;
const SETTLE_BATCH = 2;
const SETTLE_BUDGET_MS = 6;

function markFar(turns: HTMLElement[], view: ReturnType<typeof readingArea>, boxes: DOMRect[]): void {
  turns.forEach((turn, at) => {
    const box = boxes[at];
    const far = box.height > 0 && (box.bottom < view.top - view.height || box.top > view.bottom + view.height) && !turn.contains(document.activeElement);
    if (turn.hasAttribute("data-far") !== far) turn.toggleAttribute("data-far", far);
  });
}

export interface Line { text: Text; offset: number }

function holdPixel(scroller: HTMLElement, column: HTMLElement | null, line: Line, want: number, nudge: number): number {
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

function nudgeBy(column: HTMLElement, px: number): void {
  if (px) column.style.marginTop = `${px}px`;
  else column.style.removeProperty("margin-top");
}

export function lineTop(line: Line): number | null {
  if (!line.text.isConnected || line.offset >= line.text.length) return null;
  const range = document.createRange();
  range.setStart(line.text, line.offset);
  range.setEnd(line.text, line.offset + 1);
  const box = range.getBoundingClientRect();
  return box.height > 0 ? box.top : null;
}

export function readLine(scroller: HTMLElement, items: string): Line | null {
  const view = readingArea(scroller);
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

export function followLines(onCancel?: () => void): () => void {
  const released = [...keepers].map(keeper => keeper.press(onCancel)).filter((release): release is () => void => release !== null);
  return () => { for (const release of released) release(); };
}

