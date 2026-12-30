// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { beforeEach, expect, test, vi } from "vitest";
import { PANEL_SLIDE_MS, panelSlide } from "./panel-slide";

type Move = { el: Element; frames: Keyframe[]; options: KeyframeAnimationOptions; cancelled: boolean };
let moves: Move[] = [], open = false, column = false;

const place = (selector: string, box: () => [left: number, right: number, top?: number]): void => {
  const el = document.querySelector<HTMLElement>(selector)!;
  el.getBoundingClientRect = () => { const [left, right, top = 100] = box(); return new DOMRect(left, top, right - left, 40); };
};
const moved = (selector: string): string[] => moves.filter(move => !move.cancelled && move.el === document.querySelector(selector)).flatMap(move => move.frames.map(frame => String(frame.translate ?? frame.opacity)));

beforeEach(() => {
  moves = []; open = false; column = false;
  document.body.innerHTML = `<div class="page page-agent"><section class="mb-chat"><div class="mb-head"><span class="mb-head-l"></span><div class="conversation-head"></div><div class="ra-tools"></div></div>
    <ol class="thread"><li class="day"></li><li class="tn"><div class="me"></div><div class="ra"></div></li><li class="tn"><div class="ra far"></div></li></ol><div class="ra-dock"><div class="composer"></div></div></section>
    <div class="mb-det-scrim" style="display:none"></div><aside class="mb-det" hidden></aside></div>`;
  const right = (): number => open && column ? 1000 : 1300;
  place(".mb-head-l", () => [300, 340]);
  place(".conversation-head", () => [(300 + right()) / 2 - 60, (300 + right()) / 2 + 60]);
  place(".ra-tools", () => [right() - 40, right()]);
  place(".me", () => [340, right() - 40]);
  place(".tn .ra:not(.far)", () => [340, right() - 40]);
  place(".far", () => [open ? 340 : 400, 900, 5000]);
  place(".composer", () => [340, right() - 40]);
  place(".mb-det", () => [1000, 1300]);
  Element.prototype.animate = vi.fn(function (this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
    const move: Move = { el: this, frames, options, cancelled: false };
    moves.push(move);
    return { cancel: () => { move.cancelled = true; }, finished: Promise.resolve() };
  }) as unknown as typeof Element.prototype.animate;
});

const panel = (): HTMLElement => document.querySelector<HTMLElement>(".mb-det")!;
const opens = (): void => { open = true; panel().hidden = false; panel().classList.remove("leaving"); };
const closes = (): void => { open = false; panel().classList.add("leaving"); };

test("the whole panel slides in from the right edge while each part of the conversation glides from where it stood", () => {
  column = true;
  panelSlide(panel()).run(opens);
  expect(moved(".mb-det")).toEqual(["300px 0", "0px 0"]);
  expect(moved(".me")).toEqual(["300px 0", "0px 0"]);
  expect(moved(".ra-tools")).toEqual(["300px 0", "0px 0"]);
  expect(moved(".conversation-head")).toEqual(["150px 0", "0px 0"]);
  expect(moved(".composer")).toEqual(["150px 0", "0px 0"]);
  expect([moved(".mb-head-l"), moved(".tn .ra"), moved(".far")]).toEqual([[], [], []]);
  expect(new Set(moves.map(move => move.options.duration))).toEqual(new Set([PANEL_SLIDE_MS]));
});

test("closing slides the whole panel out past the right edge, holds it there, and the conversation takes its room in the same move", () => {
  column = true; opens();
  panelSlide(panel()).run(closes);
  expect(moved(".mb-det")).toEqual(["0px 0", "300px 0"]);
  expect(moves.find(move => move.el === panel())!.options.fill).toBe("forwards");
  expect(moved(".me")).toEqual(["-300px 0", "0px 0"]);
  expect(moved(".composer")).toEqual(["-150px 0", "0px 0"]);
});

test("over a narrow window the conversation stays and its shade fades with the panel", () => {
  const scrim = document.querySelector<HTMLElement>(".mb-det-scrim")!;
  const slide = panelSlide(panel());
  slide.run(() => { opens(); scrim.style.display = "block"; scrim.style.opacity = "1"; });
  expect([moved(".mb-det"), moved(".mb-det-scrim"), moved(".me"), moved(".composer")]).toEqual([["300px 0", "0px 0"], ["0", "1"], [], []]);
  slide.run(closes);
  expect(moved(".mb-det-scrim")).toEqual(["1", "0"]);
});

test("a panel opened again while it leaves turns round where it is", () => {
  opens();
  const slide = panelSlide(panel());
  slide.run(closes);
  place(".mb-det", () => [panel().classList.contains("leaving") ? 1120 : 1000, 1300]);
  slide.run(opens);
  expect(moved(".mb-det")).toEqual(["120px 0", "0px 0"]);
});

test("nothing slides for a reader who asked for less motion, nor on a page that is not shown", () => {
  const media = vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
  panelSlide(panel()).run(opens);
  media.mockRestore();
  expect([open, moves]).toEqual([true, []]);
  document.querySelector<HTMLElement>(".page-agent")!.hidden = true;
  panelSlide(panel()).run(closes);
  expect([open, moves]).toEqual([false, []]);
});

test("while the panel comes in, no bubble is cut at the conversation's new edge, and the extra room goes when it stands", async () => {
  column = true;
  const thread = document.querySelector<HTMLElement>(".thread")!, scroller = document.createElement("div");
  scroller.className = "ra-scroll";
  thread.before(scroller);
  scroller.append(thread);
  panelSlide(panel()).run(opens);
  expect([scroller.style.marginRight, scroller.style.paddingRight]).toEqual(["-300px", expect.stringContaining("300px")]);
  await new Promise(done => setTimeout(done));
  expect([scroller.style.marginRight, scroller.style.paddingRight]).toEqual(["", ""]);
});

test("putting the cursor into the panel while it comes in never moves the page sideways", () => {
  expect(readFileSync("src/main/members.css", "utf8")).toMatch(/\.page\.page-agent \{[^}]*overflow-x: clip;/);
});
