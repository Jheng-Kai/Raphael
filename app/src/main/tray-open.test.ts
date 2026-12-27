import { describe, expect, test } from "vitest";
import { followTray, type TrayTarget } from "./tray-open";
import type { MainEvent, TrayAction, TrayPage } from "./types";

function fakeWindow(inGuide = false): TrayTarget & { done: string[] } {
  const done: string[] = [];
  return {
    done,
    inGuide: () => inGuide,
    go: (page, action) => void done.push(action ? `${page} ${action}` : page),
  };
}

const open = (page: TrayPage, action?: TrayAction): MainEvent => ({ type: "TrayOpen", page, action });

describe("the tray's choice of a page", () => {
  test.each(["agent", "settings"] as const)("opens the %s page and nothing more", (page) => {
    const target = fakeWindow();
    followTray(open(page), target);
    expect(target.done).toEqual([page]);
  });

  test("search and new teammate open the same commands as the keyboard", () => {
    const target = fakeWindow();
    followTray(JSON.parse('{"type":"TrayOpen","page":"agent","action":"search"}'), target);
    followTray(JSON.parse('{"type":"TrayOpen","page":"agent","action":"new"}'), target);
    expect(target.done).toEqual(["agent search", "agent new"]);
  });

  test("settings ignores conversation commands and old dictation destinations stay closed", () => {
    const target = fakeWindow();
    followTray(open("settings", "new"), target);
    followTray(JSON.parse('{"type":"TrayOpen","page":"dictionary","action":"add-word"}'), target);
    followTray(JSON.parse('{"type":"TrayOpen","page":"history"}'), target);
    expect(target.done).toEqual(["settings"]);
  });

  test("the first-run guide stays in front of every tray destination", () => {
    const target = fakeWindow(true);
    for (const event of [open("agent"), open("agent", "search"), open("agent", "new"), open("settings")]) followTray(event, target);
    expect(target.done).toEqual([]);
  });

  test("events that are not the tray's are left alone", () => {
    const target = fakeWindow();
    followTray({ type: "Level", value: 0.5 }, target);
    followTray({ type: "LearnLimited", app: "vscode", reason: "accessibility_off" }, target);
    expect(target.done).toEqual([]);
  });
});
