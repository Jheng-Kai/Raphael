// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { composerHTML } from "./chat-composer";
import { mountPageView } from "./page-view";

const css = readFileSync(join(__dirname, "page-view.css"), "utf8").replace(/\r\n/g, "\n");
const setUp = ["cmp-mode", "cmp-folder", "cmp-model"];
const kept = ["cmp-attach", "cmp-field", "cmp-input", "cmp-pair", "cmp-send", "cmp-voice"];

function mount() {
  document.head.insertAdjacentHTML("beforeend", `<style>${css.replace(/\/\*[\s\S]*?\*\//g, "")}</style>`);
  const pane = document.createElement("section");
  pane.className = "mb-chat";
  pane.innerHTML = `<div class="ra-stage"><div class="ra-scroll"><ol class="thread"></ol></div><div class="ra-dock"><form class="composer">${composerHTML(true)}</form></div></div>`;
  document.body.append(pane);
  const stage = pane.querySelector<HTMLElement>(".ra-stage")!;
  stage.querySelectorAll<HTMLElement>(".cmp-work").forEach(button => { button.hidden = false; });
  stage.querySelector<HTMLButtonElement>(".cmp-send")!.hidden = false;
  stage.querySelector(".cmp-model")!.innerHTML = `<button type="button" class="mp-trigger">model</button>`;
  return { stage, view: mountPageView(stage) };
}
const display = (stage: HTMLElement, name: string): string => getComputedStyle(stage.querySelector(`.${name}`)!).display;

beforeEach(() => { document.head.innerHTML = ""; });
afterEach(() => { document.body.innerHTML = ""; document.head.innerHTML = ""; });

test("an open page keeps words, microphone and Send together and hides setup controls", () => {
  const { stage, view } = mount();
  for (const name of [...setUp, ...kept]) expect(display(stage, name), name).not.toBe("none");

  view.open({ id: "p1", title: "頁面", kind: "page", leave() { } });
  expect(stage.classList.contains("is-page")).toBe(true);
  for (const name of setUp) expect(display(stage, name), `${name} is away while a page stands`).toBe("none");
  for (const name of kept) expect(display(stage, name), `${name} stays`).not.toBe("none");
  expect(css).toMatch(/\.ra-stage\.is-page > \.ra-dock \.composer \.cmp-row \{[^}]*grid-template-columns: auto minmax\(0, 1fr\) auto;/);

  view.close();
  expect(stage.classList.contains("is-page")).toBe(false);
  for (const name of [...setUp, ...kept]) expect(display(stage, name), `${name} is back`).not.toBe("none");
});

test("the one-line composer is the page's alone: the rule names only a stage with a page open, and takes away nothing else", () => {
  const rule = css.replace(/\/\*[\s\S]*?\*\//g, "").match(/\.ra-stage\.is-page > \.ra-dock \.composer :is\(([^)]*)\) \{ display: none; \}/);
  expect(rule).not.toBeNull();
  expect(rule![1]!.split(",").map(part => part.trim()).sort()).toEqual([".cmp-mode", ".cmp-model", ".cmp-work"]);
  expect(rule![1]).not.toMatch(/cmp-(attach|send|voice|pair|field|input|files|quote)/);
});

test("the page note moves above the message box only while a page is open", () => {
  const { stage, view } = mount();
  const note = stage.querySelector<HTMLElement>(".cmp-page-note")!;
  const row = stage.querySelector<HTMLElement>(".cmp-row")!;
  note.hidden = false;
  const order = (el: HTMLElement) => Number(getComputedStyle(el).order || 0);
  expect(row.nextElementSibling).toBe(note);
  expect(order(note)).toBe(order(row));
  view.open({ id: "p1", title: "Page", kind: "page", leave() { } });
  expect(order(note)).toBeLessThan(order(row));
  view.close();
  expect(order(note)).toBe(order(row));
});
