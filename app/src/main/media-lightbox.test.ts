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
  card.querySelector(".lb-img")!.dispatchEvent(new Event("load"));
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

const press1 = (img: HTMLElement, x: number, y: number, detail = 1): void => {
  pointer(img, "pointerdown", x, y);
  pointer(img, "pointerup", x, y);
  img.dispatchEvent(at(new MouseEvent("click", { bubbles: true, cancelable: true, detail }), x, y));
};
const sized = (img: HTMLImageElement, natural: number): void => {
  Object.defineProperties(img, { naturalWidth: { value: natural, configurable: true }, clientWidth: { value: 400, configurable: true } });
};
const wheeled = (target: HTMLElement, init: WheelEventInit, x = 350, y = 240): WheelEvent => {
  const event = at(new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init }), x, y);
  Object.defineProperties(event, { ctrlKey: { value: !!init.ctrlKey }, shiftKey: { value: !!init.shiftKey } });
  target.dispatchEvent(event);
  return event;
};
const window_ = (width: number, height: number, card: HTMLElement): void => {
  vi.stubGlobal("innerWidth", width);
  vi.stubGlobal("innerHeight", height);
  card.parentElement!.style.padding = "50px 0px 30px";
  card.getBoundingClientRect = () => new DOMRect((width - 400) / 2, 50 + (height - 80 - 300) / 2, 400, 300);
};

test("a picture opened large zooms in on one press and out on the next, however quick, about the pointer with a pinch or the keys, the wheel moves it, uses the whole window, and pans when dragged", () => {
  const { card, img } = open();
  window_(700, 580, card);
  sized(img, 400);
  const pinch = wheeled(img, { ctrlKey: true, deltaY: -100 * Math.log(1.2) });
  expect(pinch.defaultPrevented).toBe(true);
  near(view(img), [-40, -30, 1.2]);
  expect(card.hasAttribute("data-zoomed")).toBe(true);
  expect(card.hasAttribute("data-eased")).toBe(false);
  press1(img, 500, 300);
  expect(img.style.transform).toBe("");
  expect(card.hasAttribute("data-zoomed")).toBe(false);
  expect(card.hasAttribute("data-eased")).toBe(true);
  img.dispatchEvent(new Event("transitionend"));
  expect(card.hasAttribute("data-eased")).toBe(false);

  press1(img, 300, 200);
  near(view(img), [-150, -100, 2]);
  expect(card.hasAttribute("data-eased")).toBe(true);
  press1(img, 300, 200, 2);
  expect(img.style.transform).toBe("");
  expect(card.hasAttribute("data-eased")).toBe(true);
  press1(img, 300, 200, 3);
  near(view(img), [-150, -100, 2]);
  expect(card.hasAttribute("data-eased")).toBe(true);

  expect(wheeled(img, { deltaY: 40 }).defaultPrevented).toBe(true);
  near(view(img), [-150, -140, 2]);
  expect(card.hasAttribute("data-eased")).toBe(false);
  wheeled(img, { deltaX: 30 });
  near(view(img), [-180, -140, 2]);
  wheeled(img, { deltaY: 20, shiftKey: true });
  near(view(img), [-200, -140, 2]);
  wheeled(img, { deltaX: -10, shiftKey: true });
  near(view(img), [-190, -140, 2]);
  wheeled(img, { deltaY: -1, deltaMode: 1 });
  near(view(img), [-190, -140 + 100 / 3, 2]);
  wheeled(img, { deltaY: 1, deltaMode: 2 });
  near(view(img), [-190, -200, 2]);
  wheeled(img, { deltaX: -1000, deltaY: -1000 });
  near(view(img), [-150, -100, 2]);

  pointer(img, "pointerdown", 500, 300);
  expect(card.dataset.panning).toBeUndefined();
  pointer(img, "pointermove", 497, 298);
  near(view(img), [-150, -100, 2]);
  pointer(img, "pointermove", 480, 290);
  expect(card.dataset.panning).toBe("");
  pointer(img, "pointerup", 480, 290);
  img.dispatchEvent(at(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }), 480, 290));
  near(view(img), [-170, -110, 2]);
  expect(card.dataset.panning).toBeUndefined();
  expect(card.hasAttribute("data-eased")).toBe(false);
  pointer(img, "pointerdown", 0, 0); pointer(img, "pointermove", 900, 900); pointer(img, "pointerup", 900, 900);
  near(view(img), [-150, -100, 2]);
  pointer(img, "pointerdown", 900, 900); pointer(img, "pointermove", 0, 0); pointer(img, "pointerup", 0, 0);
  near(view(img), [-250, -200, 2]);

  card.dispatchEvent(new KeyboardEvent("keydown", { key: "0", bubbles: true, cancelable: true }));
  expect(img.style.transform).toBe("");
  expect(card.hasAttribute("data-eased")).toBe(true);
  card.dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true, cancelable: true }));
  near(view(img), [-50, -37.5, 1.25]);
  expect(card.hasAttribute("data-eased")).toBe(false);
  card.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
  near(view(img), [-50, -37.5, 1.25]);
  card.dispatchEvent(new KeyboardEvent("keydown", { key: "0", bubbles: true, cancelable: true }));

  expect(wheeled(img, { deltaY: -100 }).defaultPrevented).toBe(true);
  expect(img.style.transform).toBe("");
  expect(wheeled(card.parentElement!, { deltaY: -100 }).defaultPrevented).toBe(true);
  pointer(img, "pointerdown", 500, 300); pointer(img, "pointermove", 540, 300); pointer(img, "pointerup", 540, 300);
  img.dispatchEvent(at(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }), 540, 300));
  expect(img.style.transform).toBe("");
  vi.unstubAllGlobals();
});

test("one press goes to the picture's own size or fills the window, and the keys reach that far", () => {
  const { card, img } = open();
  window_(2000, 1280, card);
  sized(img, 400);
  press1(img, 1000, 600);
  expect(view(img)[2]).toBe(4);
  press1(img, 1000, 600);
  sized(img, 2400);
  press1(img, 1000, 600);
  expect(view(img)[2]).toBe(6);
  for (let i = 0; i < 9; i++) card.dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true, cancelable: true }));
  expect(view(img)[2]).toBe(6);
  vi.unstubAllGlobals();
});

const pictureButton = (src: string): string => `<button type="button" class="btn attachment-picture" data-act="attachment-image"><img src="${src}" alt=""></button>`;
const shown = (): string => document.querySelector<HTMLImageElement>(".media-lightbox .lb-img")?.getAttribute("src") ?? "";
const edges = (): string[] => [...document.querySelectorAll<HTMLElement>(".media-lightbox .lb-edge")].map(edge => `${edge.dataset.lb}:${edge.getAttribute("aria-label")}`);
const press = (key: string): void => { document.querySelector(".media-lightbox .lb-card")!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); };

const foot = (): HTMLElement | null => document.querySelector(".media-lightbox .lb-foot");

test("a single picture has no foot bar, and each edge strip of a set is named and shows only the picture beside", () => {
  document.body.innerHTML = `<div class="me">${pictureButton("one.png")}</div>`;
  openMediaLightbox(document.querySelector<HTMLElement>(".attachment-picture")!, "one.png");
  expect(foot()).toBeNull();
  expect(edges()).toEqual([]);
  closeMediaLightbox();

  document.body.innerHTML = `<div class="me">${pictureButton("one.png")}${pictureButton("two.png")}${pictureButton("three.png")}</div>`;
  openMediaLightbox(document.querySelectorAll<HTMLElement>(".attachment-picture")[1]!, "two.png");
  expect(edges()).toEqual([`prev:${t("agent.previousImage")}`, `next:${t("agent.nextImage")}`]);
  const beside = (): string[] => [...document.querySelectorAll(".media-lightbox .lb-edge")].map(strip => [...strip.children].map(child => `${child.localName}:${child.getAttribute("src")}`).join());
  expect(beside()).toEqual(["img:one.png", "img:three.png"]);
  expect(foot()).not.toBeNull();
  press("ArrowRight");
  expect(beside()).toEqual(["img:two.png"]);
  press("ArrowLeft"); press("ArrowLeft");
  expect(beside()).toEqual(["img:two.png"]);
});

test("a stored picture beside is asked for by its id and shown in its strip only while it is still the one beside", async () => {
  const api = await import("./api");
  const stored = (letter: string): string => letter.repeat(32) + ".png";
  const storedButton = (id: string): string => `<button type="button" class="btn attachment-picture" data-act="attachment-image" data-attachment="${id}"><img alt=""></button>`;
  const answers = new Map<string, (url: string) => void>();
  vi.mocked(api.attachmentSource).mockImplementation(id => new Promise(resolve => answers.set(id, resolve)));
  document.body.innerHTML = `<div class="me">${pictureButton("one.png")}${pictureButton("two.png")}${storedButton(stored("7"))}</div>`;
  openMediaLightbox(document.querySelectorAll<HTMLElement>('[data-act="attachment-image"]')[1]!, "two.png");
  const strip = (): string | null | undefined => document.querySelector(".media-lightbox .lb-next img")?.getAttribute("src");
  expect(strip()).toBeUndefined();
  press("ArrowLeft");
  expect(strip()).toBe("two.png");
  answers.get(stored("7"))!("late.png");
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(strip()).toBe("two.png");
  press("ArrowRight");
  expect(strip()).toBe("late.png");
  vi.mocked(api.attachmentSource).mockImplementation(async id => `full-${id}`);
});

test("while a picture is open the window's own buttons are drawn for a dark page, and closing it, or opening another over it, gives the page its tone back", () => {
  const root = document.documentElement.dataset;
  document.body.innerHTML = `<div class="me">${pictureButton("one.png")}</div>`;
  const button = document.querySelector<HTMLElement>(".attachment-picture")!;
  openMediaLightbox(button, "one.png");
  expect(root.pageTone).toBe("dark");
  openMediaLightbox(button, "one.png");
  expect(root.pageTone).toBe("dark");
  closeMediaLightbox();
  expect(root.pageTone).toBeUndefined();
  root.pageTone = "light";
  openMediaLightbox(button, "one.png");
  expect(root.pageTone).toBe("dark");
  closeMediaLightbox();
  expect(root.pageTone).toBe("light");
  delete root.pageTone;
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
  card.querySelector(".lb-img")!.dispatchEvent(new Event("load"));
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
  card.querySelector(".lb-img")!.dispatchEvent(new Event("load"));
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
  document.body.innerHTML = `<div class="me">${pictureButton("one.png")}${storedButton(stored("8"))}${pictureButton("three.png")}</div>`;
  openMediaLightbox(document.querySelector<HTMLElement>('[data-act="attachment-image"]')!, "one.png");
  press("ArrowRight");
  await vi.waitFor(() => expect(edges()).toHaveLength(2));
  expect(shown()).toBe("");
  expect(document.querySelector("[data-lb=retry]")?.textContent).toContain(t("members.panelReadFailed"));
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

test("over an edge the wheel does nothing at the fitted size and a pinch zooms, and a zoom while the edge holds the focus moves it to close", () => {
  document.body.innerHTML = `<div class="me">${pictureButton("a.png")}${pictureButton("b.png")}</div>`;
  openMediaLightbox(document.querySelector<HTMLElement>('[data-act="attachment-image"]')!, "a.png");
  const card = document.querySelector<HTMLElement>(".media-lightbox .lb-card")!;
  card.querySelector(".lb-img")!.dispatchEvent(new Event("load"));
  Object.defineProperties(card, { clientWidth: { value: 400 }, clientHeight: { value: 300 } });
  const edge = card.querySelector<HTMLElement>(".lb-next")!;
  edge.focus();
  expect(wheeled(edge, { deltaY: -100 }, 380, 150).defaultPrevented).toBe(true);
  expect(card.hasAttribute("data-zoomed")).toBe(false);
  expect(document.activeElement).toBe(edge);
  expect(wheeled(edge, { ctrlKey: true, deltaY: -10 }, 380, 150).defaultPrevented).toBe(true);
  expect(card.hasAttribute("data-zoomed")).toBe(true);
  expect(document.activeElement).toBe(card.querySelector('[data-lb="close"]'));
});

test("the viewer is dark in both themes, with bare close and copy at the window's top right, the foot below the picture, and the pictures beside pale until pointed at", () => {
  const css = readFileSync(join(__dirname, "agent.css"), "utf8");
  const rule = (selector: string): string => { const at = css.indexOf(`\n${selector} {`); expect(at, selector).toBeGreaterThan(-1); return css.slice(at).split("}")[0]!; };
  const scrim = rule(".mb-scrim.media-lightbox");
  for (const part of ["--lb-rail: calc(36px + 2 * var(--sp-2));", "--focus: var(--photo-mark);", "padding: calc(var(--window-controls-height) + var(--lb-rail)) var(--lb-side) var(--lb-rail);",
    "background: var(--photo-ground);"]) expect(scrim).toContain(part);
  expect(rule(".media-lightbox .lb-img")).toContain("max-width: min(1400px, calc(100vw - 2 * var(--lb-side))); max-height: calc(100vh - var(--window-controls-height) - 2 * var(--lb-rail));");
  expect(rule(".media-lightbox .lb-card > .btn.icon:is(.lb-close, .lb-copy)")).toContain("position: fixed; top: calc(var(--window-controls-height) + var(--sp-3)); right: var(--sp-3);");
  expect(rule(".media-lightbox .lb-card .btn.icon:is(.lb-close, .lb-copy, .lb-foot *)")).toContain("border-radius: var(--r-pill); background: transparent; box-shadow: none; color: var(--photo-edge);");
  expect(rule(".media-lightbox .lb-card .btn.icon:is(.lb-close, .lb-copy, .lb-foot *):hover:not(:disabled)")).toContain("background: transparent; color: var(--photo-mark);");
  const strip = rule(".media-lightbox .lb-card > .btn.lb-edge");
  for (const part of ["position: fixed;", "top: calc(var(--window-controls-height) + var(--lb-rail)); bottom: var(--lb-rail);", "width: var(--lb-side);", "overflow: hidden;"]) expect(strip).toContain(part);
  expect(css).toContain(".media-lightbox .lb-card > .btn.lb-prev { left: 0; }");
  expect(css).toContain(".media-lightbox .lb-card > .btn.lb-next { right: 0; }");
  expect(css).toContain(".media-lightbox .lb-card > .btn.lb-edge:is(:hover, :active):not(:disabled) { background: transparent; }");
  expect(css).toContain(".media-lightbox .lb-card > .btn.lb-edge:focus-visible { outline-offset: -2px; }");
  expect(css).toContain(".media-lightbox .lb-card[data-zoomed] > .btn.lb-edge { display: none; }");
  expect(css).toContain(".media-lightbox .lb-card:is([data-zoomed], [data-eased]) { overflow: visible; border-radius: 0; background: transparent; }");
  expect(css).toContain(".media-lightbox .lb-img { cursor: zoom-in; }");
  expect(css).toContain(".media-lightbox .lb-card[data-zoomed] .lb-img { cursor: zoom-out; }");
  expect(rule(".media-lightbox .lb-card[data-zoomed]::before")).toContain("height: calc(var(--window-controls-height) + var(--lb-rail) + 24px);");
  expect(rule(".media-lightbox .lb-card[data-zoomed]::after")).toContain("height: calc(var(--lb-rail) + 24px);");
  const opacity = (selector: string): number => Number(/opacity: ([\d.]+);/.exec(rule(selector))?.[1]);
  expect(opacity(".media-lightbox .lb-edge > img")).toBeLessThan(0.35);
  expect(opacity(".media-lightbox .lb-edge:is(:hover, :focus-visible) > img")).toBeGreaterThan(opacity(".media-lightbox .lb-edge > img") + 0.15);
  expect(opacity(".media-lightbox .lb-edge:is(:hover, :focus-visible) > img")).toBeLessThan(0.7);
  expect(rule(".media-lightbox .lb-foot")).toContain("position: fixed; left: 50%; bottom: var(--sp-2); translate: -50% 0;");
  expect(css).not.toMatch(/\[data-zoomed\][^{]*\.lb-foot\s*\{[^}]*display: none/);
});

test("a failed picture in the viewer keeps its name and can be retried in place", async () => {
  const api = await import("./api");
  const id = "9".repeat(32) + ".png";
  vi.mocked(api.attachmentSource).mockResolvedValueOnce("full-" + id);
  document.body.innerHTML = `<div class="me">${pictureButton("first.png")}<button data-act="attachment-image" data-attachment="${id}"><img alt="Plan.png"></button></div>`;
  openMediaLightbox(document.querySelector<HTMLElement>(".attachment-picture")!, "first.png");
  press("ArrowRight");
  await vi.waitFor(() => expect(shown()).toBe("full-" + id));
  const img = document.querySelector<HTMLImageElement>(".lb-img")!;
  img.dispatchEvent(new Event("error"));
  const retry = document.querySelector<HTMLButtonElement>(".lb-card [data-lb=retry]")!;
  expect(retry.textContent).toContain("Plan.png");
  expect(retry.textContent).toContain(t("members.panelReadFailed"));
  expect(img.hidden).toBe(true);
  vi.mocked(api.attachmentSource).mockResolvedValueOnce("new-address");
  retry.focus();
  retry.click();
  expect(retry.querySelector(".spin")?.getAttribute("aria-label")).toBe(t("common.loading"));
  await vi.waitFor(() => expect(shown()).toBe("new-address"));
  expect(img.hidden).toBe(false);
  expect(retry.isConnected).toBe(false);
  expect(document.activeElement).toBe(document.querySelector(".lb-close"));
  press("ArrowLeft");
  expect(shown()).toBe("first.png");
});

test("zoom waits for a visible picture while arrows still turn past loading and failure", async () => {
  const api = await import("./api"), id = "0".repeat(32) + ".jpg";
  document.body.innerHTML = `<div class="me"><button data-act="attachment-image" data-attachment="${id}"><img alt="A"></button>${pictureButton("next.png")}</div>`;
  const show = () => openMediaLightbox(document.querySelector<HTMLElement>("[data-act]")!, "start.png");
  const attempt = () => {
    const card = document.querySelector<HTMLElement>(".lb-card")!;
    const wheel = new WheelEvent("wheel", {bubbles: true, cancelable: true, deltaY: -150});
    (card.querySelector(".lb-retry") ?? card).dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(true);
    expect(card.hasAttribute("data-zoomed")).toBe(false);
    for (const target of [card.querySelector(".lb-retry") ?? card, card.parentElement!]) {
      const pinch = Object.defineProperty(new WheelEvent("wheel", {bubbles: true, cancelable: true, deltaY: -150}), "ctrlKey", {value: true});
      target.dispatchEvent(pinch);
      expect(pinch.defaultPrevented).toBe(true);
    }
    press("+");
    expect(card.hasAttribute("data-zoomed")).toBe(false);
    expect(edges()).toHaveLength(1);
  };
  show(); attempt();
  const image = document.querySelector<HTMLImageElement>(".lb-img")!;
  image.dispatchEvent(new Event("error"));
  attempt();
  vi.mocked(api.attachmentSource).mockResolvedValueOnce("fresh");
  document.querySelector<HTMLButtonElement>(".lb-retry")!.click();
  attempt();
  await vi.waitFor(() => expect(shown()).toBe("fresh"));
  attempt();
  image.dispatchEvent(new Event("load"));
  expect(view(image)[2]).toBe(1);
  press("+");
  expect(view(image)[2]).toBeGreaterThan(1);
  image.dispatchEvent(new Event("error"));
  attempt(); press("ArrowRight");
  expect(shown()).toBe("next.png");
  expect(view(image)[2]).toBe(1);
  attempt(); press("ArrowLeft");
  await vi.waitFor(() => expect(shown()).not.toBe("next.png"));
});
