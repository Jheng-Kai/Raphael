// @vitest-environment happy-dom
import { startComposition } from "./test-support/composition";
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
  const commit = startComposition(input, "files");
  expect(run).not.toHaveBeenCalled();
  expect(document.querySelectorAll("[data-command]")).toHaveLength(2);
  commit();
  expect(document.querySelectorAll("[data-command]")).toHaveLength(1);
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(run).toHaveBeenCalledTimes(1);
  expect(document.querySelector("#app-popover")).toBeNull();
  openCommandPalette(anchor, [{ id: "home", label: "Home", run }]);
  document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(document.querySelector("#app-popover")).toBeNull();
  expect(document.activeElement).toBe(anchor);
});

test("the palette is the member search's card in the middle of the dimmed window: its field, its rows with a face or the command's icon, and the keys at the right", () => {
  const anchor = document.createElement("button"); document.body.append(anchor); anchor.focus();
  const face = '<span class="av" data-face></span>', icon = '<span class="side-search-icon" data-icon></span>';
  openCommandPalette(anchor, [{ id: "find", group: "Commands", label: "Find", face: icon, keys: "Ctrl+F", run: vi.fn() },
    ...Array.from({ length: 30 }, (_, at) => ({ id: `c${at}`, group: "Team", label: `Person ${at}`, face, run: vi.fn() }))]);
  const card = document.querySelector<HTMLElement>("#app-popover")!;
  expect(card.matches(".menu.side-search[role=dialog]")).toBe(true);
  const field = card.querySelector<HTMLElement>("[data-command-palette]")!;
  expect(field.matches("label.side-search-field")).toBe(true);
  expect(field.querySelector(".i")).not.toBeNull();
  expect(field.querySelector("input")?.matches('input.side-search-input[type="search"]')).toBe(true);
  const rows = [...card.querySelectorAll<HTMLElement>(".side-search-rows > [data-command]")];
  expect(rows).toHaveLength(31);
  expect(rows.every(row => row.matches(".nav.side-search-row") && row.querySelector(".side-search-main b"))).toBe(true);
  expect(rows[0].querySelector("[data-icon]")).not.toBeNull();
  expect(rows[0].querySelector(".side-search-keys")?.textContent).toBe("Ctrl+F");
  expect(rows[1].querySelector("[data-face]")).not.toBeNull();
  expect(rows[1].querySelector(".side-search-keys")).toBeNull();
  const heads = (): (string | undefined)[][] => [...card.querySelectorAll<HTMLElement>(".side-search-rows > .side-search-label")].map(head => [head.textContent ?? "", (head.nextElementSibling as HTMLElement).dataset.command]);
  expect(heads(), "a name over the commands and one over the people").toEqual([["Commands", "find"], ["Team", "c0"]]);
  const input = field.querySelector("input")!;
  input.value = "Person 7"; input.dispatchEvent(new Event("input"));
  expect(heads(), "a group with no match has no name").toEqual([["Team", "c7"]]);
  input.value = "nothing like it"; input.dispatchEvent(new Event("input"));
  expect(card.querySelector(".side-search-rows > .mb-none:only-child")?.textContent).not.toBe("");
  const read = (name: string): string => readFileSync(join(__dirname, name), "utf8");
  expect(read("members.css")).toMatch(/\.menu\.side-search \{[^}]*width: min\(563px, calc\(100vw - 24px\)\);[^}]*height: min\(643px, calc\(100vh - 96px\)\);[^}]*box-shadow: 0 0 0 100vmax var\(--scrim\)/);
  expect(read("conversations.css")).not.toMatch(/command-palette|command-results|conversation-search/);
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

const litCommand = (): (string | undefined)[] => [...document.querySelectorAll<HTMLElement>(".side-search-rows > button[data-lit]")].map(row => row.dataset.command);
const moveOnto = (target: EventTarget, movementY: number): void => {
  target.dispatchEvent(Object.assign(new Event("pointermove", { bubbles: true }), { movementX: 0, movementY }));
};
const type = (input: HTMLInputElement, words: string): void => { input.value = words; input.dispatchEvent(new Event("input")); };
const keyOn = (target: EventTarget, key: string): void => { target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); };

function threeRows(): { input: HTMLInputElement; row: (id: string) => HTMLElement; runs: Record<string, ReturnType<typeof vi.fn>> } {
  const anchor = document.createElement("button"); document.body.append(anchor); anchor.focus();
  const runs = { a: vi.fn(), b: vi.fn(), c: vi.fn() };
  openCommandPalette(anchor, Object.entries(runs).map(([id, run]) => ({ id, label: "Row " + id, run })));
  return { input: document.querySelector<HTMLInputElement>("[data-command-palette] input")!, row: id => document.querySelector<HTMLElement>(`[data-command="${id}"]`)!, runs };
}

test("the light stays on the last row when the pointer leaves, and a still pointer takes none", () => {
  const { row } = threeRows();
  expect(litCommand()).toEqual(["a"]);
  moveOnto(row("c"), 0);
  expect(litCommand()).toEqual(["a"]);
  moveOnto(row("b"), 3);
  expect(litCommand()).toEqual(["b"]);
  row("b").dispatchEvent(new Event("pointerleave", { bubbles: true }));
  moveOnto(document.body, 3);
  expect(litCommand()).toEqual(["b"]);
  closeMenu();
});

test("Enter in the field runs the lit row and not the first", () => {
  const { input, row, runs } = threeRows();
  moveOnto(row("c"), 3);
  keyOn(input, "Enter");
  expect(runs.c).toHaveBeenCalledTimes(1);
  expect(runs.a).not.toHaveBeenCalled();
});

test("the arrows go on from the lit row, wherever the pointer put it", () => {
  const { input, row, runs } = threeRows();
  moveOnto(row("b"), 3);
  keyOn(input, "ArrowDown");
  expect(litCommand()).toEqual(["c"]);
  expect(document.activeElement).toBe(row("c"));
  moveOnto(row("a"), 3);
  keyOn(row("c"), "ArrowDown");
  expect(litCommand()).toEqual(["b"]);
  keyOn(row("b"), "ArrowUp");
  expect(litCommand()).toEqual(["a"]);
  moveOnto(row("c"), 3);
  keyOn(row("a"), "Enter");
  expect(runs.c).toHaveBeenCalledTimes(1);
  expect(runs.a).not.toHaveBeenCalled();
});

test("typing lights the first row again, and nothing found lights none and runs none", () => {
  const { input, row, runs } = threeRows();
  moveOnto(row("c"), 3);
  type(input, "row");
  expect(litCommand()).toEqual(["a"]);
  type(input, "nothing");
  expect(litCommand()).toEqual([]);
  keyOn(input, "Enter");
  expect(Object.values(runs).some(run => run.mock.calls.length)).toBe(false);
  closeMenu();
});

test("the primary semicolon opens a side chat on either platform and leaves composition alone", () => {
  for (const mac of [true, false]) {
    const init = { code: "Semicolon", metaKey: mac, ctrlKey: !mac, key: ";" };
    expect(shortcut(new KeyboardEvent("keydown", init), mac)).toBe("side-chat");
    expect(shortcut(new KeyboardEvent("keydown", { ...init, key: "Unidentified" }), mac)).toBe("side-chat");
    for (const key of ["isComposing", "altKey", "shiftKey", "repeat"]) {
      expect(shortcut(new KeyboardEvent("keydown", { ...init, [key]: true }), mac)).toBeNull();
    }
  }
});
