// @vitest-environment happy-dom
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
  input.value = "台北"; input.dispatchEvent(new Event("input"));
  expect(document.querySelectorAll("[data-choice]")).toHaveLength(1);
  const taipei = document.querySelector<HTMLButtonElement>('[data-choice="Asia/Taipei"]')!;
  expect([taipei.querySelector(".mt")!.textContent, taipei.querySelector(".msource")!.textContent]).toEqual(["台北", "Asia/Taipei"]);
  taipei.click();
  expect(pick).toHaveBeenCalledWith("Asia/Taipei");
  openTimezoneMenu(anchor, "Asia/Taipei", pick);
  document.querySelector<HTMLButtonElement>('[data-choice=""]')!.click();
  expect(pick).toHaveBeenLastCalledWith("");
});
