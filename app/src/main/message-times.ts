import { formatTime } from "./format";
import { glide, onceLifted, onRedrawn, stretched, trackpad, unstretched } from "./trackpad";
import { esc } from "./ui";

const LINE = 16, OPENS = 0.3, TURN = 8, GAP_SHARE = 0.055, NARROW_GAP = 14, WIDE_GAP = 42, GIVE = 24, FLICK = 0.15;
export const TIMES_HOLD_MS = 1500;

const BUBBLE = ".bubble, .ans, .rich-block";

export const timeMark = (ms: number): string => ms ? ` data-at="${ms}"` : "";

export interface Slide { move(dx: number): boolean; letGo(speed: number): void }

export function place(part: HTMLElement, x: number): void {
  part.style.transition = "none";
  part.style.willChange = "translate";
  part.style.translate = `${x}px 0`;
}

export function release(part: HTMLElement): void {
  for (const name of ["transition", "will-change", "translate"]) part.style.removeProperty(name);
}

const moverOf = (message: HTMLElement): HTMLElement =>
  message.closest<HTMLElement>(".me") ?? message.querySelector<HTMLElement>(":scope > .me, :scope > .ra") ?? message;

export interface Times extends Slide { shown(): boolean; take(): void; back(speed?: number): void }

export function messageTimes(scroller: HTMLElement): Times {
  const layer = document.createElement("div");
  layer.className = "message-times";
  layer.setAttribute("aria-hidden", "true");
  scroller.append(layer);
  let room = 0, edge = 0, out = 0, timer = 0;
  let shown = false, holding = false, closing = false, watched = false, leftward = true, pivot = 0;
  const movers = new Map<HTMLElement, number>();
  const grown = new ResizeObserver(() => {
    if (watched) refit();
    watched = true;
  });
  let unwatch = (): void => {}, stop = (): void => {};

  function refit(): void {
    if (!shown || closing) return;
    for (const part of movers.keys()) if (!part.isConnected) movers.delete(part);
    measure();
    draw(seen());
  }

  function measure(): void {
    const base = scroller.getBoundingClientRect(), { scrollPaddingTop, scrollPaddingBottom } = getComputedStyle(scroller);
    const first = base.top + (parseFloat(scrollPaddingTop) || 0), last = base.bottom - (parseFloat(scrollPaddingBottom) || 0);
    const rights: { mover: HTMLElement; right: number }[] = [];
    let above = -Infinity, html = "";
    for (const message of scroller.querySelectorAll<HTMLElement>("[data-at]")) {
      const bubbles = [...message.querySelectorAll(BUBBLE)].filter(bubble => !bubble.parentElement!.closest(BUBBLE));
      for (const bubble of bubbles.length ? bubbles : [message]) {
        const { top, bottom, right } = bubble.getBoundingClientRect(), whole = (top + bottom) / 2;
        if (bottom < base.top || top > base.bottom) continue;
        rights.push({ mover: moverOf(message), right });
        const from = Math.max(top, first), to = Math.min(bottom, last);
        if (from > to) continue;
        const middle = whole < first - LINE || whole > last + LINE ? (from + to) / 2 : whole;
        if (Math.abs(middle - above) < LINE) continue;
        above = middle;
        html += `<span style="top:${Math.round(middle - base.top + scroller.scrollTop)}px">${esc(formatTime(Number(message.dataset.at)))}</span>`;
      }
    }
    layer.innerHTML = html;
    if (!room) {
      const columns = [...scroller.querySelectorAll<HTMLElement>(".thread")].map(column => column.getBoundingClientRect());
      edge = Math.max(...columns.map(column => column.right), ...[...scroller.querySelectorAll(".me > *")].map(part => part.getBoundingClientRect().right));
      const width = Math.max(0, ...[...layer.children].map(label => label.getBoundingClientRect().width));
      room = Math.ceil(width + Math.min(WIDE_GAP, Math.max(NARROW_GAP, Math.max(...columns.map(column => column.width)) * GAP_SHARE)));
      layer.style.left = `${Math.round(edge - base.left)}px`;
    }
    for (const { mover, right } of rights) {
      if (mover.classList.contains("me")) movers.set(mover, room);
      else if (!movers.has(mover) && right > edge - room) movers.set(mover, Math.ceil(right - edge + room));
    }
  }

  function open(): boolean {
    if (shown) return true;
    if (!scroller.querySelector("[data-at]")) return false;
    shown = true;
    measure();
    leftward = true;
    pivot = 0;
    watched = false;
    for (const column of scroller.querySelectorAll(".thread")) grown.observe(column);
    unwatch = onRedrawn(scroller, "[data-at]", refit);
    return true;
  }

  const seen = (): number => out > room ? room + stretched(out - room, GIVE) : out;

  function draw(stands: number): void {
    const share = room ? stands / room : 0;
    for (const [part, far] of movers) place(part, -far * share);
    place(layer, room - stands);
    layer.style.opacity = String(Math.max(0, Math.min(1, share)));
  }

  function glideTo(to: number, speed: number, done: () => void): void {
    stop();
    const from = seen();
    stop = glide(from, to, out === to ? 0 : speed * (from - to) / (out - to), stands => {
      out = stands > room ? room + unstretched(stands - room, GIVE) : Math.max(0, stands);
      draw(stands);
    }, done);
  }

  function close(): void {
    clearTimeout(timer);
    stop();
    grown.disconnect();
    unwatch();
    movers.forEach((_, part) => release(part));
    movers.clear();
    layer.innerHTML = "";
    layer.removeAttribute("style");
    room = out = 0;
    shown = holding = closing = false;
  }

  function back(speed = 0): void {
    if (!shown || closing) return;
    clearTimeout(timer);
    closing = true;
    holding = false;
    glideTo(0, speed, close);
  }

  function hold(): void {
    if (holding) return;
    holding = true;
    clearTimeout(timer);
    timer = window.setTimeout(leave, TIMES_HOLD_MS);
  }

  function leave(): void {
    if (!holding) return;
    if (trackpad.down) onceLifted(leave);
    else back();
  }

  function turned(): void {
    pivot = leftward ? Math.max(pivot, out) : Math.min(pivot, out);
    if (Math.abs(out - pivot) <= TURN) return;
    leftward = !leftward;
    pivot = out;
  }

  return {
    shown: () => shown,
    take() { closing = holding = false; clearTimeout(timer); stop(); },
    back,
    move(dx) {
      if (closing) return false;
      if (!shown && dx <= 0) return true;
      if (!open()) return false;
      const next = Math.max(0, Math.min(trackpad.down ? Infinity : room, out + dx));
      if (next === out && holding) return true;
      stop();
      out = next;
      holding = false;
      clearTimeout(timer);
      turned();
      if (!out) { close(); return true; }
      draw(seen());
      if (!trackpad.down && out === room) hold();
      return true;
    },
    letGo(speed) {
      if (!shown || holding) return;
      const opens = Math.abs(speed) > FLICK ? speed > 0 : leftward && out >= room * OPENS;
      if (!opens) { back(speed); return; }
      glideTo(room, speed, () => {});
      hold();
    },
  };
}
