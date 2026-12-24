// @vitest-environment happy-dom
import { afterEach, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { closeMenu, openMenu } from "./ui";

const css = readFileSync(join(import.meta.dirname, "styles.css"), "utf8");

afterEach(() => { closeMenu(); document.body.innerHTML = ""; });

test("a menu's check stands at the end of the chosen row, after its name", () => {
  const anchor = document.body.appendChild(document.createElement("button"));
  openMenu(anchor, [{ value: "a", label: "A", detail: "1" }, { value: "b", label: "B" }], "a", () => {});
  const check = document.querySelector("#app-popover .ck svg")!.closest(".ck")!;
  expect(check.previousElementSibling).not.toBeNull();
  expect(check.nextElementSibling).toBeNull();
});

test("a menu under a dropdown is never narrower than a menu and as wide as a wider dropdown", () => {
  const anchor = document.body.appendChild(document.createElement("button"));
  anchor.className = "sel";
  anchor.getBoundingClientRect = () => new DOMRect(0, 0, 320, 32);
  openMenu(anchor, [{ value: "a", label: "A" }], "a", () => {});
  expect(document.getElementById("app-popover")!.style.getPropertyValue("--menu-from")).toBe("320px");
  expect(css).toMatch(/\.menu \{[^}]*min-width: max\(202px, var\(--menu-from, 0px\)\);/);
});

test("the chosen row is lit until the pointer is on a row", () => {
  expect(css).toMatch(/\.menu:not\(\.lang-menu, :has\(button:hover\)\) \.menu-choice\[role="menuitemradio"\]\[aria-checked="true"\] \{ background: var\(--hover\); \}/);
});
