// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installContextMenus } from "./context-menu";
import { replyContentHTML } from "./message-content";
import { mountRowMenu, reactionControlHTML } from "./message-metadata";
import { partActionsHTML } from "./timeline";
import { closeMenu } from "./ui";

let stop: () => void;
beforeEach(() => {
  const actions = partActionsHTML(true);
  const text = "First\n\n![Hill](https://example.com/a.png)\n\nLast";
  const reply = replyContentHTML(text, "", undefined, undefined, actions, actions);
  document.body.innerHTML = '<header id="window-chrome"></header><section>' +
    ["room", "side"].map(kind => `<li data-${kind}-message="1"><div class="chat-message">${reply}<div class="message-actions">${reactionControlHTML()}</div><textarea></textarea></div></li>`).join("") + "</section>";
  mountRowMenu(document.querySelector("section")!);
  stop = installContextMenus();
});
afterEach(() => {
  stop(); closeMenu(); vi.unstubAllGlobals(); document.body.replaceChildren();
});
const menu = () => document.querySelector<HTMLElement>("#app-popover")!;
function key(target: Element, value: string) {
  const event = new KeyboardEvent("keydown", { key: value, shiftKey: value === "F10", bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

test("room and side thread menu keys follow the focused bubble and Escape restores its control", () => {
  for (const message of document.querySelectorAll(".chat-message")) {
    const copies = [...message.querySelectorAll<HTMLButtonElement>('[data-act="copy-message"]')];
    const react = message.querySelector<HTMLButtonElement>('[data-act="react-message"]')!;
    const used = vi.fn();
    copies.forEach((button, index) => {
      button.addEventListener("click", () => used(index));
      button.closest(".ans-line")!.querySelector(".ans")!.getBoundingClientRect = () => new DOMRect(90, 50 + index * 100, 210, 40);
    });
    for (const value of ["ContextMenu", "F10"]) {
      for (const [index, control] of [...copies, react].entries()) {
        control.focus();
        expect(key(control, value)).toBe(true);
        expect(menu().style.left).toBe("302px");
        expect(menu().style.top).toBe(index === 0 ? "66px" : "166px");
        expect(menu().contains(document.activeElement)).toBe(true);
        key(document.activeElement!, "Escape");
        expect(menu()).toBeNull();
        expect(document.activeElement).toBe(control);
        key(control, value);
        menu().querySelector("button")!.click();
        expect(used).toHaveBeenLastCalledWith(Math.min(index, 1));
      }
      const field = message.querySelector("textarea")!;
      field.focus();
      expect(key(field, value)).toBe(false);
      expect(menu()).toBeNull();
    }
  }
});

test("a room menu has the full height beside a pointer and ignores a right drag", () => {
  vi.stubGlobal("innerHeight", 380);
  document.getElementById("window-chrome")!.getBoundingClientRect = () => new DOMRect(0, 0, 720, 32);
  const target = document.querySelector(".ans p")!;
  const open = (x: number) => target.dispatchEvent(new MouseEvent("contextmenu", { button: 2, clientX: x, clientY: 200, bubbles: true, cancelable: true }));
  target.dispatchEvent(new MouseEvent("pointerdown", { button: 2, clientX: 200, clientY: 200, bubbles: true }));
  open(220);
  expect(menu()).toBeNull();
  open(220);
  expect(menu().style.left).toBe("222px");
  expect(menu().style.top).toBe("196px");
  expect(menu().style.maxHeight).toBe("328px");
  key(document.activeElement!, "Escape");
  expect(document.activeElement).toBe(target.closest(".ans-line")!.querySelector("button"));
});

test("room and side thread Copy take a selection across a chart and ignore a drawing alone", async () => {
  const writeText = vi.fn(async () => {});
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  try {
    for (const message of document.querySelectorAll(".chat-message")) {
      const bubble = message.querySelector(".ans")!;
      bubble.innerHTML = '<div class="message-text"><p>Start here</p><section class="message-chart">Legend</section><p>finish there</p></div>';
      const [start, end] = bubble.querySelectorAll("p");
      const range = document.createRange();
      range.setStart(start!.firstChild!, 6);
      range.setEnd(end!.firstChild!, 6);
      const selected = getSelection()!;
      selected.removeAllRanges(); selected.addRange(range);
      start!.dispatchEvent(new MouseEvent("contextmenu", { button: 2, cancelable: true, bubbles: true }));
      menu().querySelector("button")!.click();
      await vi.waitFor(() => expect(writeText).toHaveBeenLastCalledWith("here\nfinish"));
      writeText.mockClear();
      selected.selectAllChildren(bubble.querySelector(".message-chart")!);
      const button = bubble.closest(".ans-line")!.querySelector("button")!;
      const ownCopy = vi.fn();
      button.addEventListener("click", ownCopy);
      start!.dispatchEvent(new MouseEvent("contextmenu", { button: 2, cancelable: true, bubbles: true }));
      menu().querySelector("button")!.click();
      expect(ownCopy).toHaveBeenCalledOnce();
      expect(writeText).not.toHaveBeenCalled();
    }
  } finally {
    getSelection()!.removeAllRanges();
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else delete (navigator as { clipboard?: unknown }).clipboard;
  }
});
