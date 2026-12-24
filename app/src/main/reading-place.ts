import { IS_MAC } from "../shared/platform";
import type { PreviewScope } from "./message-preview";
import { readingArea } from "./reading-area";
import { firstTurn, holdPixel, type Line, lineTop, nudgeBy, readLine, resolveLine } from "./reading-line";

export { type Line, lineTop, readLine } from "./reading-line";

export const SETTLE_MS = 150;

interface ReadingFollow {
  readonly follows: boolean;
  latest(): void;
  holdReply?(start: HTMLElement): void;
  place?(): void;
}

const following = new WeakMap<HTMLElement, ReadingFollow>();

export function connectReadingFollow(root: HTMLElement, follow: ReadingFollow, signal: AbortSignal): void {
  following.set(root, follow);
  signal.addEventListener("abort", () => following.delete(root));
}

export function restoreHeldEdge(root: HTMLElement, immediate: boolean): boolean {
  const place = following.get(root)?.place;
  if (immediate) place?.();
  return !!place;
}

export function holdReplyStart(root: HTMLElement, start: HTMLElement): void {
  following.get(root)?.holdReply?.(start);
}

export function repaintView(scroller: HTMLElement): () => void {
  let frame = requestAnimationFrame(() => {
    scroller.style.overflowY = "hidden";
    frame = requestAnimationFrame(() => scroller.style.removeProperty("overflow-y"));
  });
  return () => { cancelAnimationFrame(frame); scroller.style.removeProperty("overflow-y"); };
}

export function keepReadingPlace(scroller: HTMLElement, items: string, slack = 4, repaint = IS_MAC) {
  const column = scroller.querySelector<HTMLElement>(":scope > .ra-col") ?? scroller;
  const rows = items === ".thread > *" || items === ".thread > li" ? column.querySelector<HTMLElement>(".thread")?.children : undefined;
  const lineWidth = (): number => scroller.clientWidth && column.clientWidth;
  let width = lineWidth();
  let anchor: HTMLElement | null = null, offset = 0, bottom = true, seen = 0;
  let saved: Line | null = null, want = 0, nudge = 0, rested = 0;
  const wantOf = (read: Line | null): number => read ? (lineTop(read) ?? 0) - scroller.getBoundingClientRect().top : 0;
  const hold = (line: Line, y: number): void => {
    nudge = holdPixel(scroller, column === scroller ? null : column, line, scroller.getBoundingClientRect().top + y, nudge);
    rested = scroller.scrollTop;
  };
  let rest = 0;
  const clearRest = (): void => { clearTimeout(rest); rest = 0; };
  const settled = (): void => {
    if (!rest || drag) return;
    clearRest();
    take(true);
  };
  const afterRest = (): void => {
    clearRest();
    rest = window.setTimeout(settled, SETTLE_MS);
  };
  const take = (exact = false, end = slack): void => {
    if (!scroller.clientWidth || !scroller.clientHeight) return;
    seen = scroller.scrollTop;
    bottom = scroller.scrollHeight - scroller.clientHeight - seen <= end;
    anchor = null;
    saved = null;
    clearRest();
    if (bottom) return;
    if (exact) {
      saved = readLine(scroller, items, (item, top) => { anchor = item; offset = top; });
      want = wantOf(saved);
      return;
    }
    const view = readingArea(scroller), turns = rows ?? scroller.querySelectorAll<HTMLElement>(items);
    const turn = turns[firstTurn(turns, view.top)] as HTMLElement | undefined, top = turn?.getBoundingClientRect().top;
    if (turn && top !== undefined && top < view.bottom) {
      anchor = turn;
      offset = top - view.top;
    }
    afterRest();
  };
  let frame = 0, settle = 0, cancelNudge = (): void => {};
  const paint = (): void => { cancelNudge(); cancelNudge = repaintView(scroller); };
  let drag: ReadingDrag | null = null;
  const moved = (): boolean => {
    const top = scroller.scrollTop;
    return Math.abs(top - seen) > 1 && !(top < seen && scroller.scrollHeight - scroller.clientHeight - top <= 1);
  };
  const resized = (): void => {
    if (drag) return;
    const now = lineWidth();
    if (!now || now === width) return;
    width = now;
    if (scroller.closest("[data-rz-view]")) return;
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
    if (drag) { drag.scroll?.(); return; }
    if (nudge && Math.abs(scroller.scrollTop - rested) > 1) unnudge();
    const now = lineWidth();
    if (now && now !== width) resized();
    else if (scroller.scrollTop !== seen || !anchor && !bottom) {
      cancelAnimationFrame(frame);
      frame = 0;
      take();
    }
  };
  scroller.addEventListener("scroll", scrolled, { passive: true });
  scroller.addEventListener("scrollend", settled);
  const changes = new MutationObserver(() => { if (!drag && !hidden()) afterRest(); });
  changes.observe(column, { childList: true, subtree: true, characterData: true });
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(resized) : null;
  observer?.observe(scroller);
  if (column !== scroller) observer?.observe(column);
  take(true);

  const cancel = (): void => {
    const active = drag;
    drag = null;
    active?.clear();
    cancelAnimationFrame(frame);
    clearTimeout(settle);
    clearRest();
    cancelNudge();
    unnudge();
    anchor = saved = null;
    if (active && !active.settling) active.onCancel?.();
  };
  const hidden = (): boolean => document.hidden || !!scroller.closest("[hidden], [inert], [data-rz-view], [data-conversation-page]");
  const leave = (): void => { if (hidden()) cancel(); };
  const press = (onCancel?: () => void): (() => void) | null => {
    if (!scroller.isConnected || (drag && !drag.settling) || hidden() || !scroller.clientWidth || !scroller.clientHeight) return null;
    const follow = following.get(scroller);
    take(true, follow && !follow.follows ? 1 : slack);
    const line = saved;
    drag?.stop();
    cancelAnimationFrame(frame);
    clearTimeout(settle);
    clearRest();
    cancelNudge();
    const visibility = new MutationObserver(leave);
    for (let parent: HTMLElement | null = scroller; parent; parent = parent.parentElement) {
      visibility.observe(parent, { attributeFilter: ["hidden", "inert", "data-rz-view", "data-conversation-page"] });
    }
    document.addEventListener("visibilitychange", leave);
    const own: ReadingDrag = { onCancel, line, want, settling: 0, stop: () => {}, clear: () => {} };
    drag = own;
    const pane = column !== scroller ? scroller.closest(".ra-stage")?.parentElement ?? null : null;
    const thread = pane && column.querySelector<HTMLElement>(".thread");
    let held: HTMLElement[] = [], waiting = new Set<HTMLElement>();
    const clearTurn = (turn: HTMLElement): void => {
      turn.style.removeProperty("contain-intrinsic-size");
      turn.removeAttribute("data-far");
    };
    let bounds = readingArea(scroller), size = column.getBoundingClientRect();
    let near = new Set<HTMLElement>();
    const neighbourhood = (view: ReturnType<typeof readingArea>): Set<HTMLElement> => {
      const first = firstTurn(held, view.top - view.height, true);
      const limit = view.bottom + view.height;
      let end = firstTurn(held, limit);
      if (end < held.length && held[end].getBoundingClientRect().top <= limit) end++;
      const next = new Set(held.slice(first, end));
      const focused = document.activeElement?.closest<HTMLElement>(".thread > li");
      if (focused && focused.parentElement === thread) next.add(focused);
      return next;
    };
    const update = (next: Set<HTMLElement>): HTMLElement[] => {
      const entering: HTMLElement[] = [];
      for (const turn of near) {
        if (!next.has(turn) && turn.style.getPropertyValue("contain-intrinsic-size")) turn.toggleAttribute("data-far", true);
      }
      for (const turn of next) {
        if (!turn.hasAttribute("data-far")) continue;
        turn.toggleAttribute("data-far", false);
        entering.push(turn);
      }
      near = next;
      return entering;
    };
    const track = (view = readingArea(scroller)): void => {
      if (!thread) return;
      const previous = new Set(held);
      held = [...thread.children] as HTMLElement[];
      const fresh = held.filter(turn => !previous.delete(turn));
      const boxes = fresh.map(turn => turn.getBoundingClientRect());
      const next = own.settling ? null : fresh.length === held.length
        ? new Set(fresh.filter((turn, at) => !farFrom(turn, boxes[at], view)))
        : neighbourhood(view);
      previous.forEach(turn => { near.delete(turn); clearTurn(turn); });
      fresh.forEach((turn, at) => {
        if (boxes[at].height > 0) turn.style.setProperty("contain-intrinsic-size", `auto ${boxes[at].height}px`);
        if (next) near.add(turn);
        else turn.toggleAttribute("data-far", farFrom(turn, boxes[at], view));
      });
      if (next) update(next);
      else waiting = new Set(held.filter(turn => turn.hasAttribute("data-far")));
    };
    let left = scroller.scrollTop;
    track(bounds);
    if (pane) pane.dataset.dragging = "";
    if (!bottom) scroller.dispatchEvent(new CustomEvent("conversation-hold"));
    const measure = (scope?: PreviewScope): void => {
      scroller.dispatchEvent(new CustomEvent("conversation-measure", { detail: scope }));
    };
    if (follow) follow.holdReply = start => {
      own.line = null;
      anchor = start;
      offset = 0;
      bottom = false;
      left = scroller.scrollTop;
    };
    const putBack = (): void => {
      if (follow?.follows) { follow.latest(); return; }
      if (own.line && !resolveLine(own.line)) {
        take(true);
        own.line = saved;
        own.want = want;
      }
      if (!own.line) {
        if (bottom) scroller.scrollTop = scroller.scrollHeight;
        else if (anchor?.isConnected) scroller.scrollTop += anchor.getBoundingClientRect().top - readingArea(scroller).top - offset;
        return;
      }
      hold(own.line, own.want);
    };
    const place = (): void => {
      putBack();
      left = scroller.scrollTop;
    };
    if (follow) follow.place = place;
    own.scroll = () => {
      if (scroller.scrollTop === left) return;
      unnudge();
      bounds = readingArea(scroller);
      if (patches.takeRecords().length) {
        track(bounds);
        measure({ turns: [...near] });
      } else if (held.length) {
        const turns = update(neighbourhood(bounds));
        if (turns.length) measure({ turns });
      }
      take(true);
      own.line = saved;
      own.want = want;
      left = scroller.scrollTop;
      if (!bottom) scroller.dispatchEvent(new CustomEvent("conversation-hold"));
      else if (follow && !follow.follows && !Number(scroller.dataset.windowLater)) scroller.dispatchEvent(new CustomEvent("conversation-latest"));
    };
    const keep = (patched = false): void => {
      if (drag !== own || !scroller.clientHeight) return;
      patched ||= !!patches.takeRecords().length;
      const box = column.getBoundingClientRect(), view = readingArea(scroller);
      const wrapped = box.width !== size.width;
      const changed = wrapped || view.top !== bounds.top || view.bottom !== bounds.bottom || size.height !== box.height;
      size = box;
      bounds = view;
      if (patched) track(view);
      else if (changed) {
        const turns = update(neighbourhood(view));
        if (turns.length && !wrapped) measure({ turns });
      } else return;
      if (patched || wrapped) measure({ turns: [...near] });
      place();
    };
    const rescale = (): void => { if (drag === own) place(); };
    window.addEventListener("raphael:pixel-grid", rescale);
    const patches = new MutationObserver(() => {
      if (drag !== own) return;
      if (own.settling) { track(); restoreView(); }
      else keep(true);
    });
    if (thread) patches.observe(thread, { childList: true });
    if (typeof ResizeObserver === "function") {
      let height: number | undefined;
      own.observer = new ResizeObserver(entries => {
        if (entries?.length === 1 && entries[0].target === scroller && column !== scroller && entries[0].contentRect.height === height) return;
        const scroll = entries?.find(entry => entry.target === scroller);
        if (scroll) height = scroll.contentRect.height;
        keep();
      });
      own.observer.observe(scroller);
      if (column !== scroller) own.observer.observe(column);
    }
    const reread = (): void => {
      if (scroller.scrollTop === left && (!own.line || resolveLine(own.line))) return;
      take();
      own.line = null;
    };
    const acted = (event: Event): void => {
      if (event instanceof PointerEvent && event.button === 0 && event.target instanceof Element && event.target.closest(".side-edge, .det-edge")) return;
      own.flush?.();
    };
    own.stop = () => {
      if (follow) { follow.holdReply = undefined; follow.place = undefined; }
      window.removeEventListener("raphael:pixel-grid", rescale);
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
      own.flush = undefined;
      own.clear();
      measure();
      place();
      drag = null;
      rested = scroller.scrollTop;
      width = lineWidth() || width;
      take(!!own.line);
      if (repaint) { clearTimeout(settle); settle = window.setTimeout(paint, SETTLE_MS); }
    };
    const restore = (turns: HTMLElement[]): void => {
      for (const turn of turns) {
        if (!waiting.delete(turn)) continue;
        turn.removeAttribute("data-far");
      }
    };
    const restoreView = (start?: number): void => {
      if (patches.takeRecords().length) track();
      const view = readingArea(scroller);
      const first = firstTurn(held, view.top);
      let end = first;
      while (end < held.length && held[end].getBoundingClientRect().top < view.bottom) end++;
      const visible = held.slice(first, end);
      const entering = visible.filter(turn => waiting.has(turn));
      restore(entering);
      reread();
      let above = first - 1, below = end;
      do {
        const batch: HTMLElement[] = [];
        while (start !== undefined && batch.length < SETTLE_BATCH) {
          while (above >= 0 && !waiting.has(held[above])) above--;
          while (below < held.length && !waiting.has(held[below])) below++;
          if (above < 0 && below >= held.length) break;
          const up = above >= 0 ? view.top - held[above].getBoundingClientRect().bottom : Infinity;
          const down = below < held.length ? held[below].getBoundingClientRect().top - view.bottom : Infinity;
          batch.push(up <= down ? held[above--] : held[below++]);
        }
        restore(batch);
        measure({ turns: batch.concat(entering), visible: { turns: visible.filter(turn => !entering.includes(turn)), top: view.top, bottom: view.bottom } });
        entering.length = 0;
        place();
        if (waiting.size && ((waiting.has(held[first - 1]) && held[first - 1].getBoundingClientRect().bottom > view.top) ||
            (waiting.has(held[end]) && held[end].getBoundingClientRect().top < view.bottom))) return restoreView();
      } while (waiting.size && start !== undefined && performance.now() - start < SETTLE_BUDGET_MS);
    };
    const settleSome = (): void => {
      if (drag !== own) return;
      if (!thread?.isConnected) return cancel();
      if (patches.takeRecords().length) track();
      if (!waiting.size) return finish();
      const start = performance.now();
      restoreView(start);
      if (!waiting.size && performance.now() - start < SETTLE_BUDGET_MS) finish();
      else own.settling = requestAnimationFrame(settleSome);
    };
    return () => {
      if (drag !== own || own.settling) return;
      own.observer?.disconnect();
      keep();
      own.scroll?.();
      if (patches.takeRecords().length) track();
      waiting = new Set(held.filter(turn => turn.hasAttribute("data-far")));
      if (!waiting.size) return finish();
      own.settling = -1;
      left = scroller.scrollTop;
      own.scroll = () => { if (scroller.scrollTop !== left) restoreView(); };
      own.flush = finish;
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
    scroller.removeEventListener("scrollend", settled);
    changes.disconnect();
    observer?.disconnect();
  }, { cancel });
}

interface ReadingDrag {
  onCancel?: () => void;
  line: Line | null;
  want: number;
  observer?: ResizeObserver;
  settling: number;
  stop(): void;
  clear(): void;
  scroll?(): void;
  flush?(): void;
}

interface Keeper { press(onCancel?: () => void): (() => void) | null }
const keepers = new Set<Keeper>();
const SETTLE_BATCH = 2;
const SETTLE_BUDGET_MS = 6;

function farFrom(turn: HTMLElement, box: DOMRect, view: ReturnType<typeof readingArea>): boolean {
  return box.height > 0 && (box.bottom < view.top - view.height || box.top > view.bottom + view.height) && !turn.contains(document.activeElement);
}

export function followLines(onCancel?: () => void): () => void {
  const released = [...keepers].map(keeper => keeper.press(onCancel)).filter((release): release is () => void => release !== null);
  return () => { for (const release of released) release(); };
}

