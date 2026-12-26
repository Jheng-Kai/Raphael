// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { bindFilePaste, draftFileHTML, fileKind, mountStageDrop } from "./attachments";
import { t } from "./i18n";

test.each(['x'.repeat(2000), Array(40).fill('line').join('\n'), 'https://sample.invalid/'.repeat(200)])("long clipboard text becomes a numbered ordinary attachment before earlier paste listeners", text => {
  const input = document.createElement('textarea'), add = vi.fn(), earlier = vi.fn();
  input.addEventListener('paste', earlier);
  bindFilePaste(input, add, vi.fn());
  const paste = () => {
    const event = new Event('paste', {cancelable:true});
    Object.defineProperty(event, 'clipboardData', {value:{files:[],getData:()=>text}});
    input.dispatchEvent(event); return event;
  };
  expect(paste().defaultPrevented).toBe(true);
  expect(input.value).toBe(''); expect(earlier).not.toHaveBeenCalled();
  const file = add.mock.calls[0][0][0] as File;
  expect(file.name).toBe(t('agent.pastedText')); expect(file.type).toBe('text/plain'); expect(file.size).toBe(new TextEncoder().encode(text).length);
  paste(); expect(add.mock.calls[1][0][0].name).toBe(t('agent.pastedText').replace(/\.txt$/, ' 2.txt'));
});

test("short text retains native paste and a clipboard with files attaches both its file and long text", () => {
  const input=document.createElement('textarea'),add=vi.fn(); bindFilePaste(input,add,vi.fn());
  const paste=(text:string,files:File[]=[])=>{const event=new Event('paste',{cancelable:true});Object.defineProperty(event,'clipboardData',{value:{files,getData:()=>text}});input.dispatchEvent(event);return event;};
  expect(paste('short').defaultPrevented).toBe(false);expect(add).not.toHaveBeenCalled();
  const image=new File(['sample'],'sample.png',{type:'image/png'});
  paste('x'.repeat(200_000),[image]);expect(input.value).toBe('');expect(add.mock.calls[0][0]).toHaveLength(2);expect(add.mock.calls[0][0][0]).toBe(image);
});

test("on a Mac a video or sound the webview cannot play is a file to open, not a player that stays at 0:00", () => {
  const original = HTMLMediaElement.prototype.canPlayType;
  HTMLMediaElement.prototype.canPlayType = (type: string) => (type === "video/x-matroska" ? "" : "maybe");
  try {
    expect(fileKind("video/x-matroska", true)).toBe("file");
    expect(fileKind("video/mp4", true)).toBe("video");
    expect(fileKind("audio/ogg", true)).toBe("audio");
    expect(fileKind("video/x-matroska", false)).toBe("video");
  } finally {
    HTMLMediaElement.prototype.canPlayType = original;
  }
});

test.each([["a.pdf", "application/pdf"], ["a.zip", "application/zip"], ["a.txt", "text/plain"], ["a.bin", "application/octet-stream"], ["a.mp3", "audio/mpeg"], ["a.png", "image/png"]])("a file being read shows the spinner alone in its icon's place (%s)", (name, mime) => {
  const css = readFileSync("src/main/agent.css", "utf8").replace(/\r\n/g, "\n");
  const hidden = css.match(/^(\.cmp-chip\[aria-busy="true"\] [^{]+) \{ visibility: hidden; \}$/m)![1]!;
  const chip = document.createElement("span");
  chip.className = "cmp-chip";
  chip.setAttribute("aria-busy", "true");
  chip.innerHTML = draftFileHTML({ name, mime, size: 2048 }, 'data-file="0"');
  document.body.append(chip);
  const marks = [...chip.querySelectorAll(".attachment-icon, .cmp-tile > .i, .cmp-thumb")];
  expect(marks).toHaveLength(1);
  expect(marks[0]!.closest(".cmp-tile, .cmp-thumb")).not.toBeNull();
  expect(hidden.split(", ")).toEqual(['.cmp-chip[aria-busy="true"] .cmp-tile', '.cmp-chip[aria-busy="true"] .cmp-thumb']);
  expect(marks[0]!.closest(hidden)).not.toBeNull();
  expect(chip.querySelector(".cmp-chip-t")?.closest(hidden) ?? null).toBeNull();
  chip.remove();
});

test("disposing a file drop ends measurement and delivery and removes the overlay", () => {
  const stage = document.createElement("div"), add = vi.fn(), control = vi.fn(() => stage);
  const drag = (type: string) => {
    const event = new Event(type, { cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files: [new File(["a"], "file.txt")] } });
    stage.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const drop = mountStageDrop(stage, control, add);
  expect(drag("dragenter")).toBe(true);
  expect(drag("dragover")).toBe(true);
  expect(drag("drop")).toBe(true);
  expect(control).toHaveBeenCalledTimes(2);
  drop.dispose();
  expect(stage.childElementCount).toBe(0);
  for (const type of ["dragenter", "dragover", "dragleave", "drop"]) expect(drag(type)).toBe(false);
  expect(control).toHaveBeenCalledTimes(2);
  expect(add).toHaveBeenCalledTimes(1);
});

test("over an open page the drop surface stays in sight, takes the pointer over the frame and reaches the stage's edges", () => {
  const stage = document.createElement("div");
  document.body.append(stage);
  stage.getBoundingClientRect = () => new DOMRect(0, 0, 900, 700);
  const control = document.createElement("form");
  control.getBoundingClientRect = () => new DOMRect(100, 600, 660, 86);
  const drop = mountStageDrop(stage, () => control, () => {});
  drop.measure();
  const overlay = stage.querySelector<HTMLElement>(".attachment-drop")!;
  expect([overlay.style.bottom, overlay.style.getPropertyValue("--drop-foot")]).toEqual(["112px", "112px"]);
  drop.dispose();
  stage.remove();
  const css = readFileSync("src/main/page-view.css", "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain(".ra-stage.is-page > :not(.ra-scroll, .pgv, .ra-dock, .attachment-drop) { display: none; }");
  expect(css).toContain(".ra-stage.is-page > .attachment-drop { pointer-events: auto; }");
  expect(css).toContain('.ra-stage.is-page > .attachment-drop::after { content: ""; position: absolute; inset: -14px -14px calc(-2px - var(--drop-foot, 12px)); }');
});
