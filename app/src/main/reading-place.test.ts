// @vitest-environment happy-dom
import { messagePreviewMeasure } from "./message-preview";
import { patchThread } from "./thread-diff";
import { setPixelGrid } from "./pixel-grid";
import { afterEach, expect, test, vi } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import ts from "typescript-6";
import { connectReadingFollow, followLines, keepReadingPlace, lineTop, readLine, SETTLE_MS } from "./reading-place";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

test("a conversation hidden and drawn again at the same width comes back where it was read", () => {
  let notify: () => void = () => {};
  let listener: () => void = () => {};
  vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { notify = callback; } observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => { run(); return 1; });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const view = { width: 800, client: 600, height: 4000, top: 1200 };
  const scroller = document.createElement("div");
  scroller.addEventListener = ((type: string, run: () => void) => { if (type === "scroll") listener = run; }) as typeof scroller.addEventListener;
  const item = document.createElement("div");
  item.className = "item";
  scroller.append(item);
  Object.defineProperties(scroller, {
    clientWidth: { configurable: true, get: () => view.width },
    clientHeight: { configurable: true, get: () => view.client },
    scrollHeight: { configurable: true, get: () => view.height },
    scrollTop: { configurable: true, get: () => view.top, set: (value: number) => { view.top = Math.max(0, Math.min(value, view.height - view.client)); } },
  });
  scroller.getBoundingClientRect = () => ({ top: 0 } as DOMRect);
  item.getBoundingClientRect = () => ({ top: -view.top + 1180, bottom: -view.top + 1700 } as DOMRect);
  keepReadingPlace(scroller, ".item");
  Object.assign(view, { width: 0, client: 0, height: 0, top: 0 });
  notify();
  listener();
  Object.assign(view, { width: 800, client: 600, height: 4000, top: 1200 });
  notify();
  expect(scroller.scrollTop).toBe(1200);
});

test("a wider, shorter thread clamped to its new end before the width is reported keeps the place read in the middle, and says the owner holds it", () => {
  let listener: () => void = () => {};
  vi.stubGlobal("ResizeObserver", class { constructor() {} observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => { run(); return 1; });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const view = { width: 800, client: 600, height: 7000, top: 4600, itemAt: 4640 };
  const scroller = document.createElement("div");
  const added = scroller.addEventListener.bind(scroller);
  scroller.addEventListener = ((type: string, run: EventListener, options?: AddEventListenerOptions) => { if (type === "scroll") listener = run as () => void; else added(type, run, options); }) as typeof scroller.addEventListener;
  const holds: string[] = [];
  scroller.addEventListener("conversation-hold", () => holds.push("hold"));
  const item = document.createElement("div");
  item.className = "item";
  scroller.append(item);
  Object.defineProperties(scroller, {
    clientWidth: { configurable: true, get: () => view.width },
    clientHeight: { configurable: true, get: () => view.client },
    scrollHeight: { configurable: true, get: () => view.height },
    scrollTop: { configurable: true, get: () => view.top, set: (value: number) => { view.top = Math.max(0, Math.min(value, view.height - view.client)); } },
  });
  scroller.getBoundingClientRect = () => ({ top: 0 } as DOMRect);
  item.getBoundingClientRect = () => ({ top: view.itemAt - view.top, bottom: view.itemAt - view.top + 300 } as DOMRect);
  document.body.append(scroller);
  keepReadingPlace(scroller, ".item", 4, false);
  Object.assign(view, { width: 1100, height: 5100, itemAt: 3400 });
  view.top = Math.min(view.top, view.height - view.client);
  listener();
  expect(view.top).toBe(3400 - 40);
  expect(holds.length).toBeGreaterThan(0);
  scroller.remove();
});

test("a place the app has just scrolled to stays when the column's width changes before that scroll is reported, by its scroll or by its resize, and nobody is said to hold it", () => {
  for (const report of ["scroll", "resize"] as const) for (const to of [1e9, 3000]) {
    let listener: () => void = () => {}, notify: () => void = () => {};
    const frames: (() => void)[] = [];
    vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { notify = callback; } observe() {} disconnect() {} });
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => { frames.push(run); return frames.length; });
    vi.stubGlobal("cancelAnimationFrame", () => {});
    const view = { width: 800, client: 600, height: 7000, top: 0 };
    const scroller = document.createElement("div");
    const added = scroller.addEventListener.bind(scroller);
    scroller.addEventListener = ((type: string, run: EventListener, options?: AddEventListenerOptions) => { if (type === "scroll") listener = run as () => void; else added(type, run, options); }) as typeof scroller.addEventListener;
    const holds: string[] = [];
    scroller.addEventListener("conversation-hold", () => holds.push("hold"));
    const item = document.createElement("div");
    item.className = "item";
    scroller.append(item);
    Object.defineProperties(scroller, {
      clientWidth: { configurable: true, get: () => view.width },
      clientHeight: { configurable: true, get: () => view.client },
      scrollHeight: { configurable: true, get: () => view.height },
      scrollTop: { configurable: true, get: () => view.top, set: (value: number) => { view.top = Math.max(0, Math.min(value, view.height - view.client)); } },
    });
    scroller.getBoundingClientRect = () => ({ top: 0 } as DOMRect);
    item.getBoundingClientRect = () => ({ top: 24 - view.top, bottom: 524 - view.top } as DOMRect);
    document.body.append(scroller);
    keepReadingPlace(scroller, ".item", 4, false);
    scroller.scrollTop = to;
    Object.assign(view, { width: 1100, height: 6800 });
    view.top = Math.min(view.top, view.height - view.client);
    if (report === "scroll") listener(); else notify();
    frame(frames);
    expect(view.top, `${report} ${to}`).toBe(to === 1e9 ? 6200 : 3000);
    expect(holds, `${report} ${to}`).toEqual([]);
    scroller.remove();
  }
});

test("a place the app scrolls to between a width change and the change's next frame is not put back", () => {
  const at = scrollerAt(1200);
  const item = document.createElement("div");
  item.className = "item";
  at.scroller.append(item);
  item.getBoundingClientRect = () => ({ top: 1180 - at.view.top, bottom: 1700 - at.view.top } as DOMRect);
  document.body.append(at.scroller);
  keepReadingPlace(at.scroller, ".item", 4, false);
  at.view.width = 700; at.notify();
  expect(at.view.top).toBe(1200);
  at.scroller.scrollTop = 1e9;
  frame(at.frames);
  expect(at.view.top).toBe(3400);
  at.scroller.remove();
});

function scrollerAt(top: number): { scroller: HTMLElement; view: { width: number; client: number; height: number; top: number }; notify: () => void; tops: number[]; frames: (() => void)[] } {
  let notify: () => void = () => {};
  const frames: (() => void)[] = [];
  vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { notify = callback; } observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => { frames.push(run); return frames.length; });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const view = { width: 800, client: 600, height: 4000, top }, tops: number[] = [];
  const scroller = document.createElement("div");
  Object.defineProperties(scroller, {
    clientWidth: { configurable: true, get: () => view.width },
    clientHeight: { configurable: true, get: () => view.client },
    scrollHeight: { configurable: true, get: () => view.height },
    scrollTop: { configurable: true, get: () => view.top, set: (value: number) => { view.top = Math.max(0, Math.min(value, view.height - view.client)); tops.push(view.top); } },
  });
  scroller.getBoundingClientRect = () => ({ top: 0 } as DOMRect);
  return { scroller, view, notify: () => notify(), tops, frames };
}
const frame = (frames: (() => void)[]): void => { frames.splice(0).forEach(run => run()); };

const LINE = 20;
function textIn(scroller: HTMLElement, chars = 2000): { model: { perLine: number; base: number; top: number; client: number; col: number; colLeft: number }; column: HTMLElement; fire(): void; topOf(at: number): number } {
  const callbacks: (() => void)[] = [];
  vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { callbacks.push(callback); } observe() {} disconnect() { callbacks.length = 0; } });
  const item = document.createElement("div");
  item.className = "item";
  item.append(document.createTextNode("字".repeat(chars)));
  const column = document.createElement("div");
  column.className = "ra-col";
  column.append(item);
  scroller.append(column);
  document.body.append(scroller);
  const model = { perLine: 20, base: 100, top: 0, client: 600, col: 600, colLeft: 0 };
  Object.defineProperty(column, "clientWidth", { get: () => model.col });
  const topOf = (at: number): number => model.base + Math.floor(at / model.perLine) * LINE - model.top;
  const rect = (top: number, height: number): DOMRect => ({ top, bottom: top + height, left: 0, right: 10, width: 10, height } as DOMRect);
  vi.spyOn(document, "createRange").mockImplementation(() => {
    const range = {
      at: 0, setStart(_node: Node, at: number) { this.at = at; }, setEnd() {}, selectNodeContents() {},
      getBoundingClientRect: () => rect(topOf(range.at), LINE),
      getClientRects: () => Array.from({ length: Math.ceil(chars / model.perLine) }, (_, line) => rect(model.base + line * LINE - model.top, LINE)),
    };
    return range as unknown as Range;
  });
  item.getBoundingClientRect = () => rect(model.base - model.top, Math.ceil(chars / model.perLine) * LINE);
  scroller.getBoundingClientRect = () => rect(0, model.client);
  column.getBoundingClientRect = () => ({ ...rect(model.base - model.top, Math.ceil(chars / model.perLine) * LINE), left: model.colLeft, width: model.col } as DOMRect);
  Object.defineProperties(scroller, {
    scrollTop: { configurable: true, get: () => model.top, set: (value: number) => { model.top = Math.max(0, value); } },
    clientWidth: { configurable: true, get: () => 600 }, clientHeight: { configurable: true, get: () => model.client },
    scrollHeight: { configurable: true, get: () => model.base + Math.ceil(chars / model.perLine) * LINE + 40 },
  });
  return { model, column, fire: () => callbacks.slice().forEach(run => run()), topOf };
}

test("a dragged edge leaves the column its own width: no word is held at an old width, covered or cut", () => {
  const at = scrollerAt(1200);
  const column = document.createElement("div");
  column.className = "ra-col";
  at.scroller.className = "ra-scroll";
  at.scroller.append(column);
  document.body.append(at.scroller);
  keepReadingPlace(at.scroller, ".item", 4, false);
  const letGo = followLines();
  at.view.width = 640; at.notify(); frame(at.frames);
  letGo();
  expect(column.getAttribute("style")).toBeNull();
  at.scroller.remove();
});

test("a dragged edge keeps the line read where it stands on the screen while the lines wrap again around it, in every frame", () => {
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => { run(); return 1; });
  const scroller = document.createElement("div");
  scroller.className = "ra-scroll";
  const at = textIn(scroller);
  at.model.top = 160;
  keepReadingPlace(scroller, ".item", 4, false);
  const held: string[] = [];
  scroller.addEventListener("conversation-hold", () => held.push("hold"));
  const letGo = followLines();
  const line = [...Array(2000).keys()].find(index => at.topOf(index) >= 0)!;
  const stood = at.topOf(line);
  expect(held).toEqual(["hold"]);
  for (const perLine of [19, 17, 14, 11, 12, 15, 18, 20]) {
    at.model.perLine = perLine;
    at.fire();
    expect(at.topOf(line), `${perLine}`).toBeCloseTo(stood, 0);
  }
  letGo();
  expect(at.topOf(line)).toBeCloseTo(stood, 0);
  scroller.remove();
});

test("a line keeps its place when words above it are hidden after it was read, and hidden words are never the line read", () => {
  const scroller = document.createElement("div");
  const at = textIn(scroller);
  const item = at.column.firstElementChild as HTMLElement;
  const source = document.createElement("pre"), words = document.createElement("p");
  source.textContent = "源".repeat(40);
  words.textContent = "一二三四五六七八九十";
  item.replaceChildren(source, words);
  const line = readLine(scroller, ".item", undefined, element => element === source)!;
  expect([line.text.data, line.offset]).toEqual(["一二三四五六七八九十", 0]);
  source.hidden = true;
  words.replaceChildren(document.createTextNode("一二三四"), document.createTextNode("五六七八九十"));
  line.text.remove();
  expect(lineTop(line)).not.toBeNull();
  expect([line.text.data, line.offset]).toEqual(["一二三四", 0]);
  expect(readLine(scroller, ".item")!.text.data).toBe("一二三四");
  scroller.remove();
});

test("a held edge reads the first complete line between the header fade and the composer", () => {
  const scroller = document.createElement("div");
  const at = textIn(scroller);
  at.model.top = 160;
  scroller.style.scrollPaddingTop = "104px";
  scroller.style.scrollPaddingBottom = "120px";
  expect(readLine(scroller, ".item")?.offset).toBe(180);
  scroller.style.scrollPaddingBottom = "470px";
  expect(readLine(scroller, ".item")).toBeNull();
  scroller.remove();
});

test("resizing the window holds the same character inside a long reply without searching the thread every frame", () => {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => frames.push(run));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const scroll = document.createElement("div"), at = textIn(scroll);
  scroll.style.scrollPaddingTop = "104px";
  at.model.top = 960;
  const position = readLine(scroll, ".item")!.offset, top = at.topOf(position);
  const stop = keepReadingPlace(scroll, ".item", 4, false);
  const scan = vi.spyOn(scroll, "querySelectorAll");
  for (const perLine of [19, 14, 12, 18, 20]) {
    at.model.perLine = perLine;
    at.model.col = perLine * 30;
    at.fire();
    expect(at.topOf(position)).toBe(top);
    scroll.dispatchEvent(new Event("scroll"));
    frames.splice(0).forEach(run => run(0));
    expect(at.topOf(position)).toBe(top);
  }
  expect(scan).not.toHaveBeenCalled();
  stop();
  scroll.remove();
});

test("a replacement turn keeps its text position and an arriving turn joins the hold", () => {
  const scroll = document.createElement("div"), at = textIn(scroll);
  const pane = paneOf(scroll), drawn = new WeakMap<Element, string>();
  const thread = document.createElement("ol");
  thread.className = "thread";
  at.column.replaceChildren(thread);
  const key = "message:17";
  const row = (size: number) => ({ key, html: `<li>${"x".repeat(size)}</li>` });
  patchThread(thread, [row(2000)], drawn);
  const first = thread.firstElementChild as HTMLElement;
  first.getBoundingClientRect = () => new DOMRect(0, at.model.base - at.model.top, 600, 2000);
  at.model.top = 460;
  const position = readLine(scroll, ".thread > li")!.offset;
  const stop = keepReadingPlace(scroll, ".thread > li", 4, false);
  const release = followLines();
  patchThread(thread, [row(2100), { key: "message:18", html: "<li>New reply</li>" }], drawn);
  const replacement = thread.firstElementChild as HTMLElement, added = thread.lastElementChild as HTMLElement;
  replacement.getBoundingClientRect = () => new DOMRect(0, at.model.base - at.model.top, 600, 2500);
  added.getBoundingClientRect = () => new DOMRect(0, 2000, 600, 170);
  at.model.perLine = 15;
  at.model.col = 450;
  at.fire();
  expect(at.topOf(position)).toBe(0);
  expect(first.style.getPropertyValue("contain-intrinsic-size")).toBe("");
  expect(replacement.style.getPropertyValue("contain-intrinsic-size")).toBe("auto 2500px");
  expect(added.hasAttribute("data-far")).toBe(true);
  expect(added.style.getPropertyValue("contain-intrinsic-size")).toBe("auto 170px");
  at.model.perLine = 12;
  at.fire();
  expect(at.topOf(position)).toBe(0);
  release();
  stop();
  expect(clean({ pane, turns: [first, replacement, added] })).toBe(true);
  pane.remove();
});

test.each([".item", ".thread > li"])("letting go before the last width was placed puts the line read in %s back, and only a scroll of the owner's counts as theirs", items => {
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => { run(); return 1; });
  for (const scrolledTo of [null, 1300]) {
    const scroller = document.createElement("div");
    scroller.className = "ra-scroll";
    const at = textIn(scroller), pane = paneOf(scroller);
    if (items !== ".item") {
      const turn = at.column.firstElementChild!, thread = document.createElement("ol"), row = document.createElement("li");
      thread.className = "thread";
      row.append(...turn.childNodes);
      row.getBoundingClientRect = turn.getBoundingClientRect.bind(turn);
      thread.append(row);
      at.column.replaceChildren(thread);
    }
    const height = (): number => at.model.base + Math.ceil(2000 / at.model.perLine) * LINE + 40;
    at.model.top = height() - at.model.client - 160;
    keepReadingPlace(scroller, items, 4, false);
    const latest: string[] = [];
    scroller.addEventListener("conversation-latest", () => latest.push("latest"));
    const stop = new AbortController();
    connectReadingFollow(scroller, { follows: false, latest: () => {} }, stop.signal);
    const letGo = followLines();
    if (scrolledTo !== null) { at.model.top = scrolledTo; scroller.dispatchEvent(new Event("scroll")); }
    const line = [...Array(2000).keys()].find(index => at.topOf(index) >= 0)!, stood = at.topOf(line);
    at.model.perLine = 25;
    at.model.col = 750;
    at.model.top = Math.min(at.model.top, height() - at.model.client);
    letGo();
    expect(Math.abs(at.topOf(line) - stood), `${scrolledTo}`).toBeLessThan(LINE);
    expect(latest, `${scrolledTo}`).toEqual([]);
    stop.abort();
    pane.remove();
  }
});

test.each([[3, false], [0, true]])("an edge pressed %i px from the end of a thread that is not following holds what is read there", (gap, end) => {
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => { run(); return 1; });
  const scroller = document.createElement("div");
  scroller.className = "ra-scroll";
  const at = textIn(scroller);
  const height = (): number => at.model.base + Math.ceil(2000 / at.model.perLine) * LINE + 40;
  at.model.top = height() - at.model.client - gap;
  keepReadingPlace(scroller, ".item", 4, false);
  const stop = new AbortController();
  connectReadingFollow(scroller, { follows: false, latest: () => {} }, stop.signal);
  const line = [...Array(2000).keys()].find(index => at.topOf(index) >= 0)!, stood = at.topOf(line);
  const letGo = followLines();
  at.model.perLine = 16;
  at.model.col = 480;
  at.fire();
  if (end) expect(at.model.top).toBeGreaterThanOrEqual(height() - at.model.client);
  else expect(Math.abs(at.topOf(line) - stood)).toBeLessThan(1);
  letGo();
  stop.abort();
  scroller.remove();
});

test("the line read stays on the same device pixel although the window scrolls by whole CSS pixels only", () => {
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => { run(); return 1; });
  setPixelGrid(1.4);
  const scroller = document.createElement("div");
  scroller.className = "ra-scroll";
  const at = textIn(scroller);
  let scrolled = 160;
  const place = (): void => { at.model.top = Math.floor(scrolled * 1.4) / 1.4 - (parseFloat(at.column.style.marginTop) || 0); };
  Object.defineProperty(scroller, "scrollTop", { configurable: true, get: () => scrolled, set: (value: number) => { scrolled = Math.max(0, Math.trunc(value)); place(); } });
  place();
  keepReadingPlace(scroller, ".item", 4, false);
  const letGo = followLines();
  const line = [...Array(2000).keys()].find(index => at.topOf(index) >= 0)!;
  const pixel = (): number => { place(); return Math.round(at.topOf(line) * 1.4) + 0; };
  const stood = pixel();
  let nudged = 0;
  for (const [step, perLine] of [19, 17, 14, 11, 12, 15, 18, 20, 16, 13].entries()) {
    at.model.perLine = perLine;
    at.model.base = 100 + step * 0.57;
    place();
    at.fire();
    expect(pixel(), `${perLine}`).toBe(stood);
    if (at.column.style.marginTop) nudged++;
  }
  expect(nudged).toBeGreaterThan(0);
  letGo();
  expect(pixel()).toBe(stood);
  scrolled += 40; place();
  scroller.dispatchEvent(new Event("scroll"));
  expect(at.column.style.marginTop).toBe("");
  setPixelGrid(1);
  scroller.remove();
});

test("a dragged edge keeps a conversation at its bottom at its bottom, whatever the lines add", () => {
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => { run(); return 1; });
  const scroller = document.createElement("div");
  scroller.className = "ra-scroll";
  const at = textIn(scroller);
  at.model.top = scroller.scrollHeight - at.model.client;
  keepReadingPlace(scroller, ".item", 4, false);
  const held: string[] = [];
  scroller.addEventListener("conversation-hold", () => held.push("hold"));
  const letGo = followLines();
  for (const perLine of [18, 14, 9, 12, 20]) {
    at.model.perLine = perLine;
    at.fire();
    expect(scroller.scrollTop, `${perLine}`).toBe(scroller.scrollHeight);
  }
  expect(held).toEqual([]);
  letGo();
  scroller.remove();
});

test("each frame is measured for its own lines before the line read is put back, and letting go ends the correction", () => {
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => { run(); return 1; });
  const scroller = document.createElement("div");
  scroller.className = "ra-scroll";
  const at = textIn(scroller);
  at.model.top = 160;
  keepReadingPlace(scroller, ".item", 4, false);
  const order: string[] = [];
  scroller.addEventListener("conversation-measure", () => order.push("measure"));
  const letGo = followLines();
  at.fire();
  expect(order).toEqual([]);
  at.model.perLine = 15; at.model.col = 552;
  at.fire();
  expect(order).toEqual(["measure"]);
  letGo();
  order.length = 0;
  at.fire();
  expect(order).toEqual([]);
  scroller.remove();
});
function widen(at: ReturnType<typeof scrollerAt>, width = 700): void {
  at.view.width = width; at.notify(); frame(at.frames); at.tops.length = 0;
}

test("on a Mac, once a width change has settled, the view is painted afresh in two frames and moves by no pixel", () => {
  vi.useFakeTimers();
  for (const place of [3400, 0, 3398]) {
    const at = scrollerAt(place);
    keepReadingPlace(at.scroller, ".item", 4, true);
    for (const width of [760, 700]) { at.view.width = width; at.notify(); }
    widen(at, 640);
    vi.advanceTimersByTime(SETTLE_MS - 1);
    frame(at.frames);
    expect(at.scroller.style.overflowY, `${place}`).toBe("");
    vi.advanceTimersByTime(1);
    frame(at.frames);
    expect(at.scroller.style.overflowY, `${place}`).toBe("hidden");
    frame(at.frames);
    expect(at.scroller.style.overflowY, `${place}`).toBe("");
    expect(at.tops, `${place}`).toEqual([]);
  }
});

test("on Windows a width change never repaints the view", () => {
  vi.useFakeTimers();
  const at = scrollerAt(3400);
  keepReadingPlace(at.scroller, ".item", 4, false);
  widen(at);
  vi.advanceTimersByTime(SETTLE_MS * 4);
  expect(at.frames).toEqual([]);
  expect(at.tops).toEqual([]);
});

test("a scroll of the person's own in the repaint's frame stands, and a keeper let go mid-repaint gives the view its scroll back", () => {
  vi.useFakeTimers();
  const at = scrollerAt(3400);
  const stop = keepReadingPlace(at.scroller, ".item", 4, true);
  widen(at);
  vi.advanceTimersByTime(SETTLE_MS);
  frame(at.frames);
  at.scroller.scrollTop = 2000;
  frame(at.frames);
  expect(at.scroller.scrollTop).toBe(2000);
  widen(at, 640);
  vi.advanceTimersByTime(SETTLE_MS);
  frame(at.frames);
  expect(at.scroller.style.overflowY).toBe("hidden");
  stop();
  expect(at.scroller.style.overflowY).toBe("");
});

function paneOf(scroller: HTMLElement): HTMLElement {
  const pane = document.createElement("section"), stage = document.createElement("div");
  pane.className = "mb-chat"; stage.className = "ra-stage";
  stage.append(scroller); pane.append(stage); document.body.append(pane);
  return pane;
}

test("a dragged edge holds no place for the column: it stays centred by its own rule at every frame, and letting go moves nothing", () => {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const scroller = document.createElement("div");
  scroller.className = "ra-scroll";
  const at = textIn(scroller);
  const pane = paneOf(scroller);
  at.model.top = 160; at.model.colLeft = 143.4;
  keepReadingPlace(scroller, ".item", 4, false);
  expect(pane.dataset.dragging).toBeUndefined();
  const letGo = followLines();
  expect(pane.dataset.dragging).toBe("");
  at.model.col = 500; at.model.colLeft = 90; at.fire();
  at.model.col = 517; at.model.colLeft = 81; at.fire();
  expect(pane.getAttribute("style")).toBeNull();
  letGo();
  vi.runAllTimers();
  expect(pane.dataset.dragging).toBeUndefined();
  expect(pane.getAttribute("style")).toBeNull();
  expect(Object.keys(pane.dataset)).toEqual([]);
  expect(at.column.getAttribute("style")).toBeNull();
  pane.remove();
});

test("a dragged edge gives each turn the height it has, so turns out of view are not laid out again, and gives them back at the release", () => {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const scroller = document.createElement("div");
  scroller.className = "ra-scroll";
  const at = textIn(scroller);
  const pane = paneOf(scroller);
  const thread = document.createElement("ol");
  thread.className = "thread";
  const turns = [310.4, 96, 0].map(height => { const turn = document.createElement("li"); turn.getBoundingClientRect = () => ({ height } as DOMRect); thread.append(turn); return turn; });
  at.column.append(thread);
  at.model.top = 160;
  keepReadingPlace(scroller, ".item", 4, false);
  const letGo = followLines();
  expect(turns.map(turn => turn.style.getPropertyValue("contain-intrinsic-size"))).toEqual(["auto 310.4px", "auto 96px", ""]);
  letGo();
  expect(turns.map(turn => turn.style.getPropertyValue("contain-intrinsic-size"))).toEqual(["", "", ""]);
  pane.remove();
});

function longThread(count: number): { scroller: HTMLElement; turns: HTMLElement[]; pane: HTMLElement; resize(width: number): void; scrollTo(first: number): void; move(first: number): void } {
  const scroller = document.createElement("div");
  scroller.className = "ra-scroll";
  const at = textIn(scroller);
  const pane = paneOf(scroller);
  const thread = document.createElement("ol");
  thread.className = "thread";
  let top = -5000;
  const turns = Array.from({ length: count }, (_, n) => {
    const turn = document.createElement("li");
    turn.getBoundingClientRect = () => ({ top: top + n * 300, bottom: top + n * 300 + 300, height: 300 } as DOMRect);
    thread.append(turn);
    return turn;
  });
  scroller.getBoundingClientRect = () => ({ top: 0, bottom: 600, height: 600, width: 600 } as DOMRect);
  at.column.append(thread);
  at.model.top = 160;
  return { scroller, turns, pane, resize: width => { at.model.col = width; at.fire(); }, scrollTo: first => { top = first; }, move: first => { top = first; at.model.col -= 1; at.fire(); } };
}

const far = (turns: HTMLElement[]): number[] => turns.flatMap((turn, n) => turn.hasAttribute("data-far") ? [n] : []);

test("a held edge marks the turns more than a view away, and unmarks one before it comes into view", () => {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const at = longThread(40);
  keepReadingPlace(at.scroller, ".item", 4, false);
  const letGo = followLines();
  expect(far(at.turns)).toEqual([...Array(14).keys(), ...Array.from({ length: 19 }, (_, n) => n + 21)]);
  at.move(-4100);
  expect(far(at.turns)).toEqual([...Array(11).keys(), ...Array.from({ length: 22 }, (_, n) => n + 18)]);
  letGo();
  at.pane.remove();
});

test("letting go lays the turns out of view out over several frames, and holds the edge's rules until the last one", () => {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => frames.push(run));
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now += 4);
  const at = longThread(40);
  keepReadingPlace(at.scroller, ".item", 4, false);
  const letGo = followLines();
  letGo();
  expect(at.pane.dataset.dragging).toBe("");
  expect(far(at.turns).length).toBeGreaterThan(0);
  expect(frames.length).toBeGreaterThan(0);
  while (frames.length) frames.shift()!(0);
  expect(far(at.turns)).toEqual([]);
  expect(at.pane.dataset.dragging).toBeUndefined();
  at.pane.remove();
});

const clean = (at: { pane: HTMLElement; turns: HTMLElement[] }): boolean => at.pane.dataset.dragging === undefined
  && at.turns.every(turn => !turn.hasAttribute("data-far") && !turn.style.getPropertyValue("contain-intrinsic-size"));

function settling(count = 40): { at: ReturnType<typeof longThread>; frames: FrameRequestCallback[]; dispose: () => void; letGo: () => void } {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => frames.push(run));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => { if (id > 0) frames.splice(0); });
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now += 4);
  const at = longThread(count);
  const dispose = keepReadingPlace(at.scroller, ".item", 4, false);
  const letGo = followLines();
  return { at, frames, dispose, letGo };
}

test("a hundred turns settle by measuring only each batch and visible previews before one last full pass", () => {
  const run = settling(100);
  const { turns, scroller } = run.at, thread = turns[0].parentElement!;
  const reads: number[] = [];
  turns.forEach((turn, index) => {
    turn.innerHTML = `<div data-expandable><div class="message-text">${"Long question ".repeat(20)}</div><button data-act="expand-message" hidden></button></div>`;
    turn.firstElementChild!.getBoundingClientRect = turn.getBoundingClientRect;
    Object.defineProperties(turn.querySelector(".message-text")!, {
      clientHeight: { get: () => { reads.push(index); return 80; } }, scrollHeight: { value: 160 },
    });
  });
  turns[16].firstElementChild!.getBoundingClientRect = () => new DOMRect(0, -200, 200, 120);
  const scan = vi.spyOn(thread, "querySelectorAll");
  const measure = messagePreviewMeasure(thread, scroller);
  const resized = (height: number) => measure.resize([{ contentRect: { width: 560, height } } as ResizeObserverEntry]);
  const visible = [17, 18];
  let pending = far(turns), height = 30000;
  run.letGo();
  while (run.frames.length) {
    const next = far(turns), restored = pending.filter(index => !next.includes(index));
    expect(scan).not.toHaveBeenCalled();
    expect(restored.length).toBeGreaterThan(0);
    expect(new Set(reads)).toEqual(new Set([...visible, ...restored]));
    expect(reads.filter(index => !visible.includes(index))).toHaveLength(restored.length);
    pending = next;
    reads.length = 0;
    resized(++height);
    measure();
    expect(run.frames).toHaveLength(1);
    run.frames.shift()!(0);
  }
  resized(++height);
  expect(run.frames).toHaveLength(0);
  expect(scan).toHaveBeenCalledTimes(1);
  expect(reads.slice(-100)).toEqual(turns.map((_, index) => index));
  expect(clean(run.at)).toBe(true);
  run.dispose();
  run.at.pane.remove();
  vi.restoreAllMocks();
});

test("scrolling during release finishes every newly visible turn before paint and the nearest turns next", () => {
  const run = settling(100);
  const { turns, scroller } = run.at;
  run.letGo();
  const ranges = vi.mocked(document.createRange);
  ranges.mockClear();
  expect(turns[99].hasAttribute("data-far")).toBe(true);
  for (const index of [80, 6]) {
    run.at.move(-index * 300 - 20);
    scroller.scrollTop = index * 10;
    scroller.dispatchEvent(new Event("scroll"));
    for (const turn of turns.slice(index, index + 3)) {
      expect(turn.hasAttribute("data-far")).toBe(false);
    }
    expect(turns[index - 1].hasAttribute("data-far")).toBe(true);
    run.frames.shift()!(0);
    expect(turns[index - 1].hasAttribute("data-far")).toBe(false);
    expect(turns[index + 3].hasAttribute("data-far")).toBe(false);
    expect(turns[99].hasAttribute("data-far")).toBe(true);
    expect(ranges).not.toHaveBeenCalled();
  }
  run.dispose();
  run.at.pane.remove();
  vi.restoreAllMocks();
});

test("leaving the conversation while an edge is held or settling leaves no mark on the page", () => {
  for (const released of [false, true]) {
    const run = settling();
    if (released) run.letGo();
    expect(clean(run.at), `${released}`).toBe(false);
    run.dispose();
    expect(clean(run.at), `${released}`).toBe(true);
    expect(run.frames, `${released}`).toEqual([]);
    run.letGo();
    run.at.pane.remove();
    vi.restoreAllMocks();
  }
});

test("a key or a press elsewhere lays every turn out at once, and a press on an edge takes the drag over", () => {
  for (const act of ["keydown", "pointerdown"]) {
    const run = settling();
    run.letGo();
    const edge = document.createElement("div");
    edge.className = "det-edge";
    document.body.append(edge);
    edge.dispatchEvent(new PointerEvent("pointerdown", { button: 0, bubbles: true }));
    expect(clean(run.at), act).toBe(false);
    document.body.dispatchEvent(new Event(act, { bubbles: true }));
    expect(clean(run.at), act).toBe(true);
    expect(run.frames, act).toEqual([]);
    edge.remove();
    run.dispose();
    run.at.pane.remove();
    vi.restoreAllMocks();
  }
  const run = settling();
  run.letGo();
  const marked = far(run.at.turns).length;
  run.frames.shift()!(0);
  expect(far(run.at.turns).length).toBeLessThan(marked);
  const again = followLines();
  expect(run.frames).toEqual([]);
  expect(run.at.pane.dataset.dragging).toBe("");
  expect(far(run.at.turns).length).toBeGreaterThanOrEqual(marked);
  again();
  while (run.frames.length) run.frames.shift()!(0);
  expect(clean(run.at)).toBe(true);
  run.dispose();
  run.at.pane.remove();
});

test("a reader who scrolls while the turns settle stays where they scrolled, and turns taken away end it", () => {
  const run = settling();
  run.letGo();
  run.at.scroller.scrollTop += 200;
  const stood = run.at.scroller.scrollTop;
  run.frames.shift()!(0);
  expect(run.at.scroller.scrollTop).toBe(stood);
  run.at.turns.forEach(turn => turn.remove());
  run.frames.shift()!(0);
  expect(run.frames).toEqual([]);
  expect(run.at.pane.dataset.dragging).toBeUndefined();
  run.dispose();
  run.at.pane.remove();
});

test("a turn marked far takes no container unit: every conversation rule that uses one has a plain rule for it", () => {
  const seen = new Set<string>(), sheets: string[] = [];
  const visit = (path: string): void => {
    if (seen.has(path)) return;
    seen.add(path);
    const text = readFileSync(path, "utf8").replace(/\r\n/g, "\n");
    const stylesheet = path.endsWith(".css");
    if (stylesheet) sheets.push(text.replace(/\/\*[\s\S]*?\*\//g, ""));
    const imports = stylesheet ? [...text.matchAll(/@import\s+(?:url\()?["']([^"']+)["']/g)].map(match => match[1])
      : ts.preProcessFile(text, true, true).importedFiles.map(item => item.fileName);
    for (const source of imports) {
      if (!source.startsWith(".")) {
        if (source.endsWith(".css")) visit(createRequire(path).resolve(source));
        continue;
      }
      const file = join(dirname(path), source);
      const next = [file + ".ts", join(file, "index.ts"), file].find(candidate => /\.(ts|css)$/.test(candidate) && existsSync(candidate));
      if (next) visit(next);
    }
  };
  visit(join(__dirname, "main.ts"));
  const css = sheets.join("\n");
  const using = [...css.matchAll(/([^{}]+)\{[^{}]*\dcq(?:[iwhb]|min|max)\b[^{}]*\}/gi)].map(rule => rule[1].trim());
  const independent = /^(?:\.desktop-panel\[data-expanded\]|\.desktop-bar$|\.host-browser-tab$|(?:\.mb-preset-slime )?\.slime-surface$)/;
  expect(css).toMatch(/\.av\.mb-av\.mb-av-slime \{[^}]*width: round\(var\(--av\), 1px\); height: round\(var\(--av\), 1px\);[^}]*container-type: size;/);
  expect(using.filter(selector => !independent.test(selector)).sort()).toEqual([
    ".ra-body", ".ra-body", ".au-room-pane .ra-body > .chat-message:not(:has(> .rich-block, .message-table)) > .ans-line > .ans",
    ".ans:has(> .message-text > .message-table > .rich-scroll:not([hidden]))", ".trip-list .trip-gallery .trip-picture, .message-events .trip-list .trip-picture",
  ].sort());
  expect(css).toContain(".thread > li[data-far] .trip-list .trip-gallery .trip-picture, .thread > li[data-far] .message-events .trip-list .trip-picture { height: 10rem; }");
  expect(css).toContain(".au-room-pane .thread > li[data-far] .ra-body > .chat-message > .ans-line > .ans { max-width: var(--pa-bw); }");
  expect(css).toContain(".thread > li[data-far] .ra-body { --reply-width: var(--pa-bw); }");
  expect(css).toContain(".thread > li[data-far] .ans:has(> .message-text > .message-table > .rich-scroll) { max-width: var(--pa-bw); }");
});

test("the stylesheet skips the layout of turns out of view only while an edge is held", () => {
  const css = readFileSync(join(__dirname, "agent.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  expect(css).toMatch(/\[data-dragging\] > \.ra-stage > \.ra-scroll > \.ra-col \.thread > li\[data-far\] \{ content-visibility: auto; contain-intrinsic-size: auto 120px; \}/);
  expect(css.match(/[^{}]*\.thread > li[^{}]*\{[^}]*content-visibility[^}]*\}/g)?.map(rule => rule.trim())).toEqual([
    "[data-dragging] > .ra-stage > .ra-scroll > .ra-col .thread > li[data-far] { content-visibility: auto; contain-intrinsic-size: auto 120px; }",
  ]);
});

test("the stylesheet gives the column, the composer and the draft no place of their own while an edge is dragged: they keep their centring rule and ease nowhere", () => {
  const css = readFileSync(join(__dirname, "agent.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const held = css.match(/[^{}]*\[data-dragging\][^{}]*\{[^}]*\}/g) ?? [];
  expect(held.map(rule => rule.trim())).toEqual([
    "[data-dragging] > .ra-stage > .ra-scroll > .ra-col .thread > li[data-far] { content-visibility: auto; contain-intrinsic-size: auto 120px; }",
  ]);
  expect(css).not.toMatch(/--drag-lead|--drag-w|\[data-settling\] > \.ra-stage|data-stepping|--step-r/);
  expect(css).toMatch(/\.page-agent \.ra-col, \.page-agent \.ra-dock > \.composer, [^{]*\{ margin-inline: var\(--col-lead\) 0; \}/);
});

test("the thread fades out above the composer in every conversation and is gone at its top edge, by the scroll area's own mask and never by a band of the dock, and a thread at its end rests clear of the fade (R-UI-193)", () => {
  const sheets = readdirSync(__dirname).filter(name => name.endsWith(".css")).map(name => ({ name, css: readFileSync(join(__dirname, name), "utf8").replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "") }));
  const css = sheets.find(sheet => sheet.name === "agent.css")!.css;
  expect(css).toMatch(/\n\.ra-stage \{[^}]*position: relative;/);
  const scroll = css.match(/\n\.ra-scroll \{([^}]*)\}/)![1];
  expect(scroll).toContain("--ra-foot: 62px; --ra-fade: 46px; --ra-lead-fade: 0px");
  expect(scroll).toContain("margin-bottom: var(--pa-dock-bottom); padding: var(--sp-1) var(--pa-dock-x) calc(var(--ra-dock, 0px) + var(--ra-foot))");
  expect(scroll).toContain("scroll-padding-bottom: calc(var(--ra-dock, 0px) + var(--ra-fade)); mask-image: linear-gradient(to bottom, transparent var(--ra-lead-from, 0px), var(--text) var(--ra-lead-fade), var(--text) calc(100% - var(--ra-dock, 0px) - var(--ra-fade)), transparent calc(100% - var(--ra-dock, 0px)))");
  expect(sheets.find(sheet => sheet.name === "conversations.css")!.css).toContain(".mb-chat .ra-scroll { --ra-lead-fade: calc(var(--row-lead) + var(--sp-2)); padding-top: calc(var(--row-lead) + var(--find-room, 0px)); scroll-padding-top: calc(var(--ra-lead-fade) + var(--find-room, 0px)); }");
  expect(sheets.find(sheet => sheet.name === "proactive.css")!.css).toContain("> .ra-stage:not(:has(> .pending-questions:not([hidden]))) > .ra-scroll { --ra-lead-from: calc(var(--row-lead) - var(--sp-5) + var(--sp-1)); --ra-lead-fade: var(--row-lead); }");
  expect(css).toContain("\n.ra-dock { position: absolute; inset-inline: 0; bottom: var(--pa-dock-bottom); z-index: 2; padding: 0 var(--pa-dock-x); pointer-events: none; }");
  expect(css).toContain("\n.ra-dock > * { pointer-events: auto; }");
  const short = css.match(/@media \(max-height: 700px\) \{([\s\S]*?)\n\}/)![1];
  expect(short).toContain(".ra-scroll { --ra-foot: 44px; --ra-fade: 40px; }");
  expect(short).toContain(".ra-stage, .room-side-thread { --pa-dock-bottom: var(--sp-3); }");
  expect(sheets.find(sheet => sheet.name === "page-view.css")!.css).toMatch(/\.ra-stage\.is-page > \.ra-dock \{ grid-area: 2 \/ 1; position: relative; bottom: auto;/);
  for (const { name, css: sheet } of sheets) {
    for (const [, selector, body] of sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const where = `${name}: ${selector.trim()}`;
      if (/\.ra-dock\s*$/.test(selector)) expect(body, where).not.toMatch(/padding-top:(?!\s*0[;\s])|padding:(?!\s*0\s)|background(-color)?:(?!\s*none)|backdrop-filter|box-shadow|border(-top)?:/);
      if (/\.ra-scroll\s*$/.test(selector) && /mask|clip-path/.test(body)) expect(where).toBe("agent.css: .ra-scroll");
      if (/\.ra-dock\b[^,]*\.composer\s*$/.test(selector) && /margin(-inline)?:/.test(body)) expect(name, where).toBe("agent.css");
    }
  }
});

test("a list standing in the thread's place is not sent to its end when the width changes", () => {
  let notify: () => void = () => {};
  vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { notify = callback; } observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => { run(); return 1; });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const view = { width: 800, client: 600, height: 600, top: 0 };
  const page = document.createElement("div"), scroller = document.createElement("div");
  page.append(scroller); document.body.append(page);
  Object.defineProperties(scroller, {
    clientWidth: { configurable: true, get: () => view.width },
    clientHeight: { configurable: true, get: () => view.client },
    scrollHeight: { configurable: true, get: () => view.height },
    scrollTop: { configurable: true, get: () => view.top, set: (value: number) => { view.top = Math.max(0, Math.min(value, view.height - view.client)); } },
  });
  scroller.getBoundingClientRect = () => ({ top: 0 } as DOMRect);
  keepReadingPlace(scroller, ".item");
  page.dataset.rzView = "library";
  Object.assign(view, { width: 784, height: 1400 });
  notify();
  expect(scroller.scrollTop).toBe(0);
  delete page.dataset.rzView;
  view.width = 800;
  notify();
  expect(scroller.scrollTop).toBe(800);
  page.remove();
});

test("scroll events keep only the turn until rest, then a resize holds the new character", () => {
  vi.useFakeTimers();
  const frames: (() => void)[] = [];
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const scroll = document.createElement("div"), at = textIn(scroll, 17000);
  const stop = keepReadingPlace(scroll, ".item", 4, false);
  const reads = vi.mocked(document.createRange);
  reads.mockClear();
  try {
    for (let i = 1; i <= 100; i++) {
      scroll.scrollTop = i * 20;
      scroll.dispatchEvent(new Event("scroll"));
      vi.advanceTimersByTime(16);
    }
    at.model.base += 35;
    at.model.perLine = 15;
    at.model.col = 450;
    at.fire();
    frame(frames);
    expect(scroll.scrollTop).toBe(2035);
    expect(reads).not.toHaveBeenCalled();
    vi.advanceTimersByTime(SETTLE_MS);
    expect(reads).toHaveBeenCalledTimes(2);
    const position = 95 * 15;
    const top = at.topOf(position);
    at.model.col = 360;
    at.model.perLine = 12;
    at.fire();
    frame(frames);
    expect(at.topOf(position)).toBe(top);
    reads.mockClear();
    scroll.scrollTop += 500;
    scroll.dispatchEvent(new Event("scroll"));
    scroll.dispatchEvent(new Event("scrollend"));
    vi.advanceTimersByTime(SETTLE_MS);
    expect(reads).toHaveBeenCalledTimes(2);
    reads.mockClear();
    scroll.scrollTop += 40;
    scroll.dispatchEvent(new Event("scroll"));
    stop();
    vi.advanceTimersByTime(SETTLE_MS);
    expect(reads).not.toHaveBeenCalled();
  } finally { stop(); scroll.remove(); vi.restoreAllMocks(); }
});

test("an edge pressed during a scroll reads its own line before the scroll rests", () => {
  vi.useFakeTimers();
  const scroll = document.createElement("div"), at = textIn(scroll);
  const stop = keepReadingPlace(scroll, ".item", 4, false);
  scroll.scrollTop = 760;
  scroll.dispatchEvent(new Event("scroll"));
  const release = followLines();
  at.model.perLine = 13;
  at.model.col = 390;
  at.fire();
  expect(at.topOf(660)).toBe(0);
  release();
  stop();
  scroll.remove();
  vi.restoreAllMocks();
});

test("a reply or a new search mark at the same scroll position refreshes the rested line", async () => {
  vi.useFakeTimers();
  const scroll = document.createElement("div"), at = textIn(scroll);
  scroll.scrollTop = 500;
  const stop = keepReadingPlace(scroll, ".item", 4, false);
  at.model.base += 100;
  at.column.querySelector(".item")!.append(document.createElement("mark"));
  await Promise.resolve();
  vi.advanceTimersByTime(SETTLE_MS);
  at.model.perLine = 12;
  at.model.col = 360;
  at.fire();
  expect(at.topOf(300)).toBe(0);
  stop();
  scroll.remove();
  vi.restoreAllMocks();
});

test("scrolling with an edge held restores the new view and keeps its line through movement and release", () => {
  const run = settling(100);
  const { turns, scroller } = run.at;
  try {
    expect(turns[80].hasAttribute("data-far")).toBe(true);
    run.at.scrollTo(-80 * 300);
    scroller.scrollTop = 760;
    scroller.dispatchEvent(new Event("scroll"));
    expect(turns[80].hasAttribute("data-far")).toBe(false);
    run.at.move(-80 * 300);
    expect(scroller.scrollTop).toBe(760);
    run.letGo();
    while (run.frames.length) run.frames.shift()!(0);
    expect(scroller.scrollTop).toBe(760);
  } finally { run.dispose(); run.at.pane.remove(); vi.restoreAllMocks(); }
});

test("a scroll reported at the position written by the edge leaves its original character held", () => {
  const scroll = document.createElement("div"), at = textIn(scroll);
  scroll.scrollTop = 760;
  const stop = keepReadingPlace(scroll, ".item", 4, false);
  const release = followLines();
  try {
    for (const width of [17, 12, 19]) {
      at.model.perLine = width;
      at.model.col = width * 30;
      at.fire();
      expect(at.topOf(660)).toBe(0);
      scroll.dispatchEvent(new Event("scroll"));
    }
    scroll.scrollTop = 500;
    scroll.dispatchEvent(new Event("scroll"));
    at.model.perLine = 13;
    at.model.col = 390;
    at.fire();
    expect(at.topOf(380)).toBe(0);
    release();
    expect(at.topOf(380)).toBe(0);
  } finally { stop(); scroll.remove(); vi.restoreAllMocks(); }
});

test("a picture filling the view keeps the visible turn at its distance and leaves the drag cancellable", () => {
  const at = scrollerAt(1200);
  const pane = paneOf(at.scroller);
  at.scroller.innerHTML = '<div class="ra-col"><ol class="thread"><li><img></li><li></li></ol></div>';
  const [picture, below] = at.scroller.querySelectorAll("li");
  at.scroller.firstElementChild!.getBoundingClientRect = () => new DOMRect(0, 0, at.view.width, at.view.height);
  let start = 900;
  picture.getBoundingClientRect = () => new DOMRect(0, start - at.view.top, 600, 1400);
  below.getBoundingClientRect = () => new DOMRect(0, start + 2000 - at.view.top, 600, 200);
  at.scroller.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  const stop = keepReadingPlace(at.scroller, ".thread > li", 4, false);
  const cancel = vi.fn();
  const release = followLines(cancel);
  try {
    expect(below.hasAttribute("data-far")).toBe(true);
    start += 90;
    at.view.width -= 40;
    at.notify();
    expect(picture.getBoundingClientRect().top).toBe(-300);
    stop.cancel();
    expect(cancel).toHaveBeenCalledOnce();
    expect(clean({ pane, turns: [picture, below] })).toBe(true);
    release();
    expect(cancel).toHaveBeenCalledOnce();
  } finally { stop(); pane.remove(); }
});

test.each(["hidden", "clip", "auto", "scroll"])("a line outside an ancestor with overflow %s cannot stand for the visible reply", overflow => {
  const scroller = document.createElement("div");
  scroller.innerHTML = '<li><div><span>Folded</span></div><pre>Sideways</pre><p>Reply</p></li>';
  document.body.append(scroller);
  const turn = scroller.querySelector("li")!;
  const fold = turn.querySelector("div")!, code = turn.querySelector("pre")!;
  scroller.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400);
  turn.getBoundingClientRect = () => new DOMRect(0, -300, 600, 700);
  fold.style.overflow = overflow;
  code.style.overflowX = overflow;
  fold.getBoundingClientRect = () => new DOMRect(0, -200, 600, 160);
  code.getBoundingClientRect = () => new DOMRect(50, 0, 200, 60);
  let text: Node, offset = 0, left = -100;
  vi.spyOn(document, "createRange").mockReturnValue({
    setStart(node: Node, at: number) { text = node; offset = at; }, setEnd() {},
    getBoundingClientRect: () => text.parentElement === code ? new DOMRect(left + offset * 10, 24, 10, 20) : new DOMRect(0, text.parentElement === fold.firstChild ? 4 : 64, 10, 20),
  } as unknown as Range);
  try {
    expect(readLine(scroller, "li")?.text.data).toBe("Reply");
    left = 10;
    expect(readLine(scroller, "li")).toMatchObject({ offset: 4, position: 10 });
  } finally { scroller.remove(); vi.restoreAllMocks(); }
});

test("finding a line deep in a 17000 pixel reply reads only candidate characters and their clipping boxes", () => {
  const scroll = document.createElement("div"), at = textIn(scroll, 17000);
  scroll.scrollTop = 16000;
  const range = document.createRange();
  const boxes = vi.spyOn(range, "getBoundingClientRect");
  const lines = vi.spyOn(range, "getClientRects");
  vi.mocked(document.createRange).mockReturnValue(range);
  const styles = vi.spyOn(window, "getComputedStyle");
  try {
    expect(readLine(scroll, ".item")?.offset).toBe(15900);
    expect(boxes.mock.calls.length).toBeLessThanOrEqual(18);
    expect(lines).not.toHaveBeenCalled();
    expect(styles.mock.calls.length).toBeLessThanOrEqual(2);
  } finally { at.column.parentElement!.remove(); vi.restoreAllMocks(); }
});

test.each([false, true])("forty movements across a hundred turns read only the changed neighbourhood when wrapping is %s", wraps => {
  const at = longThread(100);
  at.resize(768);
  const stop = keepReadingPlace(at.scroller, ".item", 4, false);
  const release = followLines();
  let reads = 0, writes = 0, afterWrite = 0;
  const count = () => { reads++; if (writes) afterWrite++; };
  for (const turn of at.turns) {
    const box = turn.getBoundingClientRect;
    turn.getBoundingClientRect = () => { count(); return box(); };
    const toggle = turn.toggleAttribute.bind(turn);
    turn.toggleAttribute = (name, force) => { writes++; return toggle(name, force); };
  }
  const column = at.scroller.querySelector<HTMLElement>(".ra-col")!;
  const box = column.getBoundingClientRect;
  column.getBoundingClientRect = () => { if (writes) afterWrite++; return box(); };
  const measure = vi.fn();
  at.scroller.addEventListener("conversation-measure", measure);
  try {
    for (let step = 1; step <= 40; step++) {
      writes = 0;
      if (wraps) at.scrollTo(-5000 + step * 15);
      at.resize(wraps ? 768 - step : 768);
    }
    expect(reads).toBeLessThanOrEqual(wraps ? 600 : 0);
    expect(afterWrite).toBe(0);
    expect(measure).toHaveBeenCalledTimes(wraps ? 40 : 0);
  } finally { stop(); release(); at.pane.remove(); vi.restoreAllMocks(); }
});

test("the held margin stays in CSS pixels when the display scale changes during a drag", () => {
  setPixelGrid(1.4);
  const scroll = document.createElement("div"), at = textIn(scroll);
  let top = 160, scale = 1.4;
  const layout = () => { at.model.top = Math.floor(top * scale) / scale - (parseFloat(at.column.style.marginTop) || 0); };
  Object.defineProperty(scroll, "scrollTop", { get: () => top, set: value => { top = Math.trunc(value); layout(); } });
  layout();
  const stop = keepReadingPlace(scroll, ".item", 4, false);
  const release = followLines();
  try {
    at.model.base -= 2 / scale;
    at.model.col--;
    at.fire();
    expect(parseFloat(at.column.style.marginTop)).toBeCloseTo(2 / scale);
    for (scale of [2.8, 1.25, 1.4]) {
      layout();
      setPixelGrid(scale);
      layout();
      expect(Math.round(at.topOf(60) * scale) + 0).toBe(0);
      at.model.base += 0.6;
      at.model.col--;
      at.fire();
      layout();
      expect(Math.round(at.topOf(60) * scale) + 0).toBe(0);
    }
    release();
    layout();
    expect(Math.round(at.topOf(60) * scale) + 0).toBe(0);
  } finally { stop(); scroll.remove(); setPixelGrid(1); vi.restoreAllMocks(); }
});

test.each(["side-edge", "det-edge"])("keyboard changes on the %s restore all turns before resizing", edgeName => {
  for (const key of ["ArrowLeft", "ArrowRight", "Enter", " "]) {
    const run = settling();
    run.letGo();
    const edge = document.body.appendChild(document.createElement("div"));
    edge.className = edgeName;
    edge.tabIndex = 0;
    edge.focus();
    let ready = false;
    edge.addEventListener("keydown", () => { ready = clean(run.at) && !run.frames.length; });
    try {
      expect(clean(run.at)).toBe(false);
      edge.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      expect(ready, key).toBe(true);
    } finally { run.dispose(); edge.remove(); run.at.pane.remove(); vi.restoreAllMocks(); }
  }
});
