// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AppContext } from "./types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke, convertFileSrc: (path: string) => path, Channel: class { onmessage = null; } }));

import { mountEdge } from "./edge-drag";
import { setPixelGrid } from "./pixel-grid";
import { createMembers } from "./members-shell";
import { createSidebar } from "./sidebar";

const at = (left: number, width: number): DOMRect => ({ left, right: left + width, width, top: 0, bottom: 900, height: 900, x: left, y: 0, toJSON() {} }) as DOMRect;
const press = (edge: HTMLElement, type: string, x: number): void => { edge.dispatchEvent(new PointerEvent(type, { button: 0, pointerId: 1, clientX: x, bubbles: true })); };
const steps = (from: number, to: number): number[] => Array.from({ length: Math.abs(to - from) }, (_, i) => from + Math.sign(to - from) * (i + 1));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
  invoke.mockReset().mockRejectedValue(new Error("offline"));
  localStorage.clear();
  document.documentElement.removeAttribute("data-sidebar-collapsed");
  document.body.innerHTML = '<div class="window-chrome" id="window-chrome"></div><nav id="nav"></nav><main id="main"></main>';
});
afterEach(() => { window.dispatchEvent(new Event("blur")); vi.useRealTimers(); document.body.innerHTML = ""; setPixelGrid(1); document.body.removeAttribute("style"); localStorage.clear(); vi.unstubAllGlobals(); });

function widths(edge: HTMLElement, read: () => string, from: number, path: number[]): number[] {
  edge.setPointerCapture = vi.fn(); edge.hasPointerCapture = () => true; edge.releasePointerCapture = vi.fn();
  press(edge, "pointerdown", from);
  const seen = path.map(x => { press(edge, "pointermove", x); vi.advanceTimersToNextFrame(); return parseFloat(read()); });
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

function listEdge(): HTMLElement {
  const column = document.createElement("aside");
  column.innerHTML = '<div class="mb-top"><button data-col="search"></button><button data-col="add"></button></div>';
  const nav = document.getElementById("nav")!;
  createSidebar(nav, column);
  const edge = nav.querySelector<HTMLElement>(".side-edge")!;
  edge.setPointerCapture = vi.fn();
  edge.hasPointerCapture = () => true;
  edge.releasePointerCapture = vi.fn();
  return edge;
}

test("one frame takes the last pointer position and release saves its own position without another layout read", () => {
  const edge = listEdge(), nav = document.getElementById("nav")!;
  const read = vi.spyOn(nav, "getBoundingClientRect").mockReturnValue(at(10, 280));
  const write = vi.spyOn(document.body.style, "setProperty");
  press(edge, "pointerdown", 290);
  expect(read).toHaveBeenCalledOnce();
  for (const x of [300, 320, 330]) press(edge, "pointermove", x);
  expect(write).not.toHaveBeenCalled();
  vi.advanceTimersToNextFrame();
  expect(write.mock.calls).toEqual([["--side-live", "320px"]]);
  press(edge, "pointermove", 360);
  press(edge, "pointerup", 340);
  vi.advanceTimersToNextFrame();
  expect(write.mock.calls).toEqual([["--side-live", "320px"], ["--side-live", "330px"]]);
  expect(localStorage.getItem("raphael.sidebar.width")).toBe("330");
  expect(read).toHaveBeenCalledOnce();
  write.mockRestore();
});

test("a held edge follows the same pointer again when a wider window releases its limit", () => {
  vi.stubGlobal("innerWidth", 769);
  const edge = listEdge();
  press(edge, "pointerdown", 280);
  press(edge, "pointermove", 390);
  vi.advanceTimersToNextFrame();
  expect(edge.getAttribute("aria-valuenow")).toBe("344");
  vi.stubGlobal("innerWidth", 1000);
  window.dispatchEvent(new Event("resize"));
  vi.advanceTimersToNextFrame();
  expect(edge.getAttribute("aria-valuenow")).toBe("390");
  press(edge, "pointerup", 390);
});

test("the panel reads its fixed side only on press and after a window or grid change", () => {
  vi.stubGlobal("innerWidth", 1000);
  const shell = createMembers({ app: { onEvent: () => () => {}, go: vi.fn() } as unknown as AppContext, onSelect: () => {}, visible: () => true });
  const page = document.createElement("div"); page.append(shell.details); document.body.append(page);
  const edge = shell.details.querySelector<HTMLElement>(".det-edge")!;
  edge.setPointerCapture = vi.fn(); edge.hasPointerCapture = () => true; edge.releasePointerCapture = vi.fn();
  const read = vi.spyOn(shell.details, "getBoundingClientRect").mockReturnValue(at(680, 320));
  const nav = vi.spyOn(document.getElementById("nav")!, "getBoundingClientRect");
  const shown = (): number => parseFloat(shell.details.style.getPropertyValue("--panel-live"));
  press(edge, "pointerdown", 680);
  for (const x of [660, 640, 620]) {
    press(edge, "pointermove", x);
    vi.advanceTimersToNextFrame();
    expect(shown()).toBe(1000 - x);
  }
  expect(read).toHaveBeenCalledOnce();
  expect(nav).not.toHaveBeenCalled();
  read.mockReturnValue(at(620, 400));
  window.dispatchEvent(new Event("resize"));
  vi.advanceTimersToNextFrame();
  expect(shown()).toBe(400);
  expect(read).toHaveBeenCalledTimes(2);
  setPixelGrid(1.25);
  press(edge, "pointermove", 610);
  press(edge, "pointerup", 600);
  expect(read).toHaveBeenCalledTimes(3);
  expect(shown() * 1.25).toBeCloseTo(526);
  expect(Number(localStorage.getItem("raphael.panel.width"))).toBe(shown());
});

test("a zoom during a drag keeps the grip in screen pixels even with a move waiting for its frame", () => {
  const edge = listEdge();
  edge.getBoundingClientRect = () => at(384, 6);
  press(edge, "pointerdown", 385);
  press(edge, "pointermove", 391);
  setPixelGrid(1.5);
  vi.advanceTimersToNextFrame();
  expect(parseFloat(document.body.style.getPropertyValue("--side-live")) * 1.5).toBeCloseTo(396);
  press(edge, "pointermove", 385 / 1.5);
  press(edge, "pointerup", 385 / 1.5);
  expect(Number(localStorage.getItem("raphael.sidebar.width")) * 1.5).toBeCloseTo(390);
});

test("a press without horizontal movement leaves the default and storage alone", () => {
  const edge = listEdge();
  press(edge, "pointerdown", 280);
  press(edge, "pointermove", 280);
  press(edge, "pointerup", 280);
  vi.advanceTimersToNextFrame();
  expect(document.body.style.getPropertyValue("--side-live")).toBe("");
  expect(localStorage.getItem("raphael.sidebar.width")).toBeNull();
  expect(localStorage.getItem("raphael.sidebar.collapsed")).toBeNull();
  expect(document.querySelector(".edge-shield")).toBeNull();
});

test("only the captured pointer can move or release either edge and every exit removes the shield", () => {
  const edge = listEdge(), other = document.createElement("div");
  document.body.append(other);
  other.setPointerCapture = vi.fn();
  const unmount = mountEdge(other, { label: "Width", grow: -1, fixed: () => 1000, width: () => 320, resize: vi.fn(), done: vi.fn() });
  const second = (el: HTMLElement, type: string): void => {
    el.dispatchEvent(new PointerEvent(type, { pointerId: 2, button: 0, clientX: 400, bubbles: true }));
  };
  for (const exit of ["pointercancel", "lostpointercapture", "blur", "pointerup"]) {
    press(edge, "pointerdown", 280);
    second(edge, "pointerdown");
    second(other, "pointerdown");
    for (const type of ["pointermove", "pointercancel", "pointerup", "lostpointercapture"]) second(edge, type);
    vi.advanceTimersToNextFrame();
    expect(document.querySelectorAll(".edge-shield")).toHaveLength(1);
    expect(edge.classList.contains("is-dragging")).toBe(true);
    expect(other.setPointerCapture).not.toHaveBeenCalled();
    press(edge, "pointermove", 320);
    if (exit === "blur") window.dispatchEvent(new Event("blur"));
    else press(edge, exit, 330);
    vi.advanceTimersToNextFrame();
    expect(document.querySelector(".edge-shield, .is-dragging")).toBeNull();
    expect(localStorage.getItem("raphael.sidebar.width")).toBe(exit === "pointerup" ? "330" : null);
  }
  expect(edge.releasePointerCapture).toHaveBeenCalledTimes(4);
  unmount();
});

test("a release without a move applies its own position and keeps the grip in screen pixels", () => {
  const edge = listEdge();
  edge.getBoundingClientRect = () => at(294, 6);
  press(edge, "pointerdown", 296);
  setPixelGrid(1.25);
  press(edge, "pointerup", 296 / 1.25);
  expect(localStorage.getItem("raphael.sidebar.width")).toBeNull();
  setPixelGrid(1);
  press(edge, "pointerdown", 296);
  press(edge, "pointerup", 336);
  expect(edge.getAttribute("aria-valuenow")).toBe("340");
  expect(localStorage.getItem("raphael.sidebar.width")).toBe("340");
});
