// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { confirmDelete, editSources, offerRoutine, openDialog, pictureType, pickPicture } from "./member-dialogs";
import { registerDismissal } from "./dismissals";
import type { MemberGroup } from "./types";
import { setLocale } from "./i18n";

const GROUPS: MemberGroup[] = [
  { id: 1, name: "專案", position: 0, sources: [{ kind: "github", ref: "example/app" }] },
  { id: 2, name: "學習", position: 1, sources: [] },
];

beforeEach(() => {
  document.body.innerHTML = "";
});

test("a member's deletion asks one sentence, Cancel and Delete, and nothing about its computer", async () => {
  const answer = confirmDelete("小晴", { member: true });
  const dialog = document.querySelector<HTMLElement>(".mb-dialog")!;
  expect(dialog.querySelector("h2")!.textContent).toBe("刪除「小晴」？");
  expect([...dialog.querySelectorAll("p")].map(p => p.textContent)).toEqual(["對話紀錄也會一起永久刪除，無法復原。"]);
  expect([...dialog.querySelectorAll(".mb-dlg-act .btn")].map(b => b.textContent)).toEqual(["取消", "刪除"]);
  expect(dialog.querySelector(".row, .tg, [role=switch], input, [data-remove-computer]")).toBeNull();
  expect(dialog.textContent).not.toMatch(/電腦|computer/i);
  document.querySelector<HTMLButtonElement>('[data-dlg="delete"]')!.click();
  expect(await answer).toBe(true);
});

test("the delete question keeps its own compact form: 320 px, two buttons of one width, no ×, Cancel holds the focus, Escape and a press beside it cancel", async () => {
  const escape = confirmDelete("小晴", { member: true });
  const dialog = document.querySelector<HTMLElement>(".mb-dialog")!;
  expect(dialog.matches(".mb-delete")).toBe(true);
  expect(dialog.querySelector('[data-dlg="close"], .btn.icon')).toBeNull();
  expect(document.activeElement).toBe(dialog.querySelector('[data-dlg="cancel"]'));
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(await escape).toBe(false);
  expect(document.querySelector(".mb-dialog")).toBeNull();
  const css = readFileSync(join(__dirname, "members.css"), "utf8");
  expect(css).toMatch(/^\.mb-dialog\.mb-delete \{ width: min\(320px, 100%\); border-radius: var\(--r-lg\); \}$/m);
  expect(css).toMatch(/^\.mb-delete \.mb-dlg-head > h2 \{ font: var\(--weight-semibold\) var\(--fs-sm\)\/21px var\(--display\); \}$/m);
  expect(css).toMatch(/^\.mb-confirm\.mb-delete \.mb-dlg-body \{[^}]*color: var\(--text\);/m);
  expect(css).toMatch(/^\.mb-delete \.mb-dlg-act \.btn \{ flex: 1 1 0; min-width: max-content; \}$/m);
  const shared = readFileSync(join(__dirname, "styles.css"), "utf8");
  expect(shared).toMatch(/^\.mb-dialog, \.cs-dialog \{[^}]*width: min\(442px, 100%\);[^}]*border-radius: var\(--r-dialog\); background: var\(--dialog\)/m);
  expect(shared).toMatch(/^\.mb-dlg-act, \.cs-dlg-act \{ flex: none; padding: var\(--sp-5\) var\(--sp-4\) var\(--sp-4\); \}$/m);
  expect(shared).toMatch(/^\.action-row \{[^}]*justify-content: flex-end; gap: var\(--sp-2\);/m);
  expect(css).toMatch(/\.mb-confirm\.mb-delete:not\(\.mb-ask\) \.mb-dlg-act \.btn\.pri \{[^}]*background: var\(--close\)[^}]*color: var\(--on-close\)/);
  expect(readFileSync(join(__dirname, "member-creator.ts"), "utf8")).not.toContain("mb-delete");
});

test("a very long name scrolls inside the title, so the question and its buttons stay in the dialog", () => {
  const shared = readFileSync(join(__dirname, "styles.css"), "utf8").replace(/\r\n/g, "\n");
  expect(shared).toContain("\n.mb-dlg-head > h2 { max-height: round(down, 50vh - var(--window-controls-height) - var(--sp-5), 1lh); overflow-y: auto; }\n");
});

test("a language change dismisses a translated confirmation before it can show stale actions", async () => {
  const result = confirmDelete("Project");
  expect(document.querySelector(".mb-confirm")).not.toBeNull();
  setLocale("en");
  expect(document.querySelector(".mb-confirm")).toBeNull();
  expect(await result).toBe(false);
  setLocale("zh-TW");
});

describe("a picture", () => {
  test("the owner file chooser stays inside Settings instead of dismissing its modal", () => {
    document.body.innerHTML = '<section class="modal-scrim"><div class="modal"></div></section>';
    const panel = document.querySelector<HTMLElement>(".modal")!, close = vi.fn();
    const stop = registerDismissal(panel, close);
    try {
      pickPicture(() => {});
      expect(panel.querySelector('input[type="file"]')).not.toBeNull();
      expect(close).not.toHaveBeenCalled();
    } finally { stop(); }
  });
});

test("a picture of the PC is a PNG, JPG, WebP or GIF", () => {
  expect(pictureType({ name: "a.png", type: "image/png" })).toBe("image/png");
  expect(pictureType({ name: "a.JPG", type: "" })).toBe("image/jpeg");
  expect(pictureType({ name: "a.svg", type: "image/svg+xml" })).toBeNull();
  expect(pictureType({ name: "a.exe", type: "" })).toBeNull();
});

test("a delete is asked first: 刪除 says yes, 取消 no", async () => {
  const yes = confirmDelete("文書");
  expect(document.querySelector(".mb-dialog h2")!.textContent).toBe("刪除「文書」？");
  expect([...document.querySelectorAll(".mb-dlg-act .btn")].map((b) => b.textContent)).toEqual(["取消", "刪除"]);
  const dialog = document.querySelector<HTMLElement>(".mb-dialog")!;
  expect(document.getElementById(dialog.getAttribute("aria-describedby")!)?.textContent).toBe("此操作無法復原。");
  expect(dialog.querySelector('[data-dlg="delete"]')?.classList.contains("pri")).toBe(true);
  expect(document.activeElement).toBe(document.querySelector('[data-dlg="cancel"]'));
  document.querySelector<HTMLElement>('[data-dlg="delete"]')!.click();
  expect(await yes).toBe(true);
  const no = confirmDelete("文書");
  document.querySelector<HTMLElement>('[data-dlg="cancel"]')!.click();
  expect(await no).toBe(false);
});

test("the routine the core offers is the owner's to take: 加入 says yes, 不用 no", async () => {
  const offer = { title: "每天早上的進度", prompt: "看進度", schedule: { kind: "daily" as const, time: "09:00" } };
  const yes = offerRoutine(offer);
  expect(document.querySelector(".mb-dialog h2")!.textContent).toBe("加入例行任務？");
  expect(document.querySelector(".mb-offer-t")!.textContent).toBe("每天早上的進度每天 09:00");
  expect(document.querySelector(".mb-offer-t .routine-sentence strong")?.textContent).toBe("每天");
  expect([...document.querySelectorAll(".mb-dlg-act .btn")].map((b) => b.textContent)).toEqual(["不用", "加入"]);
  document.querySelector<HTMLElement>('[data-dlg="yes"]')!.click();
  expect(await yes).toBe(true);
  const no = offerRoutine(offer);
  document.querySelector<HTMLElement>('[data-dlg="no"]')!.click();
  expect(await no).toBe(false);
  const left = offerRoutine(offer);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(await left).toBe(false);
});

test("a group's places: added by what is typed, taken off by their ×, kept with 儲存", async () => {
  const done = editSources(GROUPS[0]);
  const input = document.querySelector<HTMLInputElement>("#mb-source")!;
  input.value = "https://github.com/example/other";
  document.querySelector<HTMLElement>('[data-dlg="add"]')!.click();
  input.value = "not a place";
  document.querySelector<HTMLElement>('[data-dlg="add"]')!.click();
  expect([...document.querySelectorAll(".mb-chip")].map((c) => c.textContent)).toEqual(["example/app", "example/other"]);
  document.querySelector<HTMLElement>('[data-dlg="drop"][data-i="0"]')!.click();
  document.querySelector<HTMLElement>('[data-dlg="save"]')!.click();
  expect(await done).toEqual([{ kind: "github", ref: "example/other" }]);
});

test("Tab stays inside a modal while all its controls are disabled", () => {
  const dialog = openDialog({ title: "Loading", body: "<button disabled>Busy</button>", noClose: true, actions: {}, onAct: vi.fn() });
  try {
    for (const shiftKey of [false, true]) {
      const tab = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
      expect(document.body.dispatchEvent(tab)).toBe(false);
      expect(document.activeElement).toBe(dialog.el);
    }
  } finally { dialog.close(); }
});

test("a dialog with no field or footer takes focus by name and returns it on Escape", () => {
  const opener = document.createElement("button");
  document.body.append(opener);
  opener.focus();
  const { el } = openDialog({ title: "Routine", body: "<p>Daily</p>", actions: {}, onAct: vi.fn() });
  expect(document.activeElement).toBe(el);
  expect(el.getAttribute("tabindex")).toBe("-1");
  expect(document.getElementById(el.getAttribute("aria-labelledby")!)?.textContent).toBe("Routine");
  el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(document.activeElement).toBe(opener);
});

test("Tab from the named dialog enters the first control and Shift+Tab the last", () => {
  const dialog = openDialog({title: "Routine", body: '<a href="#">Read</a><button disabled>Busy</button>', actions: {}, onAct: vi.fn()});
  try {
    const first = dialog.el.querySelector('[data-dlg="close"]'), last = dialog.el.querySelector("a");
    for (const shiftKey of [true, false]) {
      dialog.el.focus();
      const tab = () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", {key: "Tab", shiftKey, bubbles: true, cancelable: true}));
      expect(tab()).toBe(false);
      expect(document.activeElement).toBe(shiftKey ? last : first);
      ((shiftKey ? first : last) as HTMLElement).focus();
      expect(tab()).toBe(false);
      expect(document.activeElement).toBe(shiftKey ? last : first);
    }
  } finally { dialog.close(); }
});

test("a deletion that runs keeps its dialog until it works, says a failure once under the hint and retries", async () => {
  setLocale("zh-TW");
  let refuse!: (error: Error) => void;
  const run = vi.fn(() => new Promise<void>((_resolve, reject) => { refuse = reject; }));
  const answer = confirmDelete("文書", { run, failed: "沒有中斷成功，請再試一次。" });
  const dialog = document.querySelector<HTMLElement>(".mb-dialog")!;
  const red = dialog.querySelector<HTMLButtonElement>('[data-dlg="delete"]')!;
  const cancel = dialog.querySelector<HTMLButtonElement>('[data-dlg="cancel"]')!;
  for (let round = 1; round <= 2; round++) {
    red.click();
    expect([red.disabled, cancel.disabled, red.getAttribute("aria-busy")]).toEqual([true, true, "true"]);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    document.body.click();
    expect(dialog.isConnected).toBe(true);
    refuse(new Error("fixture"));
    await vi.waitFor(() => expect(red.disabled).toBe(false));
    expect(cancel.disabled).toBe(false);
    expect(red.hasAttribute("aria-busy")).toBe(false);
    expect(document.activeElement).toBe(red);
    const lines = dialog.querySelectorAll('[role="alert"]');
    expect(lines).toHaveLength(1);
    expect(dialog.querySelector(".mb-dlg-body")!.lastElementChild).toBe(lines[0]);
    expect(lines[0].textContent).toBe("沒有中斷成功，請再試一次。");
    expect(run).toHaveBeenCalledTimes(round);
  }
  run.mockImplementationOnce(() => Promise.resolve());
  red.click();
  expect(await answer).toBe(true);
  expect(document.querySelector(".mb-dialog")).toBeNull();
});

test("Cancel after a deletion that failed answers no", async () => {
  const answer = confirmDelete("文書", { run: () => Promise.reject(new Error("fixture")), failed: "x" });
  document.querySelector<HTMLElement>('[data-dlg="delete"]')!.click();
  await vi.waitFor(() => expect(document.querySelector(".dlg-failed")).not.toBeNull());
  document.querySelector<HTMLElement>('[data-dlg="cancel"]')!.click();
  expect(await answer).toBe(false);
});
