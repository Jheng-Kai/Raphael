import { expect, test } from "vitest";
import { connectedApps, createToolSwitches, toolOn, toolsAfterToggle } from "./member-tools";
import type { Member } from "./types";

const choices = { tools: ["files"], connections: [
  { id: "notion", name: "Notion", enabled: true }, { id: "github", name: "GitHub", enabled: true }, { id: "slack", name: "Slack", enabled: false },
] };

test("only the apps the owner left on are the member's to choose among", () => {
  expect(connectedApps(choices).map(app => app.id)).toEqual(["notion", "github"]);
});

test("a member with no list may use every app, and one with a list only what it names", () => {
  expect(toolOn(null, "notion")).toBe(true);
  expect(toolOn(["github"], "notion")).toBe(false);
  expect(toolOn(["github"], "github")).toBe(true);
});

test("switching an app off from the default writes the list without it, and switching it back on writes null again", () => {
  const off = toolsAfterToggle(null, choices, "notion");
  expect(off).toEqual(["files", "github"]);
  expect(toolsAfterToggle(off, choices, "notion")).toBeNull();
});

test("an app that is off in the settings is not part of what every app means", () => {
  expect(toolsAfterToggle(["files", "github"], choices, "notion")).toBeNull();
  expect(toolsAfterToggle(["files"], choices, "github")).toEqual(["files", "github"]);
});

test("app switches pressed quickly are saved in turn, and a refused one alone goes back", async () => {
  const member = { id: 3, tools: null } as Member;
  const answers: ((saved: boolean) => void)[] = [], sent: Member["tools"][] = [];
  const switches = createToolSwitches((_id, patch) => new Promise<boolean>(resolve => { sent.push(patch.tools); answers.push(resolve); }));
  const first = switches.toggle(member, choices, "notion"), second = switches.toggle(member, choices, "github");
  await Promise.resolve();
  expect(switches.now(member)).toEqual(["files"]);
  expect(sent).toEqual([["files", "github"]]);
  answers[0]!(false);
  expect(await first).toBe(false);
  await Promise.resolve();
  expect(switches.now(member)).toEqual(["files", "notion"]);
  expect(sent).toEqual([["files", "github"], ["files", "notion"]]);
  answers[1]!(true);
  expect(await second).toBe(true);
  expect(switches.busy()).toBe(false);
});
