// @vitest-environment happy-dom
/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { usageSubmenuHTML } from "./account-menu";
import { localListHTML } from "./local-models";
import { columnHTML } from "./member-column";
import { createSettings } from "./pages/settings";
import type { AppContext, Member } from "./types";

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

const unreached = (root: ParentNode, rows: string): Element[] => {
  const found = [...root.querySelectorAll(rows)];
  expect(found.length, rows).toBeGreaterThan(0);
  return found.filter(row => !row.matches(hit[1]!));
};

test("the rows the app draws after the first of each list are reached by the shared rule", () => {
  const settings = createSettings({ onEvent: () => () => {}, go: () => {}, device: () => ({}) } as unknown as AppContext);
  expect(unreached(settings.el, ".modal-nav .nav ~ .nav")).toEqual([]);
  const host = document.createElement("div");
  const member = (id: number): Member => ({ id, name: "Member " + id, role: "", instructions: "", avatar: "", group_id: null, model: "", tools: null, position: id, created: 0, unread: false, waiting: false, preview: "", last_at: null, hidden: id > 2 } as Member);
  const room = '<div class="au-room-row"><button type="button" class="nav mb-row">Room</button></div>';
  host.innerHTML = columnHTML({ list: { members: [0, 1, 2, 3, 4].map(member), groups: [] }, current: 0, previews: new Map(), fresh: new Set() } as unknown as Parameters<typeof columnHTML>[0], [room, room]);
  expect(unreached(host, ".mb-gclip > .mb-item ~ .mb-item > .nav")).toEqual([]);
  expect(unreached(host, ".mb-hidden-rooms > .au-room-row ~ .au-room-row > .nav")).toEqual([]);
  const model = (name: string) => ({ name, title: name, languages: [], note: "", size: 1, ready: true });
  host.innerHTML = `<div class="mc-list">${localListHTML({ models: [model("a"), model("b")], active: "a", download: null }, true)}</div>`;
  expect(unreached(host, ".lm-row ~ .lm-row > .lm-main")).toEqual([]);
  host.innerHTML = usageSubmenuHTML([0, 1].map(id => ({ id: String(id), name: "Plan", state: "status" as const, value: "ok", resetsAt: null })));
  expect(unreached(host, ".account-window ~ .account-window")).toEqual([]);
});
