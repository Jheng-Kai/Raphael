// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { followLines, keepReadingPlace, NUDGE_PX, SETTLE_MS, SETTLING_MS } from "./reading-place";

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
  column.getBoundingClientRect = () => ({ ...rect(model.base - model.top, 400), left: model.colLeft, width: model.col } as DOMRect);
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

test("on a Mac, once a width change has settled, the view scrolls up and back in two frames, which WebKit paints afresh", () => {
  vi.useFakeTimers();
  const at = scrollerAt(3400);
  keepReadingPlace(at.scroller, ".item", 4, true);
  for (const width of [760, 700]) { at.view.width = width; at.notify(); }
  widen(at, 640);
  vi.advanceTimersByTime(SETTLE_MS - 1);
  frame(at.frames);
  expect(at.tops).toEqual([]);
  vi.advanceTimersByTime(1);
  frame(at.frames);
  expect(at.tops).toEqual([3400 - NUDGE_PX]);
  frame(at.frames);
  expect(at.tops).toEqual([3400 - NUDGE_PX, 3400]);
});

test("a view at the very top steps down instead, and a thread with nothing to scroll is left alone", () => {
  vi.useFakeTimers();
  const top = scrollerAt(0);
  keepReadingPlace(top.scroller, ".item", 4, true);
  widen(top);
  vi.advanceTimersByTime(SETTLE_MS);
  frame(top.frames); frame(top.frames);
  expect(top.tops).toEqual([NUDGE_PX, 0]);
  const short = scrollerAt(0);
  short.view.height = 600;
  keepReadingPlace(short.scroller, ".item", 4, true);
  widen(short);
  vi.advanceTimersByTime(SETTLE_MS);
  frame(short.frames); frame(short.frames);
  expect(short.tops).toEqual([]);
});

test("a view a few px short of the bottom, where its reader may have stopped on purpose, is not scrolled", () => {
  vi.useFakeTimers();
  for (const gap of [1, 2, 4]) {
    const at = scrollerAt(3400 - gap);
    keepReadingPlace(at.scroller, ".item", 4, true);
    widen(at);
    at.view.top = 3400 - gap;
    vi.advanceTimersByTime(SETTLE_MS);
    frame(at.frames); frame(at.frames);
    expect(at.tops, `${gap}`).toEqual([]);
  }
});

test("on Windows a width change never nudges the view", () => {
  vi.useFakeTimers();
  const at = scrollerAt(3400);
  keepReadingPlace(at.scroller, ".item", 4, false);
  widen(at);
  vi.advanceTimersByTime(SETTLE_MS * 4);
  frame(at.frames); frame(at.frames);
  expect(at.tops).toEqual([]);
});

test("a scroll of the person's own in the nudge's frame is not taken back", () => {
  vi.useFakeTimers();
  const at = scrollerAt(3400);
  keepReadingPlace(at.scroller, ".item", 4, true);
  widen(at);
  vi.advanceTimersByTime(SETTLE_MS);
  frame(at.frames);
  at.scroller.scrollTop = 2000;
  frame(at.frames);
  expect(at.scroller.scrollTop).toBe(2000);
});

function paneOf(scroller: HTMLElement): HTMLElement {
  const pane = document.createElement("section"), stage = document.createElement("div");
  pane.className = "mb-chat"; stage.className = "ra-stage";
  stage.append(scroller); pane.append(stage); document.body.append(pane);
  return pane;
}

test("a dragged edge keeps the column's left edge where it stood in its pane, and gives it back at the release with an ease", () => {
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
  expect(pane.style.getPropertyValue("--drag-lead")).toBe("143px");
  at.model.col = 500; at.fire();
  at.model.col = 517; at.fire();
  expect(pane.style.getPropertyValue("--drag-lead")).toBe("143px");
  letGo();
  expect(pane.dataset.dragging).toBeUndefined();
  expect(pane.style.getPropertyValue("--drag-lead")).toBe("");
  expect(pane.dataset.settling).toBe("");
  vi.advanceTimersByTime(SETTLING_MS);
  expect(pane.dataset.settling).toBeUndefined();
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
  expect(turns.map(turn => turn.style.getPropertyValue("contain-intrinsic-size"))).toEqual(["auto 310px", "auto 96px", ""]);
  letGo();
  expect(turns.map(turn => turn.style.getPropertyValue("contain-intrinsic-size"))).toEqual(["", "", ""]);
  pane.remove();
});

test("the stylesheet skips the layout of turns out of view only while an edge is held", () => {
  const css = readFileSync(join(__dirname, "agent.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  expect(css).toMatch(/\[data-dragging\] > \.ra-stage > \.ra-scroll > \.ra-col \.thread > li \{ content-visibility: auto; contain-intrinsic-size: auto 120px; \}/);
  expect(css.match(/[^{}]*\.thread > li[^{}]*\{[^}]*content-visibility[^}]*\}/g)?.length).toBe(1);
});

test("a second press before the ease has ended keeps the ease from taking the new drag's lead away", () => {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const scroller = document.createElement("div");
  scroller.className = "ra-scroll";
  const at = textIn(scroller);
  const pane = paneOf(scroller);
  at.model.top = 160; at.model.colLeft = 20;
  keepReadingPlace(scroller, ".item", 4, false);
  followLines()();
  vi.advanceTimersByTime(SETTLING_MS / 2);
  const letGo = followLines();
  expect(pane.dataset.settling).toBeUndefined();
  vi.advanceTimersByTime(SETTLING_MS);
  expect(pane.dataset.dragging).toBe("");
  expect(pane.style.getPropertyValue("--drag-lead")).toBe("20px");
  letGo();
  pane.remove();
});

test("the stylesheet keeps the column's left edge and takes the pane's width at every pixel while an edge is dragged: no grid, no centring", () => {
  const css = readFileSync(join(__dirname, "agent.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = css.match(/\[data-dragging\] > \.ra-stage > \.ra-scroll > \.ra-col,([^{]*)\{([^}]*)\}/);
  expect(rule, "a rule for the column while an edge is held").not.toBeNull();
  const selector = rule![1], body = rule![2];
  expect(selector).toContain("> .ra-dock > :is(.composer, .draft-panel)");
  expect(body).toContain("width: var(--drag-w)");
  expect(body).toContain("--drag-w: min(var(--pa-colw), max(calc(100% - var(--drag-lead, 0px)), min(100%, 360px)))");
  expect(body).toMatch(/margin-inline: min\(var\(--drag-lead, 0px\), max\(0px, calc\(100% - var\(--drag-w\)\)\)\) 0;/);
  expect(body).not.toMatch(/round\(|auto|\/ 2/);
  expect(css).not.toMatch(/data-stepping|--step-r/);
  expect(css).toMatch(/\[data-settling\] > \.ra-stage > \.ra-scroll > \.ra-col,[^{]*\{ transition: margin-inline-start 0\.2s ease-out; \}/);
});
