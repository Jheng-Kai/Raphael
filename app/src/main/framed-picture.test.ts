// @vitest-environment happy-dom
import { beforeEach, expect, test, vi } from "vitest";

const dialogs = vi.hoisted(() => ({ pickPicture: vi.fn(), readPicture: vi.fn() }));
const resources = vi.hoisted(() => ({ croppedMemberPicture: vi.fn() }));
vi.mock("./member-dialogs", () => dialogs);
vi.mock("./member-profile-resources", () => resources);

import { t } from "./i18n";
import { pickFramedPicture } from "./avatar-settings";

const READ = { name: "logo.png", mime: "image/png", data: "iVBORw0KGgo=" };
const CROPPED = { name: "avatar.png", mime: "image/webp", data: "UklGRg==" };
const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

function chooseFile(): void {
  const calls = dialogs.pickPicture.mock.calls;
  const [onFile] = calls[calls.length - 1]! as [(file: File) => void];
  onFile(new File([new Uint8Array([137, 80, 78, 71])], "logo.png", { type: "image/png" }));
}

beforeEach(() => {
  document.body.innerHTML = "";
  vi.spyOn(HTMLImageElement.prototype, "decode").mockImplementation(async function (this: HTMLImageElement) {
    Object.defineProperties(this, {naturalWidth: {value: 400}, naturalHeight: {value: 200}});
  });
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
  document.querySelector(".av-crop-view")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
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

test("an unreadable picture never opens a crop or saves a default frame", async () => {
  let fail!: () => void;
  vi.mocked(HTMLImageElement.prototype.decode).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
  const save = vi.fn();
  pickFramedPicture(save);
  chooseFile();
  await flush();
  expect(document.querySelector(".av-crop")).toBeNull();
  fail();
  await flush();
  expect(document.querySelector(".av-crop")).toBeNull();
  expect(document.body.textContent).toContain(t("agent.attachUnreadable", { p0: "logo.png" }));
  expect(resources.croppedMemberPicture).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});
