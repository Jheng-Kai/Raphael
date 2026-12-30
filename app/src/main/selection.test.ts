// @vitest-environment happy-dom
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("./api", async (original) => ({
  ...await original<typeof import("./api")>(),
  core: vi.fn().mockResolvedValue({ files: [], has_more: false }),
  routinesList: vi.fn().mockResolvedValue({ routines: [] }),
  memberMessagingStatus: vi.fn().mockResolvedValue({}),
  messagingCall: vi.fn().mockResolvedValue({}),
}));

import { cardHTML } from "./card";
import { connectionsHTML, emptyConnectionsView } from "./connections";
import { createDetails } from "./member-details";
import { openDialog } from "./member-dialogs";
import { starterTemplate } from "./member-templates";
import { reportHTML } from "./report-page";
import { roomBoardHTML } from "./room-meeting";
import { openRoutineView } from "./routine-view";
import { emptySkillLibraryView, skillLibraryHTML, type LibraryPackage } from "./skill-library";
import { skillReportHTML } from "./skill-report";
import { mountTemplateReview } from "./template-review";
import type { AppContext, Member, Report, Routine, StoreService } from "./types";

const DIR = join(process.cwd(), "src", "main");
const SELECTION = readdirSync(DIR).filter((name) => name.endsWith(".css")).flatMap((name) =>
  [...readFileSync(join(DIR, name), "utf8").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, , body]) => /\buser-select\s*:/.test(body!)).map(([rule]) => rule)).join("\n");

const MEMBER: Member = {
  id: 3, name: "Kai", role: "", instructions: "", avatar: "", group_id: null, model: "", tools: null, position: 1, created: 0,
  unread: false, waiting: false, preview: "", last_at: null,
};
const ROUTINE: Routine = {
  id: 9, member_id: 3, title: "Morning mail", prompt: "Read both inboxes and say what changed.", schedule: { kind: "daily", time: "08:00" },
  enabled: true, last_run: null, next_run: null,
};

const selects = (node: Element): string => {
  for (let el: Element | null = node; el; el = el.parentElement) {
    const value = getComputedStyle(el).getPropertyValue("user-select");
    if (value && value !== "auto") return value;
  }
  return "";
};
const read = (selector: string): void => {
  const node = document.body.querySelector(selector);
  expect.soft(node, selector).not.toBeNull();
  if (node) expect.soft(selects(node), selector).toBe("text");
};
const pressed = (selector: string): void => {
  const node = document.body.querySelector(selector);
  expect.soft(node, selector).not.toBeNull();
  if (node) expect.soft(selects(node), selector).toBe("none");
};

beforeEach(() => {
  const style = document.createElement("style");
  style.textContent = SELECTION;
  document.head.append(style);
});
afterEach(() => { document.head.replaceChildren(); document.body.replaceChildren(); });

describe("what is read can be selected and what is pressed cannot", () => {
  test("a report's title, words and cells, not its tabs or its charts", () => {
    const report: Report = { as_of: "2026-12-20T00:00:00Z", sections: [
      { kind: "text", title: "Plan", text: "Start with the eight pages." },
      { kind: "table", title: "Pages", columns: ["Page", "Kind"], rows: [{ cells: ["Home", "List"], group: "A" }, { cells: ["Quiz", "Form"], group: "B" }] },
      { kind: "chart", title: "Work", type: "bar", labels: ["Mon", "Tue"], series: [{ values: [1, 2] }] },
    ] };
    document.body.innerHTML = `<article class="rp-doc">${reportHTML("Pages", report, { nameOf: () => "", colorOf: () => "" })}</article>`;
    for (const selector of [".rp-title", ".rp-h2", ".rp-p", ".rp-doc td", ".rp-doc th"]) read(selector);
    pressed("[data-report-tab]");
    pressed('[role="img"]');
  });

  test("a routine's name, time and instructions, not its close button", () => {
    openRoutineView(ROUTINE, [MEMBER]);
    for (const selector of [".rv-dialog h2", ".rv-when .routine-sentence", ".rv-who .ctl > span:last-child", ".rv-prompt"]) read(selector);
    pressed('[data-dlg="close"]');
  });

  test("a skill's and a plugin's description, source and document, not the buttons beside them", () => {
    const pack = (key: string, kind: LibraryPackage["kind"]): LibraryPackage => ({
      key, name: "notes", kind, source: "example/notes", description: "Writes notes.", version: "1.0.0", enabled: true, access: "all", updatable: true,
      skills: [{ id: 1, name: "notes", description: "Writes notes.", enabled: true }],
    });
    document.body.innerHTML = skillLibraryHTML({ ...emptySkillLibraryView(), loaded: true, packages: [pack("skill:1", "single")], page: "skill:1", skill: 1, doc: { id: 1, text: "Write short notes." } });
    for (const selector of [".skl-about", ".skl-source > span", ".skl-doc p"]) read(selector);
    pressed(".page-bar .back-button");
    document.body.innerHTML = skillLibraryHTML({ ...emptySkillLibraryView(), loaded: true, packages: [pack("set:1", "plugin")], page: "set:1" });
    read(".skl-about");
    pressed(".skl-skills .skl-name");
    pressed(".skl-head .cs-join button");
  });

  test("an app's name, description and facts, not its connect button", () => {
    const words = { "zh-TW": "Mail", en: "Mail", ja: "Mail" };
    const service: StoreService = { id: "mail", name: "Mail", publisher: "Example", url: "https://mail.example.com", category: "email", icon: null, popular: true,
      summary: words, about: words, examples: { "zh-TW": [], en: [], ja: [] }, auth: "oauth", server_id: null };
    document.body.innerHTML = connectionsHTML({ ...emptyConnectionsView(), configured: true, groups: [], catalog: [service], composioCatalog: [], open: { kind: "app", id: "mail" } });
    for (const selector of ["#cs-page-title", ".cs-desc", ".cs-info-row .k", ".cs-info-row .v"]) read(selector);
    pressed(".cs-connect");
  });

  test("a member panel's headings and words, not its tabs, its name or its rows", async () => {
    const panel = createDetails({
      app: { undo: { begin: vi.fn() }, device: () => ({}) } as unknown as AppContext,
      member: () => MEMBER, people: { nameOf: () => "", faceOf: () => "", accentOf: () => "", personOf: (_id, name) => ({ name, face: "", accent: "" }) }, list: () => ({ members: [MEMBER], groups: [] }), update: async () => true, close: vi.fn(),
    });
    document.body.append(panel.el);
    panel.showMember();
    await vi.waitFor(() => expect(document.querySelector(".mb-panel-routines .mp-empty")).not.toBeNull());
    for (const selector of [".mb-panel-routines .mb-dh span", ".mb-panel-routines .mp-empty", ".mb-panel-suggest .mb-dh span"]) read(selector);
    for (const selector of [".mb-tabs [role=tab]", ".mb-who b", ".mb-panel-suggest button"]) pressed(selector);
  });

  test("a template's words while it is reviewed, not the rows that open a page", () => {
    const dialog = openDialog({ title: "Review", cls: "template-preview", body: "", actions: {}, onAct: () => {} });
    mountTemplateReview(dialog, starterTemplate(0));
    read(".tpr-hero b");
    pressed("[data-tpl-go] b");
    document.querySelector<HTMLElement>("[data-tpl-go]")!.click();
    read(".tpr-box");
    pressed("[data-tpl-back]");
  });

  test("a card waiting above the message box, a room's decisions and the skills report", () => {
    document.body.innerHTML = `<div class="ra-dock">${cardHTML({ title: "Run a command", status: "waiting", body: "Delete the old build?", content: '<pre class="local-command">rm -r build</pre>', actions: '<button class="btn" data-act="yes">Allow</button>' })}</div>` +
      roomBoardHTML([], [{ id: 1, member_id: 3, text: "Ship on Friday" }]) +
      skillReportHTML({ budget: 2000, tokens: 900, skills: [{ name: "release", tokens: 900, described: true, uses: 0 }] });
    for (const selector of [".card-title", ".card-body", ".local-command", ".room-board-decisions p", ".sr-name", ".sr-note"]) read(selector);
    pressed('[data-act="yes"]');
  });

  test("what a dialog explains, not its title, its field's label or its buttons", () => {
    openDialog({ title: "Delete", body: '<p>It cannot come back</p><label class="mp-label"><span>Name</span><input></label>', actions: { primary: { label: "Delete", attrs: ' data-dlg="yes"' } }, onAct: () => {} });
    read(".mb-dlg-body p");
    for (const selector of [".mb-dlg-head h2", ".mp-label > span", '[data-dlg="yes"]']) pressed(selector);
    document.body.innerHTML = connectionsHTML({ ...emptyConnectionsView(), configured: false, groups: [], catalog: [], composioCatalog: [], keyOpen: true, keyError: "auth" });
    for (const selector of [".cs-key-form > .dlg-sub", "#conn-key-error"]) read(selector);
    for (const selector of ["#cs-dlg-title", ".cs-key-form .flabel", '[data-conn="save-key"]']) pressed(selector);
  });

  test("the window's own words stay closed: the sidebar, lists, menus and Settings rows", () => {
    document.body.innerHTML = `<nav class="side"><span class="mb-name">Kai</span></nav><div class="menu"><span class="mt">Copy</span></div>` +
      `<section class="sgroup"><h2>General</h2><div class="slist"><div class="row"><span class="lbl">Language</span></div><p class="note">The words the app shows</p></div></section>`;
    for (const selector of [".mb-name", ".mt", ".sgroup h2", ".lbl", ".note"]) pressed(selector);
  });
});

test("the words around charts and diagrams remain selectable while their drawings do not", () => {
  document.body.innerHTML = '<div class="thread"><div class="message-text"><p>Start</p><div class="table-chart"><span>Cost</span></div><div class="message-chart"><svg><text>Value</text></svg></div><div class="diagram-view"><svg><text>Node</text></svg></div><pre>Source</pre><p>End</p></div></div>';
  for (const selector of [".table-chart span", ".message-chart text", ".diagram-view text"]) pressed(selector);
  for (const selector of ["p:first-child", "pre", "p:last-child"]) read(selector);
  const rich = readFileSync(join(DIR, "message-rich.css"), "utf8").replace(/\r\n/g, "\n");
  expect(rich).toMatch(/:is\(\.table-chart, \.message-chart, \.diagram-view\) \*::selection \{ background: transparent; color: currentColor;/);
});
