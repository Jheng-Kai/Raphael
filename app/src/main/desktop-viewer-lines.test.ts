// @vitest-environment happy-dom
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, vi } from "vitest";
import { mountMemberResources } from "./member-profile-resources";

test("the lines under the computer's screen share one size, line height and colour", () => {
  const sheet = readFileSync(resolve(__dirname, "desktop-viewer.css"), "utf8").replace(/\r\n/g, "\n");
  expect(sheet).toContain(".desktop-under > p, .desktop-notes > p, .desktop-notes .missing-note { color: var(--text-2); font-size: var(--fs-sm); line-height: 1.45; }\n.desktop-under > p, .desktop-notes > p { margin: 0; }");
  for (const line of ["docker-setup", "caption", "notice", "request", "recording", "teach-missing"]) {
    const own = [...sheet.matchAll(new RegExp(`^\\.desktop-${line}(?:\\[[\\w-]+\\])? \\{([^}]*)\\}`, "gm"))].map(match => match[1]).join(" ");
    expect(own, line).not.toMatch(/(?:^|[ ;])(?:color|font|font-size|line-height|margin):/);
  }
});

test("the review of a taught draft takes the form of a skill's page, its save the light main button", () => {
  const root = document.createElement("div");
  const editor = mountMemberResources(root, { memberId: 7, tab: "skills", standalone: true, draft: { text: "## Inputs", save: vi.fn(async () => {}), discard: vi.fn(async () => {}) } });
  expect(root.querySelector(".mp-card > .ms-fields > label > textarea#mp-skill-text.mb-ta.ms-text")).not.toBeNull();
  expect([...root.querySelectorAll(".action-row.ms-actions > button")].map(button => [button.getAttribute("data-res"), button.classList.contains("pri"), button.classList.contains("sm")])).toEqual([["skill-cancel", false, false], ["skill-save", true, false]]);
  editor.destroy();
  const sheet = readFileSync(resolve(__dirname, "desktop-viewer.css"), "utf8").replace(/\r\n/g, "\n");
  expect(sheet).toContain(".desktop-review > .mp-card { display: flex; flex-direction: column; box-sizing: border-box; min-height: 0; height: 100%; }");
  expect(sheet).toContain(".desktop-review .ms-fields .mb-ta { height: 100%; min-height: 0; resize: none; }");
});

test("the Computer tab fits its screen and the lines under it into the panel, so the panel has nothing to scroll", () => {
  const sheet = readFileSync(resolve(__dirname, "desktop-viewer.css"), "utf8").replace(/\r\n/g, "\n");
  const tab = '.mb-det[data-details-tab="computer"] .desktop-panel:not([data-expanded])';
  expect(sheet).toContain(`${tab} { flex: 1 1 0; min-height: 200px; container-type: size; }`);
  expect(sheet).toContain(`${tab} .desktop-screen { width: min(100cqw, max(0px, (100cqh - var(--desktop-under-height, 0px) - var(--host-browser-toolbar-height, 0px)) * 1280 / 900)); justify-self: center; }`);
  const viewer = readFileSync(resolve(__dirname, "desktop-viewer.ts"), "utf8").replace(/\r\n/g, "\n");
  expect(viewer).toContain('panel.style.setProperty("--desktop-under-height", `${under.offsetHeight}px`)).observe(under, { box: "border-box" })');
});

test("the larger view uses the room beside its corner buttons and keeps one line under Chrome's page", () => {
  const sheet = readFileSync(resolve(__dirname, "desktop-viewer.css"), "utf8").replace(/\r\n/g, "\n");
  expect(sheet).toContain("padding-top: clamp(var(--sp-2), (var(--desktop-beside) - 100vw) * 99, var(--desktop-top));");
  expect(sheet).toContain(".desktop-shell:has(.desktop-screen[data-host-browser]) { --desktop-lines: calc(var(--fs-sm) * var(--desktop-leading)); }");
  expect(sheet).toContain(".desktop-shell:has(.desktop-screen[data-host-browser]) .desktop-notes > p { max-width: 100%; }");
  const top = (width: number, height: number, toolbar: number, foot: number) =>
    Math.max(8, Math.min(28, ((height - 32 - 8 - foot - toolbar) * 1280 / 900 + 280 - width) * 99));
  expect([top(1477, 831, 84, 72.3), top(1470, 923, 84, 72.3), top(769, 615, 84, 72.3), top(700, 900, 84, 72.3)]).toEqual([8, 8, 28, 28]);
});
