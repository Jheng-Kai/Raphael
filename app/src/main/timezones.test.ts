// @vitest-environment happy-dom
import { startComposition } from "./test-support/composition";
import { afterEach, expect, test, vi } from "vitest";
import { setLocale } from "./i18n";
import { openTimezoneMenu } from "./timezones";
import { closeMenu } from "./ui";

afterEach(() => { closeMenu(); document.body.innerHTML = ""; });
test("the zone menu is the searchable picker the language menu uses: its search field, the chosen zone ticked, a city with its zone beside it", () => {
  setLocale("zh-TW");
  const anchor = document.createElement("button"); document.body.append(anchor);
  const pick = vi.fn();
  openTimezoneMenu(anchor, "", pick);
  expect(document.querySelector(".menu.lang-menu .lang-search input[type=\"search\"]")).not.toBeNull();
  expect(document.querySelector('[data-choice=""]')!.getAttribute("aria-checked")).toBe("true");
  expect(document.querySelectorAll('[aria-checked="true"]')).toHaveLength(1);
  expect([...document.querySelectorAll(".lang-list .ck")].filter(tick => tick.querySelector("svg")).map(tick => (tick.parentElement as HTMLElement).dataset.choice)).toEqual([""]);
  const input = document.querySelector<HTMLInputElement>('input[type="search"]')!;
  const commit = startComposition(input, "台北");
  expect(pick).not.toHaveBeenCalled();
  commit();
  expect(document.querySelectorAll("[data-choice]")).toHaveLength(1);
  const taipei = document.querySelector<HTMLButtonElement>('[data-choice="Asia/Taipei"]')!;
  expect([taipei.querySelector(".mt")!.textContent, taipei.querySelector(".msource")!.textContent]).toEqual(["台北", "Asia/Taipei"]);
  taipei.click();
  expect(pick).toHaveBeenCalledWith("Asia/Taipei");
  openTimezoneMenu(anchor, "Asia/Taipei", pick);
  document.querySelector<HTMLButtonElement>('[data-choice=""]')!.click();
  expect(pick).toHaveBeenLastCalledWith("");
});

test("Home and End edit the query and choosing the current zone returns focus without saving", () => {
  const anchor = document.createElement("button"); document.body.append(anchor);
  const pick = vi.fn();
  openTimezoneMenu(anchor, "UTC", pick);
  const field = document.querySelector<HTMLInputElement>("[data-choice-search]")!;
  field.value = "UTC"; field.dispatchEvent(new Event("input"));
  const first = document.querySelector<HTMLElement>("[data-choice]")!;
  Object.defineProperty(first, "offsetParent", { value: document.body });
  for (const key of ["Home", "End"]) {
    expect(field.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))).toBe(true);
    expect(document.activeElement).toBe(field);
  }
  const composing = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  Object.defineProperty(composing, "keyCode", { value: 229 });
  expect(field.dispatchEvent(composing)).toBe(true);
  expect(document.activeElement).toBe(field);
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(document.querySelector("#app-popover")).toBeNull();
  expect(document.activeElement).toBe(anchor);
  expect(pick).not.toHaveBeenCalled();
});
