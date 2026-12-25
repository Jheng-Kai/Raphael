// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke, convertFileSrc: (path: string) => path, Channel: class { onmessage = null; } }));

import { evenWidth, followDisplay, followWindowScale, setPixelGrid } from "./pixel-grid";
import { createSidebar } from "./sidebar";

const ZOOMS = [...Array.from({ length: 26 }, (_, i) => (5 + i) / 10), 1.25, 1.75], SCALES = [1, 1.25, 1.5, 1.75, 2];
const unit = (): number => parseFloat(document.documentElement.style.getPropertyValue("--px") || "1");
const laidOut = (px: number, grid: number): number => Math.floor(Math.fround(px * grid) * 64) / 64;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
  invoke.mockReset().mockRejectedValue(new Error("offline"));
  localStorage.clear();
  document.documentElement.removeAttribute("data-sidebar-collapsed");
  document.body.innerHTML = '<div class="window-chrome" id="window-chrome"></div><nav id="nav"></nav><main id="main"></main>';
});
afterEach(() => { window.dispatchEvent(new Event("blur")); vi.useRealTimers(); setPixelGrid(1); document.body.innerHTML = ""; document.body.removeAttribute("style"); vi.unstubAllGlobals(); });

test("at every zoom of the window and scale of the display a dragged width is an even number of the screen's own pixels", () => {
  for (const grid of new Set(ZOOMS.flatMap(zoom => SCALES.map(scale => zoom * scale)))) {
    setPixelGrid(grid);
    for (let width = 200; width <= 720; width += 0.7) {
      const pixels = laidOut(evenWidth(width), grid);
      expect(pixels % 2, `${width} at ${grid}`).toBe(0);
      expect(Math.abs(pixels - width * grid)).toBeLessThanOrEqual(1 + 1 / 64);
    }
  }
});

test("without a zoom the widths and the unit are what they were", () => {
  expect([evenWidth(299), evenWidth(300.4), evenWidth(301)]).toEqual([300, 300, 302]);
  expect(unit()).toBe(1);
});

test("the unit a column is rounded to is one pixel of the screen at every zoom and scale, and stays one after a thousand", () => {
  for (const grid of ZOOMS.flatMap(zoom => SCALES.map(scale => zoom * scale))) {
    setPixelGrid(grid);
    for (const count of [1, 7, 240, 1000]) expect(laidOut(count * unit(), grid), `${count} at ${grid}`).toBe(count);
  }
});

test("rounding down keeps exact screen pixels and drops a partial pixel on every display", () => {
  const css = readFileSync("src/main/styles.css", "utf8").replace(/\r\n/g, "\n");
  const slack = 1 / Number(/--px-slack: calc\(1px \/ (\d+)\)/.exec(css)?.[1]);
  expect(slack).toBeLessThan(1 / 64);
  for (const zoom of [80, 90, 100, 110, 125, 140, 150, 175, 200]) {
    for (const scale of [100, 125, 150, 200]) {
      setPixelGrid(zoom / 100 * (scale / 100));
      for (const width of [20, 100, 320, 640, 1000, 1280]) {
        const expected = width * zoom * scale / 10000;
        if (!Number.isInteger(expected)) continue;
        for (const asNumber of [Number, Math.fround]) {
          const down = (x: number): number => Math.floor(asNumber(asNumber(x + slack) / asNumber(unit())));
          expect(down(width), `${width} at ${zoom}% on ${scale}%`).toBe(expected);
          expect(down(width - 1 / 64)).toBe(expected - 1);
        }
      }
    }
  }
});

test("while the window is zoomed the list's edge moves in even steps and stays under the pointer", () => {
  setPixelGrid(1.4);
  const nav = document.getElementById("nav")!, column = document.createElement("aside");
  column.innerHTML = '<div class="mb-top"><button data-col="search"></button><button data-col="add"></button></div>';
  createSidebar(nav, column);
  const edge = nav.querySelector<HTMLElement>(".side-edge")!, seen: number[] = [];
  edge.setPointerCapture = vi.fn(); edge.hasPointerCapture = () => true; edge.releasePointerCapture = vi.fn();
  edge.getBoundingClientRect = () => ({ left: 274, right: 280, width: 6 }) as DOMRect;
  const press = (type: string, x: number): void => { edge.dispatchEvent(new PointerEvent(type, { button: 0, pointerId: 1, clientX: x, bubbles: true })); };
  press("pointerdown", 276);
  for (let pixel = 387; pixel <= 480; pixel++) { press("pointermove", pixel / 1.4); vi.advanceTimersToNextFrame(); seen.push(laidOut(parseFloat(document.body.style.getPropertyValue("--side-live")), 1.4)); }
  press("pointerup", 480 / 1.4);
  expect(new Set(seen.slice(1).map((width, i) => width - seen[i]!))).toEqual(new Set([0, 2]));
  seen.forEach((width, i) => expect(Math.abs(width - (387 + i + 4 * 1.4))).toBeLessThanOrEqual(1 + 1 / 64));
  expect(Number(edge.getAttribute("aria-valuenow")) * 1.4).toBeCloseTo(seen[seen.length - 1]!);
});

test("where the display carries the zoom, the unit follows the zoom and the display the window is moved to", () => {
  const asked: [string, () => void][] = [];
  const view = { devicePixelRatio: 1.25, matchMedia: (query: string) => ({ addEventListener: (_: string, heard: () => void) => asked.push([query, heard]) }) };
  followDisplay(view as unknown as Window);
  expect(unit()).toBe(0.8);
  expect(asked[0]![0]).toBe("(resolution: 1.25dppx)");
  view.devicePixelRatio = 2;
  asked[0]![1]();
  expect(unit()).toBe(0.5);
  expect(asked.map(([query]) => query)).toEqual(["(resolution: 1.25dppx)", "(resolution: 2dppx)"]);
});

test("where the page supplies zoom separately the grid keeps it while the window moves between displays", async () => {
  const onScaleChanged = vi.fn<Parameters<typeof followWindowScale>[0]["onScaleChanged"]>().mockResolvedValue(() => {});
  const zoom = followWindowScale({ scaleFactor: async () => 2, onScaleChanged });
  await Promise.resolve();
  vi.stubGlobal("devicePixelRatio", 2.8);
  zoom(1.4);
  expect(unit()).toBe(1 / 2.8);
  const change = (scaleFactor: number): void => onScaleChanged.mock.calls[0][0]({ payload: { scaleFactor } } as never);
  change(1);
  expect(unit()).toBe(1 / 1.4);
  zoom(1.25);
  change(1.5);
  expect(unit()).toBe(1 / 1.875);
  expect(onScaleChanged).toHaveBeenCalledOnce();
});

test("a late reading from the first monitor cannot undo a move to the next one", async () => {
  const onScaleChanged = vi.fn<Parameters<typeof followWindowScale>[0]["onScaleChanged"]>().mockResolvedValue(() => {});
  const zoom = followWindowScale({ scaleFactor: async () => 1, onScaleChanged });
  onScaleChanged.mock.calls[0][0]({ payload: { scaleFactor: 2 } } as never);
  zoom(1.4);
  await Promise.resolve();
  expect(unit()).toBe(1 / 2.8);
});

test("a size that says nothing changes nothing, and the window starts at one pixel to the point", () => {
  setPixelGrid(1.4);
  for (const pixels of [0, -1, Number.NaN, Infinity]) setPixelGrid(pixels);
  expect(unit()).toBe(1 / 1.4);
  const styles = readFileSync("src/main/styles.css", "utf8"), main = readFileSync("src/main/main.ts", "utf8");
  expect(styles).toContain("--px: 1px;");
  expect(main).toContain("const gridZoom = IS_MAC ? followWindowScale(getCurrentWindow()) : null;");
  expect(main).toContain("if (!gridZoom) followDisplay();");
  expect(main).toMatch(/await webview\.setZoom\(factor\);\s+if \(gridZoom\) \{ setPageZoom\(factor\); gridZoom\(factor\); \}/);
});
