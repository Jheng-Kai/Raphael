// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { messageTimes, timeMark, TIMES_BACK_MS, TIMES_REST_MS } from "./message-times";

const reduced = vi.hoisted(() => ({ on: false }));
vi.mock("./ui", async (original) => ({ ...await original<typeof import("./ui")>(), reducedMotion: () => reduced.on }));

const at = (hour: number, minute: number): number => new Date(2026, 11, 30, hour, minute).getTime();
let scroller: HTMLElement, column: HTMLElement;

beforeEach(() => {
  vi.useFakeTimers();
  reduced.on = false;
  document.body.innerHTML = `<div class="ra-scroll"><div class="ra-col"><ol class="thread">
    <li><div class="me"><div class="chat-message owner-message"${timeMark(at(14, 32))}><div class="bubble">Ask</div><div class="message-actions"></div></div></div></li>
    <li><div class="ra"><div class="chat-message"${timeMark(at(14, 36))}><div class="ans"><div class="message-text"><p>Answer</p><pre>code</pre></div></div></div></div></li>
    <li><div class="ra"><div class="chat-message"${timeMark(0)}><div class="ans">Older answer</div></div></div></li></ol></div></div>`;
  scroller = document.querySelector<HTMLElement>(".ra-scroll")!;
  scroller.getBoundingClientRect = () => new DOMRect(0, 0, 700, 600);
  document.querySelectorAll<HTMLElement>(".chat-message").forEach((message, i) => { message.getBoundingClientRect = () => new DOMRect(0, 40 + i * 60, 300, 40); });
  document.querySelector<HTMLElement>(".bubble")!.getBoundingClientRect = () => new DOMRect(0, 44, 200, 32);
  document.querySelectorAll<HTMLElement>(".ans").forEach((bubble, i) => { bubble.getBoundingClientRect = () => new DOMRect(0, 100 + i * 60, 300, 40); });
  column = document.querySelector<HTMLElement>(".ra-col")!;
  messageTimes(scroller);
});
afterEach(() => { vi.useRealTimers(); });

const labels = (): string[] | null => { const layer = scroller.querySelector(".message-times"); return layer && [...layer.children].map(label => label.textContent!); };
const wheel = (target: Element, deltaX: number, deltaY = 0): void => {
  const event = new WheelEvent("wheel", { deltaX, deltaY, bubbles: true });
  Object.defineProperty(event, "timeStamp", { value: Date.now() });
  target.dispatchEvent(event);
};
const pointer = (type: string, target: EventTarget, clientX: number, clientY = 100): boolean =>
  target.dispatchEvent(new PointerEvent(type, { button: 0, pointerType: "mouse", clientX, clientY, bubbles: true, cancelable: true }));

test("nothing of a time is drawn until the conversation is pulled left, and every message then has its own", () => {
  expect(labels()).toBeNull();
  wheel(column, 20);
  expect(labels()).toEqual(["14:32", "14:36"]);
  expect(scroller.querySelector(".message-times")!.getAttribute("aria-hidden")).toBe("true");
  expect(column.style.translate).toBe("-20px 0");
  wheel(column, 500);
  expect(column.style.translate).toBe("-38px 0");
});

test("each time stands at the middle of its bubble, once for things side by side and only for what is in view", () => {
  const tops = (): string[] => [...scroller.querySelectorAll<HTMLElement>(".message-times > span")].map(label => label.style.top);
  scroller.querySelector(".thread")!.insertAdjacentHTML("beforeend", [200, 200, 900].map(top => `<li class="late" data-top="${top}"${timeMark(at(15, 1))}></li>`).join(""));
  scroller.querySelectorAll<HTMLElement>(".late").forEach(late => { late.getBoundingClientRect = () => new DOMRect(0, Number(late.dataset.top), 300, 40); });
  wheel(column, 20);
  expect(tops()).toEqual(["60px", "120px", "220px"]);
  const long = scroller.querySelector<HTMLElement>(".ans")!;
  vi.advanceTimersByTime(TIMES_REST_MS + TIMES_BACK_MS);
  long.getBoundingClientRect = () => new DOMRect(0, 240, 300, 1400);
  wheel(column, 20);
  expect(tops()).toEqual(["60px", "420px", "220px"]);
  vi.advanceTimersByTime(TIMES_REST_MS + TIMES_BACK_MS);
  scroller.style.scrollPaddingBottom = "100px";
  wheel(column, 20);
  expect(tops()).toEqual(["60px", "370px", "220px"]);
});

test("the times stand clear of a face beside the owner's message", () => {
  const box = (selector: string, right: number): void => { scroller.querySelector<HTMLElement>(selector)!.getBoundingClientRect = () => new DOMRect(0, 0, right, 20); };
  scroller.querySelector(".me")!.insertAdjacentHTML("beforeend", '<span class="face"></span>');
  box(".thread", 600);
  box(".face", 630);
  wheel(column, 20);
  expect(scroller.querySelector<HTMLElement>(".message-times")!.style.left).toBe("658px");
});

test("the conversation goes back by itself after a swipe and leaves nothing behind", () => {
  wheel(column, 20);
  vi.advanceTimersByTime(TIMES_REST_MS - 1);
  expect(column.style.translate).toBe("-20px 0");
  vi.advanceTimersByTime(1 + TIMES_BACK_MS);
  expect(labels()).toBeNull();
  expect([column.style.translate, column.style.transition, scroller.className]).toEqual(["", "", "ra-scroll"]);
});

test("a swipe up or down, to the right, or over something that slides itself pulls nothing", () => {
  wheel(column, 3, 40);
  expect(labels()).toBeNull();
  vi.advanceTimersByTime(500);
  wheel(column, -30);
  expect(labels()).toBeNull();
  vi.advanceTimersByTime(500);
  const code = scroller.querySelector<HTMLElement>("pre")!;
  code.style.overflowX = "auto";
  Object.defineProperty(code, "scrollWidth", { value: 900 });
  Object.defineProperty(code, "clientWidth", { value: 300 });
  wheel(code, 30);
  expect(labels()).toBeNull();
});

test("scrolling on up or down sends the times away at once", () => {
  wheel(column, 30);
  vi.advanceTimersByTime(300);
  wheel(column, 0, 40);
  vi.advanceTimersByTime(TIMES_BACK_MS);
  expect(labels()).toBeNull();
});

test("a mouse pulls from an empty place and lets go, without the press reaching anything", () => {
  const row = scroller.querySelector(".ra")!, clicked = vi.fn();
  document.body.addEventListener("click", clicked, { once: true });
  pointer("pointerdown", row, 400);
  pointer("pointermove", window, 397);
  expect(labels()).toBeNull();
  pointer("pointermove", window, 380);
  expect(labels()).toEqual(["14:32", "14:36"]);
  expect([column.style.translate, scroller.classList.contains("is-pulled")]).toEqual(["-20px 0", true]);
  pointer("pointerup", window, 380);
  row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  expect(clicked).not.toHaveBeenCalled();
  vi.advanceTimersByTime(TIMES_BACK_MS);
  expect([labels(), scroller.classList.contains("is-pulled")]).toEqual([null, false]);
});

test("a press on words, on a bubble or a pull up or down stays an ordinary press", () => {
  const words = scroller.querySelector("p")!;
  const range = { startContainer: words.firstChild! } as unknown as Range;
  document.caretRangeFromPoint = () => range;
  document.createRange = () => ({ selectNodeContents() {}, getClientRects: () => [new DOMRect(380, 90, 60, 20)] }) as unknown as Range;
  pointer("pointerdown", words, 400);
  pointer("pointermove", window, 340);
  expect(labels()).toBeNull();
  pointer("pointerdown", scroller.querySelector(".bubble")!, 400);
  pointer("pointermove", window, 340);
  expect(labels()).toBeNull();
  pointer("pointerdown", words, 600);
  pointer("pointermove", window, 595, 160);
  pointer("pointermove", window, 500, 160);
  expect(labels()).toBeNull();
  pointer("pointerdown", words, 600);
  pointer("pointermove", window, 580);
  expect(labels()).toEqual(["14:32", "14:36"]);
});

test("with reduced motion the times come and go without a glide", () => {
  reduced.on = true;
  wheel(column, 20);
  expect(column.style.transition).toBe("");
  vi.advanceTimersByTime(TIMES_REST_MS);
  expect(labels()).toBeNull();
});
