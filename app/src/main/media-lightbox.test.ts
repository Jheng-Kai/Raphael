// @vitest-environment happy-dom
import { afterEach, expect, test } from "vitest";
import { closeMediaLightbox, openMediaLightbox } from "./media-lightbox";

const open = (): { card: HTMLElement; img: HTMLImageElement } => {
  const button = document.createElement("button");
  document.body.append(button);
  openMediaLightbox(button, "data:image/png;base64,AA==");
  const card = document.querySelector<HTMLElement>(".media-lightbox .lb-card")!;
  Object.defineProperties(card, { clientWidth: { value: 400 }, clientHeight: { value: 300 } });
  return { card, img: card.querySelector<HTMLImageElement>(".lb-img")! };
};
const at = <T extends Event>(event: T, x: number, y: number): T => Object.defineProperties(event, { clientX: { value: x }, clientY: { value: y } });
const pointer = (img: HTMLElement, type: string, x: number, y: number): void => { img.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, pointerId: 1 })); };
const view = (img: HTMLElement): [number, number, number] => {
  const found = /translate\((-?[\d.e-]+)px, (-?[\d.e-]+)px\) scale\(([\d.e-]+)\)/.exec(img.style.transform);
  return found ? [Number(found[1]), Number(found[2]), Number(found[3])] : [0, 0, 1];
};
const near = (got: [number, number, number], want: [number, number, number]): void => got.forEach((n, i) => expect(n).toBeCloseTo(want[i]!, 6));

afterEach(() => { closeMediaLightbox(); document.body.innerHTML = ""; });

test("a picture opened large zooms about the pointer with the wheel, a double press or the keys, never below its frame, pans when dragged, and goes back on a double press or 0", () => {
  const { card, img } = open();
  const wheel = at(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -100 }), 100, 50);
  img.dispatchEvent(wheel);
  expect(wheel.defaultPrevented).toBe(true);
  near(view(img), [-20, -10, 1.2]);
  expect(card.hasAttribute("data-zoomed")).toBe(true);

  pointer(img, "pointerdown", 200, 150);
  expect(card.dataset.dragging).toBe("");
  pointer(img, "pointermove", 180, 140);
  pointer(img, "pointerup", 180, 140);
  near(view(img), [-40, -20, 1.2]);
  expect(card.dataset.dragging).toBeUndefined();
  pointer(img, "pointerdown", 0, 0); pointer(img, "pointermove", 900, 900); pointer(img, "pointerup", 900, 900);
  near(view(img), [0, 0, 1.2]);

  img.dispatchEvent(at(new MouseEvent("dblclick", { bubbles: true, cancelable: true }), 10, 10));
  expect(img.style.transform).toBe("");
  expect(card.hasAttribute("data-zoomed")).toBe(false);
  img.dispatchEvent(at(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 100 }), 100, 50));
  expect(img.style.transform).toBe("");
  pointer(img, "pointerdown", 200, 150);
  expect(card.dataset.dragging).toBeUndefined();

  img.dispatchEvent(at(new MouseEvent("dblclick", { bubbles: true, cancelable: true }), 40, 30));
  near(view(img), [-60, -45, 2.5]);
  card.dispatchEvent(new KeyboardEvent("keydown", { key: "0", bubbles: true, cancelable: true }));
  expect(img.style.transform).toBe("");
  card.dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true, cancelable: true }));
  near(view(img), [-50, -37.5, 1.25]);
  card.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
  near(view(img), [-10, -37.5, 1.25]);
  for (let i = 0; i < 20; i++) card.dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true, cancelable: true }));
  expect(view(img)[2]).toBe(4);
  card.dispatchEvent(new KeyboardEvent("keydown", { key: "-", bubbles: true, cancelable: true }));
  expect(view(img)[2]).toBeCloseTo(3.2, 6);
});
