// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { claimTip, closeMenu, closeSubmenus, infoMs, openMenu, openPopover, releaseTip, setToastPlace, toaster } from "./ui";
import { Undoable, UNDO_MS } from "./undo";
import { t } from "./i18n";

const zIndex = (css: string, selector: string): number =>
  Number(new RegExp(`^${selector.replace(/\./g, "\\.")} \\{[^}]*?z-index: (\\d+);`, "m").exec(css)?.[1]);

const toastSaying = (words: string): HTMLElement =>
  [...document.querySelectorAll<HTMLElement>(".toast")].find(toast => toast.textContent?.includes(words))!;

afterEach(() => {
  closeMenu();
  toaster.hush()();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setToastPlace(() => "");
  document.body.replaceChildren();
});

test("a toast stays in the layer it was raised in, so settings covers one from the conversation and shows its own on top", () => {
  toaster.info("Branch held");
  const page = document.querySelector<HTMLElement>("body > .toasts")!;
  expect(page.textContent).toContain("Branch held");
  const settings = document.createElement("div");
  settings.className = "modal-scrim";
  document.body.append(settings);
  toaster.info("Test passed");
  expect(settings.querySelector(":scope > .toasts")?.textContent).toContain("Test passed");
  expect(page.textContent).not.toContain("Test passed");
  const css = readFileSync("src/main/styles.css", "utf8");
  expect(zIndex(css, ".toasts")).toBeLessThan(zIndex(css, ".modal-scrim"));
});

test("a toast shows only in the place it was raised in, and again if that place is back before it ends", async () => {
  let here = "conversation";
  setToastPlace(() => here);
  toaster.info("This branch is in use in another folder");
  const toast = toastSaying("This branch is in use in another folder");
  expect(toast.hidden).toBe(false);
  for (const elsewhere of ["dictation", "member settings", "another conversation", "settings"]) {
    here = elsewhere;
    toaster.sync();
    await vi.waitFor(() => expect(toast.hidden).toBe(true));
  }
  here = "conversation";
  toaster.sync();
  await vi.waitFor(() => expect(toast.hidden).toBe(false));
  here = "dictation";
  toaster.info("Added to the dictionary");
  await vi.waitFor(() => expect(toast.hidden).toBe(true));
  expect(toastSaying("Added to the dictionary").hidden).toBe(false);
});

function drawLayers(): void {
  const rules = [["src/main/styles.css", ".modal-scrim"], ["src/main/members.css", ".mb-scrim"], ["src/main/avatar.css", ".av-crop-scrim"]]
    .map(([file, selector]) => `${selector} { position: fixed; z-index: ${zIndex(readFileSync(file, "utf8").replace(/\r\n/g, "\n"), selector)}; }`);
  const style = document.createElement("style");
  style.textContent = rules.join("\n");
  document.body.append(style);
}

function scrim(className: string, parent: Element = document.body): HTMLElement {
  const el = document.createElement("div");
  el.className = className;
  parent.append(el);
  return el;
}

const saidIn = (layer: Element): string => layer.querySelector(":scope > .toasts")?.textContent ?? "";

test("a notice stands on the dialog that is drawn over the others, and the one below keeps its own", async () => {
  drawLayers();
  const lower = scrim("mb-scrim");
  toaster.info("Lower");
  const upper = scrim("mb-scrim");
  await vi.waitFor(() => expect(toastSaying("Lower").hidden).toBe(true));
  toaster.info("Upper");
  expect(saidIn(upper)).toContain("Upper");
  expect(saidIn(lower)).not.toContain("Upper");
  expect(toastSaying("Upper").hidden).toBe(false);
  upper.remove();
  toaster.info("Back");
  expect(saidIn(lower)).toContain("Back");
});

test("how a layer is drawn decides, not the kind of dialog or where it was added", () => {
  drawLayers();
  const crop = scrim("av-crop-scrim");
  const dialog = scrim("mb-scrim");
  toaster.info("Crop");
  expect(saidIn(crop)).toContain("Crop");
  crop.remove();
  const settings = scrim("modal-scrim");
  toaster.info("Over settings");
  expect(saidIn(dialog)).toContain("Over settings");
  expect(saidIn(settings)).toBe("");
  dialog.remove();
  const inside = scrim("mb-scrim", settings);
  toaster.info("Within");
  expect(saidIn(inside)).toContain("Within");
  inside.hidden = true;
  toaster.info("Settings again");
  expect(saidIn(settings)).toContain("Settings again");
});

const visible = () => [...document.querySelectorAll(".toast:not([hidden])")].map(el => el.querySelector("span")?.textContent);

test("one notice speaks at a time and a queued failure keeps its reading time after Undo", () => {
  vi.useFakeTimers();
  const hide = vi.fn(() => releaseTip(hide));
  expect(claimTip(hide)).toBe(true);
  const undo = new Undoable(toaster), commit = vi.fn();
  undo.begin({ message: "Removed", commit, restore: vi.fn() });
  expect(hide).toHaveBeenCalledOnce();
  toaster.info("First");
  toaster.info("Second");
  expect(visible()).toEqual(["Removed"]);
  expect(claimTip(hide)).toBe(false);
  vi.advanceTimersByTime(UNDO_MS - 1);
  expect(commit).not.toHaveBeenCalled();
  expect(visible()).toEqual(["Removed"]);
  vi.advanceTimersByTime(1);
  expect(commit).toHaveBeenCalledOnce();
  expect(visible()).toEqual(["First"]);
  vi.advanceTimersByTime(infoMs("First"));
  expect(visible()).toEqual(["Second"]);
  vi.advanceTimersByTime(infoMs("Second"));
  expect(visible()).toEqual([]);
  expect(claimTip(hide)).toBe(true);
  releaseTip(hide);
});

test("Undo interrupts a plain notice and its original deadline survives leaving and coming back", () => {
  vi.useFakeTimers();
  let here = "room";
  setToastPlace(() => here);
  const undo = new Undoable(toaster), commit = vi.fn();
  toaster.info("Failure");
  undo.begin({ message: "Removed", commit, restore: vi.fn() });
  expect(visible()).toEqual(["Removed"]);
  vi.advanceTimersByTime(4000);
  here = "settings";
  toaster.info("Failure");
  expect(visible()).toEqual(["Failure"]);
  vi.advanceTimersByTime(2000);
  here = "room";
  toaster.sync();
  expect(visible()).toEqual(["Removed"]);
  expect(toastSaying("Removed").querySelector<HTMLElement>(".toast-bar")!.style.animationDelay).toBe("-6000ms");
  vi.advanceTimersByTime(3999);
  expect(commit).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(commit).toHaveBeenCalledOnce();
  expect(visible()).toEqual(["Failure"]);
});

test("a side notice follows only its own composer on resize and scroll without polling", async () => {
  vi.useFakeTimers();
  const watched = new Set<Element>();
  let resize!: () => void;
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe(element: Element) { watched.add(element); }
    disconnect() { watched.clear(); }
  });
  document.body.innerHTML = '<section class="page-agent"><form class="composer"></form><aside class="room-side-thread"><form class="composer"><input></form></aside></section>';
  const [main, side] = document.querySelectorAll<HTMLElement>(".composer");
  const first = vi.spyOn(main, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 500, 400, 100));
  let top = 480.5;
  const second = vi.spyOn(side, "getBoundingClientRect").mockImplementation(() => new DOMRect(550, top, 320.25, 100));
  toaster.info("Read failed", side);
  const host = document.querySelector<HTMLElement>(".toasts")!;
  expect(host.style.right).toBe((innerWidth - 870.25) + "px");
  expect(host.style.bottom).toBe((innerHeight - top + 8) + "px");
  expect(host.style.getPropertyValue("--toast-max")).toBe("320.25px");
  expect(watched.has(side)).toBe(true);
  const before = second.mock.calls.length;
  await vi.advanceTimersByTimeAsync(160);
  expect(second).toHaveBeenCalledTimes(before);
  expect(first).not.toHaveBeenCalled();
  top -= 40; resize();
  expect(host.style.bottom).toBe((innerHeight - top + 8) + "px");
  top += 10; window.dispatchEvent(new Event("resize"));
  expect(host.style.bottom).toBe((innerHeight - top + 8) + "px");
  top += 10; side.parentElement!.dispatchEvent(new Event("scroll"));
  expect(host.style.bottom).toBe((innerHeight - top + 8) + "px");
  side.parentElement!.remove();
  await vi.advanceTimersByTimeAsync(1);
  expect(visible()).toEqual([]);
  expect(watched.size).toBe(0);
  expect(first).not.toHaveBeenCalled();
});

test("a hidden place does not measure a composer and a focused side reply owns its notice", async () => {
  let here = "room";
  setToastPlace(() => here);
  document.body.innerHTML = '<section class="page-agent"><form class="composer"></form><aside class="room-side-thread"><form class="composer"><input></form></aside></section>';
  const [main, side] = document.querySelectorAll<HTMLElement>(".composer");
  const first = vi.spyOn(main, "getBoundingClientRect");
  const second = vi.spyOn(side, "getBoundingClientRect").mockReturnValue(new DOMRect(560, 490, 310, 90));
  side.querySelector("input")!.focus();
  toaster.info("Failed");
  expect(second).toHaveBeenCalledOnce();
  here = "settings";
  document.querySelector("section")!.hidden = true;
  await vi.waitFor(() => expect(visible()).toEqual([]));
  window.dispatchEvent(new Event("resize"));
  expect(second).toHaveBeenCalledOnce();
  expect(first).not.toHaveBeenCalled();
  here = "room";
  document.querySelector("section")!.hidden = false;
  await vi.waitFor(() => expect(visible()).toEqual(["Failed"]));
  expect(second).toHaveBeenCalledTimes(2);
});

function showMenu() {
  const anchor = document.createElement("button");
  document.body.append(anchor);
  return openPopover(anchor, "<button>More</button>", { className: "menu", role: "menu" });
}

test("a notice with a button is spoken with its parts apart, each once", async () => {
  vi.useFakeTimers();
  new Undoable(toaster).begin({ message: "Note deleted", commit: vi.fn(), restore: vi.fn() });
  await vi.advanceTimersByTimeAsync(1);
  expect(document.querySelector('.toasts [role="status"]')!.textContent).toBe(`Note deleted ${t("ui.001")}`);
  await vi.advanceTimersByTimeAsync(UNDO_MS);
  toaster.notice(() => '<div class="missing-note"><span>Allow access</span><button type="button"><svg></svg><span>Open</span></button></div>');
  await vi.advanceTimersByTimeAsync(1);
  expect(document.querySelector('.toasts [role="status"]')!.textContent).toBe("Allow access Open");
  await vi.advanceTimersByTimeAsync(12000);
});

test("menus pause reading time until the last level closes and a waiting notice speaks once", async () => {
  vi.useFakeTimers();
  const panel = showMenu();
  openPopover(panel.querySelector("button")!, "", { className: "menu menu-submenu", role: "menu", placement: "beside" });
  toaster.info("Delayed");
  const status = document.querySelector('.toasts [role="status"]')!;
  await vi.advanceTimersByTimeAsync(12000);
  expect(visible()).toEqual([]);
  expect(status.textContent).toBe("");
  closeSubmenus();
  await vi.advanceTimersByTimeAsync(12000);
  expect(visible()).toEqual([]);
  closeMenu();
  await vi.advanceTimersByTimeAsync(1000);
  expect(visible()).toEqual(["Delayed"]);
  expect(status.textContent).toBe("Delayed");
  showMenu();
  expect(visible()).toEqual([]);
  expect(status.textContent).toBe("");
  await vi.advanceTimersByTimeAsync(12000);
  closeMenu();
  await vi.advanceTimersByTimeAsync(infoMs("Delayed") - 1001);
  expect(visible()).toEqual(["Delayed"]);
  expect(status.textContent).toBe("");
  expect(toastSaying("Delayed").querySelector<HTMLElement>(".toast-bar")!.style.animationDelay).toBe("-1000ms");
  await vi.advanceTimersByTimeAsync(1);
  expect(visible()).toEqual([]);
});

test("completions defer notices while Undo keeps its original deadline", async () => {
  vi.useFakeTimers();
  const input = document.createElement("textarea"), undo = new Undoable(toaster), commit = vi.fn();
  document.body.append(input);
  const complete = (name: string) => openMenu(input, [{ label: name, value: name }], "", vi.fn(), undefined, [], { completion: true, className: name });
  complete("slash-menu");
  undo.begin({ message: "Removed", commit, restore: vi.fn() });
  toaster.info("Next");
  await vi.advanceTimersByTimeAsync(3500);
  expect(visible()).toEqual([]);
  closeMenu();
  await vi.advanceTimersByTimeAsync(1);
  expect(visible()).toEqual(["Removed"]);
  expect(toastSaying("Removed").querySelector<HTMLElement>(".toast-bar")!.style.animationDelay).toBe("-3500ms");
  complete("mention-menu");
  await vi.advanceTimersByTimeAsync(UNDO_MS - 3501);
  expect(commit).toHaveBeenCalledOnce();
  expect(visible()).toEqual([]);
  closeMenu();
  await vi.advanceTimersByTimeAsync(infoMs("Next") - 1);
  expect(visible()).toEqual(["Next"]);
  await vi.advanceTimersByTimeAsync(1);
  expect(visible()).toEqual([]);
});

test("a notice from a button in a message box is as wide as the box", () => {
  document.body.innerHTML = '<form class="composer"><button class="cmp-voice"></button></form>';
  const box = document.querySelector<HTMLElement>(".composer")!, button = box.querySelector("button")!;
  vi.spyOn(box, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 500, 400, 100));
  vi.spyOn(button, "getBoundingClientRect").mockReturnValue(new DOMRect(450, 550, 38, 38));
  toaster.info("The microphone is not allowed", button);
  const host = document.querySelector<HTMLElement>(".toasts")!;
  expect(host.style.getPropertyValue("--toast-max")).toBe("400px");
  expect(host.style.bottom).toBe((innerHeight - 500 + 8) + "px");
  const widths = [...readFileSync("src/main/styles.css", "utf8").matchAll(/^(\S.*\.toasts\S*) \.toast \{ max-width/gm)].map(match => match[1]!);
  expect(widths.filter(selector => !selector.includes("--toast-max"))).toEqual([]);
});
