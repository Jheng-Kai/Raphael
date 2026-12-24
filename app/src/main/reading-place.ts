import { IS_MAC } from "../shared/platform";
import { readingArea } from "./reading-area";
import { holdPixel, type Line, lineTop, nudgeBy, readLine, resolveLine } from "./reading-line";

export { type Line, lineTop, readLine } from "./reading-line";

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
  let saved: Line | null = null, want = 0, nudge = 0, rested = 0;
  const wantOf = (read: Line | null): number => read ? (lineTop(read) ?? 0) - scroller.getBoundingClientRect().top : 0;
  const hold = (line: Line, y: number): void => {
    nudge = holdPixel(scroller, column === scroller ? null : column, line, scroller.getBoundingClientRect().top + y, nudge);
    rested = scroller.scrollTop;
  };
  const take = (): void => {
    if (!scroller.clientWidth || !scroller.clientHeight) return;
    seen = scroller.scrollTop;
    bottom = scroller.scrollHeight - scroller.clientHeight - seen <= slack;
    anchor = null;
    saved = bottom ? null : readLine(scroller, items, (item, top) => { anchor = item; offset = top; });
    want = wantOf(saved);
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
      const keep = anchor, line = saved, y = want, distance = offset, atBottom = bottom;
      const place = (): void => {
        if (atBottom) scroller.scrollTop = scroller.scrollHeight;
        else if (line && resolveLine(line)) {
          hold(line, y);
          scroller.dispatchEvent(new CustomEvent("conversation-hold"));
        } else if (keep?.isConnected) {
          scroller.scrollTop += keep.getBoundingClientRect().top - readingArea(scroller).top - distance;
          scroller.dispatchEvent(new CustomEvent("conversation-hold"));
        }
        seen = scroller.scrollTop;
      };
      place();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { frame = 0; if (moved()) take(); else place(); });
    }
    if (repaint) { clearTimeout(settle); settle = window.setTimeout(paint, SETTLE_MS); }
  };
  const unnudge = (): void => { if (nudge) nudgeBy(column, 0); nudge = 0; };
  const scrolled = (): void => {
    if (drag) return;
    if (nudge && Math.abs(scroller.scrollTop - rested) > 1) unnudge();
    const now = lineWidth();
    if (now && now !== width) resized(); else if (scroller.scrollTop !== seen || !saved && !bottom) take();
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
    anchor = saved = null;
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
    const own = drag = { onCancel, line, want: wantOf(line), observer: null as ResizeObserver | null, lines: column.getBoundingClientRect().width, settling: 0, stop: () => {}, clear: () => {}, flush: null as (() => void) | null };
    const pane = column !== scroller ? scroller.closest(".ra-stage")?.parentElement ?? null : null;
    const thread = pane && column.querySelector<HTMLElement>(".thread");
    let held: HTMLElement[] = [], waiting: HTMLElement[] = [];
    const clearTurn = (turn: HTMLElement): void => {
      turn.style.removeProperty("contain-intrinsic-size");
      turn.removeAttribute("data-far");
      turn.removeAttribute("data-settled");
    };
    const track = (): void => {
      if (!thread) return;
      const previous = new Set(held);
      held = [...thread.children] as HTMLElement[];
      const fresh = held.filter(turn => !previous.delete(turn));
      const view = readingArea(scroller), boxes = fresh.map(turn => turn.getBoundingClientRect());
      previous.forEach(clearTurn);
      fresh.forEach((turn, at) => {
        turn.removeAttribute("data-settled");
        if (boxes[at].height > 0) turn.style.setProperty("contain-intrinsic-size", `auto ${boxes[at].height}px`);
      });
      markFar(fresh, view, boxes);
      if (own.settling) waiting = held.filter(turn => turn.hasAttribute("data-far"));
    };
    track();
    if (pane) pane.dataset.dragging = "";
    if (line) scroller.dispatchEvent(new CustomEvent("conversation-hold"));
    const keep = (): void => {
      if (drag !== own || !scroller.clientHeight) return;
      if (patches.takeRecords().length) track();
      if (!own.settling && held.length) markFar(held, readingArea(scroller), held.map(turn => turn.getBoundingClientRect()));
      const lines = column.getBoundingClientRect().width;
      if (lines !== own.lines) { own.lines = lines; scroller.dispatchEvent(new CustomEvent("conversation-measure")); }
      if (!own.line) { scroller.scrollTop = scroller.scrollHeight; return; }
      if (!resolveLine(own.line)) {
        const current = readLine(scroller, items);
        if (!current) return;
        own.line = current;
        own.want = wantOf(current);
      }
      hold(own.line, own.want);
    };
    const patches = new MutationObserver(() => {
      if (drag !== own) return;
      track();
      keep();
      left = scroller.scrollTop;
    });
    if (thread) patches.observe(thread, { childList: true });
    if (typeof ResizeObserver === "function") {
      own.observer = new ResizeObserver(keep);
      own.observer.observe(scroller);
      if (column !== scroller) own.observer.observe(column);
    }
    let left = 0;
    const reread = (): void => {
      if (scroller.scrollTop === left && (!own.line || resolveLine(own.line)) && held.some(turn => turn.isConnected)) return;
      const bottom = atEnd();
      const read = bottom ? null : readLine(scroller, items);
      if (bottom || read) { own.line = read; own.want = wantOf(read); }
    };
    const acted = (event: Event): void => {
      if (!(event.target instanceof Element && event.target.closest(".side-edge, .det-edge"))) own.flush?.();
    };
    own.stop = () => {
      patches.disconnect();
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
      held.forEach(clearTurn);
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
    const settleSome = (): void => {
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
      else own.settling = requestAnimationFrame(() => settleSome());
    };
    return () => {
      if (drag !== own || own.settling) return;
      own.observer?.disconnect();
      if (patches.takeRecords().length) track();
      waiting = held.filter(turn => turn.hasAttribute("data-far"));
      if (!waiting.length) return finish();
      own.settling = -1;
      left = scroller.scrollTop;
      own.flush = () => { waiting.length = 0; finish(); };
      window.addEventListener("keydown", acted, true);
      window.addEventListener("pointerdown", acted, true);
      settleSome();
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
const SETTLE_BATCH = 2;
const SETTLE_BUDGET_MS = 6;

function markFar(turns: HTMLElement[], view: ReturnType<typeof readingArea>, boxes: DOMRect[]): void {
  turns.forEach((turn, at) => {
    const box = boxes[at];
    const far = box.height > 0 && (box.bottom < view.top - view.height || box.top > view.bottom + view.height) && !turn.contains(document.activeElement);
    if (turn.hasAttribute("data-far") !== far) turn.toggleAttribute("data-far", far);
  });
}

export function followLines(onCancel?: () => void): () => void {
  const released = [...keepers].map(keeper => keeper.press(onCancel)).filter((release): release is () => void => release !== null);
  return () => { for (const release of released) release(); };
}

