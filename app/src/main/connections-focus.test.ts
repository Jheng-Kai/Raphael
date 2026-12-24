/// <reference types="node" />
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const css = readFileSync(join(__dirname, "connections.css"), "utf8").replace(/\r\n/g, "\n");

test("a focus ring of the apps dialog is whole: room around the chips, a marked field, an outline forced colours keep", () => {
  expect(css).toMatch(/^\.cs-chips \{[^}]*margin-top: var\(--sp-3\); clip-path: inset\(calc\(-1 \* var\(--sp-1\)\)\); \}/m);
  expect(css).toMatch(/^\.cs-form \.field:focus-within \{ border-color: var\(--line-focus\); \}/m);
  expect(css.match(/^:where\(:root\[data-keys\]\) [^{]*focus-visible[^{]*\{ box-shadow: [^;]*var\(--focus\); outline: 2px solid transparent; outline-offset: -2px; \}/gm)).toHaveLength(4);
});
