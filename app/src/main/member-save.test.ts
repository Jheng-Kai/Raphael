// @vitest-environment happy-dom
import { afterEach, expect, test } from "vitest";
import { holdForSave, revealInvalid } from "./member-save";

afterEach(() => { document.body.innerHTML = ""; });

const form = (): { root: HTMLElement; save: HTMLButtonElement; name: HTMLInputElement } => {
  document.body.innerHTML = '<form><input><button type="button">save</button></form>';
  return { root: document.querySelector("form")!, save: document.querySelector("button")!, name: document.querySelector("input")! };
};

test("a failed save gives the focus back to the button that was pressed", () => {
  const { root, save } = form();
  save.focus();
  const release = holdForSave(root);
  save.blur();
  release();
  expect(document.activeElement).toBe(save);
});

test("a save that moved the focus to a wrong field leaves it there", () => {
  const { root, save, name } = form();
  save.focus();
  const release = holdForSave(root);
  revealInvalid(name);
  release();
  expect(document.activeElement).toBe(name);
});

test("a button that was not pressed with the focus takes none", () => {
  const { root } = form();
  holdForSave(root)();
  expect(document.activeElement).toBe(document.body);
});
