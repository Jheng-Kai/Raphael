// @vitest-environment happy-dom
import { attachmentSource } from "./api";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createAttachmentMedia } from "./attachment-media";
import { sentFileHTML } from "./attachments";
import { t } from "./i18n";
import { knownMediaUrl, resetMediaCache } from "./media-cache";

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
