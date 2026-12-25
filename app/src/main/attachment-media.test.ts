// @vitest-environment happy-dom
import { attachmentSource } from "./api";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { closeMediaLightbox, openMediaLightbox } from "./media-lightbox";
import { createAttachmentMedia } from "./attachment-media";
import { sentFileHTML } from "./attachments";
import { t } from "./i18n";
import { knownMediaUrl, resetMediaCache } from "./media-cache";
import { pictureFeedback } from "./picture-feedback";
import { readFileSync } from "node:fs";

vi.mock("./api", () => ({ attachmentSource: vi.fn(async (id: string) => `http://raphael-media.localhost/${id}`) }));

class DecodedImage { src = ""; naturalWidth = 4; naturalHeight = 3; decode = async (): Promise<void> => {}; }
beforeEach(() => { vi.stubGlobal("IntersectionObserver", undefined); vi.stubGlobal("Image", DecodedImage); resetMediaCache(); vi.mocked(attachmentSource).mockClear(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });
const settle = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

test("a stored picture comes by its id from the media protocol, once a session, and a thread opened again draws it at once", async () => {
  const id = "a".repeat(32) + ".png", url = `http://raphael-media.localhost/${id}`;
  const thread = (): HTMLElement => { const root = document.createElement("div"); root.innerHTML = `<button data-attachment="${id}"><img data-attachment="${id}"></button>`; document.body.append(root); return root; };
  const read = vi.fn();
  const first = thread(), media = createAttachmentMedia(first, read);
  media.sync();
  await settle();
  expect(first.querySelector("img")!.getAttribute("src")).toBe(url);
  expect(media.source(first.querySelector("button")!)).toBe(url);
  media.sync(); await settle();
  expect(read).not.toHaveBeenCalled();
  expect(attachmentSource).toHaveBeenCalledTimes(1);
  media.reset(); first.remove();
  const again = thread(), next = createAttachmentMedia(again, read);
  next.sync();
  expect(again.querySelector("img")!.getAttribute("src")).toBe(url);
  expect(attachmentSource).toHaveBeenCalledTimes(1);
});

test("a picture on screen whose address the cache let go still opens large, from its id", async () => {
  const id = "b".repeat(32) + ".png", url = `http://raphael-media.localhost/${id}`;
  const root = document.createElement("div");
  root.innerHTML = `<button data-attachment="${id}"><img data-attachment="${id}"></button>`;
  document.body.append(root);
  const media = createAttachmentMedia(root, vi.fn()), button = root.querySelector("button")!, open = vi.fn();
  media.sync(); await settle();
  resetMediaCache();
  expect(media.source(button)).toBeUndefined();
  media.show(button, open); await settle();
  expect(open).toHaveBeenCalledExactlyOnceWith(url);
  open.mockClear();
  media.show(button, open);
  expect(open).toHaveBeenCalledExactlyOnceWith(url);
});

test("two threads that ask for the same picture at the same time ask the shell once", async () => {
  const id = "e".repeat(32) + ".png";
  let answer!: (url: string) => void;
  vi.mocked(attachmentSource).mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
  const roots = [0, 1].map(() => { const root = document.createElement("div"); root.innerHTML = `<img data-attachment="${id}">`; return root; });
  for (const root of roots) createAttachmentMedia(root, vi.fn()).sync();
  answer(`http://raphael-media.localhost/${id}`);
  await settle();
  expect(attachmentSource).toHaveBeenCalledTimes(1);
  for (const root of roots) expect(root.querySelector("img")!.getAttribute("src")).toBe(`http://raphael-media.localhost/${id}`);
});

test("a stored copy the protocol does not serve is read once as a Blob instead", async () => {
  const id = "f".repeat(32) + ".bin";
  vi.mocked(attachmentSource).mockRejectedValueOnce(new Error("attachment unavailable"));
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:stored-image");
  const root = document.createElement("div");
  root.innerHTML = `<img data-attachment="${id}">`;
  const read = vi.fn().mockResolvedValue({ mime: "image/png", data: btoa("image") });
  createAttachmentMedia(root, read).sync();
  await settle();
  expect(root.querySelector("img")!.getAttribute("src")).toBe("blob:stored-image");
  createAttachmentMedia(root, read).sync();
  await settle();
  expect(read).toHaveBeenCalledTimes(1);
});

test("a response from an old thread cannot populate media in the new one", async () => {
  const root = document.createElement("div");
  root.innerHTML = `<img data-attachment="${"b".repeat(32)}.png">`;
  let finish!: (url: string) => void;
  vi.mocked(attachmentSource).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const media = createAttachmentMedia(root, vi.fn());
  media.sync(); media.reset();
  finish("http://raphael-media.localhost/old");
  await settle();
  expect(root.querySelector("img")!.hasAttribute("src")).toBe(false);
});

test("our sound row plays, pauses, seeks and follows its duration and playback", async () => {
  const root = document.createElement("div");
  root.innerHTML = sentFileHTML({ name: "voice.wav", mime: "audio/wav", preview: "data:audio/wav;base64,AA==" });
  const audio = root.querySelector("audio")!;
  let paused = true;
  Object.defineProperty(audio, "duration", { configurable: true, value: 90 });
  Object.defineProperty(audio, "paused", { configurable: true, get: () => paused });
  const play = vi.spyOn(audio, "play").mockImplementation(async () => { paused = false; audio.dispatchEvent(new Event("play")); });
  const pause = vi.spyOn(audio, "pause").mockImplementation(() => { paused = true; audio.dispatchEvent(new Event("pause")); });
  const media = createAttachmentMedia(root, vi.fn()); media.sync(); media.sync();
  audio.dispatchEvent(new Event("loadedmetadata"));
  const button = root.querySelector<HTMLButtonElement>('[data-mp-act="toggle"]')!;
  const range = root.querySelector<HTMLInputElement>(".mp-seek")!;
  expect(range.disabled).toBe(false);
  button.click(); await Promise.resolve();
  expect(play).toHaveBeenCalledTimes(1);
  expect(button.getAttribute("aria-label")).toBe("暫停");
  audio.currentTime = 30; audio.dispatchEvent(new Event("timeupdate"));
  expect(root.querySelector(".mp-time")!.textContent).toBe("0:30 / 1:30");
  range.value = "500"; range.dispatchEvent(new Event("input"));
  expect(audio.currentTime).toBe(45);
  button.click(); expect(pause).toHaveBeenCalledTimes(1);
  expect(button.getAttribute("aria-label")).toBe("播放");
  media.reset(); expect(pause).toHaveBeenCalledTimes(2);
});

test("removed media are stopped when the timeline redraws", () => {
  const root = document.createElement("div"); root.innerHTML = "<video></video>";
  const pause = vi.spyOn(root.querySelector("video")!, "pause").mockImplementation(() => {});
  const media = createAttachmentMedia(root, vi.fn()); media.sync();
  root.replaceChildren(); media.sync();
  expect(pause).toHaveBeenCalledTimes(1);
});

test("lazy loading watches the visible sound row rather than its hidden media element", async () => {
  let intersect!: IntersectionObserverCallback;
  const observe = vi.fn();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: IntersectionObserverCallback) { intersect = callback; }
    observe = observe;
    unobserve() {}
    disconnect() {}
  });
  const root = document.createElement("div");
  root.innerHTML = sentFileHTML({ id: `${"c".repeat(32)}.wav`, name: "voice.wav", mime: "audio/wav" });
  const media = createAttachmentMedia(root, vi.fn()); media.sync();
  const pill = root.querySelector(".attachment-audio")!;
  expect(observe).toHaveBeenCalledWith(pill);
  expect(attachmentSource).not.toHaveBeenCalled();
  intersect([{ isIntersecting: true, target: pill } as IntersectionObserverEntry], {} as IntersectionObserver);
  await settle();
  expect(root.querySelector("audio")!.getAttribute("src")).toBe(`http://raphael-media.localhost/${"c".repeat(32)}.wav`);
});

test("a picture drawn again takes the copy already loaded at once and never stands empty", async () => {
  let decodedNow!: () => void;
  const decode = vi.fn(() => new Promise<void>(resolve => { decodedNow = resolve; }));
  vi.stubGlobal("Image", class extends DecodedImage { decode = decode; });
  let intersect!: IntersectionObserverCallback;
  vi.stubGlobal("IntersectionObserver", class { constructor(callback: IntersectionObserverCallback) { intersect = callback; } observe() {} unobserve() {} disconnect() {} });
  const id = `${"e".repeat(32)}.png`;
  const root = document.createElement("div");
  root.innerHTML = sentFileHTML({ id, name: "office.png", mime: "image/png" });
  document.body.append(root);
  const url = `http://raphael-media.localhost/${id}`;
  const read = vi.fn();
  const media = createAttachmentMedia(root, read); media.sync();
  const picture: Element = root.querySelector("img")!;
  intersect([{ isIntersecting: true, target: picture } as IntersectionObserverEntry], {} as IntersectionObserver);
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(decode).toHaveBeenCalledOnce();
  expect(root.querySelector("img")!.hasAttribute("src")).toBe(false);
  decodedNow();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(root.querySelector("img")!.getAttribute("src")).toBe(url);
  root.innerHTML = sentFileHTML({ id, name: "office.png", mime: "image/png" });
  media.sync();
  expect(root.querySelector("img")!.getAttribute("src")).toBe(url);
  expect(attachmentSource).toHaveBeenCalledOnce();
  expect(read).not.toHaveBeenCalled();
});

test("unreadable pictures keep their name and retry a fresh read and decode only when opened", async () => {
  for (const failure of ["read", "decode", "display"]) {
    resetMediaCache();
    const id = "a".repeat(32) + ".png", name = "Planning <notes>.png";
    const root = document.body.appendChild(document.createElement("div"));
    const html = sentFileHTML({ id, name, mime: "image/png" });
    root.innerHTML = html;
    const read = vi.fn().mockRejectedValue(new Error("unavailable")), open = vi.fn();
    const decode = vi.fn(async () => {});
    vi.stubGlobal("Image", class extends DecodedImage { decode = decode; });
    vi.mocked(attachmentSource).mockClear();
    if (failure === "read") vi.mocked(attachmentSource).mockRejectedValueOnce(new Error("missing"));
    if (failure === "decode") decode.mockRejectedValueOnce(new Error("invalid image"));
    const media = createAttachmentMedia(root, read);
    media.sync();
    await settle();
    if (failure === "display") root.querySelector("img")!.dispatchEvent(new Event("error"));
    expect(knownMediaUrl(id)).toBeUndefined();
    expect(root.querySelector("button")!.textContent).toContain(t("members.panelReadFailed"));
    root.innerHTML = html;
    media.sync();
    await settle();
    const button = root.querySelector("button")!;
    expect(button.textContent).toContain(name);
    expect(button.querySelector("img")!.hidden).toBe(true);
    expect(button.getAttribute("aria-label")).toContain(t("members.panelReadFailed"));
    expect(attachmentSource).toHaveBeenCalledOnce();
    decode.mockRejectedValueOnce(new Error("still unreadable"));
    media.show(button, open);
    media.show(button, open);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.querySelector(".spin")?.getAttribute("aria-label")).toBe(t("common.loading"));
    await settle();
    expect(attachmentSource).toHaveBeenCalledTimes(2);
    expect(open).not.toHaveBeenCalled();
    expect(button.textContent).toContain(t("members.panelReadFailed"));
    media.show(button, open);
    await settle();
    expect(attachmentSource).toHaveBeenCalledTimes(3);
    expect(open).toHaveBeenCalledExactlyOnceWith(knownMediaUrl(id));
    expect(button.getAttribute("aria-label")).toBe(name);
    expect(button.hasAttribute("aria-busy")).toBe(false);
    expect(button.textContent).toBe("");
    expect(button.querySelector("img")!.hidden).toBe(false);
    media.reset();
    root.remove();
  }
});

test("leaving a conversation while a picture opens cancels the viewer and feedback", async () => {
  const id = "b".repeat(32) + ".png", root = document.body.appendChild(document.createElement("div"));
  root.innerHTML = sentFileHTML({ id, name: "Plan.png", mime: "image/png" });
  const media = createAttachmentMedia(root, vi.fn()), open = vi.fn();
  media.show(root.querySelector("button")!, open);
  media.reset();
  await settle();
  expect(open).not.toHaveBeenCalled();
  expect(root.querySelector("[role=status],img[src]")).toBeNull();
});

function conversationMedia(pane: string, html: string) {
  const host = document.body.appendChild(document.createElement("div"));
  host.className = pane;
  host.innerHTML = `<div class="${pane === "room-side-thread" ? "room-side-scroll" : "ra-scroll"}"><ol class="thread"><li class="tn">${html}</li><li class="tn"><div class="message-text">Reading</div></li></ol></div>`;
  const scroll = host.firstElementChild as HTMLElement;
  const [above, turn] = scroll.querySelectorAll<HTMLElement>(".tn");
  const line = turn.firstElementChild as HTMLElement;
  let position = 500;
  const height = () => above.querySelector(".picture-error") ? above.querySelector(".spin") ? 52 : 80
    : above.querySelector("img[src]") ? 220 : above.querySelector("video[src]") && !above.querySelector("video")!.style.height ? 270 : 30;
  Object.defineProperties(scroll, {
    scrollTop: { get: () => position, set: value => { position = Math.min(value, 1200 + height()); } },
    clientHeight: { value: 400 }, scrollHeight: { configurable: true, get: () => 1600 + height() },
  });
  scroll.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400);
  above.getBoundingClientRect = () => new DOMRect(0, 450 - position, 500, height());
  line.getBoundingClientRect = turn.getBoundingClientRect = () => new DOMRect(0, 510 + height() - position, 500, 300);
  const media = createAttachmentMedia(host, vi.fn());
  return { host, scroll, media, y: () => line.getBoundingClientRect().top };
}

test.each(["mb-chat", "au-room-pane", "room-side-thread"])("stored picture changes above the reader in %s keep the line in the same step", async pane => {
  const id = "d".repeat(32) + ".png";
  const { host, scroll, media, y } = conversationMedia(pane, sentFileHTML({ id, name: "Plan.png", mime: "image/png" }));
  let finish!: () => void;
  vi.stubGlobal("Image", class extends DecodedImage { decode = () => new Promise<void>(resolve => { finish = resolve; }); });
  media.sync();
  await settle();
  expect(y()).toBe(40);
  expect(scroll.scrollTop).toBe(500);
  finish();
  await settle();
  expect(scroll.scrollTop).toBe(690);
  expect(y()).toBe(40);
  host.querySelector("img")!.dispatchEvent(new Event("error"));
  expect(scroll.scrollTop).toBe(550);
  expect(y()).toBe(40);
  media.show(host.querySelector("button")!, vi.fn());
  expect(scroll.scrollTop).toBe(522);
  expect(y()).toBe(40);
  await settle();
  finish();
  await settle();
  expect(y()).toBe(40);
  expect(scroll.scrollTop).toBe(690);
  const reads = vi.spyOn(scroll, "getBoundingClientRect");
  media.sync();
  await media.picture(id);
  expect(reads).not.toHaveBeenCalled();
  media.reset();
});

test("a late stored picture follows the bottom immediately", async () => {
  const id = "c".repeat(32) + ".png";
  const { scroll, media } = conversationMedia("mb-chat", sentFileHTML({ id, name: "Map.png", mime: "image/png" }));
  scroll.scrollTop = 1230;
  media.sync();
  await settle();
  expect(scroll.scrollTop).toBe(1420);
  media.reset();
});

test.each(["attachment-thumbs", "attachment-grid is-multiple", "pgv", "rp-scroll", "mb-det-scroll"])("loading a picture in %s reads no scroll geometry", async kind => {
  const id = "d".repeat(32) + ".png";
  const { host, scroll, media } = conversationMedia("mb-chat", `<div class="${kind}">${sentFileHTML({ id, name: "Plan.png", mime: "image/png" })}</div>`);
  if (kind === "mb-det-scroll") scroll.className = kind;
  const rect = vi.spyOn(scroll, "getBoundingClientRect"), height = vi.spyOn(scroll, "scrollHeight", "get");
  media.sync();
  await settle();
  expect(host.querySelector("img")!.getAttribute("src")).toContain(id);
  expect(rect).not.toHaveBeenCalled();
  expect(height).not.toHaveBeenCalled();
  media.reset();
});

test.each(["loadedmetadata", "error", "reset"])("a stored video keeps its placeholder height until %s", async event => {
  const id = "e".repeat(32) + ".mp4";
  const { host, scroll, media, y } = conversationMedia("room-side-thread", `<video data-attachment="${id}"></video>`);
  const video = host.querySelector("video")!;
  video.getBoundingClientRect = () => new DOMRect(0, -50, 300, 30);
  media.sync();
  await settle();
  expect(video.style.height).toBe("30px");
  expect(y()).toBe(40);
  if (event === "reset") media.reset();
  video.dispatchEvent(new Event(event === "reset" ? "loadedmetadata" : event));
  expect(video.style.height).toBe("");
  expect(scroll.scrollTop).toBe(event === "reset" ? 500 : 740);
  if (event !== "reset") expect(y()).toBe(40);
  media.reset();
});

test.each(["data-id", "data-room-message", "data-side-message"])("a viewer retry repairs the unreadable picture in its %s row with one decode", async attr => {
  const id = "a".repeat(32) + ".png";
  const first = sentFileHTML({ name: "First.png", mime: "image/png", preview: "data:image/png;base64,AA==" });
  const next = sentFileHTML({ id, name: "Second.png", mime: "image/png" });
  const root = document.body.appendChild(document.createElement("div"));
  root.innerHTML = `<li class="tn" ${attr}="9"><div class="ra">${first}${next}</div></li>`;
  const media = createAttachmentMedia(root, vi.fn());
  const decode = vi.fn(async () => {}).mockRejectedValueOnce(new Error("unreadable")).mockRejectedValueOnce(new Error("still unavailable"));
  vi.stubGlobal("Image", class {
    constructor() {
      const img = document.createElement("img");
      Object.defineProperties(img, { decode: { value: decode }, naturalWidth: { value: 400 }, naturalHeight: { value: 300 } });
      return img;
    }
  });
  const [opener, failed] = root.querySelectorAll<HTMLElement>("[data-act=attachment-image]");
  try {
    media.sync();
    await settle();
    expect(failed.querySelector(".picture-error")).not.toBeNull();
    openMediaLightbox(opener, media.source(opener)!, media.picture);
    document.querySelector<HTMLButtonElement>('.lb-foot [data-lb="next"]')!.click();
    await settle();
    const retry = document.querySelector<HTMLButtonElement>(".lb-retry")!;
    expect(retry.textContent).toContain(t("members.panelReadFailed"));
    expect(decode).toHaveBeenCalledTimes(2);
    retry.click();
    await settle();
    expect(document.querySelector(".lb-retry")).toBeNull();
    expect(document.querySelector(".lb-img")!.getAttribute("src")).toBe(knownMediaUrl(id));
    closeMediaLightbox();
    media.sync();
    expect(failed.querySelector(".picture-error")).toBeNull();
    expect(failed.querySelector("img")!.hidden).toBe(false);
    expect(media.source(failed)).toBe(knownMediaUrl(id));
    expect(decode).toHaveBeenCalledTimes(3);
    expect(attachmentSource).toHaveBeenCalledTimes(3);
  } finally { closeMediaLightbox(); media.reset(); }
});

test("a small tile that could not be read says Try again under its name and keeps the whole sentence in its name and tip", () => {
  const root = document.createElement("div");
  root.innerHTML = `<div class="attachment-thumbs"><button data-act="attachment-image"></button></div>`;
  document.body.append(root);
  const tile = root.querySelector("button")!, full = `photo.png · ${t("members.panelReadFailed")}`;
  pictureFeedback(tile, "photo.png", "failed");
  expect(tile.querySelector(".picture-error > span")!.textContent).toBe(t("cards.retry"));
  expect([tile.getAttribute("aria-label"), tile.dataset.tooltip]).toEqual([full, full]);
  pictureFeedback(tile, "photo.png", "ready");
  expect(tile.dataset.tooltip).toBeUndefined();
  const css = readFileSync("src/main/agent.css", "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain(".attachment-thumbs .picture-error { max-height: 100%; overflow: hidden; padding: var(--sp-1); overflow-wrap: normal; word-break: keep-all; text-align: center; }");
  expect(css).not.toContain(".attachment-thumbs > .attachment-image:has(.picture-error) { height: auto;");
});
