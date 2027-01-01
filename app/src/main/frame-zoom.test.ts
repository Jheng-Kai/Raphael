// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { screenMeasured, setPageZoom } from "./frame-zoom";

const shown = (): string => document.documentElement.style.getPropertyValue("--frame-zoom");
const screen = (width: number): HTMLElement => {
  const frame = document.createElement("iframe");
  Object.defineProperty(frame, "clientWidth", { value: width });
  return frame;
};
const zoomTo = (factor: number, display = 1): void => {
  vi.stubGlobal("devicePixelRatio", factor * display);
  setPageZoom(factor);
};

beforeEach(() => { zoomTo(1.1); screenMeasured(screen(400), 440); });
afterEach(() => { vi.unstubAllGlobals(); });

test.each([[0.5, 1], [0.7, 1], [0.9, 2], [1.1, 1], [1.3, 2], [3, 1]])(
  "at page zoom %f on a %fx display a screen the zoom reaches keeps the size of its box", (factor, display) => {
    zoomTo(factor, display);
    screenMeasured(screen(400), 400 * factor * display);
    expect(shown()).toBe("1");
    screenMeasured(screen(400), 399 * factor * display);
    expect(shown()).toBe("1");
  });

test.each([[0.5, 1], [0.7, 1], [0.9, 2], [1.1, 1], [1.3, 2], [3, 1]])(
  "at page zoom %f on a %fx display a screen the zoom misses is that many times its box and stays so", (factor, display) => {
    zoomTo(factor, display);
    screenMeasured(screen(400), 400 * display);
    expect(shown()).toBe(String(factor));
    screenMeasured(screen(400 * factor), 400 * factor * display);
    expect(shown()).toBe(String(factor));
  });

test("a screen is never resized before it is measured, and a later page zoom keeps what was measured", () => {
  zoomTo(1.3);
  expect(shown()).toBe("1");
  screenMeasured(screen(400), 400);
  expect(shown()).toBe("1.3");
  zoomTo(0.7);
  expect(shown()).toBe("0.7");
  zoomTo(1);
  expect(shown()).toBe("1");
});

test("the styles know the page's zoom, whatever a screen measured", () => {
  zoomTo(0.8);
  screenMeasured(screen(400), 320);
  expect(document.documentElement.style.getPropertyValue("--page-zoom")).toBe("0.8");
  zoomTo(1);
  expect(document.documentElement.style.getPropertyValue("--page-zoom")).toBe("1");
});

test("a size that says nothing changes nothing", () => {
  zoomTo(1.3);
  for (const pixels of [0, -400, Number.NaN, Number.POSITIVE_INFINITY, "400", null, undefined]) screenMeasured(screen(400), pixels);
  screenMeasured(screen(0), 400);
  expect(shown()).toBe("1");
});

test("a screen's page tells its width in real pixels when the window asks and when its own size changes", () => {
  const source = readFileSync(resolve(__dirname, "../../../core/src/raphael_core/computer/viewer_input.py"), "utf8");
  const script = /FRAME_PRESENTATION = b"""([\s\S]*?)"""/.exec(source)![1]!;
  const heard = new Map<string, (event: unknown) => void>();
  const parent = { postMessage: vi.fn() };
  const page = { window: {}, parent, innerWidth: 400, devicePixelRatio: 1.5,
    addEventListener: (type: string, listener: (event: unknown) => void) => heard.set(type, listener) };
  new Function("page", `with (page) {${script}}`)(page);
  const told = (): unknown[] => parent.postMessage.mock.calls.map(([data]) => data);
  heard.get("message")!({ source: {}, data: { type: "raphael-desktop-measure" } });
  expect(told()).toEqual([]);
  heard.get("message")!({ source: parent, data: { type: "raphael-desktop-measure" } });
  expect(told()).toEqual([{ type: "raphael-desktop-size", pixels: 600 }]);
  page.innerWidth = 520;
  heard.get("resize")!({});
  page.devicePixelRatio = 2;
  heard.get("message")!({ source: parent, data: { type: "raphael-desktop-measure" } });
  expect(told().slice(1)).toEqual([{ type: "raphael-desktop-size", pixels: 780 }, { type: "raphael-desktop-size", pixels: 1040 }]);
});

test("Escape on a screen that is only watched is told to the window, and a key the screen takes stays there", () => {
  const source = readFileSync(resolve(__dirname, "../../../core/src/raphael_core/computer/viewer_input.py"), "utf8");
  const script = /FRAME_PRESENTATION = b"""([\s\S]*?)"""/.exec(source)![1]!;
  const heard = new Map<string, (event: unknown) => void>();
  const parent = { postMessage: vi.fn() };
  const page = { window: {}, parent, innerWidth: 400, devicePixelRatio: 1,
    addEventListener: (type: string, listener: (event: unknown) => void) => heard.set(type, listener) };
  new Function("page", `with (page) {${script}}`)(page);
  const press = (key: string, defaultPrevented = false) => {
    const event = { key, defaultPrevented, preventDefault: vi.fn() };
    heard.get("keydown")!(event);
    return event;
  };
  expect(press("Escape", true).preventDefault).not.toHaveBeenCalled();
  expect(press("a").preventDefault).not.toHaveBeenCalled();
  expect(parent.postMessage).not.toHaveBeenCalled();
  expect(press("Escape").preventDefault).toHaveBeenCalledOnce();
  expect(parent.postMessage.mock.calls).toEqual([[{ type: "raphael-desktop-escape" }, "*"]]);
});
