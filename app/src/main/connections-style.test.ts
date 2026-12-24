import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const css = readFileSync(join(__dirname, "connections.css"), "utf8").replace(/\r\n/g, "\n");

test("the rows of an app page's information stand the card's padding in from both edges", () => {
  expect(css.split("\n").filter((line) => line.startsWith(".cs-info-row {")).pop()).toContain("padding: var(--sp-1) var(--card-pad);");
});

test("the fields of one's own server have the edge of every other field in light, and the card's edge in dark", () => {
  expect(css).toMatch(/\.cs-form :is\(\.field, \.fld \.sel\) \{[^}]*border: var\(--hair\) solid light-dark\(var\(--field-edge\), var\(--tile-edge\)\);/);
});
