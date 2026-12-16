// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { t } from "./i18n";
import { closeMediaLightbox, openMediaLightbox } from "./media-lightbox";

vi.mock("./api", async original => ({ ...(await original<typeof import("./api")>()), attachmentSource: vi.fn(async (id: string) => `full-${id}`), core: vi.fn() }));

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
  expect(card.dataset.panning).toBe("");
  pointer(img, "pointermove", 180, 140);
  pointer(img, "pointerup", 180, 140);
  near(view(img), [-40, -20, 1.2]);
  expect(card.dataset.panning).toBeUndefined();
  pointer(img, "pointerdown", 0, 0); pointer(img, "pointermove", 900, 900); pointer(img, "pointerup", 900, 900);
  near(view(img), [0, 0, 1.2]);

  img.dispatchEvent(at(new MouseEvent("dblclick", { bubbles: true, cancelable: true }), 10, 10));
  expect(img.style.transform).toBe("");
  expect(card.hasAttribute("data-zoomed")).toBe(false);
  img.dispatchEvent(at(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 100 }), 100, 50));
  expect(img.style.transform).toBe("");
  pointer(img, "pointerdown", 200, 150);
  expect(card.dataset.panning).toBeUndefined();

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

const pictureButton = (src: string): string => `<button type="button" class="btn attachment-picture" data-act="attachment-image"><img src="${src}" alt=""></button>`;
const shown = (): string => document.querySelector<HTMLImageElement>(".media-lightbox .lb-img")?.getAttribute("src") ?? "";
const edges = (): string[] => [...document.querySelectorAll<HTMLElement>(".media-lightbox .lb-edge")].map(edge => `${edge.dataset.lb}:${edge.getAttribute("aria-label")}`);
const press = (key: string): void => { document.querySelector(".media-lightbox .lb-card")!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); };

test("the pictures sent together turn from one to the next at the viewer's left and right edges or with the arrow keys, and none other is reached", () => {
  document.body.innerHTML = `<ol class="thread">` +
    `<li class="tn" data-id="7"><div class="me">${pictureButton("own.png")}</div><div class="ra">${pictureButton("a.png")}</div></li>` +
    `<li class="tn" data-id="7"><div class="ra">${pictureButton("b.png")}${pictureButton("c.png")}</div></li>` +
    `<li class="tn" data-id="8"><div class="ra">${pictureButton("other.png")}</div></li></ol>`;
  const [, a, b] = [...document.querySelectorAll<HTMLElement>('[data-act="attachment-image"]')];
  openMediaLightbox(b!, "b.png");
  expect(edges()).toEqual([`prev:${t("agent.previousImage")}`, `next:${t("agent.nextImage")}`]);
  document.querySelector<HTMLElement>('.lb-edge[data-lb="next"]')!.click();
  expect(shown()).toBe("c.png");
  expect(edges()).toEqual([`prev:${t("agent.previousImage")}`]);
  press("ArrowRight");
  expect(shown()).toBe("c.png");
  press("ArrowLeft"); press("ArrowLeft");
  expect(shown()).toBe("a.png");
  expect(edges()).toEqual([`next:${t("agent.nextImage")}`]);
  expect(document.querySelectorAll(".media-lightbox")).toHaveLength(1);
  closeMediaLightbox();

  openMediaLightbox(a!.closest("li")!.querySelector<HTMLElement>(".me [data-act]")!, "own.png");
  expect(edges()).toEqual([]);
  closeMediaLightbox();

  document.body.innerHTML = `<div class="me"><div class="me-files">${pictureButton("one.png")}${pictureButton("two.png")}</div></div>`;
  openMediaLightbox(document.querySelector<HTMLElement>('[data-act="attachment-image"]')!, "one.png");
  const card = document.querySelector<HTMLElement>(".media-lightbox .lb-card")!;
  card.toggleAttribute("data-zoomed", true);
  press("ArrowRight");
  expect(shown()).toBe("one.png");
  card.toggleAttribute("data-zoomed", false);
  press("ArrowRight");
  expect(shown()).toBe("two.png");
});

test("a picture not drawn yet is loaded before the viewer turns to it, a message drawn again keeps its pictures, and a side thread's pictures turn", async () => {
  const later = "b".repeat(32) + ".png";
  document.body.innerHTML = `<div class="me"><div class="me-files">${pictureButton("one.png")}` +
    `<button type="button" class="btn attachment-picture" data-act="attachment-image" data-attachment="${later}"><img alt=""></button>${pictureButton("three.png")}</div></div>`;
  openMediaLightbox(document.querySelector<HTMLElement>('[data-act="attachment-image"]')!, "one.png");
  expect(edges()).toEqual([`next:${t("agent.nextImage")}`]);
  const drawn = document.querySelector(".me")!;
  drawn.replaceWith(drawn.cloneNode(true));
  press("ArrowRight");
  await vi.waitFor(() => expect(shown()).toBe(`full-${later}`));
  expect(edges()).toHaveLength(2);
  press("ArrowRight");
  expect(shown()).toBe("three.png");
  closeMediaLightbox();

  document.body.innerHTML = `<ol class="thread"><li class="tn" data-side-message="4"><div class="ra">${pictureButton("x.png")}${pictureButton("y.png")}</div></li></ol>`;
  openMediaLightbox(document.querySelector<HTMLElement>('[data-act="attachment-image"]')!, "x.png");
  press("ArrowRight");
  expect(shown()).toBe("y.png");
  closeMediaLightbox();
});

test("a picture the cache cannot name is read whole, only the last turn asked for is shown, and the set opened with turns by its place", async () => {
  const api = await import("./api");
  const stored = (letter: string): string => letter.repeat(32) + ".png";
  const storedButton = (id: string): string => `<button type="button" class="btn attachment-picture" data-act="attachment-image" data-attachment="${id}"><img alt=""></button>`;
  const made = URL.createObjectURL;
  URL.createObjectURL = () => "blob:read-whole";
  vi.mocked(api.attachmentSource).mockRejectedValueOnce(new Error("no path"));
  vi.mocked(api.core).mockResolvedValueOnce({ mime: "image/png", data: "AA==" });
  try {
    document.body.innerHTML = `<div class="me">${pictureButton("first.png")}${storedButton(stored("c"))}</div>`;
    openMediaLightbox(document.querySelector<HTMLElement>('[data-act="attachment-image"]')!, "first.png");
    press("ArrowRight");
    await vi.waitFor(() => expect(shown()).toBe("blob:read-whole"));
    expect(api.core).toHaveBeenCalledWith("attachments.get", { id: stored("c") });
  } finally {
    URL.createObjectURL = made;
  }
  closeMediaLightbox();

  const answers = new Map<string, (url: string) => void>();
  vi.mocked(api.attachmentSource).mockImplementation(id => new Promise(resolve => answers.set(id, resolve)));
  document.body.innerHTML = `<div class="me">${storedButton(stored("d"))}${pictureButton("middle.png")}${storedButton(stored("e"))}</div>`;
  openMediaLightbox(document.querySelectorAll<HTMLElement>('[data-act="attachment-image"]')[1]!, "middle.png");
  press("ArrowRight");
  press("ArrowLeft");
  answers.get(stored("e"))!("full-right");
  await Promise.resolve();
  answers.get(stored("d"))!("full-left");
  await vi.waitFor(() => expect(shown()).toBe("full-left"));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(shown()).toBe("full-left");
  closeMediaLightbox();

  document.body.innerHTML = `<ol class="msgs"><li data-id="7"><div class="ra">${pictureButton("a.png")}${storedButton(stored("f"))}${pictureButton("c.png")}</div></li></ol>`;
  openMediaLightbox(document.querySelector<HTMLElement>('[data-act="attachment-image"]')!, "a.png");
  press("ArrowRight");
  const reply = document.querySelector("li[data-id]")!, drawn = reply.cloneNode(true) as HTMLElement;
  drawn.querySelector(".ra")!.insertAdjacentHTML("beforeend", pictureButton("d.png"));
  reply.replaceWith(drawn);
  answers.get(stored("f"))!("full-middle");
  await vi.waitFor(() => expect(shown()).toBe("full-middle"));
  expect(edges()).toHaveLength(2);
  press("ArrowRight");
  expect(shown()).toBe("c.png");
  expect(edges()).toEqual([`prev:${t("agent.previousImage")}`]);
  closeMediaLightbox();

  vi.mocked(api.attachmentSource).mockRejectedValueOnce(new Error("no path"));
  vi.mocked(api.core).mockRejectedValueOnce(new Error("gone"));
  document.body.innerHTML = `<div class="me">${pictureButton("one.png")}${storedButton(stored("g"))}${pictureButton("three.png")}</div>`;
  openMediaLightbox(document.querySelector<HTMLElement>('[data-act="attachment-image"]')!, "one.png");
  press("ArrowRight");
  await vi.waitFor(() => expect(edges()).toHaveLength(2));
  expect(shown()).toBe("");
  press("ArrowRight");
  expect(shown()).toBe("three.png");
  vi.mocked(api.attachmentSource).mockImplementation(async id => `full-${id}`);
  closeMediaLightbox();

  document.body.innerHTML = `<div class="me">${pictureButton("x.png")}${pictureButton("y.png")}${pictureButton("z.png")}</div>`;
  openMediaLightbox(document.querySelectorAll<HTMLElement>('[data-act="attachment-image"]')[1]!, "y.png");
  document.querySelector('[data-act="attachment-image"]')!.remove();
  press("ArrowRight");
  expect(shown()).toBe("z.png");
  closeMediaLightbox();

  const chip = (src: string): string => `<span class="cmp-chip"><button type="button" class="btn cmp-pic" data-act="attachment-image"><img class="cmp-thumb" src="${src}" alt=""></button></span>`;
  document.body.innerHTML = `<div class="me">${pictureButton("sent.png")}</div><form class="composer"><div class="cmp-file">${chip("data:a")}${chip("data:b")}</div></form>`;
  openMediaLightbox(document.querySelector<HTMLElement>(".cmp-pic")!, "data:a");
  expect(edges()).toEqual([`next:${t("agent.nextImage")}`]);
  press("ArrowRight");
  expect(shown()).toBe("data:b");
  expect(edges()).toEqual([`prev:${t("agent.previousImage")}`]);
  closeMediaLightbox();
  document.body.innerHTML = `<form class="composer"><div class="cmp-file">${chip("data:a")}</div></form>`;
  openMediaLightbox(document.querySelector<HTMLElement>(".cmp-pic")!, "data:a");
  expect(edges()).toEqual([]);
});

test("turning keeps the viewer still, and Tab and a press on the picture keep the focus inside so the arrows keep turning", () => {
  document.body.innerHTML = `<div class="me">${pictureButton("a.png")}${pictureButton("b.png")}</div>`;
  openMediaLightbox(document.querySelector<HTMLElement>('[data-act="attachment-image"]')!, "a.png");
  expect(document.querySelector(".media-lightbox.again")).toBeNull();
  const tab = (shiftKey = false): void => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true })); };
  const close = document.querySelector<HTMLElement>('.media-lightbox [data-lb="close"]')!;
  expect(document.activeElement).toBe(close);
  tab();
  expect(document.activeElement).toBe(document.querySelector(".media-lightbox .lb-next"));
  tab(true);
  expect(document.activeElement).toBe(close);
  const card = document.querySelector<HTMLElement>(".media-lightbox .lb-card")!;
  expect(card.tabIndex).toBe(-1);
  card.focus();
  card.querySelector(".lb-img")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
  expect(shown()).toBe("b.png");
  expect(document.querySelector(".media-lightbox.again")).not.toBeNull();
  expect(readFileSync(join(__dirname, "agent.css"), "utf8")).toContain(".mb-scrim.media-lightbox.again { animation: none; }");
});

test("the wheel zooms over the edges too, and a zoom while an edge holds the focus moves it to close", () => {
  document.body.innerHTML = `<div class="me">${pictureButton("a.png")}${pictureButton("b.png")}</div>`;
  openMediaLightbox(document.querySelector<HTMLElement>('[data-act="attachment-image"]')!, "a.png");
  const card = document.querySelector<HTMLElement>(".media-lightbox .lb-card")!;
  Object.defineProperties(card, { clientWidth: { value: 400 }, clientHeight: { value: 300 } });
  const edge = card.querySelector<HTMLElement>(".lb-next")!;
  edge.focus();
  const wheel = at(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -100 }), 380, 150);
  edge.dispatchEvent(wheel);
  expect(wheel.defaultPrevented).toBe(true);
  expect(card.hasAttribute("data-zoomed")).toBe(true);
  expect(document.activeElement).toBe(card.querySelector('[data-lb="close"]'));
});

test("the window's left and right edges are bare strips whose arrow brightens under the pointer, and the picture keeps clear of them", () => {
  const css = readFileSync(join(__dirname, "agent.css"), "utf8");
  expect(css).toContain(".media-lightbox .lb-card > .btn.lb-edge { position: fixed; top: var(--window-controls-height); bottom: 0; z-index: 1; display: grid; place-items: center; width: 72px;");
  expect(css).toContain(".media-lightbox .lb-card > .btn.lb-prev { left: 0; }");
  expect(css).toContain(".media-lightbox .lb-card > .btn.lb-next { right: 0; }");
  expect(css).toContain(".media-lightbox .lb-card:has(> .lb-edge) .lb-img { max-width: min(1400px, calc(100vw - 2 * 72px)); }");
  expect(css).not.toContain("lb-edge-mark");
  expect(css).toContain(".media-lightbox .lb-card > .btn.lb-edge:is(:hover, :active):not(:disabled) { background: transparent; color: var(--text); }");
  expect(css).toContain(".media-lightbox .lb-card > .btn.lb-edge:active:not(:disabled) { color: color-mix(in srgb, var(--text) 85%, transparent); }");
  expect(css).toContain(".media-lightbox .lb-card[data-zoomed] > .btn.lb-edge { display: none; }");
});
