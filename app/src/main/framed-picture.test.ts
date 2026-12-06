// @vitest-environment happy-dom
import { beforeEach, expect, test, vi } from "vitest";

const dialogs = vi.hoisted(() => ({ pickPicture: vi.fn(), readPicture: vi.fn() }));
const resources = vi.hoisted(() => ({ croppedMemberPicture: vi.fn() }));
vi.mock("./member-dialogs", () => dialogs);
vi.mock("./member-profile-resources", () => resources);

import { pickFramedPicture } from "./avatar-settings";

const READ = { name: "logo.png", mime: "image/png", data: "iVBORw0KGgo=" };
const CROPPED = { name: "avatar.png", mime: "image/webp", data: "UklGRg==" };
const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

function chooseFile(): void {
  const calls = dialogs.pickPicture.mock.calls;
  const [onFile] = calls[calls.length - 1]! as [(file: File) => void];
  onFile(new File([new Uint8Array([137, 80, 78, 71])], "logo.png", { type: "image/png" }));
}

function frameShown(w: number, h: number): HTMLElement {
  const img = document.querySelector<HTMLImageElement>(".av-crop-view img")!;
  Object.defineProperty(img, "naturalWidth", { value: w, configurable: true });
  Object.defineProperty(img, "naturalHeight", { value: h, configurable: true });
  img.dispatchEvent(new Event("load"));
  return document.querySelector<HTMLElement>(".av-crop-view")!;
}

beforeEach(() => {
  document.body.innerHTML = "";
  dialogs.pickPicture.mockReset();
  dialogs.readPicture.mockReset().mockResolvedValue(READ);
  resources.croppedMemberPicture.mockReset().mockResolvedValue(CROPPED);
});

test("a picture from this PC is framed in the face's dialog, under the given title, and only the framed square is handed on", async () => {
  const then = vi.fn();
  pickFramedPicture(then, () => "圖示");
  chooseFile();
  await flush();
  expect(dialogs.readPicture).toHaveBeenCalledOnce();
  expect(document.querySelector("#av-crop-title")!.textContent).toBe("圖示");
  expect(document.querySelector<HTMLImageElement>(".av-crop-view img")!.getAttribute("src")).toBe(`data:image/png;base64,${READ.data}`);
  expect(then).not.toHaveBeenCalled();
  frameShown(400, 200).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  document.querySelector<HTMLElement>('[data-act="crop-done"]')!.click();
  await flush();
  const [read, crop, side, mime] = resources.croppedMemberPicture.mock.calls[0]!;
  expect([read, side, mime]).toEqual([READ, 192, "image/webp"]);
  expect(crop.x).toBeLessThan(0.5);
  expect(then).toHaveBeenCalledWith(CROPPED);
  expect(document.querySelector(".av-crop")).toBeNull();
});

test("a picture left unframed, or one that cannot be read, is handed on to nothing", async () => {
  const then = vi.fn();
  pickFramedPicture(then);
  chooseFile();
  await flush();
  expect(document.querySelector("#av-crop-title")!.textContent).toBe("頭像");
  frameShown(100, 100);
  document.querySelector<HTMLElement>('[data-act="crop-cancel"]')!.click();
  await flush();
  dialogs.readPicture.mockResolvedValue(null);
  pickFramedPicture(then);
  chooseFile();
  await flush();
  expect(document.querySelector(".av-crop")).toBeNull();
  expect(resources.croppedMemberPicture).not.toHaveBeenCalled();
  expect(then).not.toHaveBeenCalled();
});
