/// <reference types="node" />
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { Window } from "happy-dom";
import { t } from "./i18n";
import { connectionsHTML, emptyConnectionsView } from "./connections";
import { emptySkillLibraryView, skillLibraryHTML, type LibraryPackage } from "./skill-library";
import type { ConnectionGroup } from "./types";

const browsers: Window[] = [];
afterEach(async () => {
  for (const browser of browsers.splice(0)) await browser.happyDOM.abort();
});

const RED = "rgb(1, 2, 3)";
const css = (name: string): string => readFileSync(join(__dirname, name), "utf8").replace(/\r\n/g, "\n");

function colourOf(sheets: string[], html: string, selector: string): string {
  const browser = new Window();
  browsers.push(browser);
  const style = browser.document.createElement("style");
  style.textContent = sheets.map(css).join("") + `:root { --err: ${RED}; --text-2: rgb(4, 5, 6); --text-3: rgb(7, 8, 9); }`;
  browser.document.head.append(style);
  browser.document.body.innerHTML = html;
  const found = browser.document.querySelector(selector);
  expect(found, selector).not.toBeNull();
  return browser.getComputedStyle(found!).color;
}

const group: ConnectionGroup = {
  id: "g1", name: "Notes", enabled: true, status: "ready", error: null, auth: "none", catalog_id: null, transport: "stdio", command: "npx", url: "",
  env: [], headers: [], args: [], tool_count: 0, enabled_count: 0, write_count: 0, read_count: 0, checked_at_ms: 0, tools: [], source: "composio", tools_state: "failed",
};

test("a tool list and a server test that failed are red, a test that passed is not", () => {
  const page = connectionsHTML({ ...emptyConnectionsView(), groups: [group], catalog: [], open: { kind: "group", id: "g1" } });
  expect(colourOf(["connections.css"], page, ".cs-tools-failed")).toBe(RED);
  const form = (ok: boolean, text: string): string => connectionsHTML({ ...emptyConnectionsView(), form: { type: "stdio", name: "", command: "", args: "", url: "", busy: false, error: null, testReport: { ok, text } } });
  expect(colourOf(["connections.css"], form(false, `${t("mcp.testFailed")}: timeout`), '.add-grid > [role="alert"]')).toBe(RED);
  expect(colourOf(["connections.css"], form(true, `${t("mcp.testOk")} (1): search`), '.add-grid > [role="status"]')).not.toBe(RED);
});

test("skills and a skill's document that did not load are red", () => {
  const list = skillLibraryHTML({ ...emptySkillLibraryView(), failed: true });
  expect(colourOf(["skill-library.css"], list, '.skl-empty[role="alert"]')).toBe(RED);
  const pack: LibraryPackage = { key: "skill:1", name: "notes", kind: "single", source: "", description: "", version: "", enabled: true, access: "all", updatable: false, skills: [{ id: 1, name: "notes", description: "", enabled: true }] };
  const doc = skillLibraryHTML({ ...emptySkillLibraryView(), loaded: true, packages: [pack], page: "skill:1", skill: 1, docFailed: true });
  expect(colourOf(["skill-library.css"], doc, '.skl-doc [role="alert"]')).toBe(RED);
});

test("an update that failed on a start screen is red", () => {
  const html = '<div class="startup-update is-latest"><p class="startup-update-result is-failed" role="status">x</p></div>';
  expect(colourOf(["missing.css"], html, ".startup-update-result")).toBe(RED);
});
