import { formatClock } from "./format";
import { esc, reducedMotion } from "./ui";

const GAP = 28, EDGE = 10, STEP = 6, LINE = 16, NEAR = 24;
export const TIMES_REST_MS = 1200, TIMES_BACK_MS = 260;
const QUIET_MS = 120;
const EMPTY = ".ra-scroll, .room-side-scroll, .peer-scroll, .ra-col, .thread, .thread > li, .me, .ra, .ra-body, [data-seq], .chat-message, .ans-line, .message-actions, .owner-content, .sr-slot, .ans, .message-text, .message-text :is(p, ul, ol, li, h1, h2, h3, h4, h5, h6, blockquote)";

const BUBBLE = ".bubble, .ans";

export const timeMark = (ms: number): string => ms ? ` data-at="${ms}"` : "";

function slidesItself(target: EventTarget | null, scroller: HTMLElement): boolean {
  for (let el = target as HTMLElement | null; el && el !== scroller; el = el.parentElement)
    if (el.scrollWidth > el.clientWidth && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true;
  return false;
}

function onWords(x: number, y: number): boolean {
  const text = document.caretRangeFromPoint?.(x, y)?.startContainer;
  if (text?.nodeType !== Node.TEXT_NODE) return false;
  const words = document.createRange();
  words.selectNodeContents(text);
  return [...words.getClientRects()].some(line => x > line.left - NEAR && x < line.right + NEAR && y >= line.top && y <= line.bottom);
}

export function messageTimes(scroller: HTMLElement): void {
  let layer: HTMLElement | null = null, room = 0, out = 0, timer = 0;
  const grown = new ResizeObserver(() => write());

  const parts = (): HTMLElement[] => [...scroller.children] as HTMLElement[];

  function write(): void {
    if (!layer) return;
    const base = scroller.getBoundingClientRect(), { scrollPaddingTop, scrollPaddingBottom } = getComputedStyle(scroller);
    const first = base.top + (parseFloat(scrollPaddingTop) || 0), last = base.bottom - (parseFloat(scrollPaddingBottom) || 0);
    let above = -Infinity;
    const seen = [...scroller.querySelectorAll<HTMLElement>("[data-at]")].flatMap(message => {
      const bubbles = message.querySelectorAll(BUBBLE);
      return [...(bubbles.length ? bubbles : [message])].flatMap(bubble => {
        const { top, bottom } = bubble.getBoundingClientRect(), whole = (top + bottom) / 2;
        const from = Math.max(top, first), to = Math.min(bottom, last);
        if (from > to) return [];
        const middle = whole < first || whole > last ? (from + to) / 2 : whole;
        if (Math.abs(middle - above) < LINE) return [];
        above = middle;
        return [`<span style="top:${Math.round(middle - base.top + scroller.scrollTop)}px">${esc(formatClock(Number(message.dataset.at)))}</span>`];
      });
    });
    layer.innerHTML = seen.join("");
  }

  function open(): boolean {
    if (layer) return true;
    const thread = scroller.querySelector(".thread");
    if (!thread || !scroller.querySelector("[data-at]")) return false;
    layer = document.createElement("div");
    layer.className = "message-times";
    layer.setAttribute("aria-hidden", "true");
    const edge = Math.max(...[thread, ...thread.querySelectorAll(".me > *")].map(part => part.getBoundingClientRect().right));
    layer.style.left = `${Math.round(edge - scroller.getBoundingClientRect().left + GAP)}px`;
    scroller.append(layer);
    scroller.classList.add("has-times");
    write();
    grown.observe(thread);
    room = Math.round(Math.max(0, ...[...layer.children].map(label => label.getBoundingClientRect().width))) + GAP + EDGE;
    return true;
  }

  function show(next: number, ms: number, curve = "ease-out"): void {
    out = Math.max(0, Math.min(room, next));
    for (const part of parts()) {
      part.style.transition = ms && !reducedMotion() ? `translate ${ms}ms ${curve}, opacity ${ms}ms ${curve}` : "";
      part.style.translate = `${-out}px 0`;
    }
    layer!.style.opacity = String(out / room);
  }

  function close(): void {
    clearTimeout(timer);
    grown.disconnect();
    for (const part of parts()) part.style.translate = part.style.transition = "";
    scroller.classList.remove("has-times");
    layer?.remove();
    layer = null;
    out = 0;
  }

  function back(): void {
    clearTimeout(timer);
    if (!layer) return;
    if (reducedMotion()) { close(); return; }
    show(0, TIMES_BACK_MS, "cubic-bezier(0.2, 0.8, 0.2, 1)");
    timer = window.setTimeout(close, TIMES_BACK_MS);
  }

  let across = false, last = -Infinity;
  scroller.addEventListener("wheel", event => {
    if (event.ctrlKey || event.defaultPrevented) return;
    const unit = event.deltaMode ? LINE : 1, dx = event.deltaX * unit, dy = event.deltaY * unit;
    if (event.timeStamp - last > QUIET_MS) across = Math.abs(dx) > Math.abs(dy) * 1.5 && !slidesItself(event.target, scroller);
    last = event.timeStamp;
    if (!across) { if (out) back(); return; }
    if (!layer && dx <= 0 || !open()) return;
    clearTimeout(timer);
    show(out + dx, 120);
    if (out) timer = window.setTimeout(back, TIMES_REST_MS); else back();
  }, { passive: true });

  scroller.addEventListener("pointerdown", event => {
    if (event.button !== 0 || event.pointerType === "touch" || !(event.target as Element).matches(EMPTY) || onWords(event.clientX, event.clientY)) return;
    const x = event.clientX, y = event.clientY, stop = new AbortController(), { signal } = stop;
    let sliding = false;
    const end = (): void => {
      stop.abort();
      if (!sliding) return;
      scroller.classList.remove("is-pulled");
      back();
    };
    window.addEventListener("pointermove", move => {
      const left = x - move.clientX, aside = Math.abs(move.clientY - y);
      if (!sliding) {
        if (Math.max(Math.abs(left), aside) < STEP) return;
        if (left <= aside || !open()) { end(); return; }
        sliding = true;
        clearTimeout(timer);
        getSelection()?.removeAllRanges();
        scroller.classList.add("is-pulled");
      }
      show(left, 0);
    }, { signal });
    window.addEventListener("selectstart", select => { if (sliding) select.preventDefault(); }, { signal, capture: true });
    window.addEventListener("pointerup", () => {
      if (sliding) {
        const swallow = (click: MouseEvent): void => { click.stopPropagation(); click.preventDefault(); };
        window.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", swallow, { capture: true }));
      }
      end();
    }, { signal });
    for (const type of ["pointercancel", "blur"]) window.addEventListener(type, end, { signal });
  });
}
