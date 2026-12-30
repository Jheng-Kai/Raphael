import { messageTimes, place, release, type Slide } from "./message-times";
import { glide, onceLifted, onRedrawn, speedometer, standsAt, stretched, trackpad, type Glide } from "./trackpad";
import { ico } from "./ui";

const SURE = 4, SURER = 12, NOTCH = 40, FADES = 0.8, PULL = 56, FAR = 112, GIVE = 60;
export const NEW_SWIPE_MS = 120, STILL_MS = 140, REST_MS = 220;
export interface SwipeReply { can(message: HTMLElement): boolean; to(message: HTMLElement): void }

const REPLY = ".chat-message[data-message]:not(.owner-message), .au-room-message:not(.is-owner-only), [data-side-message]:not(.is-owner-only)";

function slidesItself(target: Element | null, scroller: HTMLElement): boolean {
  for (let el = target; el && el !== scroller; el = el.parentElement)
    if (el.scrollWidth > el.clientWidth && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true;
  return false;
}

function replyUnder(target: Element, y: number): HTMLElement | null {
  const line = target.closest(".thread > *");
  return line && [line, ...line.querySelectorAll(REPLY)].find((part): part is HTMLElement => {
    const { top, bottom } = part.getBoundingClientRect();
    return part.matches(REPLY) && y >= top && y <= bottom;
  }) || null;
}

const sameReply = (scroller: HTMLElement, message: HTMLElement): HTMLElement | undefined => {
  const { message: turn, roomMessage, sideMessage } = message.dataset;
  return [...scroller.querySelectorAll<HTMLElement>(REPLY)].find(({ dataset }) => dataset.message === turn && dataset.roomMessage === roomMessage && dataset.sideMessage === sideMessage);
};
const moverOf = (message: HTMLElement): HTMLElement => message.querySelector<HTMLElement>(":scope > .ra") ?? message;

interface ReplySlide extends Slide { readonly message: HTMLElement; leave(): number }

function replyMark(scroller: HTMLElement): HTMLElement {
  const mark = document.createElement("span");
  mark.className = "message-swipe-reply";
  mark.setAttribute("aria-hidden", "true");
  mark.innerHTML = ico("reply");
  scroller.append(mark);
  return mark;
}

function replySlide(scroller: HTMLElement, mark: HTMLElement, message: HTMLElement, reply: SwipeReply, from: number): ReplySlide {
  let mover = moverOf(message);
  const base = scroller.getBoundingClientRect(), { scrollPaddingTop, scrollPaddingBottom } = getComputedStyle(scroller);
  const bubble = (message.querySelector(".ans, .rich-block") ?? mover).getBoundingClientRect(), box = mover.getBoundingClientRect();
  const first = base.top + (parseFloat(scrollPaddingTop) || 0), last = base.bottom - (parseFloat(scrollPaddingBottom) || 0);
  mark.style.left = `${Math.round(bubble.left - base.left)}px`;
  mark.style.top = `${Math.round((Math.max(box.top, first) + Math.min(box.bottom, last)) / 2 - base.top + scroller.scrollTop)}px`;
  let travel = from, x = from, done = false, gone = false, timer = 0;

  const put = (to: number, by?: Glide): void => {
    x = to;
    place(mover, x, by);
    place(mark, x / 2, by);
    mark.style.opacity = String(Math.min(1, x / PULL));
    mark.classList.toggle("is-ready", x >= PULL);
  };
  const clear = (): void => { clearTimeout(timer); unwatch(); release(mover); mark.removeAttribute("style"); gone = true; };
  const home = (from: number, speed = 0): void => {
    const by = glide(from, 0, speed);
    put(0, by);
    clearTimeout(timer);
    timer = window.setTimeout(clear, by.ms);
  };
  const unwatch = onRedrawn(scroller, REPLY, () => {
    const again = message.isConnected ? undefined : sameReply(scroller, message);
    if (!again) return;
    message = again;
    mover = moverOf(again);
    if (!done) { put(x); return; }
    const stands = standsAt(mark) * 2;
    put(stands);
    void mark.offsetWidth;
    home(stands);
  });
  const letGo = (speed: number): void => {
    if (done) return;
    done = true;
    if (travel >= PULL && message.isConnected) reply.to(message);
    home(x, -speed);
  };
  return {
    get message() { return message; },
    move(dx) {
      travel = Math.max(0, travel - dx);
      put(travel <= PULL ? travel : PULL + stretched(travel - PULL, GIVE));
      if (trackpad.down === null && travel >= FAR) letGo(0);
      return !done;
    },
    letGo,
    leave() {
      const stands = gone ? 0 : standsAt(mover);
      if (!gone) clear();
      return Math.max(0, Math.min(PULL, stands));
    },
  };
}

export function messageSwipe(scroller: HTMLElement, reply?: SwipeReply): void {
  const times = messageTimes(scroller), mark = reply && replyMark(scroller), pull = speedometer();
  let way: "unsure" | "across" | "along" | "mouse" = "unsure", slide: Slide | null = null, answer: ReplySlide | null = null;
  let x = 0, y = 0, last = -Infinity, pace = 0, timer = 0, touch = trackpad.touch;
  let unhear = (): void => {};

  function begin(event: WheelEvent): Slide | null {
    const target = event.target as Element;
    if (times.shown()) { times.take(); return times; }
    if (slidesItself(target, scroller)) return null;
    if (x > 0) return times;
    const message = reply && replyUnder(target, event.clientY);
    if (!mark || !message || !reply.can(message)) return null;
    const stands = answer?.leave() ?? 0;
    return answer = replySlide(scroller, mark, message, reply, answer?.message === message ? stands : 0);
  }

  function letGo(): void {
    clearTimeout(timer);
    unhear();
    slide?.letGo(pull.read());
    if (slide !== times) slide = null;
  }

  scroller.addEventListener("wheel", event => {
    const { deltaX: dx, deltaY: dy } = event, down = trackpad.down;
    if (down === false) { if (Math.abs(dy) > Math.abs(dx)) times.back(); return; }
    const start = down ? touch !== trackpad.touch : event.timeStamp - last > NEW_SWIPE_MS && (!slide || slide === times);
    touch = trackpad.touch;
    if (start) way = event.ctrlKey || event.shiftKey || event.deltaMode || !down && Math.abs(dx) >= NOTCH ? "mouse" : "unsure";
    else if (way === "across" && !slide && dx > pace * 3 + SURE) way = "unsure";
    last = event.timeStamp;
    pace = Math.abs(dx);
    if (way === "mouse") { times.back(); return; }
    x = (start ? 0 : x * FADES) + dx;
    y = (start ? 0 : y * FADES) + dy;
    const sure = way === "unsure" ? SURE : SURER, across = Math.abs(x), along = Math.abs(y);
    if (way !== "across" && across >= sure && across > along * 1.5) {
      way = "across";
      slide = begin(event);
      unhear();
      pull.reset();
      if (slide) { unhear = onceLifted(letGo); follow(x); }
    } else if (way !== "along" && along >= sure && along > across * 1.5 && !(down && way === "across" && slide)) {
      way = "along";
      if (slide !== times) letGo();
      clearTimeout(timer);
      slide = null;
      times.back();
    } else if (way === "across" && slide) follow(dx);
  }, { passive: true });

  function follow(dx: number): void {
    clearTimeout(timer);
    pull.note(dx);
    if (!slide!.move(dx)) { slide = null; return; }
    if (!trackpad.down) timer = window.setTimeout(() => { if (!trackpad.down) letGo(); }, slide === times ? STILL_MS : REST_MS);
  }
}
