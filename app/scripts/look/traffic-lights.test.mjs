// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { leastListWidth } from "../../src/main/pane-widths";
import { ZOOM_MAX, ZOOM_MIN } from "../../src/main/window-zoom";
import { coveredByTrafficLights, trafficLights } from "./traffic-lights.mjs";

const app = resolve(import.meta.dirname, "../..");
const lights = trafficLights(app), air = 4;
const sheet = file => readFileSync(join(app, "src/main", file), "utf8").replace(/\r\n/g, "\n");
const styles = sheet("styles.css"), sidebar = sheet("sidebar.css"), entries = sheet("proactive.css");
const rule = (css, selector) => {
  const found = css.split("\n").filter(line => line.startsWith(`${selector} {`));
  expect(found, selector).toHaveLength(1);
  return found[0];
};
const pixels = text => [...text.replace(/var\((--[\w-]+)\)/g, (_, name) => styles.match(new RegExp(`${name}: (\\d+px)`))[1]).matchAll(/(\d+)px/g)].map(match => Number(match[1]));
const value = (body, property) => body.match(new RegExp(`[ ;]${property}: ([^;]+);`))[1];

afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

test("the Mac buttons' place holds both looks macOS gives them: 20 px apart and lower in a release, 23 px apart in a build with a newer SDK", () => {
  const config = JSON.parse(readFileSync(join(app, "src-tauri/tauri.macos.conf.json"), "utf8"));
  const { x, y } = config.app.windows.find(window => window.label === "main").trafficLightPosition;
  expect({ x, y }).toEqual({ x: 20, y: 27 });
  for (const [step, top, height] of [[20, 21, 16], [23, 18, 14]]) {
    expect(lights.left).toBeLessThanOrEqual(x);
    expect(lights.right).toBeGreaterThanOrEqual(x + 2 * step + 14);
    expect(lights.top).toBeLessThanOrEqual(top);
    expect(lights.bottom).toBeGreaterThanOrEqual(top + height);
  }
});

test("a button or a word under the Mac buttons is found, and the window's empty strip or a row below them is not", () => {
  document.body.innerHTML = '<div class="strip"><button class="entry">Raphael</button><p class="word">Raphael</p></div>';
  const [strip, entry, word] = [".strip", ".entry", ".word"].map(selector => document.querySelector(selector));
  let under = null, box = { left: 12, right: 268, top: 12, bottom: 52 };
  document.elementFromPoint = (x, y) => under && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom ? under : strip;
  vi.spyOn(document, "createRange").mockReturnValue({ selectNodeContents() {}, getClientRects: () => [box] });
  expect(coveredByTrafficLights(lights)).toEqual([]);
  for (const [element, name] of [[entry, "button.entry"], [word, "p.word"]]) {
    under = element; box = { ...box, top: 12, bottom: 52 };
    expect(coveredByTrafficLights(lights)).toEqual([name]);
    box = { ...box, top: 36, bottom: 76 };
    expect(coveredByTrafficLights(lights)).toEqual([name]);
    box = { ...box, top: 48, bottom: 92 };
    expect(coveredByTrafficLights(lights)).toEqual([]);
  }
});

test("on the folded rail of a Mac window Raphael's entry stands just below the window's own buttons at every page zoom, and is back at the top in full screen, where macOS takes them away", () => {
  const mac = ':root[data-platform="macos"]:not([data-window-fullscreen])[data-sidebar-collapsed] .side .mb-top';
  const [above, , below = above] = pixels(value(rule(sidebar, ".side .mb-top"), "padding")), [strip] = pixels("var(--window-controls-height)");
  const row = rule(entries, mac), topAt = zoom => (above + strip / zoom) * zoom;
  expect(value(row, "--entry-drop")).toBe("calc(var(--window-controls-height) / var(--page-zoom, 1))");
  expect(value(row, "padding-bottom")).toBe(`calc(${below}px + var(--entry-drop))`);
  expect(value(rule(entries, `${mac} .rz-entry`), "translate")).toBe("0 var(--entry-drop)");
  for (const zoom of [ZOOM_MIN, 0.8, 1, 1.5, ZOOM_MAX]) expect(topAt(zoom), `page zoom ${zoom}`).toBeGreaterThan(lights.bottom);
  expect(topAt(1)).toBeGreaterThanOrEqual(lights.bottom + air);
  expect(topAt(1)).toBeLessThanOrEqual(lights.bottom + 2 * air);
  expect(`${sidebar}\n${entries}`.split("\n").filter(line => line.includes('data-platform="macos"') && line.includes(".mb-top"))).toHaveLength(3);
  expect(sheet("main.ts")).toContain('document.documentElement.toggleAttribute("data-window-fullscreen", fullscreen);');
});

test("with the list open Raphael's button, search and the plus stand in one row whose left end stays clear of the window's own buttons at every page zoom", () => {
  const button = Number(value(rule(entries, ".side .mb-top .rz-entry"), "width").replace("px", ""));
  const tool = Number(value(rule(sidebar, ".side .btn.mb-tool"), "width").replace("px", ""));
  const gap = Number(value(rule(sidebar, ".side .mb-top"), "gap").replace("px", ""));
  const inner = parseFloat(value(rule(sidebar, ".side .mb-top"), "padding").split(" ")[1]);
  const outer = Number(styles.match(new RegExp(`${value(rule(sidebar, ".side"), "padding").split(" ")[1].slice(4, -1)}: (\\d+)px`))[1]);
  expect(button).toBe(tool);
  const root = document.documentElement;
  root.dataset.platform = "macos";
  for (const zoom of [ZOOM_MIN, 0.6, 0.8, 1, 1.5, ZOOM_MAX]) {
    root.style.setProperty("--page-zoom", String(zoom));
    const narrowest = leastListWidth(root), left = (narrowest - outer - inner - button - 2 * (tool + gap)) * zoom;
    expect(left, `page zoom ${zoom}`).toBeGreaterThanOrEqual(lights.right + 2 * air);
    expect(narrowest).toBeGreaterThanOrEqual(240);
    expect(narrowest).toBeLessThanOrEqual(400);
    if (zoom >= 1) expect(narrowest).toBe(240);
    else if (narrowest > 240) expect(left).toBeCloseTo(lights.right + 2 * air);
  }
  root.style.setProperty("--page-zoom", String(ZOOM_MIN));
  root.setAttribute("data-window-fullscreen", "");
  expect(leastListWidth(root)).toBe(240);
  root.removeAttribute("data-window-fullscreen");
  root.dataset.platform = "windows";
  expect(leastListWidth(root)).toBe(240);
  delete root.dataset.platform;
  root.style.removeProperty("--page-zoom");
});

test("with the list open its first row is under the row's own padding, and at the smallest zooms still below the window's own buttons", () => {
  const open = ':root[data-platform="macos"]:not([data-window-fullscreen]):not([data-sidebar-collapsed]) .side .mb-top';
  expect(value(rule(entries, open), "padding-bottom")).toBe("max(12px, calc((var(--window-controls-height) + var(--sp-2)) / var(--page-zoom, 1) - 48px))");
  const [above, , below = above] = pixels(value(rule(sidebar, ".side .mb-top"), "padding")), [strip] = pixels("var(--window-controls-height)"), [gap] = pixels("var(--sp-2)");
  const button = Number(value(rule(sidebar, ".side .btn.mb-tool"), "width").replace("px", ""));
  expect(above + button).toBe(48);
  for (const zoom of [ZOOM_MIN, 0.6, 0.7, 1, ZOOM_MAX]) {
    const under = Math.max(below, (strip + gap) / zoom - above - button);
    expect((above + button + under) * zoom, `page zoom ${zoom}`).toBeGreaterThan(lights.bottom);
    if (zoom >= 0.7) expect(under).toBe(below);
  }
});

test("Back and the folded conversation header clear the Mac buttons at every zoom", () => {
  const mac = ':root[data-platform="macos"]';
  const edge = value(rule(styles, mac + ":not([data-window-fullscreen])"), "--window-buttons-end");
  expect(edge).toBe(`calc(${lights.right}px / var(--page-zoom, 1) + var(--sp-3))`);
  expect(value(rule(styles, mac + " .window-chrome"), "padding-left")).toBe("var(--window-buttons-end, 0px)");
  expect(value(rule(sheet("desktop-viewer.css"), mac + " .window-chrome > .back-button"), "left")).toBe("var(--window-buttons-end, var(--sp-3))");
  expect(sheet("agent.css")).toContain("--pa-top-start: max(0px, var(--window-buttons-end, 0px) - var(--sidebar-width));");
  const [rail] = pixels(value(rule(sidebar, ":root[data-sidebar-collapsed]"), "--sidebar-width"));
  const [buttons, gap] = pixels(edge);
  for (const zoom of [0.5, 0.8, 1.4, 3]) {
    const back = buttons / zoom + gap;
    expect(back * zoom).toBeCloseTo(lights.right + gap * zoom);
    expect((rail + Math.max(gap, back - rail)) * zoom).toBeGreaterThanOrEqual(lights.right + air);
  }
});
