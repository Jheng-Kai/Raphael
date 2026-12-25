// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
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
  expect([...taipei.children].map(part => [part.className, part.textContent])).toEqual([["mzone", "GMT+08:00"], ["mt", "台北"], ["msource", "Asia/Taipei"], ["ck", ""]]);
  taipei.click();
  expect(pick).toHaveBeenCalledWith("Asia/Taipei");
  openTimezoneMenu(anchor, "Asia/Taipei", pick);
  expect(document.querySelector('[data-choice="Asia/Taipei"]')!.lastElementChild!.querySelector("svg")).not.toBeNull();
  expect(document.querySelector('[data-choice="UTC"] .mzone')!.textContent).toBe("GMT+00:00");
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

test("a menu where one is chosen puts its check at the right end, its rows stand 2 px apart and its search field shows the keyboard's place", () => {
  const sheet = readFileSync(join(import.meta.dirname, "styles.css"), "utf8").replace(/\r\n/g, "\n");
  expect(sheet).toContain(".lang-list > * + * { margin-top: var(--menu-gap); }");
  expect(sheet).toContain(":where(:root[data-keys]) .lang-search:focus-within { border-bottom-color: var(--focus); }");
});

test("timezone menus reuse each offset within an hour and refresh it at the hour boundary", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const reads = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
  const anchor = document.body.appendChild(document.createElement("button"));
  try {
    vi.setSystemTime(new Date("2024-03-10T06:59:00Z"));
    const open = () => openTimezoneMenu(anchor, "America/New_York", vi.fn(), "New_York");
    const label = () => document.querySelector('[data-choice="America/New_York"] .mzone')?.textContent;
    open();
    expect(label()).toBe("GMT-05:00");
    const count = reads.mock.calls.length;
    expect(count).toBe(new Set(["UTC", "America/New_York", Intl.DateTimeFormat().resolvedOptions().timeZone, ...Intl.supportedValuesOf("timeZone")]).size);
    vi.setSystemTime(new Date("2024-03-10T06:59:59Z"));
    open();
    expect(reads).toHaveBeenCalledTimes(count);
    vi.setSystemTime(new Date("2024-03-10T07:00:00Z"));
    open();
    expect(reads).toHaveBeenCalledTimes(count * 2);
    expect(label()).toBe("GMT-04:00");
  } finally { reads.mockRestore(); vi.useRealTimers(); }
});
