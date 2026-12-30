import { glideMs, messageTimes, place, release, type Slide } from "./message-times";
import { ico } from "./ui";

const SURE = 4, SURER = 12, NOTCH = 40, FADES = 0.8, PULL = 56, FAR = 112, SPRING = 0.2;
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

function replySlide(scroller: HTMLElement, message: HTMLElement, reply: SwipeReply): Slide {
  const mover = message.querySelector<HTMLElement>(":scope > .ra") ?? message;
  const base = scroller.getBoundingClientRect(), { scrollPaddingTop, scrollPaddingBottom } = getComputedStyle(scroller);
  const bubble = (message.querySelector(".ans, .rich-block") ?? mover).getBoundingClientRect(), box = mover.getBoundingClientRect();
  const first = base.top + (parseFloat(scrollPaddingTop) || 0), last = base.bottom - (parseFloat(scrollPaddingBottom) || 0);
  const mark = document.createElement("span");
  mark.className = "message-swipe-reply";
  mark.setAttribute("aria-hidden", "true");
  mark.innerHTML = ico("reply");
  mark.style.left = `${Math.round(bubble.left - base.left)}px`;
  mark.style.top = `${Math.round((Math.max(box.top, first) + Math.min(box.bottom, last)) / 2 - base.top + scroller.scrollTop)}px`;
  scroller.classList.add("has-swipe");
  scroller.append(mark);
  let travel = 0, done = false;

  const put = (x: number, ms = 0): void => {
    place(mover, x, ms);
    place(mark, x / 2, ms);
    mark.style.opacity = String(Math.min(1, x / PULL));
    mark.classList.toggle("is-ready", x >= PULL);
  };
  const end = (): void => {
    if (done) return;
    done = true;
    if (travel >= PULL) reply.to(message);
    put(0, glideMs());
    window.setTimeout(() => { release(mover); mark.remove(); scroller.classList.remove("has-swipe"); }, glideMs());
  };
  return {
    move(dx) {
      travel = Math.max(0, travel - dx);
      put(Math.min(travel, PULL) + Math.max(0, travel - PULL) * SPRING);
      if (travel >= FAR) end();
      return !done;
    },
    still: end,
  };
}

export function messageSwipe(scroller: HTMLElement, reply?: SwipeReply): void {
  const times = messageTimes(scroller);
  let way: "unsure" | "across" | "along" | "mouse" = "unsure", slide: Slide | null = null;
  let x = 0, y = 0, last = -Infinity, pace = 0, timer = 0;

  function begin(event: WheelEvent): Slide | null {
    const target = event.target as Element;
    if (times.shown()) { times.take(); return times; }
    if (slidesItself(target, scroller)) return null;
    if (x > 0) return times;
    const message = reply && replyUnder(target, event.clientY);
    return message && reply.can(message) ? replySlide(scroller, message, reply) : null;
  }

  scroller.addEventListener("wheel", event => {
    const { deltaX: dx, deltaY: dy } = event, start = event.timeStamp - last > NEW_SWIPE_MS && (!slide || slide === times);
    if (start) way = event.ctrlKey || event.shiftKey || event.deltaMode || Math.abs(dx) >= NOTCH ? "mouse" : "unsure";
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
      if (slide) follow(x);
    } else if (way !== "along" && along >= sure && along > across * 1.5) {
      way = "along";
      clearTimeout(timer);
      if (slide !== times) slide?.still();
      slide = null;
      times.back();
    } else if (way === "across" && slide) follow(dx);
  }, { passive: true });

  function follow(dx: number): void {
    clearTimeout(timer);
    if (!slide!.move(dx)) { slide = null; return; }
    timer = window.setTimeout(() => { slide?.still(); if (slide !== times) slide = null; }, slide === times ? STILL_MS : REST_MS);
  }
}
