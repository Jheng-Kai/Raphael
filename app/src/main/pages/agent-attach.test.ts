// @vitest-environment happy-dom
/// <reference types="node" />
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AgentTurn, AppContext, MainEvent } from "../types";

const api = vi.hoisted(() => ({
  agentHistoryList: vi.fn(),
  membersGreet: vi.fn(async () => ({ turn_id: 1 })),
  agentHistoryClear: vi.fn(),
  agentHistorySearch: vi.fn(),
  agentAskText: vi.fn(),
  agentRetract: vi.fn(),
  agentQuestionOpen: vi.fn(),
  agentQuestionAnswer: vi.fn(),
  agentVoice: vi.fn(),
  workerCancel: vi.fn(),
  workerRerun: vi.fn(),
  core: vi.fn(),
  openAttachment: vi.fn(),
  savePicture: vi.fn(),
  saveAttachment: vi.fn(),
}));
vi.mock("../api", () => api);
vi.mock("../ui", async (original) => ({ ...(await original<typeof import("../ui")>()), toaster: { info: vi.fn() } }));

import { Cleared } from "../cleared";
import { emptyTimelineState, pendingTurnHTML, turnHTML } from "../timeline";
import { toaster } from "../ui";
import { sentFileHTML } from "../attachments";
import { setLocale } from "../i18n";
import {
  ATTACH_MAX,
  IMAGE_MAX_BYTES,
  PDF_MAX_BYTES,
  PICKER_ACCEPT,
  attachRefusal,
  attachmentType,
  base64Of,
  createAgent,
  typedQuestion,
  wireAttachments,
} from "./agent";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
const png = (name = "photo.png"): File => new File([PNG], name, { type: "image/png" });
const pdf = (name = "report.pdf"): File => new File([PDF], name, { type: "application/pdf" });
const sized = (file: File, size: number): File => Object.defineProperty(file, "size", { value: size });

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

function mount() {
  const app = {
    go: vi.fn(),
    device: () => ({ dictation_mode: "hold" }),
    onEvent(_handler: (event: MainEvent) => void) {
      return () => {};
    },
    undo: { begin: vi.fn() },
    cleared: new Cleared(),
  } as unknown as AppContext;
  const agent = createAgent(app);
  document.body.append(agent.el);
  agent.el.hidden = false;
  agent.show();
  const picker = (): HTMLInputElement => agent.el.querySelector<HTMLInputElement>(".cmp-picker")!;
  const field = (): HTMLTextAreaElement => agent.el.querySelector<HTMLTextAreaElement>(".cmp-input")!;
  const pick = async (...files: File[]): Promise<void> => {
    Object.defineProperty(picker(), "files", { value: files, configurable: true });
    picker().dispatchEvent(new Event("change"));
    await flush();
  };
  const chips = (): string[] => [...agent.el.querySelectorAll(".cmp-file .cmp-chip")].map((c) => c.querySelector(".cmp-chip-t")?.textContent ?? c.querySelector(".cmp-pic")?.getAttribute("aria-label") ?? "");
  return { agent, picker, field, pick, chips };
}

beforeEach(() => {
  setLocale("zh-TW");
  document.body.innerHTML = "";
  for (const fn of Object.values(api)) fn.mockReset();
  vi.mocked(toaster.info).mockReset();
  api.agentQuestionOpen.mockResolvedValue(null);
  api.agentHistoryList.mockResolvedValue({ turns: [] });
  api.agentAskText.mockResolvedValue(undefined);
  api.agentRetract.mockResolvedValue(undefined);
  api.core.mockResolvedValue(null);
});

afterEach(() => {
  document.body.innerHTML = "";
});

function drag(target: Element, type: string, files: File[] = [], relatedTarget: EventTarget | null = null): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files, dropEffect: "none" } });
  Object.defineProperty(event, "relatedTarget", { value: relatedTarget });
  target.dispatchEvent(event);
  return event;
}

test("Remove still targets the same file when the read finishes under its menu", async () => {
  let finish!: (data: ArrayBuffer) => void;
  const file = new File(["first"], "report.pdf");
  Object.defineProperty(file, "arrayBuffer", { value: () => new Promise<ArrayBuffer>(resolve => { finish = resolve; }) });
  const { agent, pick } = mount(); await flush();
  const el = agent.el;
  await pick(file, pdf());
  el.querySelector(".cmp-chip")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  finish(new Uint8Array([1]).buffer); await flush();
  expect(el.querySelectorAll(".cmp-chip[aria-busy]")).toHaveLength(0);
  document.querySelector<HTMLElement>('.mb-menu [data-pick="remove"]')!.click();
  expect(el.querySelectorAll(".cmp-chip")).toHaveLength(1);
  el.querySelector<HTMLButtonElement>(".cmp-send")!.click(); await flush();
  expect(api.agentAskText.mock.lastCall![1]).toMatchObject([{ data: base64Of(PDF) }]);
  agent.hide();
});

describe("files dropped onto the thread", () => {
  test("Send waits once for a file and the outgoing picture opens in the lightbox", async () => {
    let finishRead!: (buffer: ArrayBuffer) => void;
    let finishSend!: () => void;
    api.agentAskText.mockImplementation(() => new Promise<void>(resolve => { finishSend = resolve; }));
    const { agent, picker } = mount(); await flush();
    const file = png();
    Object.defineProperty(file, "arrayBuffer", { value: () => new Promise<ArrayBuffer>(resolve => { finishRead = resolve; }) });
    Object.defineProperty(picker(), "files", { value: [file], configurable: true });
    picker().dispatchEvent(new Event("change")); await Promise.resolve(); await Promise.resolve();
    const send = agent.el.querySelector<HTMLButtonElement>(".cmp-send")!, input = agent.el.querySelector<HTMLTextAreaElement>(".cmp-input")!;
    expect(send.disabled).toBe(false);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true }));
    expect(send.getAttribute("aria-busy")).toBe("true");
    expect(send.querySelector(".spin")).not.toBeNull();
    expect(send.disabled).toBe(false);
    send.click();
    expect(api.agentAskText).not.toHaveBeenCalled();
    finishRead(PNG.buffer); await flush();
    expect(send.hasAttribute("aria-busy")).toBe(false);
    expect(api.agentAskText).toHaveBeenCalledTimes(1);
    agent.el.querySelector<HTMLButtonElement>('[data-act="attachment-image"]')!.click();
    expect(document.querySelector<HTMLImageElement>(".media-lightbox .lb-img")!.src).toBe(`data:image/png;base64,${base64Of(PNG)}`);
    document.querySelector<HTMLButtonElement>('[data-lb="close"]')!.click();
    expect(document.querySelector(".media-lightbox")).toBeNull();
    finishSend(); await flush(); agent.hide();
  });
  test.each(["edit", "remove", "leave", "failure"])("a waiting send stops on a draft change or read error (%s)", async action => {
    const { agent, pick, field } = mount(); await flush();
    let finish!: () => void;
    const file = pdf();
    Object.defineProperty(file, "arrayBuffer", { value: () => new Promise<ArrayBuffer>((resolve, reject) => {
      finish = () => action === "failure" ? reject(new Error()) : resolve(PDF.buffer);
    }) });
    field().value = "Draft";
    await pick(file);
    const send = agent.el.querySelector<HTMLButtonElement>(".cmp-send")!;
    send.click();
    expect(send.getAttribute("aria-busy")).toBe("true");
    if (action === "leave") agent.hide();
    if (action === "edit") { field().value = "Changed"; field().dispatchEvent(new Event("input")); }
    if (action === "remove") agent.el.querySelector<HTMLButtonElement>(".chip-x")!.click();
    finish(); await flush();
    expect(api.agentAskText).not.toHaveBeenCalled();
    expect(send.hasAttribute("aria-busy")).toBe(false);
    if (action === "failure") expect(vi.mocked(toaster.info).mock.lastCall?.[0]).toContain(file.name);
    if (action !== "leave") agent.hide();
  });

  test("a chip stands the moment a file is added, busy until its bytes are read, and a file taken away meanwhile is not sent", async () => {
    const reads: ((buffer: ArrayBuffer) => void)[] = [];
    const { agent, picker, chips } = mount(); await flush();
    const slow = (file: File): File => { Object.defineProperty(file, "arrayBuffer", { value: () => new Promise<ArrayBuffer>(resolve => { reads.push(resolve); }) }); return file; };
    Object.defineProperty(picker(), "files", { value: [slow(png("a.png")), slow(pdf())], configurable: true });
    picker().dispatchEvent(new Event("change"));
    expect(chips()).toEqual(["a.png", "report.pdf"]);
    const [picture, document_] = [...agent.el.querySelectorAll<HTMLElement>(".cmp-file .cmp-chip")];
    expect(picture.getAttribute("aria-busy")).toBe("true");
    expect(document_.getAttribute("aria-busy")).toBe("true");
    expect(picture.querySelector<HTMLImageElement>("img.cmp-thumb")!.src).toMatch(/^blob:/);
    await flush();
    expect(reads).toHaveLength(1);
    reads.shift()!(PNG.buffer); await flush();
    expect(picture.hasAttribute("aria-busy")).toBe(false);
    expect(document_.getAttribute("aria-busy")).toBe("true");
    document_.querySelector<HTMLButtonElement>("button.chip-x")!.click();
    reads.shift()!(new Uint8Array([37, 80, 68, 70, 45]).buffer); await flush();
    expect(chips()).toEqual(["a.png"]);
    agent.el.querySelector<HTMLFormElement>(".composer")!.requestSubmit(); await flush();
    expect(api.agentAskText.mock.lastCall![1]).toEqual([{ name: "a.png", mime: "image/png", data: base64Of(PNG) }]);
    agent.hide();
  });

  test("the overlay survives child crossings, leaves cleanly, and drops into removable cards", async () => {
    const { agent, chips } = mount(); await flush();
    const stage = agent.el.querySelector<HTMLElement>(".ra-stage")!;
    const overlay = agent.el.querySelector<HTMLElement>(".attachment-drop")!;
    expect(overlay.hidden).toBe(true);
    expect(drag(stage, "dragenter").defaultPrevented).toBe(true);
    expect(overlay.hidden).toBe(false);
    expect(overlay.textContent).toBe("放開以加入檔案");
    const child = stage.querySelector(".ra-scroll")!;
    drag(child, "dragenter"); drag(stage, "dragleave", [], child);
    expect(overlay.hidden).toBe(false);
    drag(child, "dragleave");
    expect(overlay.hidden).toBe(true);
    drag(stage, "dragenter");
    const event = drag(stage, "drop", [new File(["hello"], "report.html", { type: "text/html" })]);
    await flush();
    expect(event.defaultPrevented).toBe(true);
    expect(overlay.hidden).toBe(true);
    expect(chips()).toEqual(["report.html"]);
    agent.el.querySelector<HTMLButtonElement>(".chip-x")!.click();
    expect(chips()).toEqual([]);
    drag(stage, "dragenter"); window.dispatchEvent(new Event("dragend"));
    expect(overlay.hidden).toBe(true);
    agent.hide();
  });

  test("drop copy uses the active locale and non-file text drags do not show a target", async () => {
    const { agent } = mount(); await flush();
    const stage = agent.el.querySelector<HTMLElement>(".ra-stage")!;
    const overlay = agent.el.querySelector<HTMLElement>(".attachment-drop")!;
    stage.dispatchEvent(new Event("dragenter", { bubbles: true }));
    expect(overlay.hidden).toBe(true);
    setLocale("en"); drag(stage, "dragenter");
    expect(overlay.textContent).toBe("Drop to add files");
    window.dispatchEvent(new Event("dragend"));
    setLocale("ja"); drag(stage, "dragenter");
    expect(overlay.textContent).toBe("ドロップしてファイルを追加");
    agent.hide();
    expect(overlay.hidden).toBe(true);
    expect(stage.querySelector(".attachment-drop")).toBeNull();
    expect(drag(stage, "dragenter").defaultPrevented).toBe(false);
    agent.show();
    await flush();
    expect(stage.querySelectorAll(".attachment-drop")).toHaveLength(1);
    expect(drag(stage, "dragenter").defaultPrevented).toBe(true);
    agent.hide();
  });

  test("pasted documents join the tray and pasted words stay in the field", async () => {
    const { agent, field, chips } = mount(); await flush();
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { files: [new File(["# Memo"], "memo.md", { type: "text/markdown" })], getData: () => "caption" } });
    field().dispatchEvent(event); await flush();
    expect(chips()).toEqual(["memo.md"]);
    expect(field().value).toBe("caption");
    agent.hide();
  });

  test("sent and reloaded media have players, image lightbox buttons and stored-file open buttons", () => {
    const id = "a".repeat(32);
    const image = sentFileHTML({ id: `${id}.png`, name: "photo.png", mime: "image/png", size: 2048 });
    expect(image).toContain('data-act="attachment-image"');
    expect(image).toContain('<img');
    for (const [ext, mime, tag] of [["mp4", "video/mp4", "video"], ["mp3", "audio/mpeg", "audio"]]) {
      const html = sentFileHTML({ id: `${id}.${ext}`, name: `clip.${ext}`, mime });
      expect(html).toContain(`<${tag}`);
      expect(html).toContain('data-mp-act="toggle"');
      expect(html).not.toMatch(/<(?:video|audio)[^>]*\scontrols[\s>=]/);
      expect(html).toContain(`data-attachment="${id}.${ext}"`);
    }
    const file = sentFileHTML({ id: `${id}.html`, name: "page.html", mime: "text/html", size: 2048 });
    expect(file).toContain('data-act="attachment-open"');
    expect(file).toContain("2 KB");
    expect(file).not.toContain("<iframe");
    expect(sentFileHTML({ id: "../bad", name: "<script>", mime: "text/html" })).not.toContain('data-act="attachment-open"');
  });
});

describe("what 「＋」 takes", () => {
  test("all types, including text, media and unknown binary files", () => {
    expect(PICKER_ACCEPT).toBe("");

    expect(attachmentType({ name: "a.png", type: "image/png" })).toBe("image/png");
    expect(attachmentType({ name: "a.jpg", type: "image/jpg" })).toBe("image/jpeg");
    expect(attachmentType({ name: "a.webp", type: "" })).toBe("image/webp");
    expect(attachmentType({ name: "scan.PDF", type: "application/octet-stream" })).toBe("application/pdf");
    expect(attachmentType({ name: "notes.md", type: "text/markdown" })).toBe("text/markdown");
    expect(attachmentType({ name: "a.bmp", type: "image/bmp" })).toBe("image/bmp");
    expect(attachmentType({ name: "setup.exe", type: "application/x-msdownload" })).toBe("application/x-msdownload");
    expect(attachmentType({ name: "fake.png", type: "application/x-msdownload" })).toBe("application/x-msdownload");
  });

  test("at most twenty, 2250 MB documents and 1 GB videos", () => {
    expect(ATTACH_MAX).toBe(20);
    expect(attachRefusal(19, "video/mp4", 1024 * 1024 * 1024)).toBeNull();
    expect(attachRefusal(0, "video/mp4", 1024 * 1024 * 1024 + 1)).toBe("size");
    const commands = readFileSync(path.resolve(import.meta.dirname, "..", "..", "..", "src-tauri", "src", "commands.rs"), "utf8");
    expect(commands).toContain(`pub const TYPED_MAX_ATTACHMENTS: usize = ${ATTACH_MAX};`);
    expect(attachRefusal(3, "image/png", IMAGE_MAX_BYTES)).toBeNull();
    expect(attachRefusal(20, "image/png", 10)).toBe("count");
    expect(attachRefusal(0, "image/png", IMAGE_MAX_BYTES + 1)).toBe("size");
    expect(attachRefusal(0, "application/pdf", PDF_MAX_BYTES)).toBeNull();
    expect(attachRefusal(0, "application/pdf", PDF_MAX_BYTES + 1)).toBe("size");
    expect(attachRefusal(0, "image/gif", 0)).toBe("empty");
  });

  test("the bytes go in base64, whole", () => {
    expect(base64Of(PNG)).toBe(btoa(String.fromCharCode(...PNG)));
    const big = new Uint8Array(100_000).map((_, i) => i % 251);
    expect(atob(base64Of(big)).length).toBe(100_000);
    expect(atob(base64Of(big)).charCodeAt(99_999)).toBe(99_999 % 251);
  });

  test("with files, no words is a question too; without, it is none", () => {
    expect(typedQuestion("  ", true)).toBe("");
    expect(typedQuestion("  ")).toBeNull();
    expect(typedQuestion("這張圖是什麼？", true)).toBe("這張圖是什麼？");
  });
});

describe("the composer with images and PDFs", () => {
  test("cancelling restores the original attachment bytes and draft, ready for resending", async () => {
    api.agentAskText.mockImplementation(() => new Promise<void>(() => {}));
    const { agent, pick, field, chips } = mount(); await flush();
    await pick(png(), pdf());
    expect(agent.el.querySelector<HTMLButtonElement>(".cmp-send")!.disabled).toBe(false);
    field().value = "original draft";
    agent.el.querySelector<HTMLFormElement>(".composer")!.requestSubmit(); await flush();
    agent.el.querySelector<HTMLButtonElement>('.is-pending [data-act="more-message"]')!.click(); await flush();
    document.querySelector<HTMLButtonElement>('#app-popover [data-pick="cancel"]')!.click(); await flush();
    expect(field().value).toBe("original draft");
    expect(chips()).toEqual(["photo.png", "report.pdf"]);
    expect(field().selectionStart).toBe(field().value.length);
    agent.el.querySelector<HTMLFormElement>(".composer")!.requestSubmit(); await flush();
    expect(api.agentAskText.mock.calls[1][1]).toEqual([
      { name: "photo.png", mime: "image/png", data: base64Of(PNG) },
      { name: "report.pdf", mime: "application/pdf", data: base64Of(PDF) },
    ]);
    agent.hide();
  });
  test("an image and a PDF show as chips with ×; the image with a small picture of itself", async () => {
    const { agent, pick, chips } = mount();
    await flush();
    await pick(png(), pdf());
    expect(chips()).toEqual(["photo.png", "report.pdf"]);
    const [image, file] = [...agent.el.querySelectorAll<HTMLElement>(".cmp-file .cmp-chip")];
    expect(image.querySelector<HTMLImageElement>("img.cmp-thumb")!.src).toMatch(/^blob:/);
    expect(file.querySelector("img")).toBeNull();
    for (const chip of [image, file]) {
      const x = chip.querySelector<HTMLButtonElement>("button.chip-x")!;
      expect(x.getAttribute("aria-label")).toBe("移除檔案");
    }
    expect(agent.el.querySelector<HTMLElement>(".cmp-file")!.hidden).toBe(false);
    expect([image.textContent!.trim(), image.querySelector(".cmp-pic")!.getAttribute("aria-label")]).toEqual(["", "photo.png"]);
    expect(file.querySelector(".cmp-tile")!.getAttribute("title")).toMatch(/^report\.pdf · /);
    expect(file.querySelector(".cmp-chip-t")!.textContent).toBe("report.pdf");
  });

  test("a draft picture opens large, with only the picture and a close button inside it", async () => {
    const { agent, pick } = mount();
    await flush();
    await pick(png());
    const thumb = agent.el.querySelector<HTMLImageElement>(".cmp-chip img.cmp-thumb")!.src;
    agent.el.querySelector<HTMLButtonElement>(".cmp-chip .cmp-pic")!.click();
    const card = document.querySelector<HTMLElement>(".media-lightbox .lb-card")!;
    expect(card.querySelector<HTMLImageElement>(".lb-img")!.src).toBe(thumb);
    expect(card.querySelector(".lb-head, .lb-title")).toBeNull();
    card.querySelector<HTMLButtonElement>('.lb-close[data-lb="close"]')!.click();
    expect(document.querySelector(".media-lightbox")).toBeNull();
    expect(agent.el.querySelector(".cmp-chip")).not.toBeNull();
    agent.hide();
  });

  test("× takes one off; the others stay", async () => {
    const { agent, pick, chips } = mount();
    await flush();
    await pick(png("a.png"), png("b.png"), pdf());
    agent.el.querySelectorAll<HTMLElement>(".cmp-file .chip-x")[1].click();
    expect(chips()).toEqual(["a.png", "report.pdf"]);
    agent.el.querySelectorAll<HTMLElement>(".cmp-file .chip-x")[0].click();
    agent.el.querySelectorAll<HTMLElement>(".cmp-file .chip-x")[0].click();
    expect(chips()).toEqual([]);
    expect(agent.el.querySelector<HTMLElement>(".cmp-file")!.hidden).toBe(true);
  });

  test("a waiting file is copied, saved or removed from its right-click menu, and the waiting pictures turn in the viewer", async () => {
    const { agent, pick, chips } = mount();
    await flush();
    await pick(png("a.png"), png("b.png"), pdf());
    api.savePicture.mockResolvedValue(true);
    const write = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("ClipboardItem", class { constructor(readonly items: Record<string, Promise<Blob>>) {} });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write } });
    const menu = (chip: number): string[] => {
      const target = agent.el.querySelectorAll<HTMLElement>(".cmp-file .cmp-chip")[chip]!;
      const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 40 });
      (target.querySelector(".cmp-pic") ?? target).dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      return [...document.querySelectorAll<HTMLElement>(".mb-menu [data-pick]")].map(item => item.dataset.pick!);
    };
    const choose = async (id: string): Promise<void> => { document.querySelector<HTMLElement>(`.mb-menu [data-pick="${id}"]`)!.click(); await flush(); };
    expect(menu(0)).toEqual(["copy", "save", "remove"]);
    await choose("copy");
    const copied = write.mock.calls[0]![0][0] as { items: Record<string, Promise<Blob>> };
    expect(new Uint8Array(await (await copied.items["image/png"]!).arrayBuffer())).toEqual(PNG);
    expect(menu(0)).toEqual(["copy", "save", "remove"]);
    await choose("save");
    expect(api.savePicture).toHaveBeenCalledWith("a.png", PNG);
    expect(menu(2)).toEqual(["save", "remove"]);
    await choose("save");
    expect(api.savePicture).toHaveBeenLastCalledWith("report.pdf", PDF);
    expect(document.activeElement).toBe(agent.el.querySelector(".cmp-chip:last-child .chip-x"));
    agent.el.querySelector<HTMLButtonElement>(".cmp-chip .cmp-pic")!.click();
    document.querySelector<HTMLButtonElement>('.media-lightbox [data-lb="next"]')!.click();
    await flush();
    expect(document.querySelector<HTMLImageElement>(".media-lightbox .lb-img")!.src).toBe(agent.el.querySelectorAll<HTMLImageElement>(".cmp-chip img.cmp-thumb")[1]!.src);
    expect(document.querySelector('.media-lightbox .lb-edge[data-lb="next"]')).toBeNull();
    expect(document.querySelector<HTMLButtonElement>('.media-lightbox .lb-foot [data-lb="next"]')?.disabled).toBe(true);
    document.querySelector<HTMLButtonElement>('.media-lightbox [data-lb="close"]')!.click();
    expect(menu(0)).toEqual(["copy", "save", "remove"]);
    await choose("remove");
    expect(chips()).toEqual(["b.png", "report.pdf"]);
    expect(document.activeElement).toBe(agent.el.querySelector(".cmp-chip .cmp-pic"));
    expect(vi.mocked(toaster.info)).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  test("one choice reports unreadable files together and keeps the readable files", async () => {
    const { pick, chips } = mount();
    await flush();
    const bad = new File(["text"], "lost.txt");
    vi.spyOn(bad, "arrayBuffer").mockRejectedValue(new Error());
    await pick(new File([], "empty.txt"), bad, png("ok.png"));
    await vi.waitFor(() => expect(chips()).toEqual(["ok.png"]));
    expect(toaster.info).toHaveBeenCalledOnce();
    const shown = vi.mocked(toaster.info).mock.calls[0][0];
    expect(shown).toContain("empty.txt");
    expect(shown).toContain("lost.txt");
    await pick(sized(png("a.png"), IMAGE_MAX_BYTES + 1), sized(png("b.png"), IMAGE_MAX_BYTES + 1));
    expect(toaster.info).toHaveBeenCalledTimes(2);
    expect(vi.mocked(toaster.info).mock.lastCall![0]).toContain("a.png (+1)");
  });

  test("a twenty-first file and an oversized document are refused before reading", async () => {
    const { pick, chips } = mount();
    await flush();
    await pick(png("1.png"), sized(png("huge.png"), IMAGE_MAX_BYTES + 1), png("2.png"));
    expect(chips()).toEqual(["1.png", "2.png"]);
    expect(toaster.info).toHaveBeenCalledWith("「huge.png」太大了（每個檔案最多 250 MB）", document.querySelector("form.composer"));
    await pick(...Array.from({length:19}, (_,i)=>png(`${i+3}.png`)));
    expect(chips()).toHaveLength(20);
    expect(toaster.info).toHaveBeenLastCalledWith("最多只能附加 20 個檔案", document.querySelector("form.composer"));
    expect(toaster.info).toHaveBeenCalledTimes(2);
  });

  test("any file type is attached and the picker has no accept filter", async () => {
    const { pick, chips, picker } = mount();
    await flush();
    expect(picker().hasAttribute("accept")).toBe(false);
    await pick(new File(["<p>hello</p>"], "page.html", { type: "text/html" }), new File(["audio"], "sound.mp3", { type: "audio/mpeg" }), new File(["movie"], "clip.mp4", { type: "video/mp4" }), new File(["binary"], "archive.custom"));
    expect(chips()).toEqual(["page.html", "sound.mp3", "clip.mp4", "archive.custom"]);
    expect(toaster.info).not.toHaveBeenCalled();
  });

  test("a pasted image is attached; a paste of words alone stays the field's", async () => {
    const { field, chips } = mount();
    await flush();
    const paste = (files: File[], text = ""): Event => {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { files, getData: () => text } });
      field().dispatchEvent(event);
      return event;
    };
    paste([], "只是文字");
    expect(field().value).toBe("只是文字");
    expect(chips()).toEqual([]);
    expect(paste([new File([PNG], "", { type: "image/png" })]).defaultPrevented).toBe(true);
    await flush();
    expect(chips()).toEqual(["image.png"]);
  });

  test("sending gives agent.ask the files as {name, mime, data}, and the composer is empty after", async () => {
    const { agent, pick, field, chips } = mount();
    await flush();
    await pick(png(), pdf());
    field().value = "  這是什麼？ ";
    agent.el.querySelector<HTMLFormElement>(".composer")!.requestSubmit();
    await flush();
    expect(api.agentAskText).toHaveBeenCalledTimes(1);
    expect(api.agentAskText).toHaveBeenCalledWith("這是什麼？", [
      { name: "photo.png", mime: "image/png", data: base64Of(PNG) },
      { name: "report.pdf", mime: "application/pdf", data: base64Of(PDF) },
    ], 0, expect.objectContaining({ requestId: expect.any(String) }));
    expect(chips()).toEqual([]);
    expect(field().value).toBe("");
  });

  test("files with no words are sent, as a question of no words", async () => {
    const { agent, pick } = mount();
    await flush();
    await pick(png());
    agent.el.querySelector<HTMLFormElement>(".composer")!.requestSubmit();
    await flush();
    expect(api.agentAskText).toHaveBeenCalledWith("", [{ name: "photo.png", mime: "image/png", data: base64Of(PNG) }], 0, expect.objectContaining({ requestId: expect.any(String) }));
  });

  test("a question without files sends none", async () => {
    const { agent, field } = mount();
    await flush();
    field().value = "你好";
    agent.el.querySelector<HTMLFormElement>(".composer")!.requestSubmit();
    await flush();
    expect(api.agentAskText).toHaveBeenCalledWith("你好", [], 0, expect.objectContaining({ requestId: expect.any(String) }));
  });

  test("a question that fails gives its files back to the composer", async () => {
    api.agentAskText.mockRejectedValue("拉斐爾正在忙，請稍後再問");
    const { agent, pick, chips } = mount();
    await flush();
    await pick(pdf());
    agent.el.querySelector<HTMLFormElement>(".composer")!.requestSubmit();
    await flush();
    expect(chips()).toEqual(["report.pdf"]);
  });

  test("the wire form holds the name, the type and the bytes, nothing of the page's own", () => {
    expect(wireAttachments([{ id: 7, name: "a.png", mime: "image/png", data: "AA==" }])).toEqual([{ name: "a.png", mime: "image/png", data: "AA==" }]);
  });
});

describe("a turn with files in the conversation", () => {
  const look = { face: () => "" };
  const turn = (over: Partial<AgentTurn>): AgentTurn => ({
    id: 3, created_at_ms: Date.parse("2026-10-23T10:00:00+08:00"), question: "這是什麼？", route: "chat", prefix: "答",
    text: "是一張收據", detail: null, status: "done", source: "app", ...over,
  });

  test("history files sit above the separate owner text bubble", () => {
    const html = turnHTML(turn({ attachments: [{ name: "receipt.jpg", mime: "image/jpeg" }, { name: "a.pdf", mime: "application/pdf" }] }), emptyTimelineState(), false, look);
    const root = document.createElement("div"); root.innerHTML = html;
    const owner = root.querySelector(".owner-content")!;
    expect([...owner.children].map(node => node.className)).toEqual(["me-files", "bubble"]);
    expect(owner.querySelector(".bubble .me-files")).toBeNull();
    expect([...owner.querySelectorAll(".me-file-t")].map(node => node.textContent)).toEqual(["receipt.jpg", "a.pdf"]);
  });

  test("files with no words show only attachments; a turn without files has none", () => {
    const only = turnHTML(turn({ question: "", attachments: [{ name: "x.png", mime: "image/png" }] }), emptyTimelineState(), false, look);
    expect(only).toContain('<div class="me">');
    expect(only).not.toContain("「");
    expect(only).toContain("x.png");
    expect(turnHTML(turn({}), emptyTimelineState(), false, look)).not.toContain("me-files");
  });

  test("a question on its way shows its files too", () => {
    const html = pendingTurnHTML("", "app", look, [{ name: "scan.pdf", mime: "application/pdf" }]);
    expect(html).toContain("scan.pdf");
    expect(html).not.toContain("「」");
  });
});

describe("a picture between being sent and being stored", () => {
  const decodedWidth = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "naturalWidth");
  beforeEach(() => { Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", { configurable: true, get: () => 11 }); });
  afterEach(() => {
    if (decodedWidth) Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", decodedWidth);
    else delete (HTMLImageElement.prototype as { naturalWidth?: number }).naturalWidth;
  });
  const stored = (n: number): string => `${n.toString(16).padStart(32, "0")}.png`;
  const answered = (over: Partial<AgentTurn>): AgentTurn => ({
    id: 5, created_at_ms: Date.now() - 60_000, question: "這是什麼？", route: "chat", prefix: "答", text: "是一張收據", detail: null, status: "done", source: "app", ...over,
  });

  test("the turn's stored copy is drawn at once from the picture that was sent, never an empty square with its name", async () => {
    let finish!: () => void;
    api.agentAskText.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    const { agent, pick } = mount();
    await flush();
    await pick(png());
    agent.el.querySelector<HTMLFormElement>(".composer")!.requestSubmit();
    await flush();
    const bytes = `data:image/png;base64,${base64Of(PNG)}`;
    expect(agent.el.querySelector(".tn.is-pending .attachment-picture img")?.getAttribute("src")).toBe(bytes);
    const { requestId } = api.agentAskText.mock.calls[0]![3] as { requestId: string };
    api.agentHistoryList.mockResolvedValue({ turns: [answered({ id: 9, session_id: requestId, attachments: [{ id: stored(901), name: "photo.png", mime: "image/png", size: PNG.length }] })] });
    finish();
    await flush();
    expect(agent.el.querySelector(".tn.is-pending")).toBeNull();
    expect(agent.el.querySelector(`img[data-attachment="${stored(901)}"]`)?.getAttribute("src")).toBe(bytes);
    expect(api.core).not.toHaveBeenCalledWith("attachments.get", expect.anything());
    agent.hide();
  });

  test("重新產生 answers the same message in its place, one message with its pictures by their stored copies", async () => {
    const id = stored(902);
    const picture = { id, name: "photo.png", mime: "image/png", size: PNG.length };
    api.agentHistoryList.mockResolvedValue({ turns: [answered({ session_id: "first", attachments: [picture] })] });
    api.core.mockImplementation(async (method: string) => method === "attachments.info" ? { mime: "image/png", size: PNG.length } : { questions: [] });
    let finish!: () => void;
    api.agentAskText.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    const { agent } = mount();
    await flush();
    agent.el.querySelector<HTMLButtonElement>('.tn[data-id="5"] .ra [data-act="more-message"]')!.click(); await flush();
    document.querySelector<HTMLButtonElement>('[data-pick="regenerate"]')!.click(); await flush();
    expect(api.agentAskText).toHaveBeenCalledWith("這是什麼？", [{ name: "photo.png", mime: "image/png", data: "", stored_id: id }], 0, expect.objectContaining({ replaceTurnId: 5 }));
    expect(agent.el.querySelectorAll(".owner-message")).toHaveLength(1);
    expect(agent.el.querySelector(".tn.is-pending img")?.getAttribute("data-attachment")).toBe(id);
    expect(agent.el.textContent).not.toContain("是一張收據");
    api.agentHistoryList.mockResolvedValue({ turns: [answered({ session_id: (api.agentAskText.mock.calls[0]![3] as { requestId: string }).requestId, text: "另一個回答", attachments: [picture] })] });
    finish();
    await flush();
    expect(agent.el.querySelectorAll(".owner-message")).toHaveLength(1);
    expect(agent.el.textContent).toContain("另一個回答");
    agent.hide();
  });
});
