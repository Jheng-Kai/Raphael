// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { installMock } from "./mock-ipc.js";
import { scenes } from "./scenes/index.mjs";

const fixture = JSON.parse(readFileSync(resolve(import.meta.dirname, "fixture.json"), "utf8"));
describe("real app entry with the shared look fixture", () => {
  let state;
  afterAll(() => window.happyDOM.abort());
  beforeAll(async () => {
    document.documentElement.innerHTML = readFileSync(resolve(import.meta.dirname, "../../index.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
    HTMLElement.prototype.scrollTo = () => {};
    HTMLElement.prototype.scrollIntoView = () => {};
    state = installMock(fixture);
    await import("../../src/main/main.ts");
    await vi.waitFor(() => expect(document.querySelector('.page-agent:not([hidden]) .conversation-trigger')).not.toBeNull());
  }, 30000);
  const viaAccountMenu = async item => {
    document.querySelector('#nav .sidebar-account').click();
    await vi.waitFor(() => expect(document.querySelector('#app-popover.account-menu')).not.toBeNull());
    document.querySelector(`#app-popover.account-menu [data-account="${item}"]`).click();
  };
  it("boots and navigates all primary destinations and settings without unmocked calls", async () => {
    expect(document.querySelector('.page-home, #nav [data-go]')).toBeNull();
    expect(document.querySelector('.mb-chief[aria-current="true"]')).not.toBeNull();
    document.querySelector('.mb-chief').click();
    await vi.waitFor(() => expect(document.querySelector(".page-agent:not([hidden]) .conversation-trigger")).not.toBeNull());
    await vi.waitFor(() => expect(document.querySelector(".conversation-caption")).toBeNull());
    await vi.waitFor(() => {
      const reply = document.querySelector(scenes.find(scene => scene.name === "chat").steps[0].selector);
      expect(reply?.querySelector(".message-text")?.textContent).toContain("這週的研究有三個重點");
      expect(reply?.closest("[hidden]")).toBeNull();
    });
    for (const destination of ["dictation", "agent"]) {
      if (destination === "agent") document.querySelector(".mb-chief").click(); else await viaAccountMenu(destination);
      await vi.waitFor(() => expect(document.querySelector(`.page.page-${destination}:not([hidden])`), destination).not.toBeNull());
    }
    expect(document.querySelector('#nav .nav[data-go="automations"]')).toBeNull();
    await viaAccountMenu("calendar");
    await vi.waitFor(() => expect(document.querySelector('.au-page:not([hidden]) .au-calendar-scroll')).not.toBeNull());
    expect(document.querySelector('#nav [aria-current="page"], #nav .nav[aria-current="true"]')).toBeNull();
    await viaAccountMenu("settings");
    await vi.waitFor(() => expect(document.querySelector('.modal-scrim [data-pane="general"]')).not.toBeNull());
    const panes = ["general", "models", "usage", "tools", "skills", "dictation", "safety", "about"];
    expect([...document.querySelectorAll('.modal-scrim [data-pane]')].map(tab => tab.dataset.pane)).toEqual(panes);
    for (const pane of panes) {
      document.querySelector(`.modal-scrim [data-pane="${pane}"]`).click();
      await vi.waitFor(() => expect(document.querySelector(`.modal-scrim [data-pane="${pane}"][aria-current="page"]`), pane).not.toBeNull());
    }
    expect(state.errors).toEqual([]);
  });
  it("saves the dictation switch, keeps the voice key's microphone, and removes and restores the account menu destination", async () => {
    document.querySelector('.modal-scrim:not([hidden]) [data-act="close"]')?.click();
    await viaAccountMenu("dictation");
    await viaAccountMenu("settings");
    const openShortcuts = () => document.querySelector('.modal-scrim [data-pane="dictation"]').click();
    const toggle = () => document.querySelector('[data-k="dictation-enabled"]');
    const closeSettings = () => document.querySelector('.modal-scrim [data-act="close"]').click();
    openShortcuts();
    expect(toggle()?.getAttribute("aria-checked")).toBe("true");
    await vi.waitFor(() => expect(state.calls).toContainEqual({ command: "core_call", method: "audio.monitor", params: { on: true } }));
    const beforeOff = state.calls.length;
    toggle().click();
    await vi.waitFor(() => {
      expect(toggle()?.getAttribute("aria-checked")).toBe("false");
      expect(state.calls.slice(beforeOff)).toContainEqual({ command: "device_settings_set", patch: { dictation: false } });
    });
    expect(state.calls.slice(beforeOff)).not.toContainEqual({ command: "core_call", method: "models.ensure", params: { cancel: true } });
    expect(state.calls.slice(beforeOff)).not.toContainEqual({ command: "core_call", method: "audio.monitor", params: { on: false } });
    closeSettings();
    await vi.waitFor(() => expect(document.querySelector('.page-agent:not([hidden])')).not.toBeNull());
    document.querySelector('#nav .sidebar-account').click();
    expect(document.querySelector('#app-popover.account-menu [data-account="dictation"]')).toBeNull();
    document.querySelector('#app-popover.account-menu [data-account="settings"]').click();
    openShortcuts();
    expect(toggle()?.getAttribute("aria-checked")).toBe("false");
    const beforeOn = state.calls.length;
    toggle().click();
    await vi.waitFor(() => {
      expect(toggle()?.getAttribute("aria-checked")).toBe("true");
      expect(state.calls.slice(beforeOn)).toContainEqual({ command: "device_settings_set", patch: { dictation: true } });
    });
    closeSettings();
    await viaAccountMenu("dictation");
    await vi.waitFor(() => expect(document.querySelector('.page-dictation:not([hidden])')).not.toBeNull());
    await viaAccountMenu("settings");
    expect(state.errors).toEqual([]);
  });

  it("shows this month's spending above each subscription's allowance, with the shared fixture", async () => {
    document.querySelector('.modal-scrim [data-pane="usage"]').click();
    await vi.waitFor(() => expect(document.querySelectorAll(".run-allowance .run-subscription").length).toBeGreaterThan(0));
    await vi.waitFor(() => expect(document.querySelector('[data-usage-tab="overview"][aria-selected="true"]')).not.toBeNull());
    expect(document.querySelector('[data-row="raphael-spend"]')).not.toBeNull();
    expect(document.querySelector(".run-tiles, .run-bill, .ua-card")).toBeNull();
  });
  it("deletes a dictionary word through its overflow menu and keeps undo available", async () => {
    document.querySelector('.modal-scrim [data-act="close"]').click();
    await viaAccountMenu("dictation");
    await vi.waitFor(() => expect(document.querySelector('[data-dictation-tab="dictionary"]')).not.toBeNull());
    document.querySelector('[data-dictation-tab="dictionary"]').click();
    await vi.waitFor(() => expect(document.querySelectorAll('.wrow')).toHaveLength(2));
    expect(document.querySelector('.wrow .danger')).toBeNull();
    const word = document.querySelector('.wrow'), id = word.dataset.id;
    const menu = word.querySelector('[data-act="word-menu"]');
    menu.click();
    document.querySelector('#app-popover [data-pick="delete"]').dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(document.querySelector('#app-popover')).toBeNull());
    expect(document.activeElement).toBe(menu);
    expect(state.calls).not.toContainEqual({ command: "window_hotkey", kind: "cancel" });
    expect(state.errors).toEqual([]);
    menu.click();
    const remove = document.querySelector('#app-popover [data-pick="delete"]');
    expect(remove).not.toBeNull();
    remove.click();
    expect(document.querySelector(`.wrow[data-id="${id}"]`)).toBeNull();
    expect(document.querySelectorAll('.wrow')).toHaveLength(1);
    expect(state.calls.filter(call => call.method === 'dictionary.delete')).toHaveLength(0);
    const undo = document.querySelector('.toast button');
    expect(undo).not.toBeNull();
    undo.click();
    expect(document.querySelector(`.wrow[data-id="${id}"]`)).not.toBeNull();
  });
  it("opens a dictionary word's overflow menu on a right click anywhere on it, at the pointer, and keeps no browser menu elsewhere", async () => {
    const word = document.querySelector('.wrow');
    word.querySelector('[data-act="word-menu"]').click();
    const items = () => [...document.querySelectorAll('#app-popover [data-pick]')].map(item => item.dataset.pick);
    const viaMore = items();
    expect(viaMore).toEqual(["delete"]);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(document.querySelector('#app-popover')).toBeNull());
    word.querySelector('.word').dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 2, clientX: 210, clientY: 150 }));
    const right = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 210, clientY: 150 });
    word.querySelector('.word').dispatchEvent(right);
    expect(right.defaultPrevented).toBe(true);
    expect(items()).toEqual(viaMore);
    expect(document.querySelector('#app-popover').style.left).toBe("210px");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
    const plain = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
    document.querySelector('.page-dictation, #main').dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(true);
    expect(document.querySelector('#app-popover')).toBeNull();
    expect(state.errors).toEqual([]);
  });
  it("routes mouse side buttons between members and the calendar and dismisses Settings independently", async () => {
    const press = button => {
      const event = new MouseEvent("mousedown", { button, bubbles: true, cancelable: true });
      document.body.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    };
    const select = id => document.querySelector(`#nav [data-member="${id}"]`).click();
    const selected = () => document.querySelector('#nav [data-member][aria-current="true"]')?.dataset.member;
    select(1);
    select(2);
    expect(selected()).toBe("2");
    await viaAccountMenu("settings");
    document.querySelector('.modal-scrim [data-pane="about"]').click();
    expect(document.documentElement.dataset.windowModal).toBe("true");
    press(3);
    expect(document.documentElement.dataset.windowModal).toBeUndefined();
    expect(selected()).toBe("2");
    press(4);
    expect(document.documentElement.dataset.windowModal).toBe("true");
    expect(document.querySelector('.modal-scrim [data-pane="about"]')?.getAttribute("aria-current")).toBe("page");
    expect(selected()).toBe("2");
    press(3);
    expect(document.documentElement.dataset.windowModal).toBeUndefined();
    press(3);
    expect(selected()).toBe("1");
    press(4);
    expect(selected()).toBe("2");
    await viaAccountMenu("calendar");
    expect(document.querySelector(".au-page:not([hidden])")).not.toBeNull();
    press(3);
    expect(selected()).toBe("2");
    press(4);
    expect(document.querySelector(".au-page:not([hidden])")).not.toBeNull();
    expect(state.errors).toEqual([]);
  });
});
