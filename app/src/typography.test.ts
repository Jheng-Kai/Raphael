import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const SYSTEM_STACK = '--ui: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;';

test("both windows write in the system's own interface font and bundle none", () => {
  for (const file of ["main/styles.css", "overlay/overlay.css"]) {
    const css = readFileSync(join(__dirname, file), "utf8");
    expect(css, file).toContain(SYSTEM_STACK);
    expect(css, file).not.toMatch(/@font-face|assets\/fonts|"Inter"/);
  }
  expect(existsSync(join(__dirname, "assets", "fonts"))).toBe(false);
});

test("conversation words use the interface font, Japanese its own", () => {
  const css = readFileSync(join(__dirname, "main", "styles.css"), "utf8");
  expect(css).toContain(":root { --voice: var(--ui); }");
  expect(css).toContain(':root[lang="ja"] { --voice: var(--ja); }');
  expect(css).not.toContain("--zh-sub:");
});
