// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { openCommandPalette, shortcut } from "./shortcuts";
import { closeMenu } from "./ui";
import { shortcutText } from "./keys";

afterEach(() => { closeMenu(); document.body.innerHTML = ""; });

function press(target: HTMLElement, key: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true, ...options });
  target.dispatchEvent(event); return shortcut(event);
}

test.each(["input", "textarea", "select", "div[contenteditable]", "div[role=textbox]"])("typing in %s permits the palette and the Ctrl navigation shortcuts but keeps what the text uses", selector => {
  const field = document.createElement(selector.split("[")[0]);
  if (selector.includes("contenteditable")) field.setAttribute("contenteditable", "");
  if (selector.includes("role=")) field.setAttribute("role", "textbox");
  document.body.append(field);
  expect(press(field, "k")).toBe("palette");
  expect(press(field, "n")).toBe("new");
  expect(press(field, "b")).toBe("sidebar");
  expect(press(field, "f")).toBe("find");
  expect(press(field, "F", { shiftKey: true })).toBe("search");
  for (const digit of ["1", "5", "9"]) expect(press(field, digit)).toBe(`member:${digit}`);
  for (const key of ["a", "c", "v", "x", "z", "y", "Enter", "ArrowLeft", "ArrowRight", "Backspace", "0"]) expect(press(field, key)).toBeNull();
  for (const key of ["z", "Z"]) expect(press(field, key, { shiftKey: true })).toBeNull();
  expect(press(field, "n", { shiftKey: true })).toBeNull();
  expect(press(field, "n", { altKey: true })).toBeNull();
  expect(press(field, "ArrowDown", { ctrlKey: false, altKey: true })).toBeNull();
  expect(press(field, "ArrowUp", { ctrlKey: false, altKey: true })).toBeNull();
});

test("the composer's editor keeps Ctrl+B (bold) and Ctrl+K (link), and every other field and the page keep the sidebar and the palette (R-COMPOSER-RICH-09)", () => {
  const editor = document.createElement("div");
  editor.className = "ProseMirror"; editor.setAttribute("contenteditable", "true");
  document.body.append(editor);
  const inside = document.createElement("span");
  editor.append(inside);
  for (const target of [editor, inside]) {
    expect(press(target, "b"), "bold").toBeNull();
    expect(press(target, "k"), "link").toBeNull();
    expect(press(target, "B", { shiftKey: true }), "quote").toBeNull();
    expect(press(target, "P", { shiftKey: true })).toBe("palette");
    expect(press(target, "n")).toBe("new");
    expect(press(target, "f")).toBe("find");
    expect(press(target, "3")).toBe("member:3");
  }
  const plain = document.createElement("input");
  document.body.append(plain);
  for (const target of [plain, document.body]) { expect(press(target, "b")).toBe("sidebar"); expect(press(target, "k")).toBe("palette"); }
  const mac = (target: HTMLElement, key: string) => { const event = new KeyboardEvent("keydown", { key, metaKey: true, bubbles: true, cancelable: true }); target.dispatchEvent(event); return shortcut(event, true); };
  expect(mac(editor, "b")).toBeNull();
  expect(mac(editor, "k")).toBeNull();
  expect(mac(plain, "b")).toBe("sidebar");
});

test("a field takes no navigation shortcut while an IME composes or a dialog is open", () => {
  const field = document.createElement("textarea");
  document.body.append(field);
  expect(press(field, "n", { isComposing: true })).toBeNull();
  expect(press(field, "b", { keyCode: 229 })).toBeNull();
  expect(press(field, "1", { repeat: true })).toBeNull();
  document.body.insertAdjacentHTML("beforeend", '<div role="dialog"></div>');
  expect(press(field, "n")).toBeNull();
  expect(press(field, "k")).toBeNull();
});

test("shortcut modifiers, IME, repeats and modal ownership are respected", () => {
  const body = document.body;
  expect(press(body, "f")).toBe("find");
  expect(press(body, "F", { shiftKey: true })).toBe("search");
  expect(press(body, "9")).toBe("member:9");
  expect(press(body, "b")).toBe("sidebar");
  expect(press(body, "ArrowUp", { ctrlKey: false, altKey: true })).toBe("previous");
  expect(press(body, "ArrowDown", { ctrlKey: false, altKey: true })).toBe("next");
  for (const options of [{ isComposing: true }, { repeat: true }, { altKey: true }, { metaKey: true }]) expect(press(body, "k", options)).toBeNull();
  body.innerHTML = '<div role="dialog"></div>';
  expect(press(body, "b")).toBeNull();
  expect(press(body, "k")).toBeNull();
});

test("mounted hidden settings do not block shortcuts but an open modal owns them", () => {
  document.body.innerHTML = '<div class="modal-scrim" hidden><div role="dialog"></div></div>';
  expect(press(document.body, "k")).toBe("palette");
  expect(press(document.body, "f")).toBe("find");
  document.querySelector<HTMLElement>(".modal-scrim")!.hidden = false;
  expect(press(document.body, "k")).toBeNull();
  expect(press(document.body, "f")).toBeNull();
});

test("palette filters escaped labels, executes once by Enter and dismisses through shared Escape", () => {
  const anchor = document.createElement("button"); document.body.append(anchor); anchor.focus();
  const run = vi.fn();
  openCommandPalette(anchor, [{ id: "find", label: "Find <files>", keys: "Ctrl+F", run }, { id: "home", label: "Home", run: vi.fn() }]);
  const input = document.querySelector<HTMLInputElement>('[data-command-palette] input')!;
  expect(document.activeElement).toBe(input);
  expect(press(input, "k")).toBe("palette");
  expect(document.querySelector("files")).toBeNull();
  input.value = "files"; input.dispatchEvent(new Event("input"));
  expect(document.querySelectorAll("[data-command]")).toHaveLength(1);
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(run).toHaveBeenCalledTimes(1);
  expect(document.querySelector("#app-popover")).toBeNull();
  openCommandPalette(anchor, [{ id: "home", label: "Home", run }]);
  document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(document.querySelector("#app-popover")).toBeNull();
  expect(document.activeElement).toBe(anchor);
});

test("the palette searches in the app's own search field, as the member access menu does, and lists at most six rows before they scroll", () => {
  const anchor = document.createElement("button"); document.body.append(anchor); anchor.focus();
  openCommandPalette(anchor, Array.from({ length: 30 }, (_, at) => ({ id: `c${at}`, label: `Command ${at}`, run: vi.fn() })));
  const field = document.querySelector<HTMLElement>("[data-command-palette]")!;
  expect(field.matches("label.lang-search")).toBe(true);
  expect(field.querySelector(".i")).not.toBeNull();
  expect(field.querySelector("input")?.type).toBe("search");
  expect(document.querySelectorAll(".command-results [data-command]")).toHaveLength(30);
  const input = field.querySelector("input")!;
  input.value = "nothing like it"; input.dispatchEvent(new Event("input"));
  expect(document.querySelector(".command-results > .lang-none")).not.toBeNull();
  const read = (name: string): string => readFileSync(join(__dirname, name), "utf8");
  const capOf = (css: string, selector: string): string | undefined =>
    new RegExp(`(?:^|\\n)${selector.replace(/[.[\]]/g, "\\$&")} \\{[^}]*max-height: ([^;]+);[^}]*overflow-y: auto;`).exec(css)?.[1];
  expect(capOf(read("conversations.css"), ".command-results")).toBe("calc(6 * var(--h-menu))");
  expect(capOf(read("conversations.css"), ".command-results")).toBe(capOf(read("skill-library.css"), ".skl-access-list"));
  expect(read("conversations.css")).toContain("[data-command-palette] input::-webkit-search-cancel-button { -webkit-appearance: none; appearance: none; }");
});

test("on a Mac the window's shortcuts are ⌘'s, and Control stays with the text field's own editing keys", () => {
  const field = document.createElement("textarea"); document.body.append(field);
  const mac = (key: string, options: KeyboardEventInit = {}): string | null => {
    const event = new KeyboardEvent("keydown", { key, metaKey: true, bubbles: true, cancelable: true, ...options });
    field.dispatchEvent(event); return shortcut(event, true);
  };
  expect(mac("k")).toBe("palette");
  expect(mac("f")).toBe("find");
  expect(mac("F", { shiftKey: true })).toBe("search");
  expect(mac("b")).toBe("sidebar");
  expect(mac("n")).toBe("new");
  expect(mac("3")).toBe("member:3");
  for (const key of ["k", "f", "b", "n", "1"]) expect(mac(key, { metaKey: false, ctrlKey: true }), key).toBeNull();
  expect(mac("k", { ctrlKey: true })).toBeNull();
  for (const key of ["a", "c", "v", "x", "z"]) expect(mac(key)).toBeNull();
});

test("letters and digits are found by their place, so another keyboard layout reaches them", () => {
  expect(press(document.body, "л", { code: "KeyK" })).toBe("palette");
  expect(press(document.body, "а", { code: "KeyF" })).toBe("find");
  expect(press(document.body, "1", { code: "Digit1" })).toBe("member:1");
  expect(press(document.body, "f", { code: "KeyY" })).toBe("find");
  expect(press(document.body, "u", { code: "KeyF" })).toBeNull();
});

test("a shortcut is written as the system writes it", () => {
  expect(shortcutText(["Primary", "Shift", "F"], true)).toBe("⇧⌘F");
  expect(shortcutText(["Alt", "↑"], true)).toBe("⌥↑");
  expect(shortcutText(["Primary", "Shift", "F"], false)).toBe("Ctrl+Shift+F");
  expect(shortcutText(["Alt", "↓"], false)).toBe("Alt+↓");
  expect(shortcutText(["Primary", "1"], false)).toBe("Ctrl+1");
});
