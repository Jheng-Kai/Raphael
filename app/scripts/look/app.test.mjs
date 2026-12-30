// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { installMock } from "./mock-ipc.js";
import { scenes } from "./scenes/index.mjs";

const fixture = JSON.parse(readFileSync(resolve(import.meta.dirname, "fixture.json"), "utf8"));
describe("real app entry with the shared look fixture", () => {
  const { dictationText } = scenes.find(scene => scene.name === "member-composer-learn").fixture;
  let state;
  afterAll(() => window.happyDOM.abort());
  beforeAll(async () => {
    document.documentElement.innerHTML = readFileSync(resolve(import.meta.dirname, "../../index.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
    HTMLElement.prototype.scrollTo = () => {};
    HTMLElement.prototype.scrollIntoView = () => {};
    state = installMock(fixture, { fixture: { dictationText } });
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
    expect(document.querySelector('.rz-entry[aria-current="true"]')).not.toBeNull();
    expect(document.querySelector('.mb-chief[aria-current="true"]')).toBeNull();
    document.querySelector('.mb-chief').click();
    await vi.waitFor(() => expect(document.querySelector(".page-agent:not([hidden]) .conversation-trigger")).not.toBeNull());
    await vi.waitFor(() => expect(document.querySelector(".conversation-caption")).toBeNull());
    await vi.waitFor(() => {
      const reply = document.querySelector(scenes.find(scene => scene.name === "chat").steps[0].selector);
      expect(reply?.querySelector(".message-text")?.textContent).toContain("這週的研究有三個重點");
      expect(reply?.closest("[hidden]")).toBeNull();
    });
    for (const destination of ["agent", "dictation"]) {
      if (destination === "agent") document.querySelector(".mb-chief").click(); else await viaAccountMenu(destination);
      await vi.waitFor(() => expect(document.querySelector(`.page.page-${destination}:not([hidden])`), destination).not.toBeNull());
    }
    expect(document.querySelector('#nav .nav[data-go="automations"]')).toBeNull();
    expect(document.querySelector(".au-page")).toBeNull();
    expect(document.querySelector('#nav [aria-current="page"], #nav .nav[aria-current="true"]')).toBeNull();
    await viaAccountMenu("settings");
    await vi.waitFor(() => expect(document.querySelector('.modal-scrim [data-pane="general"]')).not.toBeNull());
    const panes = ["general", "models", "usage", "tools", "skills", "dictation", "safety", "phone", "about"];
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
    const textarea = document.body.appendChild(document.createElement("textarea"));
    const pasted = [];
    textarea.addEventListener("dictation-pasted", event => pasted.push(event.detail));
    textarea.focus();
    expect(document.activeElement).toBe(textarea);
    state.emit({ type: "DictationPasted", text: "While off" });
    expect(pasted).toEqual([]);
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
    textarea.focus();
    state.emit({ type: "DictationPasted", text: "While on" });
    expect(pasted).toEqual(["While on"]);
    textarea.remove();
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
  it("deletes a dictionary word with its red trash, only after the red confirmation", async () => {
    document.querySelector('.modal-scrim [data-act="close"]').click();
    await viaAccountMenu("dictation");
    await vi.waitFor(() => expect(document.querySelector('[data-dictation-tab="dictionary"]')).not.toBeNull());
    document.querySelector('[data-dictation-tab="dictionary"]').click();
    await vi.waitFor(() => expect(document.querySelectorAll('.wrow')).toHaveLength(2));
    expect(document.querySelector('.wrow [data-act="word-menu"], .wrow [aria-haspopup="menu"]')).toBeNull();
    const word = document.querySelector('.wrow'), id = word.dataset.id;
    const trash = word.querySelector('[data-act="word-delete"]');
    expect(trash.classList.contains("danger")).toBe(true);
    trash.click();
    await vi.waitFor(() => expect(document.querySelector('.mb-delete [data-dlg="cancel"]')).not.toBeNull());
    document.querySelector('.mb-delete [data-dlg="cancel"]').click();
    await vi.waitFor(() => expect(document.querySelector('.mb-delete')).toBeNull());
    expect(document.querySelector(`.wrow[data-id="${id}"]`)).not.toBeNull();
    expect(state.calls.filter(call => call.method === 'dictionary.delete')).toHaveLength(0);
    trash.click();
    await vi.waitFor(() => expect(document.querySelector('.mb-delete [data-dlg="delete"]')).not.toBeNull());
    document.querySelector('.mb-delete [data-dlg="delete"]').click();
    await vi.waitFor(() => expect(document.querySelector(`.wrow[data-id="${id}"]`)).toBeNull());
    expect(document.querySelectorAll('.wrow')).toHaveLength(1);
    expect(state.calls.filter(call => call.method === 'dictionary.delete')).toHaveLength(1);
    expect(document.querySelector('.toast button')).toBeNull();
    expect(state.errors).toEqual([]);
  });
  it("a right click on a dictionary word opens no menu, and no browser menu opens anywhere", async () => {
    const word = document.querySelector('.wrow');
    word.querySelector('.word').dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 2, clientX: 210, clientY: 150 }));
    const right = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 210, clientY: 150 });
    word.querySelector('.word').dispatchEvent(right);
    expect(right.defaultPrevented).toBe(true);
    expect(document.querySelector('#app-popover')).toBeNull();
    const plain = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
    document.querySelector('.page-dictation, #main').dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(true);
    expect(document.querySelector('#app-popover')).toBeNull();
    expect(state.errors).toEqual([]);
  });
  it("routes mouse side buttons between members and dictation and dismisses Settings independently", async () => {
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
    await viaAccountMenu("dictation");
    expect(document.querySelector(".page.page-dictation:not([hidden])")).not.toBeNull();
    press(3);
    expect(selected()).toBe("2");
    press(4);
    expect(document.querySelector(".page.page-dictation:not([hidden])")).not.toBeNull();
    expect(state.errors).toEqual([]);
  });
  it("sending a corrected dictation from a member's rich composer teaches the dictionary", async () => {
    document.querySelector('#nav [data-member="1"]').click();
    const composer = document.querySelector(".page-agent:not([hidden]) .mb-chat:not([hidden]) .composer");
    const input = composer.querySelector(".cmp-input");
    const editable = composer.querySelector('[contenteditable="true"]');
    const { before, after } = dictationText;
    const pasted = [];
    composer.addEventListener("dictation-pasted", event => pasted.push(event.detail));
    editable.focus();
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", before);
    editable.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    expect(input.value).toBe(before);
    expect(document.activeElement).toBe(editable);
    state.emit({ type: "DictationPasted", text: before });
    expect(pasted).toEqual([before]);
    input.value = after;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const corrections = () => state.calls.filter(call => call.method === "dictionary.correct");
    expect(corrections()).toEqual([]);
    composer.querySelector(".cmp-send").click();
    await vi.waitFor(() => expect(state.calls).toContainEqual(expect.objectContaining({ command: "agent_ask_text", text: after })));
    expect(corrections()).toEqual([{ command: "core_call", method: "dictionary.correct", params: { edits: [{ before, after }] } }]);
    expect(state.errors).toEqual([]);
  });
});
