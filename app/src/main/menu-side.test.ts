// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { closeMenu, openPopover } from "./ui";

afterEach(() => { closeMenu(); document.body.replaceChildren(); document.head.replaceChildren(); vi.unstubAllGlobals(); });

const openAt = (window: number, anchorRight: number): string | undefined => {
  vi.stubGlobal("innerWidth", window);
  vi.stubGlobal("innerHeight", 800);
  const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(340);
  const anchor = document.createElement("button");
  document.body.append(anchor);
  anchor.getBoundingClientRect = () => ({ top: 100, bottom: 132, left: anchorRight - 120, right: anchorRight, width: 120, height: 32 }) as DOMRect;
  const panel = openPopover(anchor, '<button type="button" class="lang-variant-sel"></button>', { className: "menu lang-panel", role: "dialog" });
  const side = panel.dataset.opens;
  width.mockRestore();
  return side;
};

test("a menu's greatest height counts its border once", () => {
  vi.stubGlobal("innerHeight", 800);
  const tokens = document.createElement("style");
  tokens.textContent = ".menu-scroll { max-height: 302px; }";
  document.head.append(tokens);
  const edge = vi.spyOn(HTMLElement.prototype, "clientLeft", "get").mockReturnValue(1);
  const anchor = document.createElement("button");
  document.body.append(anchor);
  const panel = openPopover(anchor, "", { className: "menu menu-scroll", role: "menu" });
  expect(panel.style.maxHeight).toBe("302px");
  edge.mockRestore();
});

test("a picker says which side the forms of a language open on: the right while there is room, else the left", () => {
  const tokens = document.createElement("style");
  tokens.textContent = ".menu { --variants-w: 260px; }";
  document.head.append(tokens);
  expect(openAt(1400, 800)).toBe("right");
  closeMenu();
  expect(openAt(700, 600)).toBe("left");
});
