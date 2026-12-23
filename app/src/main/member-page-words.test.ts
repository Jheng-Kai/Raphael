// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AppContext, MainEvent } from "./types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke, convertFileSrc: (path: string) => path, Channel: class { onmessage = null; } }));

import { setLocale } from "./i18n";
import { createMembers, type MembersShell } from "./members-shell";

const APPS = [{ id: "gmail", name: "Gmail", enabled: true }, { id: "slack", name: "Slack", enabled: true }, { id: "notion", name: "Notion", enabled: true }];
const flush = async (): Promise<void> => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
type Row = Record<string, unknown> & { id: number };
let rows: Row[];
let gate: ((method: string, params: Record<string, unknown>) => Promise<void>) | null;
let shell: MembersShell;
let skillText: string;
let commands: Record<string, unknown>[];

function saved(id: number): Row { return rows.find(row => row.id === id)!; }
async function answer(method: string, params: Record<string, unknown>): Promise<unknown> {
  if (gate) await gate(method, params);
  switch (method) {
    case "members.list": return structuredClone({ members: rows, groups: [], primary_id: 3 });
    case "members.update": {
      const { id, ...patch } = params;
      Object.assign(saved(id as number), patch);
      return { member: structuredClone(saved(id as number)) };
    }
    case "members.tool_choices": return { tools: ["web"], connections: structuredClone(APPS) };
    case "members.skills.list": return { skills: params.member_id === 3 ? [{ id: 7, member_id: 3, name: "check-sources", description: "", enabled: true, source: "learned" }] : [], library: [] };
    case "members.skills.read": return { skill: { id: 7, member_id: 3, name: "check-sources", description: "", enabled: true, source: "learned", revision: "r1" }, text: skillText };
    case "members.skills.update": skillText = params.text as string; return { skill: { id: 7 } };
    case "members.commands.list": return { commands: structuredClone(params.member_id === 3 ? commands : []) };
    case "members.commands.save": commands = [{ id: 1, name: params.name, description: params.description, template: params.template, position: 0, created_at_ms: 1 }]; return { command: commands[0] };
    case "rooms.list": return { rooms: [] };
    default: return {};
  }
}

beforeEach(async () => {
  setLocale("en");
  gate = null;
  const base = { role: "", personality: "", instructions: "", avatar: "", group_id: null, model: "", tools: null, position: 0, created: 0, unread: false, waiting: false, preview: "", last_at: null };
  rows = [{ ...base, id: 0, name: "Raphael", raphael: true, instructions: "Be brief." }, { ...base, id: 3, name: "Moss", position: 1, instructions: "Be brief." }, { ...base, id: 4, name: "Fern", position: 2 }];
  skillText = "Check one source."; commands = [];
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args?: { method: string; params: Record<string, unknown> }) =>
    command === "core_call" ? answer(args!.method, args!.params ?? {}) : undefined);
  shell = createMembers({
    app: { onEvent: (_: (event: MainEvent) => void) => () => {}, go: vi.fn() } as unknown as AppContext,
    onSelect: () => {}, visible: () => true,
  });
  document.body.append(shell.column, shell.settings.el);
  await shell.load(); await flush();
});
afterEach(() => { shell.hide(); document.body.innerHTML = ""; setLocale("zh-TW"); });

const page = (): HTMLElement => shell.settings.el;
const one = <T extends HTMLElement = HTMLElement>(selector: string): T => {
  const found = page().querySelector<T>(selector);
  expect(found, selector).not.toBeNull();
  return found!;
};
async function openKind(member: number, kind: string): Promise<void> {
  shell.select(member); await flush();
  shell.openSettings(); await flush();
  if (page().dataset.view === "main") one(`.ms-nav [data-ms="cat"][data-cat="${kind}"]`).click(); await flush();
}
async function writeInstructions(words: string): Promise<void> {
  one('[data-ms="edit"][data-field="instructions"]').click(); await flush();
  const field = one<HTMLTextAreaElement>("#ms-instructions");
  field.value = words;
  field.dispatchEvent(new InputEvent("input", { bubbles: true }));
  field.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  await flush();
}
async function openSkill(): Promise<HTMLTextAreaElement> {
  if (!page().querySelector("#ms-skill-text")) { await openKind(3, "skills"); one('[data-ms="skill-open"][data-id="7"]').click(); await flush(); }
  return one<HTMLTextAreaElement>("#ms-skill-text");
}
const type = (field: HTMLInputElement | HTMLTextAreaElement, words: string): void => { field.value = words; field.dispatchEvent(new InputEvent("input", { bubbles: true })); };
const pressInSidebar = async (member: number): Promise<void> => { document.querySelector<HTMLElement>(`.mb-row[data-member="${member}"]`)!.click(); await flush(); };
const reopen = async (member: number): Promise<void> => { await pressInSidebar(member); shell.openSettings(); await flush(); };

test("a skill being rewritten is there again after a press on another member in the sidebar, and saves", async () => {
  type(await openSkill(), "Check every source, twice.");
  await reopen(4);
  expect(page().dataset.view).toBe("main");
  await reopen(3);
  expect(one<HTMLTextAreaElement>("#ms-skill-text").value).toBe("Check every source, twice.");
  one('[data-ms="skill-save"]').click(); await flush();
  expect([skillText, page().dataset.view]).toEqual(["Check every source, twice.", "main"]);
  await pressInSidebar(4); await reopen(3);
  expect(page().dataset.view).toBe("main");
});

test("a command being written is there again after a group was opened, and one written back as it was is not kept", async () => {
  await openKind(3, "skills");
  one('[data-ms="command-add"]').click(); await flush();
  type(one("#ms-command-name"), "missing"); type(one("#ms-command-template"), "Read {input} and list what is missing.");
  window.dispatchEvent(new CustomEvent("raphael:open-room", { detail: 1 })); await flush();
  expect(shell.settings.isOpen()).toBe(false);
  await reopen(3);
  expect([one<HTMLInputElement>("#ms-command-name").value, one<HTMLTextAreaElement>("#ms-command-template").value]).toEqual(["missing", "Read {input} and list what is missing."]);
  one('[data-ms="command-save"]').click(); await flush();
  one('[data-ms="command-open"]').click(); await flush();
  type(one("#ms-command-name"), "other"); type(one("#ms-command-name"), "missing");
  await reopen(4); await reopen(3);
  expect(page().dataset.view).toBe("main");
});

test.each([[true, "Check one source."], [false, "Check every source, twice."]])("a skill saved as the owner leaves for another member's page ends nothing there, and stays as written when it was refused (saved: %s)", async (saves, waiting) => {
  type(await openSkill(), "Check every source, twice.");
  let answered!: () => void;
  gate = method => method === "members.skills.update" ? new Promise((resolve, reject) => { answered = () => { if (saves) resolve(); else reject("[-32000] the core is not running"); }; }) : Promise.resolve();
  one('[data-ms="skill-save"]').click(); await flush();
  await openKind(4, "skills");
  one('[data-ms="command-add"]').click(); await flush();
  type(one("#ms-command-name"), "mine");
  answered(); await flush();
  expect(one<HTMLInputElement>("#ms-command-name").value).toBe("mine");
  gate = null; skillText = "Check one source.";
  await reopen(3);
  expect((await openSkill()).value).toBe(waiting);
});

test.each([[0, "Raphael"], [3, "a member"]])("instructions that could not be saved wait in their field as they were written (%s, %s)", async id => {
  await openKind(id, "soul");
  gate = async method => { if (method === "members.update") throw "[-32000] the core is not running"; };
  await writeInstructions("Write every answer as a short list.");
  gate = null;
  expect(one<HTMLTextAreaElement>("#ms-instructions").value).toBe("Write every answer as a short list.");
  await openKind(4, "soul"); await openKind(id, "soul");
  expect(one<HTMLTextAreaElement>("#ms-instructions").value).toBe("Write every answer as a short list.");
  one("#ms-instructions").dispatchEvent(new FocusEvent("focusout", { bubbles: true })); await flush();
  expect(saved(id).instructions).toBe("Write every answer as a short list.");
  expect(page().querySelector("#ms-instructions")).toBeNull();
});

test("two apps switched off one after the other are both off", async () => {
  await openKind(3, "tools");
  const waiting: (() => void)[] = [], tool = (id: string): HTMLElement => one(`[data-ms="tool"][data-id="${id}"]`);
  gate = method => method === "members.update" ? new Promise(resolve => { waiting.push(resolve); }) : Promise.resolve();
  tool("gmail").click(); await flush();
  tool("slack").click(); await flush();
  expect(["gmail", "slack", "notion"].map(id => tool(id).getAttribute("aria-checked"))).toEqual(["false", "false", "true"]);
  while (waiting.length) { waiting.shift()!(); await flush(); }
  expect(saved(3).tools).toEqual(["web", "notion"]);
});
