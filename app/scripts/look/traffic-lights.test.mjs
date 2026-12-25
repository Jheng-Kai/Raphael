// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { ZOOM_MAX, ZOOM_MIN } from "../../src/main/window-zoom";
import { coveredByTrafficLights, trafficLights } from "./traffic-lights.mjs";

const app = resolve(import.meta.dirname, "../..");
const lights = trafficLights(app), air = 4;
const sheet = file => readFileSync(join(app, "src/main", file), "utf8");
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

test("on a Mac Raphael's entry stands just below the window's own buttons, in the list and on the rail and at every page zoom, and is back in the top row in full screen, where macOS takes them away", () => {
  const mac = ':root[data-platform="macos"]:not([data-window-fullscreen]) .side .mb-top';
  const [above, , below = above] = pixels(value(rule(sidebar, ".side .mb-top"), "padding")), [strip] = pixels("var(--window-controls-height)");
  const row = rule(entries, mac), topAt = zoom => (above + strip / zoom) * zoom;
  expect(value(row, "--entry-drop")).toBe("calc(var(--window-controls-height) / var(--page-zoom, 1))");
  expect(value(row, "padding-bottom")).toBe(`calc(${below}px + var(--entry-drop))`);
  expect(value(rule(entries, `${mac} .rz-entry`), "translate")).toBe("0 var(--entry-drop)");
  for (const zoom of [ZOOM_MIN, 0.8, 1, 1.5, ZOOM_MAX]) expect(topAt(zoom), `page zoom ${zoom}`).toBeGreaterThan(lights.bottom);
  expect(topAt(1)).toBeGreaterThanOrEqual(lights.bottom + air);
  expect(topAt(1)).toBeLessThanOrEqual(lights.bottom + 2 * air);
  expect(`${sidebar}\n${entries}`.split("\n").filter(line => line.includes('data-platform="macos"') && line.includes(".mb-top"))).toHaveLength(2);
  expect(sheet("main.ts")).toContain('document.documentElement.toggleAttribute("data-window-fullscreen", fullscreen);');
});
