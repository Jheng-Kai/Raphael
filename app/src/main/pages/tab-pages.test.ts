// @vitest-environment happy-dom
// A page drawn inside a Settings tab (`data-tab-page`) joins the shared way back by its two marks alone.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { clearLayerForward } from "../nav-history";
import { navInputs, pressLayer } from "../test-support/nav-layer-input";

vi.mock("../api", () => ({}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "test" }));
import { bindTabPages } from "./settings";

beforeEach(() => { clearLayerForward(); });
afterEach(() => { document.body.innerHTML = ""; });

const draw = (inner = ""): { page: HTMLElement; back: HTMLButtonElement; field: HTMLInputElement; leave: ReturnType<typeof vi.fn> } => {
  document.body.innerHTML =
    `<div id="tab"><section data-tab-page id="page"><button type="button" data-page-back>Back</button>` +
    `<input id="field" type="text" value="saved">${inner}</section></div>`;
  const back = document.querySelector<HTMLButtonElement>("[data-page-back]")!;
  const leave = vi.fn();
  back.addEventListener("click", leave);
  bindTabPages(document.body);
  return { page: document.getElementById("page")!, back, field: document.getElementById("field") as HTMLInputElement, leave };
};

test.each(navInputs)("%s: a step back on a tab page presses its back button, once", input => {
  const { leave } = draw();
  pressLayer(input);
  expect(leave).toHaveBeenCalledTimes(1);
});

test.each(navInputs)("%s: a step back is held while a field of the page is being edited, and the field takes the focus", input => {
  const { field, leave } = draw();
  field.value = "typed but not saved";
  pressLayer(input);
  expect(leave).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(field);
  // once the edit is undone the page can be left again
  field.value = "saved";
  pressLayer(input);
  expect(leave).toHaveBeenCalledTimes(1);
});

test("a disabled field does not hold the page", () => {
  const { field, leave } = draw('<input id="other" type="text" value="x" disabled>');
  (document.getElementById("other") as HTMLInputElement).value = "changed";
  expect(field.value).toBe("saved");
  pressLayer("mouse");
  expect(leave).toHaveBeenCalledTimes(1);
});

test("a page with no back button takes no part in navigation", () => {
  document.body.innerHTML = '<section data-tab-page id="page"><input value=""></section>';
  bindTabPages(document.body);
  expect(document.getElementById("page")!.hasAttribute("data-nav-layer")).toBe(false);
  expect(() => pressLayer("mouse")).toThrow();
});

test("every page of the tab is bound, and a new page needs no code of its own", () => {
  document.body.innerHTML =
    '<section data-tab-page id="a"><button data-page-back></button></section><section data-tab-page id="b"><button data-page-back></button></section>';
  bindTabPages(document.body);
  expect(document.getElementById("a")!.hasAttribute("data-nav-layer")).toBe(true);
  expect(document.getElementById("b")!.hasAttribute("data-nav-layer")).toBe(true);
});
