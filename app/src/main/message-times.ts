import { formatTime } from "./format";
import { esc, reducedMotion } from "./ui";

const LINE = 16, OPENS = 0.3, TURN = 8, GAP_SHARE = 0.055, NARROW_GAP = 14, WIDE_GAP = 42;
const CURVE = "cubic-bezier(0.2, 0.8, 0.2, 1)";
export const TIMES_HOLD_MS = 1500, GLIDE_MS = 240;

const BUBBLE = ".bubble, .ans, .rich-block";

export const timeMark = (ms: number): string => ms ? ` data-at="${ms}"` : "";

export interface Slide { move(dx: number): boolean; still(): void }

export const glideMs = (): number => reducedMotion() ? 0 : GLIDE_MS;

export function place(part: HTMLElement, x: number, ms = 0): void {
  part.style.transition = ms ? `translate ${ms}ms ${CURVE}, opacity ${ms}ms ${CURVE}` : "none";
  part.style.willChange = "translate";
  part.style.translate = `${x}px 0`;
}

export function release(part: HTMLElement): void {
  for (const name of ["transition", "will-change", "translate"]) part.style.removeProperty(name);
}

const moverOf = (message: HTMLElement): HTMLElement =>
  message.closest<HTMLElement>(".me") ?? message.querySelector<HTMLElement>(":scope > .me, :scope > .ra") ?? message;

export interface Times extends Slide { shown(): boolean; take(): void; back(): void }

export function messageTimes(scroller: HTMLElement): Times {
  let layer: HTMLElement | null = null, room = 0, edge = 0, out = 0, timer = 0;
  let gliding = false, holding = false, closing = false, watched = false, leftward = true, pivot = 0;
  const movers = new Map<HTMLElement, number>();
  const grown = new ResizeObserver(() => {
    if (watched && layer) { measure(); put(gliding ? glideMs() : 0); }
    watched = true;
  });

  function measure(): void {
    const base = scroller.getBoundingClientRect(), { scrollPaddingTop, scrollPaddingBottom } = getComputedStyle(scroller);
    const first = base.top + (parseFloat(scrollPaddingTop) || 0), last = base.bottom - (parseFloat(scrollPaddingBottom) || 0);
    const rights: { mover: HTMLElement; right: number }[] = [];
    let above = -Infinity, html = "";
    for (const message of scroller.querySelectorAll<HTMLElement>("[data-at]")) {
      const bubbles = [...message.querySelectorAll(BUBBLE)].filter(bubble => !bubble.parentElement!.closest(BUBBLE));
      for (const bubble of bubbles.length ? bubbles : [message]) {
        const { top, bottom, right } = bubble.getBoundingClientRect(), whole = (top + bottom) / 2;
        const from = Math.max(top, first), to = Math.min(bottom, last);
        if (from > to) continue;
        rights.push({ mover: moverOf(message), right });
        const middle = whole < first || whole > last ? (from + to) / 2 : whole;
        if (Math.abs(middle - above) < LINE) continue;
        above = middle;
        html += `<span style="top:${Math.round(middle - base.top + scroller.scrollTop)}px">${esc(formatTime(Number(message.dataset.at)))}</span>`;
      }
    }
    layer!.innerHTML = html;
    if (!room) {
      const columns = [...scroller.querySelectorAll<HTMLElement>(".thread")].map(column => column.getBoundingClientRect());
      edge = Math.max(...columns.map(column => column.right), ...[...scroller.querySelectorAll(".me > *")].map(part => part.getBoundingClientRect().right));
      const width = Math.max(0, ...[...layer!.children].map(label => label.getBoundingClientRect().width));
      room = Math.ceil(width + Math.min(WIDE_GAP, Math.max(NARROW_GAP, Math.max(...columns.map(column => column.width)) * GAP_SHARE)));
      layer!.style.left = `${Math.round(edge - base.left)}px`;
    }
    for (const { mover, right } of rights) {
      if (mover.classList.contains("me")) movers.set(mover, room);
      else if (!movers.has(mover) && right > edge - room) movers.set(mover, Math.ceil(right - edge + room));
    }
  }

  function open(): boolean {
    if (layer) return true;
    if (!scroller.querySelector("[data-at]")) return false;
    layer = document.createElement("div");
    layer.className = "message-times";
    layer.setAttribute("aria-hidden", "true");
    scroller.append(layer);
    scroller.classList.add("has-times");
    measure();
    leftward = true;
    pivot = 0;
    watched = false;
    for (const column of scroller.querySelectorAll(".thread")) grown.observe(column);
    return true;
  }

  function put(ms: number): void {
    const share = room ? out / room : 0;
    for (const [part, far] of movers) place(part, -far * share, ms);
    place(layer!, room - out, ms);
    layer!.style.opacity = String(share);
    gliding = ms > 0;
  }

  function close(): void {
    clearTimeout(timer);
    grown.disconnect();
    movers.forEach((_, part) => release(part));
    movers.clear();
    scroller.classList.remove("has-times");
    layer?.remove();
    layer = null;
    room = out = 0;
    gliding = holding = closing = false;
  }

  function back(): void {
    if (!layer || closing) return;
    clearTimeout(timer);
    closing = true;
    holding = false;
    out = 0;
    put(glideMs());
    timer = window.setTimeout(close, glideMs());
  }

  function hold(): void {
    if (holding) return;
    holding = true;
    clearTimeout(timer);
    timer = window.setTimeout(back, TIMES_HOLD_MS);
  }

  function turned(): void {
    pivot = leftward ? Math.max(pivot, out) : Math.min(pivot, out);
    if (Math.abs(out - pivot) <= TURN) return;
    leftward = !leftward;
    pivot = out;
  }

  return {
    shown: () => !!layer,
    take() { if (closing) { closing = false; clearTimeout(timer); } },
    back,
    move(dx) {
      if (closing) return false;
      if (!layer && dx <= 0) return true;
      if (!open()) return false;
      if (gliding) out = Number(getComputedStyle(layer!).opacity) * room;
      const next = Math.max(0, Math.min(room, out + dx));
      if (next === out && holding) return true;
      out = next;
      holding = false;
      clearTimeout(timer);
      turned();
      if (!out) { close(); return true; }
      put(0);
      if (out === room) hold();
      return true;
    },
    still() {
      if (!layer || holding) return;
      if (!leftward || out < room * OPENS) { back(); return; }
      out = room;
      put(glideMs());
      hold();
    },
  };
}
