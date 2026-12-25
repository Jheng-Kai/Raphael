// @vitest-environment happy-dom
import { readdirSync, readFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { followPaneWidth } from "./pane-width";

test("the pane writes only when splitting the thread or crossing the snug or slim limit", async () => {
  let tell: (width: number) => void = () => {};
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: (entries: { contentRect: { width: number } }[]) => void) { tell = width => callback([{ contentRect: { width } }]); }
    observe(): void {}
    disconnect(): void {}
  });
  const pane = document.createElement("main");
  followPaneWidth(pane);
  const writes: string[] = [];
  const watch = new MutationObserver(records => { for (const _ of records) writes.push(pane.className); });
  watch.observe(pane, { attributes: true });
  for (const width of [1100, 900, 820, 819, 761, 760, 700, 601, 600, 500, 0, 640, 800, 830]) tell(width);
  await Promise.resolve();
  expect(writes).toHaveLength(6);
  expect(pane.className).toBe("");
  watch.disconnect();
  vi.unstubAllGlobals();
});

test("each limit marks the pane at that width and below it, to the pixel", () => {
  let tell: (width: number) => void = () => {};
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: (entries: { contentRect: { width: number } }[]) => void) { tell = width => callback([{ contentRect: { width } }]); }
    observe(): void {}
    disconnect(): void {}
  });
  const pane = document.createElement("main");
  followPaneWidth(pane);
  const marks = (width: number): string => { tell(width); return [...pane.classList].sort().join(" "); };
  const snug = "is-snug", slim = "is-slim is-snug";
  expect([865, 864, 863.99, 864].map(marks)).toEqual(["can-split-thread", "can-split-thread", "", "can-split-thread"]);
  expect(pane.style.getPropertyValue("--side-thread-width")).toBe("440px");
  expect([820, 819, 818, 601, 600, 599].map(marks)).toEqual(["", snug, snug, snug, slim, slim]);
  vi.unstubAllGlobals();
});

test("the main pane is not a query container, which would style the whole conversation again at every width it takes", () => {
  const sheets = readdirSync("src/main", { recursive: true, encoding: "utf8" }).filter(file => file.endsWith(".css"));
  for (const file of sheets) {
    const css = readFileSync(`src/main/${file}`, "utf8");
    expect(css, file).not.toMatch(/container(-name)?:\s*main\b/);
    expect(css, file).not.toMatch(/@container main\b/);
  }
  expect(readFileSync("src/main/main.ts", "utf8")).toContain("followPaneWidth(");
});

test("each pane limit changes a layout that uses it", () => {
  const css = (file: string) => readFileSync("src/main/" + file, "utf8").replace(/\r\n/g, "\n");
  expect(css("agent.css")).toMatch(/\.main\.can-split-thread\) \.au-room-pane\.has-side-thread > \.ra-stage:not\(\.room-side-thread\) \{ margin-right: var\(--side-thread-width\)/);
  expect(css("message-rich.css")).toMatch(/\.main\.is-snug\) \.au-room-pane [^{]+> \.message-actions\.shared-actions \{ margin-inline-start: 0; \}/);
  expect(css("styles.css")).toMatch(/\.main\.is-slim\) \.addword \.field[^{]*\{ flex: 1 1 calc\(50% - 4px\)/);
});
