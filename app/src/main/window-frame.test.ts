/// <reference types="node" />

import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const styles = readFileSync(path.join(import.meta.dirname, "styles.css"), "utf8").replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");
const html = readFileSync(path.join(import.meta.dirname, "..", "..", "index.html"), "utf8");

function declarations(selector: string): Array<[string, string]> {
  const found: Array<[string, string]> = [];
  for (const [, selectors, body] of styles.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selectors.split(",").some((one) => one.trim() === selector)) continue;
    for (const [, property, value] of body.matchAll(/([\w-]+)\s*:\s*([^;]+)/g)) found.push([property, value.trim()]);
  }
  return found;
}

const lastOf = (selector: string, ...properties: string[]): string | undefined =>
  declarations(selector).filter(([property]) => properties.includes(property)).pop()?.[1];

describe("keyboard focus and the window controls", () => {
  test("the window controls come after the page in the document, so that Tab reaches the page first", () => {
    const chrome = html.indexOf('id="window-chrome"');
    expect(chrome).toBeGreaterThan(-1);
    for (const id of ["nav", "main", "ob"]) {
      expect(html.indexOf(`id="${id}"`), id).toBeGreaterThan(-1);
      expect(html.indexOf(`id="${id}"`), id).toBeLessThan(chrome);
    }
  });

  test("the maximize button starts as not pressed: its state is aria-pressed alone", () => {
    expect(html.match(/<button[^>]*data-window-action="maximize"[^>]*>/)?.[0]).toContain('aria-pressed="false"');
  });

  test("every window button shows its focus ring inside itself, where the window edge and resize handles do not cover it", () => {
    const ring = declarations(".window-button:focus-visible");
    expect(ring.map(([property]) => property)).not.toContain("outline");
    expect(lastOf(".window-button:focus-visible", "outline-offset")).toMatch(/^-\d+px$/);
  });

  test("caption buttons are square Windows cells that fill under the pointer, and close turns red with its focus ring", () => {
    expect(lastOf(".window-button", "border-radius")).toBe("0");
    expect(lastOf(".window-button", "width")).toBe("46px");
    expect(lastOf(".window-button:hover", "background")).toBe("var(--hover)");
    expect(lastOf(".window-button:active", "background")).toBe("var(--pressed)");
    expect(lastOf(".window-close:hover", "background")).toBe("var(--close)");
    expect(lastOf(".window-close:hover", "color")).toBe("var(--on-close)");
    expect(lastOf(".window-close:hover:focus-visible", "outline-color")).toBe("var(--focus)");
  });

  test("window controls stay transparent while settings dim the window", () => {
    expect(lastOf(':root[data-window-modal="true"] .window-button:focus-visible:not(:hover)', "background")).toBe("transparent");
  });

  test("a dialog dims the caption too and starts below it, whichever dialog it is", () => {
    for (const dimmed of [".window-chrome[data-caption-dimmed]", ".ob:has(.cs-scrim) ~ .window-chrome"]) {
      expect(lastOf(dimmed, "background")).toBe("transparent");
      expect(lastOf(`${dimmed} .window-button:focus-visible:not(:hover)`, "background")).toBe("transparent");
    }
    for (const scrim of [".mb-scrim", ".cs-scrim", ".modal-scrim"]) expect(lastOf(scrim, "padding"), scrim).toBe("var(--window-controls-height) var(--sp-5)");
  });

  test("a dialog opened over Settings dims the whole window, not only Settings", () => {
    for (const scrim of [".ob .cs-scrim", ".modal .cs-scrim"]) expect(lastOf(scrim, "position"), scrim).toBe("fixed");
  });

  test("the page scrolls a focused element to below the window controls that cover its top", () => {
    const top = lastOf(".main", "scroll-padding", "scroll-padding-block", "scroll-padding-block-start", "scroll-padding-top");
    expect(top).toBeDefined();
    expect(top).toContain("var(--window-controls-height)");
  });
});

describe("a conversation's header is the window's top row", () => {
  const sheet = (file: string): string => readFileSync(path.join(import.meta.dirname, file), "utf8").replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");
  const source = (file: string): string => readFileSync(path.join(import.meta.dirname, file), "utf8");
  const members = sheet("members.css"), agent = sheet("agent.css"), conversations = sheet("conversations.css"), pages = sheet("page-view.css"), report = sheet("report-page.css");

  test("the row is 60 px, so the pill's centre stands 30 px from the window's top, and the buttons' cells are the width the tools stay clear of", () => {
    expect(agent).toMatch(/--pa-top:\s*60px;/);
    expect(conversations).toMatch(/\.mb-head-c \{[^}]*margin-top: calc\(\(var\(--pa-top\) - 40px\) \/ 2 - var\(--sp-1\) - 2px\)/);
    const width = lastOf(".window-button", "width");
    expect(styles).toContain(`--window-controls-width: calc(3 * ${width});`);
    expect(styles).toMatch(/--window-controls-gap:\s*14px;/);
    expect(agent).toContain("--pa-top-end: calc(var(--window-controls-width) + var(--window-controls-gap));");
  });

  test("on a Mac the row's right end keeps no room for caption buttons, which macOS draws at the top left, only the 12 px the round buttons keep from the edge", () => {
    const mac = styles.replace(/\/\*[\s\S]*?\*\//g, "").match(/:root\[data-platform="macos"\] \{([^}]*)\}/)?.[1] ?? "";
    expect(mac).toMatch(/--window-controls-width:\s*0px;/);
    expect(mac).toMatch(/--window-controls-gap:\s*var\(--sp-3\);/);
    expect(agent).toMatch(/--pa-dpad:\s*var\(--sp-4\);/);
  });

  test("the header takes no room from the thread, which has no strip above it and passes under the row", () => {
    expect(members).toMatch(/\.mb-chat \{[^}]*padding: 0 var\(--pa-chat-pad\);/);
    expect(members).toMatch(/\.page-head\.mb-head \{[^}]*z-index: 3;[^}]*height: var\(--pa-top\);[^}]*margin-bottom: calc\(-1 \* var\(--pa-top\)\);/);
    expect(conversations).toMatch(/\.mb-chat \.ra-scroll \{[^}]*--ra-lead-fade: calc\(var\(--row-lead\) \+ var\(--sp-2\)\);[^}]*padding-top: calc\(var\(--row-lead\) \+ var\(--find-room, 0px\)\);/);
    expect(agent).toMatch(/\.ra-scroll \{[^}]*mask-image: linear-gradient\(to bottom, transparent var\(--ra-lead-from, 0px\), var\(--text\) var\(--ra-lead-fade\)\);/);
    expect(report).toMatch(/\.rp-scroll \{[^}]*padding: var\(--pa-top\) var\(--pa-dock-x\) 0;[^}]*mask-image: linear-gradient\(to bottom, transparent calc\(var\(--pa-top\) - 36px\), var\(--text\) var\(--pa-top\)\)/);
    expect(pages).toMatch(/\.pgv-page \{[^}]*overflow: hidden;[^}]*padding: 0;/);
    expect(pages.match(/\.pgv-page \{[^}]*\}/)![0]).not.toMatch(/mask-image|overflow-y: auto/);
  });

  test("the tools end short of the window's buttons, and go to their pane's edge where the details panel or a side thread stands beside them", () => {
    expect(members).toMatch(/\.mb-head \.ra-tools \{[^}]*margin-right: var\(--row-end\);/);
    expect(members).toContain("--row-end: calc(max(var(--sp-3), var(--pa-top-end)) - var(--row-edge));");
    expect(members).toMatch(/\.page-agent\[data-det="open"\]:not\(\.is-room, \[data-det-overlay\]\) \.mb-chat \{ --row-end: calc\(var\(--sp-3\) - var\(--row-edge\)\); \}/);
    expect(members).toMatch(/:where\(\.main\.can-split-thread\) \.au-room-pane\.has-side-thread \{ --row-end: calc\(var\(--sp-3\) - var\(--row-edge\)\); \}/);
    expect(members).toMatch(/\.mb-det-head \{[^}]*height: var\(--pa-top\);[^}]*padding: 0 var\(--pa-top-end\) 0 var\(--sp-3\);/);
    expect(agent).toMatch(/\.room-side-thread > header \{[^}]*height: var\(--pa-top\);[^}]*padding: 0 var\(--pa-top-end\)/);
  });

  test("the row's empty parts move the window, and the strip's own drag cell steps aside over it so that the pill and the buttons press", () => {
    for (const [file, marker] of [["pages/agent.ts", 'class="page-head mb-head" data-window-drag'], ["group-chats.ts", 'class="page-head mb-head" data-window-drag'], ["member-details.ts", 'class="mb-det-head" data-window-drag'], ["conversation-view.ts", '<header data-window-drag><div class="peer-head">'], ["room-thread.ts", "<header data-window-drag>"]] as const)
      expect(source(file), file).toContain(marker);
    expect(styles).toContain(':where(:root[data-window-layout="main"]:not([data-window-modal="true"], [data-desktop-expanded], [data-sidebar-open])) .window-chrome:where([data-conversation-drag]) { pointer-events: none; }');
    expect(styles).toContain(':where(:root[data-window-layout="main"]:not([data-window-modal="true"], [data-desktop-expanded], [data-sidebar-open])) .window-chrome:where([data-conversation-drag]) > :not(.window-drag) { pointer-events: auto; }');
    expect(members).toContain(".mb-det-scrim-row { position: absolute; inset: 0 0 auto; height: var(--pa-top); }");
    expect(source("pages/agent.ts")).toContain('<span class="mb-det-scrim-row" data-window-drag></span>');
  });
});

test("the full-window viewers' buttons share one line under the window strip", () => {
  const read = (file: string): string => readFileSync(path.join(import.meta.dirname, file), "utf8");
  const picture = read("agent.css"), computer = read("desktop-viewer.css");
  expect(picture).toContain(".btn.icon:is(.lb-close, .lb-copy) { position: fixed; top: calc(var(--window-controls-height) + var(--sp-3)); right: var(--sp-3);");
  expect(picture).toContain(".btn.icon.lb-copy { right: calc(var(--sp-3) + 36px); }");
  expect(picture).toContain(':root[data-platform="macos"] .media-lightbox .lb-card > .btn.icon:is(.lb-close, .lb-copy) { top: var(--sp-3); }');
  expect(computer).toMatch(/\.window-chrome > \.btn\.icon\[data-desktop="collapse"\] \{ position: absolute; top: calc\(var\(--window-controls-height\) \+ var\(--sp-3\)\); right: var\(--sp-3\); width: 36px;/);
  expect(computer).toContain(':root[data-platform="macos"] .window-chrome > :is(.back-button, .btn.icon[data-desktop="collapse"]) { top: var(--sp-3); }');
  expect(computer).toContain(':root[data-platform="macos"] .desktop-panel[data-expanded] .desktop-shell { --desktop-top: calc(var(--pa-top) - var(--window-controls-height)); }');
});
