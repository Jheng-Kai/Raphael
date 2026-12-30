import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";

const styles = readFileSync(resolve(import.meta.dirname, "styles.css"), "utf8");
const pages = readFileSync(resolve(import.meta.dirname, "../../../core/src/raphael_core/agent/pages.py"), "utf8");
const tokens = (block: string): Record<string, string> => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, key, value]) => [key!, value!.trim()]));
const light = tokens(styles.match(/:root\s*\{([\s\S]*?)\n\}/)![1]!);
const dark = { ...light, ...tokens(styles.match(/:root\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)![1]!) };
const hexes = (text: string): string[] => [...text.matchAll(/"(#[0-9a-f]{6})"/gi)].map(([, hex]) => hex!.toLowerCase());

test("an HTML page gets the window's own theme words and chart colours, in both themes", () => {
  const names = ["content", "panel", "text", "text-2", "text-3", "line", "accent", "on-accent", "link", "ok", "warn", "err"];
  const given = pages.match(/zip\(\(([^)]*)\)/)![1]!.match(/"[^"]+"/g)!.map(word => word.slice(1, -1));
  expect(given).toEqual(["bg", "surface", "fg", "fg-2", "muted", "line", "accent", "on-accent", "link", "ok", "warn", "err"]);
  for (const [theme, palette] of [["light", light], ["dark", dark]] as const) {
    const colours = hexes(pages.match(new RegExp(`\\("${theme}", \\(([^)]*)\\)\\)`))![1]!);
    expect(colours, theme).toEqual(names.map(name => palette[name]!.replace(/^var\(--([\w-]+)\)$/, (_, key) => palette[key]!).toLowerCase()));
    const charts = hexes(pages.match(new RegExp(`"${theme}": \\(([^)]*)\\)`))![1]!);
    expect(charts, theme).toEqual(Array.from({ length: 8 }, (_, index) => palette[`chart-${index + 1}`]!.toLowerCase()));
  }
  const face = pages.match(/FONT = '([^']+)'/)![1]!.split(",");
  expect(face).toEqual(light.ui!.split(",").map(name => name.trim()));
});

test("the base style of an HTML page reads only the theme words the page is given, so it follows the owner's theme in both", () => {
  const base = readFileSync(resolve(import.meta.dirname, "../../../core/src/raphael_core/agent/page_style.py"), "utf8");
  const given = new Set([...pages.match(/zip\(\(([^)]*)\)/)![1]!.match(/"[^"]+"/g)!.map(word => word.slice(1, -1)), "font"]);
  const read = new Set([...base.matchAll(/var\(--([\w-]+)/g)].map(match => match[1]!));
  const own = new Set(["tone", "pg-max", "pg-gutter"]);
  expect([...read].filter(word => !given.has(word) && !own.has(word))).toEqual([]);
  for (const word of own) expect(base, word).toContain(`--${word}:`);
  for (const word of ["fg", "fg-2", "muted", "line", "surface", "link", "warn", "ok", "bg"]) expect(read.has(word), word).toBe(true);
});
