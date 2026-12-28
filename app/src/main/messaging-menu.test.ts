// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test } from "vitest";
import { installContextMenus, overflowAt, uncoveredOverflows } from "./context-menu";
import { emptyMessagingView, messagingHTML } from "./messaging";
import { closeMenu } from "./ui";

const status = { connected: true, enabled: true, running: true, error: null, bot: { username: "raph_bot" }, allowed: [{ user_id: "42", name: "Ann" }], pending: [] };

let stop: () => void;
beforeEach(() => {
  stop = installContextMenus(document);
});
afterEach(() => {
  stop();
  closeMenu();
});

test("right-clicking the Telegram bot, person or unplug opens no menu", () => {
  document.body.innerHTML = messagingHTML({ ...emptyMessagingView(), status, expanded: true });
  const section = document.querySelector(".msg")!;
  expect(section.querySelector("[data-overflow], [aria-haspopup=menu]")).toBeNull();

  for (const selector of [".msg-head", ".msg-person", '[data-msg="disconnect"]']) {
    const target = section.querySelector(selector)!;
    const mouse = { bubbles: true, cancelable: true, button: 2, clientX: 300, clientY: 200 };
    target.dispatchEvent(new MouseEvent("pointerdown", mouse));
    const menu = new MouseEvent("contextmenu", mouse);
    target.dispatchEvent(menu);
    expect(menu.defaultPrevented).toBe(true);
    expect(overflowAt(target)).toBeNull();
    expect(document.querySelector("#app-popover")).toBeNull();
  }
});

test.each(["telegram", "slack", "discord"] as const)("each of several paired people in %s has a red bin and no menu", kind => {
  document.body.innerHTML = messagingHTML({ ...emptyMessagingView(), kind, status: { ...status, allowed: [...status.allowed, { name: "Bo", user_id: "43" }] }, expanded: true });
  expect(document.querySelectorAll('[data-msg="user-remove"]')).toHaveLength(2);
  const button = document.querySelector('[data-msg="user-remove"]')!;
  expect(button.classList.contains("danger")).toBe(true);
  expect(button.getAttribute("aria-label")).toBe("移除 Ann");
  expect(document.querySelector("[data-overflow], [aria-haspopup=menu]")).toBeNull();
  expect(overflowAt(document.querySelector(".msg-who"))).toBeNull();
  expect(uncoveredOverflows()).toEqual([]);
});
