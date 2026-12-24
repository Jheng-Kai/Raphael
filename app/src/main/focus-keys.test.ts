// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { KEYS_ATTRIBUTE, POINTER_ATTRIBUTE, installFocusKeys } from "./focus-keys";

const keyed = (): boolean => document.documentElement.hasAttribute(KEYS_ATTRIBUTE);
const pointing = (): boolean => document.documentElement.hasAttribute(POINTER_ATTRIBUTE);
const press = (target: EventTarget, key: string): void => {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
};
const point = (target: EventTarget): void => {
  target.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
};

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
  document.body.innerHTML = "";
});

describe("the focus rings follow the keyboard only", () => {
  test("nothing is marked before any key or click", () => {
    stop = installFocusKeys(document);
    expect(keyed()).toBe(false);
  });

  test("Tab marks the window, with or without Shift", () => {
    stop = installFocusKeys(document);
    press(document.body, "Tab");
    expect(keyed()).toBe(true);
    point(document.body);
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }));
    expect(keyed()).toBe(true);
  });

  test("Alt, the dictation key, and the keys typed into a field mark nothing", () => {
    stop = installFocusKeys(document);
    for (const key of ["Alt", "AltGraph", "Control", "Shift", "Enter", " ", "a", "Escape", "ArrowDown"]) press(document.body, key);
    expect(keyed()).toBe(false);
  });

  test("a press of the pointer takes the mark away", () => {
    stop = installFocusKeys(document);
    press(document.body, "Tab");
    point(document.body);
    expect(keyed()).toBe(false);
  });

  test("a handler that stops the events further down cannot hide them", () => {
    stop = installFocusKeys(document);
    const button = document.createElement("button");
    document.body.append(button);
    button.addEventListener("keydown", (event) => event.stopPropagation());
    button.addEventListener("pointerdown", (event) => event.stopPropagation());
    press(button, "Tab");
    expect(keyed()).toBe(true);
    point(button);
    expect(keyed()).toBe(false);
  });

  test("a press marks the pointer until a key other than a modifier is used, so a menu opened by hand lights no row of its own", () => {
    stop = installFocusKeys(document);
    expect(pointing()).toBe(false);
    point(document.body);
    for (const key of ["Shift", "Control", "Alt", "Meta"]) press(document.body, key);
    expect(pointing()).toBe(true);
    press(document.body, "ArrowDown");
    expect(pointing()).toBe(false);
    point(document.body);
    stop();
    stop = undefined;
    expect(pointing()).toBe(false);
  });

  test("moving the pointer onto a row hands the light back to the pointer, and a still pointer or one off every row does not", () => {
    stop = installFocusKeys(document);
    const row = document.createElement("button");
    document.body.append(row);
    const move = (target: EventTarget, movementX: number): void => {
      target.dispatchEvent(Object.assign(new Event("pointermove", { bubbles: true }), { movementX, movementY: 0 }));
    };
    move(row, 0);
    move(document.body, 4);
    expect(pointing()).toBe(false);
    move(row, 4);
    expect(pointing()).toBe(true);
    const write = vi.spyOn(document.documentElement, "setAttribute");
    move(row, 4);
    expect(write).not.toHaveBeenCalled();
    write.mockRestore();
    press(document.body, "ArrowDown");
    expect(pointing()).toBe(false);
    stop();
    stop = undefined;
    move(row, 4);
    expect(pointing()).toBe(false);
  });

  test("taking it away removes the listeners and the mark", () => {
    stop = installFocusKeys(document);
    press(document.body, "Tab");
    stop();
    stop = undefined;
    expect(keyed()).toBe(false);
    press(document.body, "Tab");
    expect(keyed()).toBe(false);
  });
});

test("keyboard focus reveals the cover button under the fade and leaves clear controls in place", () => {
  stop = installFocusKeys(document);
  document.body.innerHTML = '<div class="ms-scroll"><button class="ms-cover-btn"></button><button></button></div>';
  const area = document.querySelector<HTMLElement>(".ms-scroll")!;
  const [cover, other] = area.querySelectorAll("button");
  Object.defineProperties(area, {scrollHeight: {value: 800}, clientHeight: {value: 400}});
  const styles = vi.spyOn(window, "getComputedStyle").mockReturnValue({maskImage: "linear-gradient(transparent, black)", scrollPaddingTop: "60px", scrollPaddingBottom: "24px"} as CSSStyleDeclaration);
  try {
    area.getBoundingClientRect = () => new DOMRect(0, 0, 400, 400);
    cover.getBoundingClientRect = () => new DOMRect(0, 77 - area.scrollTop, 36, 36);
    other.getBoundingClientRect = () => new DOMRect(0, 120, 36, 36);
    area.scrollTop = 77;
    press(document.body, "Tab");
    cover.focus();
    expect(cover.getBoundingClientRect().top).toBe(60);
    other.focus();
    expect(area.scrollTop).toBe(17);
    cover.getBoundingClientRect = () => new DOMRect(0, 364, 36, 36);
    cover.focus();
    expect(area.scrollTop).toBe(41);
    point(other);
    other.focus();
    cover.focus();
    expect(area.scrollTop).toBe(41);
  } finally { styles.mockRestore(); }
});
