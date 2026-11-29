// @vitest-environment happy-dom
// A page drawn inside a Settings tab (`data-tab-page`) joins the shared way back by its two marks alone.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { clearLayerForward, restoreLayerForward } from "../nav-history";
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

// ---------- a step forward after a step back ----------

/**
 * A tab with pages two levels deep, drawn as a tab draws them (anew, then bound): `a` and under it `a:x`. The arrow of a page
 * goes up one level; `open` is a new step to a page; `reopen` is what the tab says a page named by its words is.
 */
function tab(withReopen = true) {
  const root = document.createElement("div");
  document.body.append(root);
  const up = (key: string): string => key.includes(":") ? key.slice(0, key.indexOf(":")) : "";
  let page = "";
  const draw = (): void => {
    root.innerHTML = page ? `<section data-tab-page data-page-forward="${page}"><button type="button" data-page-back>Back</button><input value="saved"></section>` : "<p>the tab</p>";
    bindTabPages(root, withReopen ? reopen : undefined);
  };
  const reopen = (key: string): void => { page = key; draw(); };
  root.addEventListener("click", event => {
    if ((event.target as HTMLElement).closest("[data-page-back]")) { page = up(page); draw(); }
  });
  draw();
  return { root, shown: () => page, open: (key: string) => { page = key; draw(); }, draw, reopen };
}

test.each(navInputs)("%s: a step forward after a step back reopens the page the arrow closed", input => {
  const t = tab();
  t.open("a");
  t.open("a:x");
  pressLayer(input);
  expect(t.shown()).toBe("a");
  pressLayer(input, "forward");
  expect(t.shown()).toBe("a:x");
  expect(t.root.querySelector("[data-page-forward]")?.getAttribute("data-page-forward")).toBe("a:x");
});

test("back out of a page and forward reopen each level in turn, as a browser does", () => {
  const t = tab();
  t.open("a");
  t.open("a:x");
  pressLayer("mouse");
  pressLayer("mouse");
  expect(t.shown()).toBe("");
  pressLayer("keyboard", "forward");
  expect(t.shown()).toBe("a");
  pressLayer("keyboard", "forward");
  expect(t.shown()).toBe("a:x");
  expect(restoreLayerForward()).toBe(false);
});

test("the arrow pressed by hand leaves the same trail as a step back", () => {
  const t = tab();
  t.open("a:x");
  t.root.querySelector<HTMLElement>("[data-page-back]")!.click();
  expect(t.shown()).toBe("a");
  pressLayer("mouse", "forward");
  expect(t.shown()).toBe("a:x");
});

test("a new step elsewhere clears what a step back kept", () => {
  const t = tab();
  t.open("a");
  t.open("a:x");
  pressLayer("mouse");
  t.open("a:y");
  pressLayer("mouse", "forward");
  expect(t.shown()).toBe("a:y");
  expect(restoreLayerForward()).toBe(false);
});

test("leaving the tab's pages by another way clears it too", () => {
  const t = tab();
  t.open("a");
  pressLayer("mouse");
  expect(t.shown()).toBe("");
  t.open("a:x");
  t.open("");
  expect(restoreLayerForward()).toBe(false);
});

test("a redraw of the same page is not a new step", () => {
  const t = tab();
  t.open("a:x");
  pressLayer("mouse");
  t.draw();
  t.draw();
  expect(restoreLayerForward()).toBe(true);
  expect(t.shown()).toBe("a:x");
});

test("an arrow that closed nothing keeps nothing", () => {
  const t = tab();
  t.open("a:x");
  t.root.addEventListener("click", event => event.stopImmediatePropagation(), true);
  t.root.querySelector<HTMLElement>("[data-page-back]")!.click();
  expect(t.shown()).toBe("a:x");
  expect(restoreLayerForward()).toBe(false);
});

test("rebinding a tab page does not duplicate the forward step", () => {
  const t = tab();
  t.open("a:x");
  bindTabPages(t.root, t.reopen);
  bindTabPages(t.root, t.reopen);
  pressLayer("mouse");
  pressLayer("mouse", "forward");
  expect(t.shown()).toBe("a:x");
  expect(restoreLayerForward()).toBe(false);
});

test("an arrow may redraw the tab and stop the click from bubbling", () => {
  const t = tab();
  t.open("a:x");
  t.root.querySelector("[data-page-back]")!.addEventListener("click", event => {
    event.stopPropagation();
    t.open("a");
  });
  pressLayer("mouse");
  expect(t.shown()).toBe("a");
  pressLayer("keyboard", "forward");
  expect(t.shown()).toBe("a:x");
});

test("a tab that gives no way to reopen keeps nothing, and a page of no name is not kept", () => {
  const plain = tab(false);
  plain.open("a:x");
  plain.root.querySelector<HTMLElement>("[data-page-back]")!.click();
  expect(restoreLayerForward()).toBe(false);
  document.body.innerHTML = '<div id="r"><section data-tab-page><button data-page-back></button></section></div>';
  bindTabPages(document.getElementById("r")!, () => { throw new Error("reopened"); });
  document.querySelector<HTMLElement>("[data-page-back]")!.click();
  expect(restoreLayerForward()).toBe(false);
});
