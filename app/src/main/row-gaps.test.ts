/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const sheets = readdirSync(import.meta.dirname).filter(name => name.endsWith(".css")).map(name => readFileSync(join(import.meta.dirname, name), "utf8").replace(/\/\*[\s\S]*?\*\//g, "")).join("\n");
const hit = /\n:where\(([^\n]*)\)::before \{ ([^}]*) \}/.exec(sheets)!;

test("every list with a gap between its rows gives the gap to the row under it", () => {
  const spaced = [...sheets.matchAll(/(?:^|\n)([^\n{}]+?) \{[^}\n]*?(?<![\w-])(?:row-gap|gap|margin-top): var\(--(?:menu|hit)-gap\)/g)].map(found => found[1]!).filter(selector => !/-reactions$|reaction-bar$/.test(selector));
  expect(spaced.length).toBeGreaterThan(9);
  const lists = spaced.map(selector => /\.account-window|\.menu > button/.exec(selector)?.[0] ?? selector.match(/\.[a-z][\w-]*/g)!.slice(-1)[0]!);
  for (const list of lists) expect(hit[1], list).toContain(list);
});

test("closing the gap for the pointer changes nothing that is drawn", () => {
  expect(hit[2]).toBe('content: ""; position: absolute; inset: calc(-1 * var(--hit-gap, var(--menu-gap))) 0 100%;');
  expect(sheets).toContain(`:where(${hit[1]}) { position: relative; }`);
});
