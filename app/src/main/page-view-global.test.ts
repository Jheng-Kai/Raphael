// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { composerHTML } from "./chat-composer";
import { mountPageView } from "./page-view";
import { reportHTML } from "./report-page";
import type { Report } from "./types";

// R-PAGE-18: every page opens the same way, whatever it is and whoever made it. An HTML page and a report, in a member's conversation and
// in a room, fill the window behind the floating header and have the same compact pill for a composer; nothing in the stylesheets
// is keyed to the kind of page, so no kind can miss it. The stylesheets' own rules are read from the files (the test window loads none).
const read = (name: string): string => readFileSync(join(__dirname, name), "utf8");
const strip = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");
const view = strip(read("page-view.css"));

function mount(room: boolean) {
  document.head.insertAdjacentHTML("beforeend", `<style>${view}</style>`);
  const pane = document.createElement("section");
  pane.className = room ? "mb-chat au-room-pane" : "mb-chat";
  pane.innerHTML = `<header class="mb-head"><div class="mb-head-l"></div><div class="mb-head-c"></div><div class="ra-tools"></div></header><div class="ra-stage"><div class="ra-scroll"><ol class="thread"></ol></div><div class="ra-dock"><form class="composer">${composerHTML(true)}</form></div></div>`;
  document.body.append(pane);
  const stage = pane.querySelector<HTMLElement>(".ra-stage")!;
  stage.querySelectorAll<HTMLElement>(".cmp-work").forEach(button => { button.hidden = false; });
  return { pane, stage, pages: mountPageView(stage) };
}
const display = (stage: HTMLElement, name: string): string => getComputedStyle(stage.querySelector(`.${name}`)!).display;

beforeEach(() => { document.head.innerHTML = ""; });
afterEach(() => { document.body.innerHTML = ""; document.head.innerHTML = ""; });

for (const room of [false, true]) {
  for (const kind of ["page", "report"] as const) {
    test(`a ${kind} in a ${room ? "room" : "member's conversation"} takes the same full-window view and the same pill composer`, () => {
      const { pane, stage, pages } = mount(room);
      pages.open({ id: "p1", title: "頁面", kind, leave() { /* nothing to put away */ } });
      // One state, whatever the kind: the stage is a page, the pane says so, the view stands over the whole stage.
      expect(stage.classList.contains("is-page")).toBe(true);
      expect(pane.hasAttribute("data-conversation-page")).toBe(true);
      expect(stage.querySelector<HTMLElement>(":scope > .pgv")!.hidden).toBe(false);
      // The composer is the pill: the +, the words and the one button; nothing that sets the next message up.
      for (const name of ["cmp-mode", "cmp-folder", "cmp-model"]) expect(display(stage, name), name).toBe("none");
      for (const name of ["cmp-attach", "cmp-field", "cmp-pair"]) expect(display(stage, name), name).not.toBe("none");
      expect(display(stage, "cmp-bar")).toBe("contents");
      pages.close();
      expect(stage.classList.contains("is-page")).toBe(false);
      expect(display(stage, "cmp-mode")).not.toBe("none");
    });
  }
}

test("no rule of the page view, the report or the thread is keyed to the kind of page: every kind gets the same full window and the same pill", () => {
  for (const name of ["page-view.css", "report-page.css", "agent.css", "automations.css", "members.css", "conversations.css", "styles.css"]) {
    expect(strip(read(name)), `${name} must not name the page's kind`).not.toMatch(/data-page-kind|pageKind/);
  }
  // The one switch is the stage's `is-page`, which both kinds set in the one place that opens a page.
  expect(read("page-view.ts")).toMatch(/stage\.classList\.add\("is-page"\)/);
});

test("the composer over a page is a small floating pill centred over it, never the full-width bar", () => {
  expect(view).toMatch(/\.ra-stage\.is-page > \.ra-dock > :is\(\.composer, \.ask-card, \.draft-panel\) \{[^}]*width: 100%;[^}]*max-width: var\(--pgv-pill-max\);[^}]*margin-inline: auto;/);
  expect(view).not.toMatch(/\.ra-stage\.is-page > \.ra-dock[^{]*\{[^}]*max-width: var\(--(pa-colw|layout-thread-max)\)/);
  // The pill's sizes are tokens: 52 px tall, at most 660 px wide, its foot 14 px above the window's foot. It is narrower than the thread's column,
  // and the answer line over it is as wide as the pill.
  expect(read("styles.css")).toMatch(/--pgv-pill-h: 52px; --pgv-pill-max: 660px; --pgv-pill-gap: 14px;/);
  expect(view).toMatch(/\.ra-stage\.is-page > \.ra-dock \.composer \.cmp-row \{[^}]*height: var\(--pgv-pill-h\);[^}]*border-radius: var\(--r-pill\);/);
  expect(view).toMatch(/\.ra-stage\.is-page > \.ra-dock \{[^}]*padding-bottom: var\(--pgv-pill-gap\);/);
  // The +, the send and the voice button are 32 px round buttons with 20 px icons.
  expect(view).toMatch(/\.cmp-attach, \.ra-stage\.is-page > \.ra-dock \.composer \.cmp-pair \.btn \{[^}]*width: 32px; height: 32px;[^}]*border-radius: var\(--r-pill\);/);
  expect(view).toMatch(/:is\(\.cmp-attach, \.cmp-pair\) :is\(\.i, \.cmp-plane\) \{ width: 20px; height: 20px; \}/);
  // No band, row or ground colour stands behind the pill: the dock is transparent and the page runs to the window's foot behind it.
  expect(view).toMatch(/\.ra-stage\.is-page > \.ra-dock \{[^}]*background: none; pointer-events: none;/);
  expect(view).not.toMatch(/pgv-ground/);
  expect(view).toMatch(/\.pgv-status > :is\(\.live-presence, \.pgv-reply\) \{[^}]*max-width: var\(--pgv-pill-max\);/);
  // The +, the words and the button are one row: the bar's children join the row's grid, the + first.
  expect(view).toMatch(/\.cmp-bar \{ display: contents; \}/);
  expect(view).toMatch(/\.cmp-attach \{ order: -1; \}/);
});

const sections = (count: number): Report => ({
  sections: Array.from({ length: count }, (_, at) => ({ kind: "text" as const, title: `Part ${at + 1}`, text: `Words ${at + 1}` })),
} as Report);
const people = { nameOf: () => "", colorOf: () => "var(--text-3)" };

test("a report with two or more titled sections has its contents box with a link to each, however many they are", () => {
  for (const count of [2, 3, 7, 12]) {
    const doc = document.createElement("div");
    doc.innerHTML = reportHTML("Title", { ...sections(count), summary: "One line." } as Report, people);
    const links = [...doc.querySelectorAll<HTMLAnchorElement>("nav.rp-toc a[data-report-goto]")];
    expect(links.map(link => link.textContent), `${count} sections`).toEqual(Array.from({ length: count }, (_, at) => `Part ${at + 1}`));
    // Each link names a section that is in the page, and the box stands between the summary and the first section.
    for (const link of links) expect(doc.querySelector(`#${link.dataset.reportGoto}`)).not.toBeNull();
    const order = [...doc.querySelectorAll("header.rp-head, nav.rp-toc, .rp-body")].map(node => node.tagName + "." + node.className.split(" ")[0]);
    expect(order).toEqual(["HEADER.rp-head", "NAV.rp-toc", "DIV.rp-body"]);
  }
  const alone = document.createElement("div");
  alone.innerHTML = reportHTML("Title", sections(1), people);
  expect(alone.querySelector(".rp-toc")).toBeNull();
});

test("the contents box is never hidden by the stylesheet, at any width or length", () => {
  const css = strip(read("report-page.css"));
  expect(css).not.toMatch(/\.rp-toc[^{]*\{[^}]*display: none/);
  expect(css).not.toMatch(/\.rp-toc \{[^}]*position: sticky/);
  expect(css).toMatch(/\.rp-toc \{[^}]*box-shadow: inset 0 0 0 1px var\(--line\)/);
});

// The page view stuttered while it was scrolled and while it opened: the guards below read the sources, since no test window scrolls.
test("scrolling a page runs no code of the window's: no scroll listener on a report or a page, and the chart's pointer is read once a frame", () => {
  for (const name of ["page-view.ts", "report-page.ts", "page-card.ts"]) {
    expect(read(name), `${name} has no scroll listener`).not.toMatch(/addEventListener\("scroll"|onscroll/);
  }
  const chart = read("report-chart.ts");
  expect(chart).toMatch(/root\.addEventListener\("pointermove", event => \{\s*moved = .*\s*if \(!frame\) frame = requestAnimationFrame\(follow\);/);
  // A pointer that stays on the label shown moves the tip only: nothing is rebuilt.
  expect(chart).toMatch(/shownAt\?\.box === found\.box && shownAt\.index === index/);
});

test("a report is laid out once when it opens: the view is measured while it is empty, then drawn into", () => {
  const source = read("report-page.ts");
  expect(source.indexOf("pages.open({ id, title: opened.title, kind: \"report\"")).toBeGreaterThan(0);
  expect(source.indexOf("pages.open({ id, title: opened.title, kind: \"report\"")).toBeLessThan(source.indexOf("host.innerHTML = `<div class=\"rp-scroll\""));
  // Where the owner was reading is only set when there is somewhere to go back to (reading scrollTop forces a layout).
  expect(source).toMatch(/if \(place > 0\) page\.scrollTop = place;/);
});
