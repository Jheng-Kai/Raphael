// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { composerHTML } from "./chat-composer";
import { mountPageView } from "./page-view";
import { reportHTML } from "./report-page";
import type { Report } from "./types";

const read = (name: string): string => readFileSync(join(__dirname, name), "utf8").replace(/\r\n/g, "\n");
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
  for (const kind of ["page", "report", "file"] as const) {
    test(`a ${kind} in a ${room ? "room" : "member's conversation"} takes the same full-window view and the same pill composer`, () => {
      const { pane, stage, pages } = mount(room);
      pages.open({ id: "p1", title: "頁面", kind, leave() { } });
      expect(stage.classList.contains("is-page")).toBe(true);
      expect(pane.hasAttribute("data-conversation-page")).toBe(true);
      expect(stage.querySelector<HTMLElement>(":scope > .pgv")!.hidden).toBe(false);
      for (const name of ["cmp-mode", "cmp-folder", "cmp-model"]) expect(display(stage, name), name).toBe("none");
      for (const name of ["cmp-attach", "cmp-field", "cmp-pair"]) expect(display(stage, name), name).not.toBe("none");
      expect(display(stage, "cmp-bar")).toBe("contents");
      pages.close();
      expect(stage.classList.contains("is-page")).toBe(false);
      expect(display(stage, "cmp-mode")).not.toBe("none");
    });
  }
}

test("the round buttons over an open page resolve to 28 px in both directions", () => {
  document.head.insertAdjacentHTML("beforeend", `<style>${read("agent.css")}</style>`);
  const { pane, stage, pages } = mount(false);
  pane.classList.add("page-agent");
  pages.open({ id: "p1", title: "Report", kind: "report", leave() { } });
  for (const selector of [".cmp-attach", ".cmp-pair .btn"]) {
    const controls = stage.querySelectorAll(selector);
    expect(controls.length).toBeGreaterThan(0);
    for (const button of controls) {
      const style = getComputedStyle(button);
      expect([style.width, style.height, style.minHeight]).toEqual(["28px", "28px", "28px"]);
    }
  }
  pages.close();
});

test("no rule of the page view, the report or the thread is keyed to the kind of page: every kind gets the same full window and the same pill", () => {
  for (const name of ["page-view.css", "report-page.css", "agent.css", "automations.css", "members.css", "conversations.css", "styles.css"]) {
    expect(strip(read(name)), `${name} must not name the page's kind`).not.toMatch(/data-page-kind|pageKind/);
  }
  expect(read("page-view.ts")).toMatch(/stage\.classList\.add\("is-page"\)/);
});

test("the composer over a page is a small floating pill centred over it, never the full-width bar", () => {
  expect(view).toMatch(/\.ra-stage\.is-page > \.ra-dock > :is\(\.composer, \.ask-card-host, \.draft-panel\) \{[^}]*width: 100%;[^}]*max-width: var\(--pgv-pill-max\);[^}]*margin-inline: auto;/);
  expect(view).not.toMatch(/\.ra-stage\.is-page > \.ra-dock[^{]*\{[^}]*max-width: var\(--(pa-colw|layout-thread-max)\)/);
  expect(read("styles.css")).toMatch(/--pgv-pill-h: 52px; --pgv-pill-max: 660px; --pgv-pill-gap: 14px;/);
  expect(view).toMatch(/\.ra-stage\.is-page > \.ra-dock \.composer \.cmp-row \{[^}]*min-height: var\(--pgv-pill-h\);[^}]*border-radius: calc\(var\(--pgv-pill-h\) \/ 2\);/);
  expect(view).toMatch(/\.ra-stage\.is-page > \.ra-dock \{[^}]*padding-bottom: var\(--pgv-pill-gap\);/);
  expect(view).toMatch(/\.cmp-attach, \.ra-stage\.is-page > \.ra-dock \.composer \.cmp-pair \.btn \{[^}]*width: var\(--pa-cmp-btn\); height: var\(--pa-cmp-btn\);[^}]*border-radius: var\(--r-pill\);/);
  expect(view).toMatch(/\.ra-stage\.is-page > \.ra-dock \{[^}]*background: none; pointer-events: none;/);
  expect(view).not.toMatch(/pgv-ground/);
  expect(view).toMatch(/\.pgv-join \{[^}]*min\(100%, var\(--pgv-pill-max\)\)/);
  expect(view).toMatch(/\.cmp-bar \{ display: contents; \}/);
  expect(view).toMatch(/\.cmp-attach \{ order: -1; \}/);
});

test("the files, a quote and the page's notice stand above the pill as separate surfaces, 8 px apart and none over another", () => {
  expect(view).toMatch(/\.ra-stage\.is-page > \.ra-dock > \.composer \{ row-gap: var\(--sp-2\);/);
  expect(view).toMatch(/\.composer > :is\(\.cmp-files, \.cmp-page-note, \.quota-chips\) \{ margin: 0; [^}]*border-radius: var\(--r-md\);/);
  expect(view).toContain(".composer > .cmp-quote { margin: 0; background: color-mix(in srgb, var(--text) 8%, var(--rise)); }");
  expect(read("styles.css")).toMatch(/--sp-2: 8px;/);
});

test("words that wrap grow the pill over a page upward a line at a time, the + and the send button staying on its last line, and scroll only past five lines", () => {
  const body = (selector: string): string => view.split(`${selector} {`)[1]?.split("}")[0] ?? "";
  const row = body(".ra-stage.is-page > .ra-dock .composer .cmp-row"), field = body(".ra-stage.is-page > .ra-dock .composer :is(.cmp-input, .cmp-mirror)");
  expect(row).toMatch(/min-height: var\(--pgv-pill-h\);/);
  expect(row).not.toMatch(/(^|[ ;])height:/);
  expect(row).toMatch(/align-items: end;/);
  expect(row).toMatch(/padding-block: calc\(\(var\(--pgv-pill-h\) - 2px - 32px\) \/ 2\);/);
  expect(field).toMatch(/min-height: 24px; max-height: calc\(5 \* 24px\); margin-block: var\(--sp-1\); line-height: 24px;/);
  expect(field).not.toMatch(/(^|[ ;])height:/);
  expect(strip(read("agent.css"))).toMatch(/\.cmp-input \{[^}]*overflow-y: auto;/);
  expect(body(".ra-stage.is-page > .ra-dock .composer :is(.cmp-attach, .cmp-pair)")).toBe(" margin-block-end: calc((24px + 2 * var(--sp-1) - var(--pa-cmp-btn)) / 2); ");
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
  expect(css).toMatch(/\.rp-toc \{[^}]*border: var\(--hair\) solid var\(--chip-edge\);[^}]*background: var\(--rise\)/);
});

test("scrolling a page runs no code of the window's: no scroll listener on a report or a page, and the chart's pointer is read once a frame", () => {
  for (const name of ["page-view.ts", "report-page.ts", "page-card.ts", "file-page.ts"]) {
    expect(read(name), `${name} has no scroll listener`).not.toMatch(/addEventListener\("scroll"|onscroll/);
  }
  const chart = read("report-chart.ts");
  expect(chart).toMatch(/root\.addEventListener\("pointermove", event => \{\s*moved = .*\s*if \(!frame\) frame = requestAnimationFrame\(follow\);/);
  expect(chart).toMatch(/shownAt\?\.box === found\.box && shownAt\.index === index/);
});

test("a report is laid out once when it opens: the view is measured while it is empty, then drawn into", () => {
  const source = read("report-page.ts");
  expect(source.indexOf("pages.open({ id, title: opened.title, kind: \"report\"")).toBeGreaterThan(0);
  expect(source.indexOf("pages.open({ id, title: opened.title, kind: \"report\"")).toBeLessThan(source.indexOf("host.innerHTML = `<div class=\"rp-scroll\""));
  expect(source).toMatch(/if \(place > 0\) page\.scrollTop = place;/);
});

test("the page in an absolute side thread keeps the entire pane and its header above the shared grid", () => {
  const { pane } = mount(true);
  pane.classList.add("has-side-thread");
  document.head.insertAdjacentHTML("afterbegin", `<style>${read("agent.css")}${read("automations.css")}</style>`);
  const stage = document.createElement("aside");
  stage.className = "room-side-thread ra-stage is-page";
  stage.innerHTML = '<header data-window-drag><b>Thread</b><button></button></header><div class="room-side-scroll ra-scroll"></div><div class="pgv"></div><div class="room-thread-dock ra-dock"></div>';
  pane.append(stage);
  const style = getComputedStyle(stage);
  expect(style.position).toBe("absolute");
  expect(style.display).toBe("flex");
  expect(style.gridRow).toBe("auto");
  expect(getComputedStyle(stage.querySelector("header")!).display).toBe("flex");
  expect(getComputedStyle(stage.querySelector(".ra-scroll")!).visibility).toBe("hidden");
  expect(getComputedStyle(stage.querySelector(".ra-dock")!).position).toBe("relative");
});
