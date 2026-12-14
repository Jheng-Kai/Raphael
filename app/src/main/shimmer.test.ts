// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mountShimmers } from "./shimmer";
import { livePresenceHTML, type TurnLook } from "./timeline";

const LOOK: TurnLook = { face: () => `<i class="face"></i>` };
const css = readFileSync(join(__dirname, "agent.css"), "utf8");

function drawn(look: TurnLook, widths = { shown: 120, whole: 120 }): HTMLElement {
  document.body.innerHTML = livePresenceHTML(look, "Reading the files");
  const action = document.querySelector<HTMLElement>(".live-action")!;
  action.getBoundingClientRect = () => ({ width: widths.shown, height: 20 }) as DOMRect;
  Object.defineProperties(action, { clientWidth: { value: widths.shown }, scrollWidth: { value: widths.whole } });
  mountShimmers(document.body);
  return action;
}
const drawnLength = (action: HTMLElement): string | undefined =>
  /textLength="([\d.]+)"/.exec(decodeURIComponent(action.querySelector<HTMLElement>(".shimmer-mask")!.style.maskImage))?.[1];

beforeEach(() => { vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ font: "", measureText: () => ({}) } as unknown as CanvasRenderingContext2D); });
afterEach(() => { vi.restoreAllMocks(); });

test("the live line flows while a member works, slower than other flowing words, and reduced motion shows it plain and still (R-UI-200)", () => {
  const usual = Number(/\.shimmer-mask::after \{[^}]*animation: ra-shimmer ([\d.]+)s/.exec(css)![1]);
  const [, selector, slow] = /\n([^\n{]+)::after \{ animation-duration: ([\d.]+)s; \}/.exec(css)!;
  expect(Number(slow)).toBeGreaterThan(usual);
  const action = drawn(LOOK);
  expect(action.matches(".shimmer")).toBe(true);
  expect(action.querySelector(".shimmer-mask")!.matches(selector!)).toBe(true);
  expect(/@media \(prefers-reduced-motion: reduce\) \{[^@]*\.shimmer-mask::after[^{]*\{[^}]*animation: none !important/.test(css)).toBe(true);
  expect(/@media \(prefers-reduced-motion: reduce\) \{[^@]*\.live-action\.shimmer \{ -webkit-text-fill-color: currentColor; \}/.test(css)).toBe(true);
});

test("flowing words that are cut short keep their letters where they stand", () => {
  expect(drawnLength(drawn(LOOK))).toBe("120");
  expect(drawnLength(drawn(LOOK, { shown: 120, whole: 300 }))).toBe("300");
});
