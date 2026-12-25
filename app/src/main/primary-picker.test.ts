// @vitest-environment happy-dom
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startComposition } from "./test-support/composition";
import { afterEach, describe, expect, test } from "vitest";
import { openPrimaryPicker } from "./primary-picker";
import type { Member } from "./types";

const member = (id: number, patch: Partial<Member> = {}): Member => ({
  id, name: `成員${id}`, role: `職責${id}`, instructions: "", avatar: "", group_id: null, model: "", tools: null, position: id, created: 0, unread: false, waiting: false, preview: "", last_at: null, ...patch,
});
const MEMBERS = [member(1, { name: "阿福", role: "", chief: true }), member(2, { name: "小晴", role: "研究" }), member(3, { name: "小森", role: "文書" })];

const dialog = (): HTMLElement => document.querySelector<HTMLElement>(".mb-primary-picker")!;
const choice = (id: number): HTMLButtonElement => dialog().querySelector<HTMLButtonElement>(`[data-id="${id}"]`)!;
const setButton = (): HTMLButtonElement => dialog().querySelector<HTMLButtonElement>('[data-dlg="set"]')!;
const checked = (): string[] => [...dialog().querySelectorAll<HTMLElement>('[role="radio"][aria-checked="true"]')].map((el) => el.dataset.id!);

afterEach(() => { document.body.innerHTML = ""; });

describe("the primary contact's window", () => {
  test("lists the members as real buttons of one radio group, none chosen and 設為主要 waiting for one", async () => {
    const answer = openPrimaryPicker({ members: MEMBERS });
    expect(dialog().querySelector("h2")!.textContent).toBe("選擇主要聯絡對象");
    const group = dialog().querySelector('[role="radiogroup"]')!;
    expect(group.getAttribute("aria-label")).toBe("選擇主要聯絡對象");
    const radios = [...group.querySelectorAll<HTMLElement>('[role="radio"]')];
    expect(radios.map((el) => el.dataset.id)).toEqual(["1", "2", "3"]);
    expect(radios.every((el) => el.tagName === "BUTTON" && el.getAttribute("type") === "button")).toBe(true);
    expect(dialog().querySelector("select, input[type=radio], input[type=checkbox]")).toBeNull();
    expect(checked()).toEqual([]);
    expect(setButton().disabled).toBe(true);
    expect(radios[1].textContent).toContain("小晴");
    expect(radios[1].textContent).toContain("研究");
    expect(radios[0].textContent).toBe("阿福幕僚長");
    dialog().querySelector<HTMLElement>('[data-dlg="cancel"]')!.click();
    expect(await answer).toBeNull();
  });

  test("the member whose menu opened it is chosen already, so one press of 設為主要 sets it", async () => {
    const answer = openPrimaryPicker({ members: MEMBERS, chosen: 2 });
    expect(checked()).toEqual(["2"]);
    expect(choice(2).querySelector("svg.i")).not.toBeNull();
    expect(setButton().disabled).toBe(false);
    setButton().click();
    expect(await answer).toBe(2);
    expect(document.querySelector(".mb-primary-picker")).toBeNull();
  });

  test("choosing another moves the choice, and the answer is the one chosen last", async () => {
    const answer = openPrimaryPicker({ members: MEMBERS, chosen: 2 });
    choice(3).focus();
    choice(3).click();
    expect(checked()).toEqual(["3"]);
    expect(choice(3).getAttribute("aria-checked")).toBe("true");
    expect(choice(2).getAttribute("aria-checked")).toBe("false");
    expect(document.activeElement).toBe(choice(3));
    setButton().click();
    expect(await answer).toBe(3);
  });

  test("the chief can be chosen again, and the first id of the list is an answer, not nothing", async () => {
    const answer = openPrimaryPicker({ members: MEMBERS });
    choice(1).click();
    setButton().click();
    expect(await answer).toBe(1);
  });

  test("a member that is not on offer cannot be the answer: a first choice that is not listed chooses nobody", async () => {
    const answer = openPrimaryPicker({ members: MEMBERS, chosen: 99 });
    expect(checked()).toEqual([]);
    expect(setButton().disabled).toBe(true);
    setButton().click();
    expect(document.querySelector(".mb-primary-picker")).not.toBeNull();
    dialog().querySelector<HTMLElement>('[data-dlg="close"]')!.click();
    expect(await answer).toBeNull();
  });

  test("取消, Escape and × leave without an answer", async () => {
    for (const leave of [
      () => dialog().querySelector<HTMLElement>('[data-dlg="cancel"]')!.click(),
      () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })),
      () => dialog().querySelector<HTMLElement>('[data-dlg="close"]')!.click(),
    ]) {
      const answer = openPrimaryPicker({ members: MEMBERS, chosen: 2 });
      leave();
      expect(await answer).toBeNull();
    }
  });

  test("the search narrows the list by name or role, and a choice it hides is dropped, never answered", async () => {
    const answer = openPrimaryPicker({ members: MEMBERS, chosen: 2 });
    const input = dialog().querySelector<HTMLInputElement>("[data-primary-search]")!;
    const commit = startComposition(input, "文書");
    expect(dialog().querySelectorAll(".mb-chat-choice")).toHaveLength(3);
    commit();
    expect([...dialog().querySelectorAll<HTMLElement>('[role="radio"]')].map((el) => el.dataset.id)).toEqual(["3"]);
    expect(checked()).toEqual([]);
    expect(setButton().disabled).toBe(true);
    input.value = "沒有這個人";
    input.dispatchEvent(new Event("input"));
    expect(dialog().querySelector(".mb-none")!.textContent).toBe("沒有相符的名字");
    input.value = "";
    input.dispatchEvent(new Event("input"));
    expect(dialog().querySelectorAll('[role="radio"]')).toHaveLength(3);
    choice(3).click();
    setButton().click();
    expect(await answer).toBe(3);
  });

  test("Enter in the search sets the chosen member, and does nothing while none is chosen", async () => {
    const answer = openPrimaryPicker({ members: MEMBERS });
    const input = dialog().querySelector<HTMLInputElement>("[data-primary-search]")!;
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(document.querySelector(".mb-primary-picker")).not.toBeNull();
    choice(2).click();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(await answer).toBe(2);
  });

  test("immediate: a press on a member answers at once, with no 設為主要, no check and its own title", async () => {
    const answer = openPrimaryPicker({ members: MEMBERS, immediate: true, title: "換成其他角色" });
    expect(dialog().querySelector("h2")!.textContent).toBe("換成其他角色");
    expect(dialog().querySelector('[role="radiogroup"], [role="radio"]')).toBeNull();
    expect(dialog().querySelector('[data-dlg="set"], [data-dlg="cancel"], .mb-dlg-act')).toBeNull();
    expect([...dialog().querySelectorAll<HTMLElement>(".mb-chat-choice")].map((el) => el.tagName)).toEqual(["BUTTON", "BUTTON", "BUTTON"]);
    choice(3).click();
    expect(await answer).toBe(3);
    expect(document.querySelector(".mb-primary-picker")).toBeNull();
  });

  test("immediate: × and Escape leave without an answer, and Enter in the search takes the first member shown", async () => {
    let answer = openPrimaryPicker({ members: MEMBERS, immediate: true });
    dialog().querySelector<HTMLElement>('[data-dlg="close"]')!.click();
    expect(await answer).toBeNull();
    answer = openPrimaryPicker({ members: MEMBERS, immediate: true });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(await answer).toBeNull();
    answer = openPrimaryPicker({ members: MEMBERS, immediate: true });
    const input = dialog().querySelector<HTMLInputElement>("[data-primary-search]")!;
    const commit = startComposition(input, "文書");
    expect(dialog().querySelectorAll(".mb-chat-choice")).toHaveLength(3);
    commit();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(await answer).toBe(3);
  });
});

test("a long name or description is one cut line, told whole where the pointer rests", () => {
  document.body.innerHTML = "";
  void openPrimaryPicker({ members: MEMBERS });
  const row = document.querySelector<HTMLElement>('.mb-chat-choice[data-id="2"]')!;
  const name = row.querySelector<HTMLElement>(".mb-chat-text > b")!;
  row.dispatchEvent(new Event("pointerover", { bubbles: true }));
  expect(row.title).toBe("");
  Object.defineProperty(name, "scrollWidth", { configurable: true, value: 500 });
  Object.defineProperty(name, "clientWidth", { configurable: true, value: 200 });
  name.dispatchEvent(new Event("pointerover", { bubbles: true }));
  expect(row.title).toBe(name.textContent);
  const css = readFileSync(join(__dirname, "member-panel.css"), "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain("\n.mb-chat-choice > .mb-chat-text { flex: 1; }\n.mb-chat-text > :is(b, small) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n");
});

test("one tab stop follows the primary choice and arrows wrap within the search results", async () => {
  const answer = openPrimaryPicker({ members: MEMBERS, chosen: 1 });
  const stops = () => [...dialog().querySelectorAll<HTMLElement>('[role="radio"]')].filter(row => row.tabIndex === 0).map(row => row.dataset.id);
  expect(stops()).toEqual(["1"]);
  const input = dialog().querySelector<HTMLInputElement>("[data-primary-search]")!;
  input.value = "小";
  input.dispatchEvent(new Event("input"));
  expect(stops()).toEqual(["2"]);
  expect(checked()).toEqual([]);
  choice(2).focus();
  for (const [key, id] of [["ArrowUp", 3], ["ArrowRight", 2], ["ArrowDown", 3], ["ArrowLeft", 2]] as const) {
    const arrow = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(arrow);
    expect(arrow.defaultPrevented).toBe(true);
    expect(stops()).toEqual([String(id)]);
    expect(checked()).toEqual(stops());
    expect(document.activeElement).toBe(choice(id));
    expect(dialog().querySelectorAll(".mb-chat-choice > .i")).toHaveLength(1);
  }
  setButton().click();
  expect(await answer).toBe(2);
});
