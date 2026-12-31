// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { formatTime } from "./format";
import { NEW_SWIPE_MS, REST_MS, STILL_MS, messageSwipe } from "./message-swipe";
import { TIMES_HOLD_MS, timeMark } from "./message-times";
import { GLIDE_MS, followTrackpad, trackpad } from "./trackpad";

const reduced = vi.hoisted(() => ({ on: false }));
vi.mock("./ui", async (original) => ({ ...await original<typeof import("./ui")>(), reducedMotion: () => reduced.on }));

const at = (hour: number, minute: number): number => new Date(2026, 11, 30, hour, minute).getTime();
let scroller: HTMLElement, mine: HTMLElement, answer: HTMLElement;
const replied: string[] = [];

const stands = (selector: string, left: number, top: number, width: number, height: number, index = 0): void => {
  document.querySelectorAll<HTMLElement>(selector)[index]!.getBoundingClientRect = () => new DOMRect(left, top, width, height);
};

beforeEach(() => {
  vi.useFakeTimers();
  reduced.on = false;
  trackpad.down = null;
  replied.length = 0;
  document.body.innerHTML = `<div class="ra-scroll"><div class="ra-col"><ol class="thread">
    <li><div class="me"><div class="chat-message owner-message" data-message="1:question"${timeMark(at(14, 32))}><div class="bubble">Ask</div><div class="message-actions"></div></div></div></li>
    <li><div class="ra"><div class="chat-message" data-message="1:answer"${timeMark(at(14, 36))}><div class="ans"><div class="message-text"><p>Answer</p><pre>code</pre></div></div></div></div></li>
    <li><div class="ra"><div class="chat-message" data-message="2:answer"${timeMark(0)}><div class="ans">Older answer</div></div></div></li></ol></div></div>`;
  scroller = document.querySelector<HTMLElement>(".ra-scroll")!;
  mine = scroller.querySelector<HTMLElement>(".me")!;
  answer = scroller.querySelector<HTMLElement>('[data-message="1:answer"]')!;
  stands(".ra-scroll", 0, 0, 700, 600);
  stands(".thread", 0, 0, 340, 600);
  stands(".bubble", 140, 44, 200, 32);
  stands(".ans", 0, 100, 260, 40);
  stands(".ans", 0, 160, 260, 40, 1);
  stands('[data-message="1:answer"]', 0, 100, 300, 40);
  stands(".me > *", 40, 40, 300, 40);
  messageSwipe(scroller, { can: message => message.dataset.message !== "2:answer", to: message => replied.push(message.dataset.message!) });
});
afterEach(() => { vi.useRealTimers(); });

const layer = (): HTMLElement | null => scroller.querySelector<HTMLElement>(".message-times[style]");
const GONE = GLIDE_MS + 16;
const touch = (down: boolean): void => followTrackpad({ type: "Trackpad", down });
const slidLeft = (part: HTMLElement): number => -parseFloat(part.style.translate || "0");
const shade = (): number => Number(layer()!.style.opacity);
const labels = (): string[] | null => layer() && [...layer()!.children].map(label => label.textContent!);
const wheel = (target: Element, deltaX: number, deltaY = 0, clientY = 120): void => {
  const event = new WheelEvent("wheel", { deltaX, deltaY, bubbles: true });
  Object.defineProperties(event, { timeStamp: { value: Date.now() }, clientY: { value: clientY } });
  target.dispatchEvent(event);
};
const swipe = (target: Element, by: number, events: number): void => { for (let i = 0; i < events; i++) { wheel(target, by); vi.advanceTimersByTime(8); } };

test("nothing of a time is drawn until a swipe to the left, and only the owner's bubbles make room for them", () => {
  expect(labels()).toBeNull();
  wheel(mine, 5);
  expect(labels()).toEqual([formatTime(at(14, 32)), formatTime(at(14, 36))]);
  expect(layer()!.getAttribute("aria-hidden")).toBe("true");
  expect([mine.style.translate, mine.style.transition, answer.style.translate]).toEqual(["-5px 0", "none", ""]);
  wheel(mine, 9);
  expect(mine.style.translate).toBe("-14px 0");
  swipe(mine, 30, 3);
  const room = -parseFloat(mine.style.translate);
  expect(room).toBeGreaterThan(14);
  expect([layer()!.style.opacity, layer()!.style.translate]).toEqual(["1", "0px 0"]);
});

test("a reply that reaches under the times gives way by what it covers", () => {
  stands(".ans", 0, 100, 338, 40);
  swipe(mine, 30, 4);
  const room = -parseFloat(mine.style.translate), ra = answer.closest<HTMLElement>(".ra") ?? answer;
  const moved = [answer, ra].map(part => -parseFloat(part.style.translate || "0")).find(Boolean)!;
  expect(moved).toBe(room - 2);
});

test("let go after a swipe, the times stay a moment and leave by themselves, with nothing left behind", () => {
  swipe(mine, 5, 2);
  vi.advanceTimersByTime(STILL_MS + GONE);
  expect(shade()).toBe(1);
  vi.advanceTimersByTime(TIMES_HOLD_MS - GONE - 20);
  expect(shade()).toBe(1);
  vi.advanceTimersByTime(20 + GLIDE_MS / 2);
  expect([shade() > 0, shade() < 1]).toEqual([true, true]);
  vi.advanceTimersByTime(GONE);
  expect([labels(), mine.style.translate, mine.style.willChange, scroller.className]).toEqual([null, "", "", "ra-scroll"]);
});

test("after the lift the bubbles and the times glide on together at every frame, there and back, and no animation is left to the system", () => {
  touch(true);
  swipe(mine, 6, 3);
  touch(false);
  const seen: [number, number][] = [];
  const watch = (ms: number): [number, number][] => {
    seen.length = 0;
    for (let waited = 0; waited < ms; waited += 16) {
      vi.advanceTimersByTime(16);
      if (!layer()) break;
      expect([mine.style.transition, layer()!.style.transition]).toEqual(["none", "none"]);
      seen.push([slidLeft(mine), shade()]);
    }
    return [...seen];
  };
  const there = watch(GLIDE_MS), room = there[there.length - 1]![0];
  expect(new Set(there.map(([x]) => x)).size).toBeGreaterThan(10);
  expect(there.every(([x, light]) => Math.abs(light - Math.min(1, x / room)) < 0.01)).toBe(true);
  vi.advanceTimersByTime(TIMES_HOLD_MS - GLIDE_MS - 32);
  const back = watch(GLIDE_MS + 64);
  expect(back.filter(([x]) => x > 1 && x < room - 1).length).toBeGreaterThan(10);
  expect(back.every(([x, light]) => Math.abs(light - Math.min(1, x / room)) < 0.01)).toBe(true);
  expect(layer()).toBeNull();
});

test("the tail of a swipe neither keeps the times longer nor opens them again", () => {
  swipe(mine, 30, 4);
  for (let waited = 0; waited < TIMES_HOLD_MS + GLIDE_MS; waited += 16) { wheel(mine, 1); vi.advanceTimersByTime(16); }
  expect(labels()).toBeNull();
  wheel(mine, 1);
  expect(labels()).toBeNull();
  vi.advanceTimersByTime(NEW_SWIPE_MS + 1);
  wheel(mine, 5);
  expect(labels()).not.toBeNull();
});

test("slid back by hand, the bubbles follow at once and nothing waits", () => {
  swipe(mine, 30, 4);
  const room = -parseFloat(mine.style.translate);
  wheel(mine, -5);
  expect([mine.style.translate, mine.style.transition]).toEqual([`${5 - room}px 0`, "none"]);
  wheel(mine, -5);
  vi.advanceTimersByTime(STILL_MS + GONE);
  expect(labels()).toBeNull();
  vi.advanceTimersByTime(NEW_SWIPE_MS);
  swipe(mine, 30, 4);
  swipe(mine, -30, 4);
  expect([labels(), replied]).toEqual([null, []]);
});

test("a short pull that is let go goes back at once", () => {
  wheel(mine, 5);
  vi.advanceTimersByTime(STILL_MS + GONE);
  expect(labels()).toBeNull();
});

test("each time stands at the middle of its bubble, once for things side by side and only for what is in view", () => {
  const tops = (): string[] => [...layer()!.querySelectorAll<HTMLElement>("span")].map(label => label.style.top);
  const again = (): void => { vi.advanceTimersByTime(STILL_MS + TIMES_HOLD_MS + GONE); wheel(mine, 5); };
  scroller.querySelector(".thread")!.insertAdjacentHTML("beforeend", [200, 200, 900].map(top => `<li class="late" data-top="${top}"${timeMark(at(15, 1))}></li>`).join(""));
  scroller.querySelectorAll<HTMLElement>(".late").forEach(late => { late.getBoundingClientRect = () => new DOMRect(0, Number(late.dataset.top), 300, 40); });
  wheel(mine, 5);
  expect(tops()).toEqual(["60px", "120px", "220px"]);
  scroller.querySelector(".ans")!.insertAdjacentHTML("beforeend", '<div class="rich-block"></div>');
  stands(".rich-block", 0, 124, 240, 16);
  again();
  expect(tops()).toEqual(["60px", "120px", "220px"]);
  stands(".ans", 0, 240, 300, 1400);
  again();
  expect(tops()).toEqual(["60px", "420px", "220px"]);
  scroller.style.scrollPaddingBottom = "100px";
  again();
  expect(tops()).toEqual(["60px", "370px", "220px"]);
});

test("the times stand clear of a face beside the owner's message", () => {
  mine.insertAdjacentHTML("beforeend", '<span class="face"></span>');
  stands(".face", 350, 0, 30, 20);
  wheel(mine, 5);
  expect(layer()!.style.left).toBe("380px");
});

test("scrolling, a mouse wheel and a table that slides itself show no time, and scrolling sends the times away", () => {
  wheel(mine, 3, 40);
  expect(labels()).toBeNull();
  vi.advanceTimersByTime(500);
  wheel(mine, 100);
  wheel(mine, 100);
  expect(labels()).toBeNull();
  vi.advanceTimersByTime(500);
  const code = scroller.querySelector<HTMLElement>("pre")!;
  code.style.overflowX = "auto";
  Object.defineProperty(code, "scrollWidth", { value: 900 });
  Object.defineProperty(code, "clientWidth", { value: 300 });
  swipe(code, 20, 3);
  expect(labels()).toBeNull();
  vi.advanceTimersByTime(500);
  wheel(mine, 5);
  expect(labels()).not.toBeNull();
  for (let i = 0; i < 6; i++) wheel(mine, 0, 30);
  vi.advanceTimersByTime(GONE);
  expect(labels()).toBeNull();
});

test("a press and a pull with a mouse move nothing", () => {
  for (const [type, x] of [["pointerdown", 400], ["pointermove", 300], ["pointerup", 300]] as const)
    scroller.dispatchEvent(new PointerEvent(type, { button: 0, pointerType: "mouse", clientX: x, clientY: 100, bubbles: true }));
  expect([labels(), mine.style.translate]).toEqual([null, ""]);
});

test("with reduced motion the times come and go without a glide", () => {
  reduced.on = true;
  swipe(mine, 10, 2);
  vi.advanceTimersByTime(STILL_MS);
  expect(mine.style.transition).toBe("none");
  vi.advanceTimersByTime(TIMES_HOLD_MS);
  expect(labels()).toBeNull();
});

test("while the fingers rest on the trackpad the times stay, and a slow lift lets them stay a moment before they leave", () => {
  touch(true);
  swipe(mine, 30, 3);
  expect(mine.style.transition).toBe("none");
  vi.advanceTimersByTime(60_000);
  expect([layer()!.style.opacity, slidLeft(mine) > 14]).toEqual(["1", true]);
  touch(false);
  vi.advanceTimersByTime(TIMES_HOLD_MS - 20);
  expect(layer()!.style.opacity).toBe("1");
  vi.advanceTimersByTime(20 + GONE);
  expect([labels(), mine.style.translate, scroller.className]).toEqual([null, "", "ra-scroll"]);
});

test("a flick opens the times whatever its length, and its inertia neither moves nor keeps them", () => {
  touch(true);
  wheel(mine, 5);
  vi.advanceTimersByTime(8);
  wheel(mine, 9);
  touch(false);
  vi.advanceTimersByTime(GONE);
  expect(shade()).toBe(1);
  const open = mine.style.translate;
  for (let waited = GONE; waited < TIMES_HOLD_MS - 16; waited += 16) { wheel(mine, 30); vi.advanceTimersByTime(16); }
  expect(mine.style.translate).toBe(open);
  vi.advanceTimersByTime(32 + GONE);
  expect(labels()).toBeNull();
});

test("pushed back under the fingers or lifted after a short pull, the times go back at once", () => {
  touch(true);
  swipe(mine, 30, 3);
  swipe(mine, -10, 5);
  vi.advanceTimersByTime(5000);
  expect(slidLeft(mine)).toBeGreaterThan(0);
  touch(false);
  vi.advanceTimersByTime(GONE);
  expect(labels()).toBeNull();
  touch(true);
  wheel(mine, 5);
  vi.advanceTimersByTime(400);
  expect(labels()).not.toBeNull();
  touch(false);
  vi.advanceTimersByTime(GONE);
  expect(labels()).toBeNull();
});

test("fingers that come back while the times stand keep them, and scrolling still sends them away", () => {
  touch(true);
  swipe(mine, 30, 3);
  touch(false);
  touch(true);
  vi.advanceTimersByTime(TIMES_HOLD_MS * 3);
  expect(layer()!.style.opacity).toBe("1");
  touch(false);
  vi.advanceTimersByTime(GONE);
  expect(labels()).toBeNull();
  touch(true);
  swipe(mine, 30, 3);
  touch(false);
  wheel(mine, 0, 30);
  vi.advanceTimersByTime(GONE);
  expect(labels()).toBeNull();
});

test("past its full opening the slide only gives a little more", () => {
  touch(true);
  swipe(mine, 30, 3);
  const open = slidLeft(mine);
  swipe(mine, 60, 10);
  expect(slidLeft(mine)).toBeGreaterThan(open);
  expect(slidLeft(mine)).toBeLessThan(open + 30);
});

test("a message half under the header moves with the others, and one wholly under it has no time", () => {
  scroller.style.scrollPaddingTop = "80px";
  wheel(mine, 5);
  expect([labels(), mine.style.translate]).toEqual([[formatTime(at(14, 36))], "-5px 0"]);
});

const arrow = (): HTMLElement | null => scroller.querySelector<HTMLElement>(".message-swipe-reply[style]");

test("a reply swiped to the right moves with an arrow at its left, and letting go answers it", () => {
  swipe(answer, -10, 4);
  expect([answer.style.translate, answer.style.transition]).toEqual(["40px 0", "none"]);
  expect([arrow()!.classList.contains("is-ready"), arrow()!.getAttribute("aria-hidden")]).toEqual([false, "true"]);
  swipe(answer, -10, 2);
  expect([arrow()!.classList.contains("is-ready"), replied]).toEqual([true, []]);
  vi.advanceTimersByTime(REST_MS);
  expect(replied).toEqual(["1:answer"]);
  vi.advanceTimersByTime(GLIDE_MS / 2);
  expect([parseFloat(answer.style.translate) > 0, parseFloat(answer.style.translate) < 56, answer.style.transition]).toEqual([true, true, "none"]);
  vi.advanceTimersByTime(GONE);
  expect([arrow(), answer.style.translate, answer.style.willChange, scroller.className]).toEqual([null, "", "", "ra-scroll"]);
});

test("a swipe either way changes nothing in the conversation but its own times and arrow, so a long one starts at once", () => {
  const seen = new MutationObserver(() => {});
  seen.observe(scroller, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  const inConversation = (): unknown[] => seen.takeRecords().filter(({ target }) => !(target as Element).closest(".message-times, .message-swipe-reply"));
  swipe(mine, 20, 6);
  expect([labels()?.length, inConversation()]).toEqual([2, []]);
  vi.advanceTimersByTime(STILL_MS + TIMES_HOLD_MS + 2 * GLIDE_MS);
  swipe(answer, -10, 6);
  expect([labels(), arrow()!.classList.contains("is-ready"), inConversation()]).toEqual([null, true, []]);
  vi.advanceTimersByTime(REST_MS + GONE);
  expect([arrow(), inConversation()]).toEqual([null, []]);
});

test("a long swipe answers once, and one slid back or let go early answers nothing", () => {
  swipe(answer, -20, 12);
  expect(replied).toEqual(["1:answer"]);
  vi.advanceTimersByTime(500);
  swipe(answer, -10, 7);
  vi.advanceTimersByTime(STILL_MS + 10);
  swipe(answer, 10, 5);
  expect([answer.style.translate, layer()]).toEqual(["20px 0", null]);
  vi.advanceTimersByTime(REST_MS + GONE);
  swipe(answer, -10, 2);
  vi.advanceTimersByTime(REST_MS + GONE);
  expect([replied, arrow()]).toEqual([["1:answer"], null]);
});

test("a reply under resting fingers stays where it is however far or long, and only the lift answers it", () => {
  touch(true);
  swipe(answer, -20, 12);
  const far = parseFloat(answer.style.translate);
  expect(far).toBeGreaterThan(56);
  vi.advanceTimersByTime(60_000);
  expect([parseFloat(answer.style.translate), arrow()!.classList.contains("is-ready"), replied]).toEqual([far, true, []]);
  touch(false);
  expect(replied).toEqual(["1:answer"]);
  for (let waited = 0; waited <= GONE; waited += 16) { wheel(answer, -20); vi.advanceTimersByTime(16); }
  expect([replied, arrow(), answer.style.translate]).toEqual([["1:answer"], null, ""]);
});

test("a reply slid back under the fingers or pulled a little and lifted answers nothing", () => {
  touch(true);
  swipe(answer, -20, 5);
  swipe(answer, 12, 5);
  touch(false);
  vi.advanceTimersByTime(GONE);
  touch(true);
  swipe(answer, -10, 3);
  touch(false);
  vi.advanceTimersByTime(GONE);
  expect([replied, arrow()]).toEqual([[], null]);
});

test("the owner's own message, what cannot be answered and a page without a message box do not slide to the right", () => {
  swipe(mine, -10, 8);
  swipe(scroller.querySelector('[data-message="2:answer"]')!, -10, 8);
  expect([arrow(), replied]).toEqual([null, []]);
  const page = scroller.cloneNode(true) as HTMLElement;
  document.body.append(page);
  messageSwipe(page);
  vi.advanceTimersByTime(500);
  swipe(page.querySelector(".ans")!, -10, 8);
  expect(document.querySelector(".message-swipe-reply[style]")).toBeNull();
});

const redraw = async (part: HTMLElement): Promise<HTMLElement> => {
  const line = part.closest("li")!, again = line.cloneNode(true) as HTMLElement;
  for (const moved of again.querySelectorAll<HTMLElement>("[style]")) moved.removeAttribute("style");
  for (const own of [".me", ".bubble", ".ans", "[data-message]"]) {
    const old = line.querySelector(own), made = again.querySelector(own);
    if (old && made) made.getBoundingClientRect = () => old.getBoundingClientRect();
  }
  line.replaceWith(again);
  await vi.advanceTimersByTimeAsync(0);
  return again;
};

test("a message drawn anew while the times stand is at its place at once, and they still stay their moment", async () => {
  followTrackpad({ type: "Trackpad", down: true });
  swipe(mine, 20, 6);
  const room = mine.style.translate;
  followTrackpad({ type: "Trackpad", down: false });
  vi.advanceTimersByTime(GLIDE_MS + 100);
  const again = (await redraw(mine)).querySelector<HTMLElement>(".me")!;
  expect(mine.isConnected).toBe(false);
  expect([parseFloat(again.style.translate) < -14, again.style.transition, room !== ""]).toEqual([true, "none", true]);
  expect(labels()).toHaveLength(2);
  vi.advanceTimersByTime(TIMES_HOLD_MS - GLIDE_MS - 200);
  expect(parseFloat(again.style.translate)).toBeLessThan(-14);
  vi.advanceTimersByTime(GLIDE_MS + 200);
  expect([layer(), again.style.translate]).toEqual([null, ""]);
});

test("a reply drawn anew under resting fingers stays pulled, and the lift answers it once", async () => {
  followTrackpad({ type: "Trackpad", down: true });
  swipe(answer, -20, 5);
  const pulled = answer.closest<HTMLElement>("[style*=translate]")!.style.translate;
  const line = await redraw(answer), again = line.querySelector<HTMLElement>("[style*=translate]")!;
  expect([answer.isConnected, again.style.translate]).toEqual([false, pulled]);
  followTrackpad({ type: "Trackpad", down: false });
  expect(replied).toEqual(["1:answer"]);
  vi.advanceTimersByTime(GONE);
  expect([again.style.translate, arrow()]).toEqual(["", null]);
});
