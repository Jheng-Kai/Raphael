/// <reference types="node" />
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

test("the skill's text field has a visible edge in light and keeps its edge in dark", () => {
  const css = readFileSync(join(__dirname, "member-settings.css"), "utf8").replace(/\r\n/g, "\n");
  expect(css).toMatch(/^:where\(:root:not\(\[data-theme="dark"\]\) \.ms-fields\) \.ms-text \{ border-color: var\(--field-edge\); \}/m);
});
