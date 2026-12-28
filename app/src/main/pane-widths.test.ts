// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AppContext } from "./types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke, convertFileSrc: (path: string) => path, Channel: class { onmessage = null; } }));

import { createMembers } from "./members-shell";
import { paneWidths } from "./pane-widths";
import { setPixelGrid } from "./pixel-grid";
import { createSidebar } from "./sidebar";

const listKey = "raphael.sidebar.width", panelKey = "raphael.panel.width";
const range = (edge: HTMLElement): number[] => ["min", "now", "max"].map(name => Number(edge.getAttribute("aria-value" + name)));
const key = (edge: HTMLElement, key: string): void => { edge.dispatchEvent(new KeyboardEvent("keydown", { key })); };
const windowWidth = (width: number): void => {
  vi.stubGlobal("innerWidth", width);
  window.dispatchEvent(new Event("resize"));
};

function mount(width: number) {
  document.body.innerHTML = '<nav id="nav"></nav><main class="page-agent"></main>';
  windowWidth(width);
  const shell = createMembers({ app: { onEvent: () => () => {}, go: vi.fn(), device: () => ({}) } as unknown as AppContext, onSelect: () => {}, visible: () => true });
  const page = document.querySelector("main")!, nav = document.querySelector("nav")!;
  page.append(shell.details);
  createSidebar(nav, shell.column);
  shell.setDetails(true);
  shell.details.getBoundingClientRect = () => ({ right: innerWidth }) as DOMRect;
  const side = nav.querySelector<HTMLElement>(".side-edge")!, panel = shell.details.querySelector<HTMLElement>(".det-edge")!;
  const shown = (): number[] => [parseFloat(document.body.style.getPropertyValue("--side-live")), parseFloat(page.style.getPropertyValue("--panel-live"))];
  for (const edge of [side, panel]) {
    edge.setPointerCapture = vi.fn();
    edge.hasPointerCapture = () => true;
    edge.releasePointerCapture = vi.fn();
  }
  return { shell, page, side, panel, shown };
}

function drag(edge: HTMLElement, from: number, to: number): void {
  for (const [type, clientX] of [["pointerdown", from], ["pointermove", to], ["pointerup", to]] as const) {
    edge.dispatchEvent(new PointerEvent(type, { button: 0, pointerId: 1, clientX }));
  }
}

beforeEach(() => {
  invoke.mockReset().mockRejectedValue(new Error("offline"));
  vi.stubGlobal("matchMedia", (query: string) => ({ get matches() { return query === "(max-width: 767px)" && innerWidth < 768; }, addEventListener: vi.fn() }));
  localStorage.clear();
});
afterEach(() => {
  document.body.replaceChildren();
  document.body.removeAttribute("style");
  document.documentElement.removeAttribute("data-sidebar-collapsed");
  document.documentElement.removeAttribute("data-sidebar-narrow");
  setPixelGrid(1);
  vi.unstubAllGlobals();
});

test("both edges restore their exact screen pixels after a drag and still read whole widths", () => {
  for (const [scale, list, details] of [[1.4, 392, 458], [1.25 * 1.25, 624, 510], [3, 842, 966]]) {
    setPixelGrid(scale);
    localStorage.setItem(listKey, "300");
    localStorage.setItem(panelKey, "320");
    const { side, panel, shown } = mount(1500);
    expect(shown()[1] * scale).toBeCloseTo(Math.round(160 * scale) * 2);
    drag(side, 300, scale === 1.5625 ? 500 : list / scale);
    drag(panel, 1180, 1500 - details / scale);
    expect(shown().map(value => Math.round(value * scale))).toEqual([list, details]);
    expect([Number(localStorage.getItem(listKey)), Number(localStorage.getItem(panelKey))]).toEqual(shown());
    const saved = shown();
    expect(mount(1500).shown()).toEqual(saved);
  }
});

test("both separators follow the space left for the conversation and restore their preferences", () => {
  localStorage.setItem(listKey, "280");
  localStorage.setItem(panelKey, "720");
  const { side, panel, page, shown } = mount(1121);
  expect(range(panel)).toEqual([300, 416, 416]);
  expect(range(side)).toEqual([240, 280, 396]);
  expect(shown()).toEqual([280, 416]);
  expect(page.hasAttribute("data-det-overlay")).toBe(false);
  windowWidth(900);
  expect(page.hasAttribute("data-det-overlay")).toBe(true);
  expect(range(panel)).toEqual([300, 540, 540]);
  expect(shown()).toEqual([280, 540]);
  windowWidth(769);
  expect(range(side)).toEqual([240, 280, 344]);
  expect(range(panel)).toEqual([300, 460, 460]);
  windowWidth(450);
  expect(range(panel)).toEqual([270, 270, 270]);
  drag(panel, 180, 179);
  expect(localStorage.getItem(panelKey)).toBe("720");
  windowWidth(1500);
  expect(shown()).toEqual([280, 720]);
  expect(range(side)).toEqual([240, 280, 400]);
  key(side, "ArrowRight");
  expect(shown()).toEqual([296, 720]);
  windowWidth(1120);
  expect(shown()).toEqual([296, 400]);
  key(panel, "ArrowRight");
  expect(shown()).toEqual([296, 384]);
  expect(localStorage.getItem(panelKey)).toBe("384");
});

test("arrow steps start at the visible list edge and a docked panel gives way first", () => {
  localStorage.setItem(listKey, "400");
  localStorage.setItem(panelKey, "500");
  const { side, panel, shell, shown } = mount(769);
  expect(shown()).toEqual([344, 408]);
  windowWidth(1120);
  expect(shown()).toEqual([396, 300]);
  shell.foldForPage();
  expect(range(side)).toEqual([240, 400, 400]);
  shell.unfoldAfterPage();
  expect(range(side)).toEqual([240, 396, 396]);
  windowWidth(769);
  key(side, "ArrowLeft");
  expect(shown()).toEqual([328, 424]);
  expect(range(panel)).toEqual([300, 424, 424]);
  expect(localStorage.getItem(listKey)).toBe("328");
  key(side, "Enter");
  expect(range(side)).toEqual([88, 88, 344]);
  key(side, "ArrowRight");
  expect(range(side)).toEqual([240, 240, 344]);
});

test("a scale change replaces both widths without changing either preference", () => {
  localStorage.setItem(listKey, "282");
  localStorage.setItem(panelKey, "322");
  const { side, panel, shown } = mount(1300);
  setPixelGrid(1.4);
  expect(shown().map(value => Math.round(value * 1.4))).toEqual([394, 450]);
  expect([range(side)[1], range(panel)[1]]).toEqual(shown());
  setPixelGrid(2);
  expect(shown()).toEqual([282, 322]);
  expect([localStorage.getItem(listKey), localStorage.getItem(panelKey)]).toEqual(["282", "322"]);
});

test("both limits snap inward on every grid even when only one more screen pixel would fit", () => {
  for (const zoom of [0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.5, 1.75, 2]) {
    for (const scale of [1, 1.25, 1.5, 2]) {
      const grid = scale * zoom;
      setPixelGrid(grid);
      for (const view of [769, 900, 1119.75, 1120, 1121, 1280, 1920]) {
        const { side, panel, overlay } = paneWidths(view, 400, 720, false, true);
        for (const width of [side.min, side.max, panel.min, panel.max]) expect(width * grid / 2).toBeCloseTo(Math.round(width * grid / 2), 8);
        expect(side.min).toBeGreaterThanOrEqual(240);
        expect(side.max).toBeLessThanOrEqual(400);
        expect(panel.min).toBeGreaterThanOrEqual(300);
        const room = Math.min(720, view * 0.6, view - side.shown - (overlay ? 16 : 424));
        expect(panel.shown).toBeLessThanOrEqual(room + 1e-8);
        expect(panel.shown + 2 / grid).toBeGreaterThan(room + 1e-8);
        expect(view - side.shown - (overlay ? 0 : panel.shown)).toBeGreaterThanOrEqual(424 - 1e-8);
      }
    }
  }
});

test("a single precision display ratio keeps a limit exactly on a pair of screen pixels", () => {
  for (const zoom of [80, 90, 100, 110, 125, 140, 150, 175, 200]) {
    for (const scale of [100, 125, 150, 200]) {
      const grid = zoom * scale / 10000;
      setPixelGrid(grid);
      const expected = paneWidths(1544, 400, 720, false, true);
      setPixelGrid(Math.fround(grid));
      expect(paneWidths(1544, 400, 720, false, true)).toEqual(expected);
    }
  }
  setPixelGrid(Math.fround(1.4));
  const { side, panel } = paneWidths(1544, 400, 720, false, true);
  expect(side).toEqual({ min: 240, shown: 400, max: 400 });
  expect(panel).toEqual({ min: 300, shown: 720, max: 720 });
  setPixelGrid(Math.fround(1.1));
  expect(paneWidths(1124, 400, 300, false, true).panel).toEqual({ min: 300, shown: 300, max: 300 });
});

test("the initial layout uses the fractional window width even before the grid is visible", () => {
  const read = vi.spyOn(document.documentElement, "getBoundingClientRect").mockReturnValue({ width: 1121.75 } as DOMRect);
  try {
    localStorage.setItem(panelKey, "720");
    const { panel } = mount(1122);
    expect(range(panel)).toEqual([300, 396, 396]);
    read.mockReturnValue({ width: 1122 } as DOMRect);
    window.dispatchEvent(new Event("resize"));
    expect(range(panel)).toEqual([300, 398, 398]);
  } finally { read.mockRestore(); }
});

test("the list folds only below 150 and opens only above 170", () => {
  const { side } = mount(1120);
  for (const [grid, grip] of [[1, 0], [0.8, 1], [0.8 * 1.5, 6], [1.4, 4]]) {
    setPixelGrid(grid);
    for (const [x, folded] of [[150, false], [149, true], [150, true], [170, true], [171, false], [170, false]] as const) {
      const right = range(side)[1];
      side.getBoundingClientRect = () => ({ width: 6, right }) as DOMRect;
      drag(side, right - grip, x - grip);
      expect(document.documentElement.hasAttribute("data-sidebar-collapsed"), `${x} at ${grid}`).toBe(folded);
      expect(range(side)[1]).toBe(folded ? 88 : 240);
    }
  }
});

test("a panel held off centre stays open at 240 and closes below it at fractional zoom", () => {
  setPixelGrid(1.4);
  const { shell, panel } = mount(1371);
  panel.getBoundingClientRect = () => ({ width: 6, left: 1371 - range(panel)[1] }) as DOMRect;
  drag(panel, 1371 - range(panel)[1] + 4, 1371 - 240 + 4);
  expect(shell.detailsOpen()).toBe(true);
  expect(range(panel)[1]).toBe(300);
  drag(panel, 1371 - 300 + 4, 1371 - 239 + 4);
  expect(shell.detailsOpen()).toBe(false);
  expect(document.querySelector(".edge-shield")).toBeNull();
});

test("a side chat keeps the Details width through opening, resizing, back and close", () => {
  setPixelGrid(1.4);
  const { shell, shown, panel } = mount(1500);
  const details = shown();
  expect(details[1] * 1.4).toBeCloseTo(422);
  windowWidth(660);
  const narrow = shown();
  windowWidth(1500);
  shell.sideChat();
  expect(shell.details.querySelector(".side-chat")).toBeTruthy();
  expect(shown()).toEqual(details);
  windowWidth(660);
  expect(shown()).toEqual(narrow);
  windowWidth(1500);
  expect(shown()).toEqual(details);
  shell.details.querySelector<HTMLButtonElement>(".side-chat .back-button")!.click();
  expect(shown()).toEqual(details);
  expect(localStorage.getItem(panelKey)).toBeNull();
  drag(panel, 1199, 1080);
  const custom = shown();
  expect(custom[1]).toBeGreaterThan(details[1]);
  shell.sideChat();
  expect(shown()).toEqual(custom);
  shell.setDetails(false);
  shell.setDetails(true);
  expect(shell.details.querySelector(".side-chat")).toBeNull();
  expect(shown()).toEqual(custom);
});

test("the unsaved panel follows the 301 px default on every grid and after clearing a drag", () => {
  const { panel, shown } = mount(1500);
  for (const [scale, pixels] of [[1, 302], [1.4, 422], [1.25, 376], [2, 602]]) {
    setPixelGrid(scale);
    expect(shown()[1] * scale).toBeCloseTo(pixels);
    expect(range(panel)[1]).toBe(shown()[1]);
    expect(localStorage.getItem(panelKey)).toBeNull();
  }
  drag(panel, 1199, 1080);
  expect(mount(1500).shown()[1]).toBe(420);
  localStorage.removeItem(panelKey);
  expect(mount(1500).shown()[1]).toBe(301);
});

test("opening narrow leaves the unfolded list at its own width and the conversation at least 424 px", () => {
  localStorage.setItem(panelKey, "720");
  document.documentElement.style.setProperty("--sidebar-width", "88px");
  try {
    const { side, panel, shown } = mount(720);
    expect(range(side)[1]).toBe(88);
    document.documentElement.style.setProperty("--sidebar-width", "300px");
    windowWidth(1120);
    expect(range(side)[1]).toBe(300);
    expect(range(panel)[1]).toBe(396);
    expect(1120 - range(side)[1] - shown()[1]).toBe(424);
    setPixelGrid(1.25);
    expect(range(side)[1]).toBe(shown()[0]);
    expect(shown()[0] * 1.25).toBeCloseTo(376);
    expect(localStorage.getItem(listKey)).toBeNull();
  } finally { document.documentElement.style.removeProperty("--sidebar-width"); }
});
