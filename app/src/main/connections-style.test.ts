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

test("the chevron of the connected count ends on the edge of the list under it", () => {
  expect(css).toMatch(/\.btn\.cs-have \{[^}]*padding: 0; /);
  expect(css).toContain(".cs-have > .i { margin-inline: calc(var(--sp-2) + 1px) calc(-2px - var(--sp-1)); color: var(--text-3); }");
});
