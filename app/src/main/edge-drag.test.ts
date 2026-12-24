// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AppContext } from "./types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke, convertFileSrc: (path: string) => path, Channel: class { onmessage = null; } }));

import { createMembers } from "./members-shell";
import { createSidebar } from "./sidebar";

const at = (left: number, width: number): DOMRect => ({ left, right: left + width, width, top: 0, bottom: 900, height: 900, x: left, y: 0, toJSON() {} }) as DOMRect;
const press = (edge: HTMLElement, type: string, x: number): void => { edge.dispatchEvent(new PointerEvent(type, { button: 0, pointerId: 1, clientX: x, bubbles: true })); };
const steps = (from: number, to: number): number[] => Array.from({ length: Math.abs(to - from) }, (_, i) => from + Math.sign(to - from) * (i + 1));

beforeEach(() => {
  invoke.mockReset().mockRejectedValue(new Error("offline"));
  localStorage.clear();
  document.documentElement.removeAttribute("data-sidebar-collapsed");
  document.body.innerHTML = '<div class="window-chrome" id="window-chrome"></div><nav id="nav"></nav><main id="main"></main>';
});
afterEach(() => { document.body.innerHTML = ""; document.body.removeAttribute("style"); localStorage.clear(); vi.unstubAllGlobals(); });

function widths(edge: HTMLElement, read: () => string, from: number, path: number[]): number[] {
  edge.setPointerCapture = vi.fn(); edge.hasPointerCapture = () => true; edge.releasePointerCapture = vi.fn();
  press(edge, "pointerdown", from);
  const seen = path.map(x => { press(edge, "pointermove", x); return parseFloat(read()); });
  press(edge, "pointerup", path[path.length - 1]!);
  return seen;
}

test("the list's edge stays under the pointer where it was taken and gives the list even widths only, so what is centred beside it moves by whole pixels", () => {
  const nav = document.getElementById("nav")!, column = document.createElement("aside");
  column.innerHTML = '<div class="mb-top"><button data-col="search"></button><button data-col="add"></button></div>';
  createSidebar(nav, column);
  const edge = nav.querySelector<HTMLElement>(".side-edge")!;
  edge.getBoundingClientRect = () => at(274, 6);
  const seen = widths(edge, () => document.body.style.getPropertyValue("--side-live"), 276, [...steps(276, 341), ...steps(341, 276)]);
  expect(seen.filter(width => width % 2)).toEqual([]);
  expect([Math.min(...seen), Math.max(...seen), seen[seen.length - 1]]).toEqual([280, 346, 280]);
  steps(276, 341).forEach((x, i) => expect(Math.abs(seen[i]! - (x + 4))).toBeLessThanOrEqual(1));
});

test("the details panel's edge does the same, in a window of any width and up to the widest it can be", async () => {
  vi.stubGlobal("innerWidth", 1111);
  const shell = createMembers({ app: { onEvent: () => () => {}, go: vi.fn() } as unknown as AppContext, onSelect: () => {}, visible: () => true });
  const page = document.createElement("div"); page.append(shell.details); document.body.append(page);
  const edge = shell.details.querySelector<HTMLElement>(":scope > .det-edge")!;
  shell.details.getBoundingClientRect = () => at(791, 320);
  edge.getBoundingClientRect = () => at(791, 6);
  const seen = widths(edge, () => shell.details.style.getPropertyValue("--panel-live"), 795, steps(795, 100));
  expect(seen.filter(width => width % 2)).toEqual([]);
  expect(seen[0]).toBeGreaterThanOrEqual(320);
  expect(seen).toEqual([...seen].sort((a, b) => a - b));
  expect(seen[seen.length - 1]).toBe(666);
  shell.hide();
});

test("a reply, its cards and an owner's bubble are whole pixels wide at every width of the conversation", () => {
  const agent = readFileSync("src/main/agent.css", "utf8").replace(/\r\n/g, "\n");
  const block = /@supports \(margin-left: round\(down, 1px, 1px\)\) \{([\s\S]*?)\n\}/.exec(agent)?.[1] ?? "";
  expect(block).toContain(".ra { --reply-limit: round(down, 88% + var(--px-slack), var(--px)); max-width: var(--reply-limit); }");
  const peers = readFileSync("src/main/conversations.css", "utf8").replace(/\r\n/g, "\n");
  expect(peers).toMatch(/\.page-agent \.tn\.peer-line > \.ra \{[^}]*max-width: var\(--reply-limit, 88%\);/);
  expect(peers).toMatch(/\.page-agent \.tn > \.ra \{[^}]*max-width: 100%;/);
  expect(block).toContain(".ra-body { --reply-width: round(down, min(var(--pa-bw), 88cqi, 100cqi - 82px) + var(--px-slack), var(--px)); }");
  expect(block).toContain(".bubble, .owner-message { max-width: round(down, min(var(--pa-bw), 88%, 100% - 82px) + var(--px-slack), var(--px)); }");
});
