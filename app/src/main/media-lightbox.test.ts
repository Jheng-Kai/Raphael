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

const foot = (): HTMLElement | null => document.querySelector(".media-lightbox .lb-foot");

test("a single picture has no foot bar and the edge strips of a set have labels without icons", () => {
  document.body.innerHTML = `<div class="me">${pictureButton("one.png")}</div>`;
  const first = document.querySelector<HTMLElement>(".attachment-picture")!;
  openMediaLightbox(first, "one.png");
  expect(foot()).toBeNull();
  expect(edges()).toEqual([]);
  closeMediaLightbox();

  first.insertAdjacentHTML("afterend", pictureButton("two.png") + pictureButton("three.png"));
  openMediaLightbox(document.querySelectorAll<HTMLElement>(".attachment-picture")[1]!, "two.png");
  expect(edges()).toEqual([`prev:${t("agent.previousImage")}`, `next:${t("agent.nextImage")}`]);
  for (const strip of document.querySelectorAll(".lb-edge")) expect(strip.innerHTML).toBe("");
  expect(foot()).not.toBeNull();
});

test("the foot arrows follow the picture in order and turn in place with the position and both end stops", () => {
  document.body.innerHTML = `<div class="me">${pictureButton("one.png")}${pictureButton("two.png")}${pictureButton("three.png")}</div>`;
  openMediaLightbox(document.querySelector<HTMLElement>(".attachment-picture")!, "one.png");
  const card = document.querySelector<HTMLElement>(".lb-card")!, bar = foot()!;
  expect(card.querySelector(".lb-img + .lb-foot")).not.toBeNull();
  const [prev, next] = [...bar.querySelectorAll("button")];
  expect([...bar.children].map(el => el.getAttribute("data-lb") ?? el.textContent)).toEqual(["prev", "1 / 3", "next"]);
  expect([prev, next].map(el => [el.getAttribute("aria-label"), el.tabIndex, !!el.querySelector("svg")])).toEqual([
    [t("agent.previousImage"), 0, true], [t("agent.nextImage"), 0, true],
  ]);
  expect([prev.disabled, next.disabled]).toEqual([true, false]);
  prev.click();
  expect(shown()).toBe("one.png");
  next.focus();
  next.querySelector("svg")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  expect(shown()).toBe("two.png");
  expect(foot()).toBe(bar);
  expect(document.activeElement).toBe(next);
  expect(bar.textContent).toBe("2 / 3");
  expect([prev.disabled, next.disabled]).toEqual([false, false]);
  next.click();
  expect(shown()).toBe("three.png");
  expect(bar.textContent).toBe("3 / 3");
  expect([prev.disabled, next.disabled]).toEqual([false, true]);
  expect(card.contains(document.activeElement)).toBe(true);
  next.click();
  expect(shown()).toBe("three.png");
  prev.click();
  expect(shown()).toBe("two.png");
  card.querySelector<HTMLButtonElement>('.lb-edge[data-lb="prev"]')!.click();
  expect(bar.textContent).toBe("1 / 3");
  press("ArrowRight");
  expect(bar.textContent).toBe("2 / 3");
  expect(document.querySelector(".lb-card")).toBe(card);
  expect(foot()).toBe(bar);
});

test("the foot stays available while zoomed and turning resets the picture without losing keyboard focus", () => {
  document.body.innerHTML = `<div class="me">${pictureButton("one.png")}${pictureButton("two.png")}</div>`;
  openMediaLightbox(document.querySelector<HTMLElement>(".attachment-picture")!, "one.png");
  const card = document.querySelector<HTMLElement>(".lb-card")!, bar = foot();
  expect(bar).not.toBeNull();
  const next = bar!.querySelector<HTMLButtonElement>('[data-lb="next"]')!;
  next.focus();
  press("+");
  expect(card.hasAttribute("data-zoomed")).toBe(true);
  expect(document.activeElement).toBe(next);
  press("ArrowRight");
  expect(shown()).toBe("one.png");
  next.click();
  expect(shown()).toBe("two.png");
  expect(foot()).toBe(bar);
  expect(card.hasAttribute("data-zoomed")).toBe(false);
  expect(document.activeElement).toBe(bar!.querySelector('[data-lb="prev"]'));
  press("+");
  expect(view(card.querySelector(".lb-img")!)[2]).toBe(1.25);
});

test("the foot waits for a stored picture and only the latest turn from any control updates the viewer", async () => {
  const api = await import("./api");
  const left = "1".repeat(32) + ".png", right = "2".repeat(32) + ".png";
  const stored = (id: string, title: string): string => `<button data-act="attachment-image" data-title="${title}" data-attachment="${id}"><img alt="${title}"></button>`;
  const answers = new Map<string, (url: string) => void>();
  vi.mocked(api.attachmentSource).mockImplementationOnce(id => new Promise(resolve => answers.set(id, resolve)))
    .mockImplementationOnce(id => new Promise(resolve => answers.set(id, resolve)));
  document.body.innerHTML = `<div class="me">${stored(left, "Left")}${pictureButton("middle.png")}${stored(right, "Right")}</div>`;
  const middle = document.querySelector<HTMLElement>(".attachment-picture")!;
  openMediaLightbox(middle, "middle.png");
  const bar = foot()!;
  expect(bar).not.toBeNull();
  bar.querySelector<HTMLButtonElement>('[data-lb="next"]')!.click();
  expect(answers.has(right)).toBe(true);
  expect(shown()).toBe("middle.png");
  expect(bar.textContent).toBe("2 / 3");
  press("ArrowLeft");
  answers.get(left)!("loaded-left");
  await vi.waitFor(() => expect(shown()).toBe("loaded-left"));
  expect(bar.textContent).toBe("1 / 3");
  expect(document.querySelector(".lb-copy")).not.toBeNull();
  expect(document.querySelector(".media-lightbox")?.getAttribute("aria-label")).toBe("Left");
  answers.get(right)!("loaded-right");
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(shown()).toBe("loaded-left");
  expect(bar.textContent).toBe("1 / 3");
  bar.querySelector<HTMLButtonElement>('[data-lb="next"]')!.click();
  expect(shown()).toBe("middle.png");
  expect(document.querySelector(".lb-copy")).toBeNull();
  bar.querySelector<HTMLButtonElement>('[data-lb="next"]')!.click();
  expect(shown()).toBe("loaded-right");
  expect(document.querySelector(".lb-img")?.getAttribute("alt")).toBe("Right");
  closeMediaLightbox();
  expect(document.activeElement).toBe(middle.nextElementSibling);
});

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

test("the foot sits clear of the picture with bare arrows and the edge strips have no hover fill", () => {
  const css = readFileSync(join(__dirname, "agent.css"), "utf8");
  expect(css).toContain(".media-lightbox .lb-card > .btn.lb-edge { position: fixed; top: var(--window-controls-height); bottom: 0; z-index: 1; display: grid; place-items: center; width: 72px;");
  expect(css).toContain(".media-lightbox .lb-card > .btn.lb-prev { left: 0; }");
  expect(css).toContain(".media-lightbox .lb-card > .btn.lb-next { right: 0; }");
  expect(css).toContain(".media-lightbox .lb-card > .btn.lb-edge:is(:hover, :active):not(:disabled) { background: transparent; }");
  expect(css).toContain(".media-lightbox .lb-card > .btn.lb-edge:focus-visible { outline-offset: -2px; }");
  expect(css).not.toContain(".lb-edge > .i");
  expect(css).toContain(".mb-scrim.media-lightbox:has(.lb-foot) { --lb-foot-height: 36px; padding-bottom: calc(var(--sp-4) + var(--lb-foot-height)); }");
  expect(css).toContain(".media-lightbox .lb-card:has(> .lb-foot) .lb-img { max-width: min(1400px, calc(100vw - 2 * 72px)); max-height: calc(100vh - var(--window-controls-height) - 3 * var(--sp-4) - var(--lb-foot-height)); }");
  expect(css).toMatch(/\.lb-close \{[^}]*top: var\(--sp-2\)/);
  expect(css).toContain(".media-lightbox .lb-foot { position: fixed; left: 50%; bottom: var(--sp-2); translate: -50% 0;");
  expect(css).toMatch(/\.lb-foot \{[^}]*height: var\(--lb-foot-height\)/);
  expect(css).toContain(".media-lightbox .lb-foot .btn.icon > .i { width: 20px; height: 20px; }");
  expect(css).not.toMatch(/\[data-zoomed\][^{]*\.lb-foot\s*\{[^}]*display: none/);
  const shared = readFileSync(join(__dirname, "styles.css"), "utf8");
  expect(shared).toContain(".btn.icon:hover:not(:disabled) { background: transparent; border-color: transparent; color: var(--text); }");
  expect(shared).toContain(".btn.icon:active:not(:disabled) { background: transparent; border-color: transparent; color: color-mix(in srgb, var(--text) 85%, transparent); }");
  expect(css).toContain(".media-lightbox .lb-card[data-zoomed] > .btn.lb-edge { display: none; }");
});
