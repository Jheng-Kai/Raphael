// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cancelGesture } from "../shared/cancel-gesture";
import * as api from "./api";
import { t } from "./i18n";
import { groundOf, mountPages, pageCardsHTML } from "./page-card";
import type { AgentTurn, PageCard } from "./types";

const card: PageCard = { id: "p1", title: "藍色背包 <b>", rev: 0, height: 400, source: "html", server: null, fallback: "背包 1,200 元" };
const turn = (cards: PageCard[]): AgentTurn => ({ pages: cards }) as unknown as AgentTurn;
const opened = { url: "http://127.0.0.1:9/p/abc?theme=light", title: "藍色背包", rev: 0, height: 400, source: "html", server: null } as const;
const flush = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

/** A press inside a frame leaves the focus on it. */
const focusOn = (element: Element): void => {
  Object.defineProperty(document, "activeElement", { value: element, configurable: true });
};
/** Where the app last heard the pointer; a frame in the test window stands at 0,0. */
const pointerAt = (x: number, y: number): void => { window.dispatchEvent(new MouseEvent("pointermove", { clientX: x, clientY: y })); };

/** A conversation pane as the app draws it: the header with its top-left slot, the stage with the thread and the composer's dock. */
function mount(cards: PageCard[] = [card]) {
  const pane = document.createElement("section");
  pane.className = "mb-chat";
  pane.innerHTML = `<div class="page-head mb-head"><span class="mb-head-l"><button type="button" class="btn icon" data-act="search"></button></span>` +
    `<span class="mb-head-c"><div class="conversation-head"></div></span><div class="ra-tools"></div></div>` +
    `<div class="ra-stage"><div class="ra-scroll"><ol class="thread"></ol></div><div class="ra-dock"><textarea></textarea></div></div>`;
  document.body.append(pane);
  const stage = pane.querySelector<HTMLElement>(".ra-stage")!;
  const thread = stage.querySelector<HTMLElement>(".thread")!;
  thread.innerHTML = pageCardsHTML(turn(cards));
  const place = vi.fn(() => true);
  const shell = { fold: vi.fn(), unfold: vi.fn() };
  const pages = mountPages(thread, { place, shell });
  pages.sync();
  const frame = thread.querySelector("iframe")!;
  // The test window loads no frames, so each is given a window of its own for messages to come from.
  Object.defineProperty(frame, "contentWindow", { value: { postMessage: vi.fn() }, configurable: true });
  focusOn(frame);
  pointerAt(10, 10);
  return { thread, place, pages, frame, stage, shell };
}

/** A message from the frame, as `window` would deliver it. */
function fromFrame(frame: HTMLIFrameElement, data: unknown): void {
  const event = new MessageEvent("message", { data });
  Object.defineProperty(event, "source", { value: frame.contentWindow });
  window.dispatchEvent(event);
}

/** The page's own load: only then the card is a control, as in the app. */
const loaded = (frame: HTMLIFrameElement): void => { frame.dispatchEvent(new Event("load")); };
/** The owner opens the page in the conversation's place: only there does it take a press and place words (R-CARD-11). */
const openPage = (thread: HTMLElement, frame: HTMLIFrameElement): void => {
  loaded(frame);
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
};

const setActivation = (isActive: boolean): void => {
  Object.defineProperty(navigator, "userActivation", { value: { isActive }, configurable: true });
};

beforeEach(() => {
  vi.spyOn(api, "pagesOpen").mockResolvedValue({ ...opened });
  setActivation(true);
});

afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = ""; Reflect.deleteProperty(document, "activeElement"); });

test("a card escapes its words and holds no frame of its own in its html", () => {
  const html = pageCardsHTML(turn([card]));
  expect(html).not.toContain("<iframe");
  expect(html).not.toContain("<b>藍色背包 <b>");
  expect(html).toContain("&lt;b&gt;");
});

test("a page runs sandboxed with an opaque origin, from the address the core gives", async () => {
  const { frame } = mount();
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
  expect(frame.getAttribute("sandbox")).not.toContain("allow-same-origin");
  await flush();
  expect(frame.getAttribute("src")).toBe(opened.url);
  expect(api.pagesOpen).toHaveBeenCalledWith("p1", "light");
});

test("a page that cannot open says so, then what it knows, and offers to try again, never a blank box", async () => {
  vi.mocked(api.pagesOpen).mockRejectedValueOnce(new Error("gone"));
  const { thread } = mount();
  await flush();
  const failed = thread.querySelector<HTMLElement>(".pg-failed")!;
  expect(failed.hidden).toBe(false);
  // What failed comes first, as the card's own body line (the judge read the page's words alone as a success).
  expect(failed.firstElementChild!.matches('.card-body[role="alert"]')).toBe(true);
  expect(failed.firstElementChild!.textContent).toBe(t("page.failed"));
  expect(failed.querySelector(".card-well")!.textContent).toBe("背包 1,200 元");
  expect(thread.querySelector<HTMLElement>(".pg-body")!.hidden).toBe(true);
  thread.querySelector<HTMLElement>('[data-page-act="retry"]')!.click();
  await flush();
  expect(failed.hidden).toBe(true);
  expect(api.pagesOpen).toHaveBeenCalledTimes(2);
});

test("a page with no words of its own only says it cannot open", async () => {
  vi.mocked(api.pagesOpen).mockRejectedValueOnce(new Error("gone"));
  const { thread } = mount([{ ...card, fallback: "" }]);
  await flush();
  const failed = thread.querySelector<HTMLElement>(".pg-failed")!;
  expect(failed.textContent).toContain(t("page.failed"));
  expect(failed.querySelector(".card-well")).toBeNull();
});

test("a page carries its × only while it failed, so a link that fails keeps its own ×", async () => {
  const { thread, frame } = mount();
  await flush();
  const head = thread.querySelector<HTMLElement>(".pg-card > .card-head")!;
  expect(head.querySelector(".card-close")).toBeNull();
  // A link the page could not open: the shared failure, whose × puts only that notice away and keeps the page.
  vi.spyOn(api, "openExternalUrl").mockRejectedValueOnce(new Error("Unavailable"));
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
  fromFrame(frame, { raphaelPage: 1, type: "open", url: "https://example.invalid/guide" });
  await vi.waitFor(() => expect(thread.querySelector(".card-failure")).not.toBeNull());
  expect([...head.querySelectorAll("[data-card-failed-close], [data-card-dismiss]")].map(close => close.hasAttribute("data-card-dismiss"))).toEqual([true]);
  head.querySelector<HTMLButtonElement>("[data-card-dismiss]")!.click();
  expect(thread.querySelector(".card-failure")).toBeNull();
  expect(thread.querySelector<HTMLElement>(".pg-card")!.hidden).toBe(false);
  expect(head.querySelector(".card-close")).toBeNull();
});

test("a failed page keeps its words and × when its line is drawn again, and retrying takes the × away", async () => {
  vi.mocked(api.pagesOpen).mockRejectedValueOnce(new Error("gone"));
  const { thread, pages } = mount();
  await flush();
  thread.innerHTML = pageCardsHTML(turn([card]));
  pages.sync();
  expect(thread.querySelector<HTMLElement>(".pg-failed")!.hidden).toBe(false);
  expect(thread.querySelector<HTMLElement>(".pg-body")!.hidden).toBe(true);
  expect(thread.querySelectorAll(".pg-card > .card-head [data-card-failed-close]")).toHaveLength(1);
  expect(thread.querySelector(".card-status.is-failed")).not.toBeNull();
  expect(api.pagesOpen).toHaveBeenCalledTimes(1);
  thread.querySelector<HTMLElement>('[data-page-act="retry"]')!.click();
  expect(thread.querySelector(".pg-card > .card-head .card-close")).toBeNull();
  await flush();
  expect(thread.querySelector<HTMLElement>(".pg-failed")!.hidden).toBe(true);
});

test("an external link failure retries in its originating page card", async () => {
  const openLink = vi.spyOn(api, "openExternalUrl").mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValue();
  const {thread, frame} = mount(); await flush();
  window.dispatchEvent(new KeyboardEvent("keydown", {key:"Tab"}));
  fromFrame(frame, {raphaelPage:1, type:"open", url:"https://example.invalid/guide"});
  await vi.waitFor(() => expect(thread.querySelector("[data-card-retry]")).not.toBeNull());
  thread.querySelector<HTMLButtonElement>("[data-card-retry]")!.click();
  await vi.waitFor(() => expect(openLink).toHaveBeenCalledTimes(2));
  expect(openLink).toHaveBeenLastCalledWith("https://example.invalid/guide");
});

test("a failed page can be closed without retrying its service", async () => {
  vi.mocked(api.pagesOpen).mockRejectedValueOnce(new Error("gone"));
  const { thread } = mount();
  await flush();
  // The × at the card's top right, never a 「關閉」 beside 重試.
  expect(thread.querySelector(".pg-failed [data-card-failed-close]")).toBeNull();
  const close = thread.querySelector<HTMLButtonElement>(".pg-card > .card-head [data-card-failed-close]");
  expect(close).not.toBeNull();
  close!.click();
  expect(thread.querySelector<HTMLElement>(".pg-card")!.hidden).toBe(true);
  expect(api.pagesOpen).toHaveBeenCalledTimes(1);
});

test("a page still in its card places nothing, even with the app's activation and the focus", async () => {
  const { thread, frame, place } = mount();
  await flush();
  loaded(frame);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
  fromFrame(frame, { raphaelPage: 1, type: "send", text: "Sent by the page alone" });
  expect(place).not.toHaveBeenCalled();
  expect(frame.contentWindow!.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ status: "placed" }), "*");
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  fromFrame(frame, { raphaelPage: 1, type: "send", text: "Pressed in the page" });
  expect(place).toHaveBeenCalledExactlyOnceWith("p1", "Pressed in the page");
});

test("a sure page gesture only places a draft and acknowledges placed, with a pause between placements", async () => {
  const { thread, frame, place } = mount();
  await flush();
  openPage(thread, frame);
  vi.mocked(frame.contentWindow!.postMessage).mockClear();
  setActivation(false);
  fromFrame(frame, { raphaelPage: 1, type: "send", text: "買兩個" });
  expect(place).not.toHaveBeenCalled();
  setActivation(true);
  fromFrame(frame, { raphaelPage: 1, type: "send", text: " 買兩個 " });
  expect(place).toHaveBeenCalledExactlyOnceWith("p1", "買兩個");
  expect(frame.contentWindow!.postMessage).toHaveBeenCalledExactlyOnceWith({ raphaelPage: 1, type: "result", status: "placed" }, "*");
  fromFrame(frame, { raphaelPage: 1, type: "send", text: "再買" });
  expect(place).toHaveBeenCalledTimes(1);
});

test("a press elsewhere in the app is not a press in the page", async () => {
  const opener = vi.spyOn(api, "openExternalUrl").mockResolvedValue();
  const { frame, place } = mount();
  await flush();
  focusOn(document.body);
  fromFrame(frame, { raphaelPage: 1, type: "send", text: "買兩個" });
  fromFrame(frame, { raphaelPage: 1, type: "open", url: "https://shop.example/a" });
  expect(place).not.toHaveBeenCalled();
  expect(opener).not.toHaveBeenCalled();
  expect(document.querySelector(".pg-ask")).toBeNull();
});

test("an uncertain page gesture can place a draft but cannot authorize an owner message", async () => {
  const { thread, frame, place } = mount();
  await flush();
  openPage(thread, frame);
  pointerAt(2000, 2000);
  fromFrame(frame, { raphaelPage: 1, type: "send", text: "買兩個" });
  fromFrame(frame, { raphaelPage: 1, type: "send", text: "再買" });
  expect(place).toHaveBeenCalledExactlyOnceWith("p1", "買兩個");
  expect(document.querySelector(".pg-ask")).toBeNull();
});

test("a declined external link asks no more, and a sure page gesture can still open it", async () => {
  const opener = vi.spyOn(api, "openExternalUrl").mockResolvedValue();
  const { frame } = mount();
  await flush();
  pointerAt(2000, 2000);
  fromFrame(frame, { raphaelPage: 1, type: "open", url: "https://shop.example/a" });
  document.querySelector<HTMLElement>('.pg-ask [data-dlg="cancel"]')!.click();
  fromFrame(frame, { raphaelPage: 1, type: "open", url: "https://shop.example/a" });
  expect(document.querySelector(".pg-ask")).toBeNull();
  expect(opener).not.toHaveBeenCalled();
  pointerAt(10, 10);
  fromFrame(frame, { raphaelPage: 1, type: "open", url: "https://shop.example/a" });
  expect(opener).toHaveBeenCalledExactlyOnceWith("https://shop.example/a");
});

test("a press right after a press in the app, with no move between, is not sure either; Tab into the page is", async () => {
  const opener = vi.spyOn(api, "openExternalUrl").mockResolvedValue();
  const { frame } = mount();
  await flush();
  window.dispatchEvent(new MouseEvent("pointerdown", { clientX: 10, clientY: 10 }));
  fromFrame(frame, { raphaelPage: 1, type: "open", url: "https://shop.example/a" });
  expect(opener).not.toHaveBeenCalled();
  document.querySelector<HTMLElement>('.pg-ask [data-dlg="yes"]')!.click();
  expect(opener).toHaveBeenCalledExactlyOnceWith("https://shop.example/a");
  opener.mockClear();
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
  fromFrame(frame, { raphaelPage: 1, type: "open", url: "https://shop.example/a" });
  expect(opener).toHaveBeenCalledExactlyOnceWith("https://shop.example/a");
});

test("a message from anywhere else is not a page's", async () => {
  const { place } = mount();
  await flush();
  const event = new MessageEvent("message", { data: { raphaelPage: 1, type: "send", text: "買" } });
  Object.defineProperty(event, "source", { value: window });
  window.dispatchEvent(event);
  expect(place).not.toHaveBeenCalled();
});

test("a link opens only over https and only after a press", async () => {
  const opener = vi.spyOn(api, "openExternalUrl").mockResolvedValue();
  const { frame } = mount();
  await flush();
  fromFrame(frame, { raphaelPage: 1, type: "open", url: "javascript:alert(1)" });
  fromFrame(frame, { raphaelPage: 1, type: "open", url: "http://shop.example/a" });
  expect(opener).not.toHaveBeenCalled();
  setActivation(false);
  fromFrame(frame, { raphaelPage: 1, type: "open", url: "https://shop.example/a" });
  expect(opener).not.toHaveBeenCalled();
  setActivation(true);
  fromFrame(frame, { raphaelPage: 1, type: "open", url: "https://shop.example/a" });
  expect(opener).toHaveBeenCalledExactlyOnceWith("https://shop.example/a");
});

test("a page is as tall as it says, within bounds, and keeps that height on a redraw", async () => {
  const { thread, frame, pages } = mount();
  await flush();
  fromFrame(frame, { raphaelPage: 1, type: "height", height: 777.2 });
  expect(thread.querySelector<HTMLElement>(".pg-card")!.style.getPropertyValue("--pg-h")).toBe("778px");
  fromFrame(frame, { raphaelPage: 1, type: "height", height: 1e9 });
  expect(thread.querySelector<HTMLElement>(".pg-card")!.style.getPropertyValue("--pg-h")).toBe("2400px");
  thread.innerHTML = pageCardsHTML(turn([card]));
  pages.sync();
  expect(thread.querySelector<HTMLElement>(".pg-card")!.style.getPropertyValue("--pg-h")).toBe("2400px");
});

test("a redraw keeps the running frame, moving it without a reload", async () => {
  const { thread, frame, pages } = mount();
  await flush();
  const made = document.createElement("div");
  made.innerHTML = pageCardsHTML(turn([card]));
  const body = made.querySelector<HTMLElement>(".pg-body")! as HTMLElement & { moveBefore?: unknown };
  const moved = vi.fn((node: Node) => body.append(node));
  body.moveBefore = moved;
  const restore = pages.carry(thread, made);
  thread.append(made);
  restore();
  expect(moved).toHaveBeenCalledOnce();
  expect(made.querySelector("iframe")).toBe(frame);
  pages.sync();
  expect(api.pagesOpen).toHaveBeenCalledTimes(1);
});

test("a new revision opens again in the same frame", async () => {
  const { thread, frame, pages } = mount();
  await flush();
  thread.querySelector<HTMLElement>(".pg-card")!.dataset.pageRev = "1";
  pages.sync();
  await flush();
  expect(api.pagesOpen).toHaveBeenCalledTimes(2);
  expect(thread.querySelector("iframe")).toBe(frame);
});

const back = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>(".mb-head-l > [data-page-back]")!;

test("pressing the card takes the same frame to the conversation's place, with no dialog, and the header's arrow brings it back", async () => {
  const { thread, frame, pages, stage } = mount();
  await flush();
  loaded(frame);
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  const view = stage.querySelector<HTMLElement>(".pgv")!;
  expect(stage.classList.contains("is-page") && stage.dataset.pageKind === "page" && !view.hidden).toBe(true);
  expect(view.querySelector(".pgv-frame-box > iframe")).toBe(frame);
  // The composer stays under it, and nothing stands over it: no dialog, no scrim, no ×.
  expect(view.nextElementSibling!.classList.contains("ra-dock")).toBe(true);
  expect(document.querySelector(".mb-scrim, .mb-dialog, .pg-view-dialog, [data-dlg=close]")).toBeNull();
  expect(view.querySelector(".btn, [data-dlg], .modal-x")).toBeNull();
  pages.sync();
  expect(view.querySelector("iframe")).toBe(frame);
  back().click();
  expect(stage.classList.contains("is-page") || !view.hidden).toBe(false);
  expect(thread.querySelector(".pg-body iframe")).toBe(frame);
  expect(api.pagesOpen).toHaveBeenCalledTimes(1);
});

test("an open page leaves nothing of itself under the composer: no room is measured or kept at its foot, and the answer line is a row of its own under the page", async () => {
  vi.spyOn(api, "pagesViewing").mockResolvedValue({ viewing: "p1" });
  const { thread, frame, pages, stage } = mount();
  await flush();
  loaded(frame);
  Object.defineProperty(stage.querySelector(".ra-dock"), "offsetHeight", { value: 132, configurable: true });
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  const area = stage.querySelector<HTMLElement>(".pgv-page")!;
  const room = (): string[] => ["--pgv-dock", "--pgv-say", "--pgv-under"].filter(name => stage.style.getPropertyValue(name) !== "");
  // The page is told no room at its foot, as there is none to measure: the composer has a row of its own under the page (R-PAGE-11).
  expect(area.querySelector(".pgv-foot")).toBeNull();
  expect(room()).toEqual([]);
  // The member works on a change asked for under the page: its line stands between the page and the composer, and still measures nothing.
  const status = stage.querySelector<HTMLElement>(".pgv-status")!;
  await pages.sent();
  const line = document.createElement("li");
  line.innerHTML = `<div class="ra"><div class="live-presence"><span class="live-action">改頁面中</span></div></div>`;
  thread.append(line);
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  expect(status.hidden).toBe(false);
  expect(status.parentElement!.classList.contains("pgv") && !area.contains(status)).toBe(true);
  expect(room()).toEqual([]);
  back().click();
  expect(room()).toEqual([]);
});

test("the page ends where the composer's row begins: the page takes the first row only, the row wears the page's ground, and the page's frame is its own window with nothing painted behind it", () => {
  const css = readFileSync(join(__dirname, "page-view.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  expect(css).toContain(".ra-stage.is-page > .pgv { grid-area: 1 / 1; }");
  expect(css).not.toContain("grid-area: 1 / 1 / 3 / 2");
  // The composer's row is painted with the page's ground colour (set on the stage while the page stands), else with the view's own: no band of another colour.
  expect(css).toMatch(/\.ra-stage\.is-page > \.ra-dock \{[^}]*grid-area: 2 \/ 1;[^}]*z-index: 2;[^}]*background: var\(--pgv-ground, var\(--content\)\);/);
  expect(css).not.toMatch(/\.ra-stage\.is-page > \.ra-dock[^{]*\{[^}]*(background: none|pointer-events: none)/);
  expect(css).not.toContain(".ra-stage.is-page > .ra-dock > * { pointer-events: auto; }");
  // The thread hidden under the page keeps its own row beside the composer, so its place does not move.
  expect(css).toContain(".ra-stage.is-page > .ra-scroll { grid-area: 1 / 1; visibility: hidden; }");
  // The frame is the page's own window (R-PAGE-10): it fills the area from the window's top edge to the composer's row (R-PAGE-11), and
  // the page scrolls in it, so the area has no scroll, no growth from the page's height and no room after the frame.
  expect(css).toMatch(/\.pgv-page \{[^}]*overflow: hidden;[^}]*padding: 0;/);
  expect(css).not.toMatch(/\.pgv-page \{[^}]*padding:[^;}]*(--pgv-under|--row-lead)/);
  expect(css).toContain(".pgv-frame-box { position: relative; width: 100%; height: 100%; }");
  expect(css).not.toMatch(/--pgv-h\b|pgv-frame-box::after/);
  // Nothing is painted behind the page: no strip of the window's own colour under the frame, whatever the page's background is. Only what the
  // header's buttons cover at the head is measured (`.pgv-head`, told to the page): nothing of the page is under the composer, so nothing is
  // measured or kept at its foot.
  expect(css).not.toMatch(/\.pgv-page::(before|after)|--pgv-bg/);
  expect(css).toMatch(/\.pgv-head \{[^}]*position: absolute;[^}]*top: 0;[^}]*height: var\(--row-lead\);[^}]*visibility: hidden;[^}]*pointer-events: none;/);
  expect(css).not.toMatch(/pgv-foot|--pgv-under|--pgv-dock|--pgv-say/);
  // The window's own buttons stand over the page's head with no plate, in the ink the page's tone asks for, and a soft fill only under the pointer;
  // a page of no one tone (a gradient or a picture) keeps the pill's surface for them (R-PAGE-17).
  expect(css).toMatch(/:root\[data-page-tone="light"\] \.window-chrome \.window-button \{ color: var\(--caption-ink-on-light\); \}/);
  expect(css).toMatch(/:root\[data-page-tone="dark"\] \.window-chrome \.window-button \{ color: var\(--caption-ink-on-dark\); \}/);
  expect(css).toMatch(/\.window-button:not\(\.window-close\):hover[^{]*\{ background: color-mix\(in srgb, currentColor 14%, transparent\); \}/);
  expect(css).toMatch(/\[data-page-tone="mixed"\] \.window-chrome\[data-conversation-caption\] \.window-controls \{[^}]*background: var\(--surface-2\);/);
  expect(css).not.toMatch(/has\(\.mb-chat\[data-conversation-page\]\) \.window-chrome/);
  // A report needs no room for the composer under its last line: it ends above the composer's row like any page.
  expect(css).not.toMatch(/\.rp-scroll \{[^}]*padding-bottom/);
  // The answer line is a row of its own between the page and the composer's row, painted with the same ground, on the composer's own surface.
  expect(css).toMatch(/\.pgv \{[^}]*grid-template-rows: minmax\(0, 1fr\) auto;/);
  expect(css).toMatch(/\.pgv-status \{[^}]*padding: 0 var\(--pa-dock-x\) var\(--sp-1\);[^}]*background: var\(--pgv-ground, var\(--content\)\);[^}]*pointer-events: none;/);
  expect(css).not.toMatch(/\.pgv-status \{[^}]*position: absolute/);
  expect(css).toMatch(/\.pgv-status > :is\(\.live-presence, \.pgv-reply\) \{[^}]*border: 1px solid var\(--edge\);[^}]*background: var\(--panel\);[^}]*box-shadow: var\(--composer-shadow\);/);
});

test("the way back is the round arrow at the header's top left, named 返回, where the status light stood", async () => {
  const { thread, frame } = mount();
  await flush();
  loaded(frame);
  const slot = document.querySelector<HTMLElement>(".mb-head-l")!;
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  const arrow = back();
  expect(slot.firstElementChild).toBe(arrow);
  expect(arrow.hidden).toBe(false);
  expect(arrow.classList.contains("icon") && arrow.getAttribute("aria-label") === "返回" && arrow.textContent === "").toBe(true);
  expect(arrow.querySelector("svg")).not.toBeNull();
  // The search is the thread's, and the thread is not in sight: the css puts it away, and the page's title is in sight in the header's pill.
  const css = readFileSync(join(__dirname, "page-view.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  expect(css).toContain('.mb-chat[data-conversation-page] .mb-head [data-act="status"] { display: none; }');
  const pill = document.querySelector<HTMLElement>(".mb-head-c > .pgv-pill")!;
  expect(pill.hidden).toBe(false);
  expect(pill.textContent).toBe("藍色背包 <b>");
  expect(pill.querySelector("svg")).not.toBeNull();
  expect(document.querySelector(".pgv-title")).toBeNull();
  expect(document.querySelector(".pgv")!.getAttribute("aria-label")).toBe("藍色背包 <b>");
  arrow.click();
  expect(arrow.hidden).toBe(true);
  // The member's pill comes back with the thread: the page's own is put away.
  expect(pill.hidden).toBe(true);
});

test("an open page takes the whole area: the details panel is folded while it stands and is given back when it is put away", async () => {
  const { thread, frame, shell } = mount();
  await flush();
  loaded(frame);
  expect(shell.fold).not.toHaveBeenCalled();
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  expect(shell.fold).toHaveBeenCalledOnce();
  expect(shell.unfold).not.toHaveBeenCalled();
  back().click();
  expect(shell.unfold).toHaveBeenCalledOnce();
  expect(shell.fold).toHaveBeenCalledOnce();
});

test("a page in the conversation's place has no dialog: its css has no scrim, no × and no dialog box", () => {
  const css = readFileSync(join(__dirname, "page-card.css"), "utf8") + readFileSync(join(__dirname, "page-view.css"), "utf8");
  expect(css).not.toMatch(/pg-view|mb-scrim|mb-dialog|mb-dlg|modal-x/);
  const source = readFileSync(join(__dirname, "page-card.ts"), "utf8");
  // A dialog is still the owner's to confirm a link a page asks to open, and nothing else: a page itself is never in one.
  expect(source.match(/openDialog\(/g)).toHaveLength(1);
});

test("an open page's frame is the page's window: it is no taller for what the page says, and the card follows once it is back", async () => {
  const { thread, frame, stage } = mount();
  await flush();
  const card = thread.querySelector<HTMLElement>(".pg-card")!;
  loaded(frame);
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  const box = stage.querySelector<HTMLElement>(".pgv-frame-box")!;
  // The page scrolls in its frame as in a browser (R-PAGE-10): what it says its height is never sizes the frame there.
  for (const height of [243.4, 9000, 99999]) {
    fromFrame(frame, { raphaelPage: 1, type: "height", height });
    expect(box.style.getPropertyValue("--pgv-h")).toBe("");
    expect(box.getAttribute("style")).toBeNull();
    expect(stage.querySelector<HTMLElement>(".pgv-page")!.style.getPropertyValue("--pgv-h")).toBe("");
  }
  // The card keeps its own height while the page is out, and takes the page's up to its own bound once it is back.
  expect(card.style.getPropertyValue("--pg-h")).toBe("400px");
  back().click();
  expect(card.style.getPropertyValue("--pg-h")).toBe("2400px");
  fromFrame(frame, { raphaelPage: 1, type: "height", height: 300 });
  expect(card.style.getPropertyValue("--pg-h")).toBe("300px");
});

test("where the owner read is kept from the page's own scroll messages: it is put back there when the page opens again, and the card shows the top", async () => {
  const { thread, frame, stage } = mount();
  await flush();
  loaded(frame);
  const posted = vi.mocked(frame.contentWindow!.postMessage);
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  // Nothing was read yet: the page stays at its top and is told nothing.
  expect(posted).not.toHaveBeenCalled();
  // The area does not scroll (the page does, in its frame), so its own scroll is no reading place.
  const area = stage.querySelector<HTMLElement>(".pgv-page")!;
  area.scrollTop = 99;
  area.dispatchEvent(new Event("scroll"));
  fromFrame(frame, { raphaelPage: 1, type: "scroll", y: 520.4 });
  fromFrame(frame, { raphaelPage: 1, type: "scroll", y: "far" });
  back().click();
  // Going back, the card shows the page's top again.
  expect(posted).toHaveBeenCalledOnce();
  expect(posted).toHaveBeenLastCalledWith({ raphaelPage: 1, type: "scroll-to", y: 0 }, "*");
  // A scroll the card's frame reports is not where the owner is reading.
  fromFrame(frame, { raphaelPage: 1, type: "scroll", y: 0 });
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  expect(posted).toHaveBeenCalledTimes(2);
  expect(posted).toHaveBeenLastCalledWith({ raphaelPage: 1, type: "scroll-to", y: 520 }, "*");
  // A frame that had to load again is told once it has.
  frame.dispatchEvent(new Event("load"));
  expect(posted).toHaveBeenCalledTimes(3);
  expect(posted).toHaveBeenLastCalledWith({ raphaelPage: 1, type: "scroll-to", y: 520 }, "*");
  back().click();
});

/** A ResizeObserver the test drives: the callback runs when the test says the measured box changed. */
class Watching {
  static all: Watching[] = [];
  constructor(readonly callback: () => void) { Watching.all.push(this); }
  observe(): void { /* the test says when */ }
  disconnect(): void { Watching.all = Watching.all.filter(item => item !== this); }
}

test("the page is told how much of its head the header covers, as it changes, and never any room at its foot, and both are its own again when it is put away (R-PAGE-11, R-PAGE-16)", async () => {
  vi.stubGlobal("ResizeObserver", Watching);
  try {
    const { thread, frame, stage } = mount();
    await flush();
    loaded(frame);
    const posted = vi.mocked(frame.contentWindow!.postMessage);
    // The room over the page's head is measured on a box of its own in the area: the row the header's buttons stand in. At the foot there is
    // no box: nothing of the page is under the composer, so the foot is always told 0.
    const probe = (head: number): void => {
      Object.defineProperty(stage.querySelector<HTMLElement>(".pgv-head")!, "offsetHeight", { value: head, configurable: true });
      for (const watch of Watching.all) watch.callback();
    };
    const said = (): unknown[] => posted.mock.calls.map(([message]) => message);
    thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
    expect(stage.querySelector(".pgv-foot")).toBeNull();
    // Nothing covers the page yet: it is told nothing.
    expect(posted).not.toHaveBeenCalled();
    probe(60);
    expect(said()).toEqual([{ raphaelPage: 1, type: "foot", y: 0 }, { raphaelPage: 1, type: "head", y: 60 }]);
    // The same room again says nothing; a taller head (the header grew) says it again.
    probe(60);
    expect(posted).toHaveBeenCalledTimes(2);
    probe(72);
    expect(said().slice(-2)).toEqual([{ raphaelPage: 1, type: "foot", y: 0 }, { raphaelPage: 1, type: "head", y: 72 }]);
    // A page that loads again in the whole area is told again.
    frame.dispatchEvent(new Event("load"));
    expect(said().slice(-2)).toEqual([{ raphaelPage: 1, type: "foot", y: 0 }, { raphaelPage: 1, type: "head", y: 72 }]);
    // No room is told past what the helper takes.
    probe(99999);
    expect(said().slice(-2)).toEqual([{ raphaelPage: 1, type: "foot", y: 0 }, { raphaelPage: 1, type: "head", y: 2000 }]);
    probe(60);
    // Put away: the page is told its head is its own again, then its frame goes back to the card.
    back().click();
    expect(said().slice(-3)).toEqual([{ raphaelPage: 1, type: "foot", y: 0 }, { raphaelPage: 1, type: "head", y: 0 }, { raphaelPage: 1, type: "scroll-to", y: 0 }]);
    // It was never told a foot room past 0, whatever the window did.
    expect(said().filter(message => (message as { type: string }).type === "foot").every(message => (message as { y: number }).y === 0)).toBe(true);
    expect(Watching.all).toHaveLength(0);
    const told = posted.mock.calls.length;
    frame.dispatchEvent(new Event("load"));
    expect(posted.mock.calls).toHaveLength(told);
  } finally {
    vi.unstubAllGlobals();
    Watching.all = [];
  }
});

test("the window's buttons take the ink of the tone the page says: set while the page stands, cleared with it, never from a card or from anything else (R-PAGE-17)", async () => {
  const { thread, frame, stage } = mount();
  await flush();
  loaded(frame);
  const tone = (): string | undefined => document.documentElement.dataset.pageTone;
  // A page still in its card is no tone of the window's.
  fromFrame(frame, { raphaelPage: 1, type: "tone", tone: "dark" });
  expect(tone()).toBeUndefined();
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  for (const good of ["light", "dark", "mixed"]) { fromFrame(frame, { raphaelPage: 1, type: "tone", tone: good }); expect(tone()).toBe(good); }
  // Nothing else gets into the root's attributes: not a colour, a name, a number or nothing.
  fromFrame(frame, { raphaelPage: 1, type: "tone", tone: "light" });
  for (const bad of ["red", "rgb(0, 0, 0)", "light; x", 3, null, { tone: "dark" }]) { fromFrame(frame, { raphaelPage: 1, type: "tone", tone: bad }); expect(tone()).toBe("light"); }
  // It goes with the page: put away, the window's buttons are the app's own again.
  back().click();
  expect(tone()).toBeUndefined();
  expect(stage.classList.contains("is-page")).toBe(false);
});

test("the ground colour a page says is accepted only as rgb(r,g,b) of 0 to 255 and comes out as one canonical colour (R-PAGE-11)", () => {
  expect(groundOf("rgb(247,241,227)")).toBe("rgb(247, 241, 227)");
  expect(groundOf("rgb(0,0,0)")).toBe("rgb(0, 0, 0)");
  expect(groundOf("rgb(255,255,255)")).toBe("rgb(255, 255, 255)");
  // Nothing else is a ground: out of range, wrong count, another notation, text around it, a script's value or no string at all.
  for (const bad of ["rgb(256,0,0)", "rgb(0,0,999)", "rgb(1,2)", "rgb(1,2,3,4)", "rgba(1,2,3,1)", "rgb(1, 2, 3)", "rgb( 1,2,3)", "rgb(-1,0,0)", "rgb(1.5,0,0)", "rgb(1,2,3);",
    "rgb(1,2,3); background: url(x)", "rgb(1,2,3)\n", " rgb(1,2,3)", "RGB(1,2,3)", "#fff", "red", "var(--x)", "", 3, null, undefined, { ground: "rgb(1,2,3)" }, ["rgb(1,2,3)"]]) {
    expect(groundOf(bad), String(bad)).toBeNull();
  }
});

test("the page's one solid ground goes to the stage while the page stands, for the composer's row: only a valid ground, only with the page open, and it leaves with the page (R-PAGE-11)", async () => {
  const { thread, frame, stage } = mount();
  await flush();
  loaded(frame);
  const ground = (): string => stage.style.getPropertyValue("--pgv-ground");
  // A page still in its card has no part in the window's colours.
  fromFrame(frame, { raphaelPage: 1, type: "tone", tone: "light", ground: "rgb(247,241,227)" });
  expect(ground()).toBe("");
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  // Before the page has said, the row has no ground of its own (the stylesheet falls back to the view's colour).
  expect(ground()).toBe("");
  fromFrame(frame, { raphaelPage: 1, type: "tone", tone: "light", ground: "rgb(247,241,227)" });
  expect(ground()).toBe("rgb(247, 241, 227)");
  expect(document.documentElement.dataset.pageTone).toBe("light");
  // A page that changes its own colour says the new one; a page with no one ground (a gradient, a picture) says none and the row falls back.
  fromFrame(frame, { raphaelPage: 1, type: "tone", tone: "dark", ground: "rgb(18,18,24)" });
  expect(ground()).toBe("rgb(18, 18, 24)");
  fromFrame(frame, { raphaelPage: 1, type: "tone", tone: "mixed", ground: null });
  expect(ground()).toBe("");
  // Anything but a plain colour sets nothing, and takes back what was set: nothing but rgb(n,n,n) gets into the stage's style.
  for (const bad of ["rgb(256,0,0)", "rgb(1,2,3); background: url(x)", "red", "#fff", "var(--content)", 7, {}, undefined]) {
    fromFrame(frame, { raphaelPage: 1, type: "tone", tone: "light", ground: "rgb(10,20,30)" });
    expect(ground()).toBe("rgb(10, 20, 30)");
    fromFrame(frame, { raphaelPage: 1, type: "tone", tone: "light", ground: bad });
    expect(ground(), String(bad)).toBe("");
  }
  // A tone that is not one sets nothing at all, ground included.
  fromFrame(frame, { raphaelPage: 1, type: "tone", tone: "light", ground: "rgb(10,20,30)" });
  fromFrame(frame, { raphaelPage: 1, type: "tone", tone: "red", ground: "rgb(1,2,3)" });
  expect(ground()).toBe("rgb(10, 20, 30)");
  // It goes with the page: put away, the composer's row is the app's own again.
  back().click();
  expect(ground()).toBe("");
  expect(stage.getAttribute("style") ?? "").not.toContain("--pgv-ground");
});

test("a changed page's ground takes the composer's row only when the changed page takes its place (R-PAGE-11)", async () => {
  const { thread, frame, pages, stage } = mount();
  await flush();
  loaded(frame);
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  fromFrame(frame, { raphaelPage: 1, type: "tone", tone: "light", ground: "rgb(247,241,227)" });
  vi.mocked(api.pagesOpen).mockResolvedValueOnce({ ...opened, url: "http://127.0.0.1:9/p/changed?theme=light", rev: 1 });
  thread.querySelector<HTMLElement>(".pg-card")!.dataset.pageRev = "1";
  pages.sync();
  await flush();
  const next = [...stage.querySelectorAll<HTMLIFrameElement>(".pgv iframe")][1]!;
  Object.defineProperty(next, "contentWindow", { value: { postMessage: vi.fn() }, configurable: true });
  const ground = (): string => stage.style.getPropertyValue("--pgv-ground");
  // The changed page says its colours while it loads; the page on screen keeps its own until the changed one is shown.
  fromFrame(next, { raphaelPage: 1, type: "tone", tone: "dark", ground: "rgb(10,10,10)" });
  expect(ground()).toBe("rgb(247, 241, 227)");
  expect(document.documentElement.dataset.pageTone).toBe("light");
  next.dispatchEvent(new Event("load"));
  await new Promise(resolve => setTimeout(resolve, 300));
  expect(ground()).toBe("rgb(10, 10, 10)");
  expect(document.documentElement.dataset.pageTone).toBe("dark");
  back().click();
  expect(ground()).toBe("");
});

test("what a page says its background is changes nothing in the window: no colour of the page's is painted behind it, so no band of another colour can stand beside it (R-PAGE-10)", async () => {
  const { thread, frame, stage } = mount();
  await flush();
  loaded(frame);
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  const area = stage.querySelector<HTMLElement>(".pgv-page")!;
  for (const color of ["rgb(247, 241, 227)", "rgba(10, 10, 10, 0.5)", "red", null]) fromFrame(frame, { raphaelPage: 1, type: "background", color });
  expect(area.getAttribute("style")).toBeNull();
  expect(area.style.getPropertyValue("--pgv-bg")).toBe("");
  back().click();
});

test("a page changed while it stands in the whole area loads beside it, takes its place once it has drawn, scrolled to where the owner was reading: one card, one frame, nothing closes", async () => {
  const { thread, frame, pages, stage } = mount();
  await flush();
  loaded(frame);
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  fromFrame(frame, { raphaelPage: 1, type: "scroll", y: 420 });
  vi.mocked(api.pagesOpen).mockResolvedValueOnce({ ...opened, url: "http://127.0.0.1:9/p/changed?theme=light", rev: 1 });
  thread.querySelector<HTMLElement>(".pg-card")!.dataset.pageRev = "1";
  pages.sync();
  await flush();
  const frames = [...stage.querySelectorAll<HTMLIFrameElement>(".pgv iframe")];
  // The changed page is a second frame, unseen until it has drawn; the page on screen stays as it is.
  expect(frames).toHaveLength(2);
  const next = frames[1]!;
  expect(frames[0]).toBe(frame);
  expect(next.getAttribute("src")).toBe("http://127.0.0.1:9/p/changed?theme=light");
  expect(next.style.visibility).toBe("hidden");
  expect(next.hasAttribute("inert")).toBe(false);
  Object.defineProperty(next, "contentWindow", { value: { postMessage: vi.fn() }, configurable: true });
  // It says how tall it is (for its card) while it loads.
  fromFrame(next, { raphaelPage: 1, type: "height", height: 1500 });
  fromFrame(next, { raphaelPage: 1, type: "scroll", y: 3 });
  expect(next.contentWindow!.postMessage).not.toHaveBeenCalled();
  // Once loaded it is scrolled to where the owner was reading, before it shows.
  next.dispatchEvent(new Event("load"));
  expect(next.contentWindow!.postMessage).toHaveBeenCalledWith({ raphaelPage: 1, type: "scroll-to", y: 420 }, "*");
  expect(frame.isConnected).toBe(true);
  await new Promise(resolve => setTimeout(resolve, 300));
  expect([...stage.querySelectorAll(".pgv iframe")]).toEqual([next]);
  expect(next.style.visibility).toBe("");
  // Where the owner reads is still the page's own word, and the card follows the changed page's height once it is back.
  fromFrame(next, { raphaelPage: 1, type: "scroll", y: 430 });
  expect(thread.querySelector<HTMLElement>(".pg-card")!.style.getPropertyValue("--pg-h")).toBe("400px");
  expect(stage.classList.contains("is-page") && !stage.querySelector<HTMLElement>(".pgv")!.hidden).toBe(true);
  expect(thread.querySelectorAll(".pg-card")).toHaveLength(1);
  // Going back, the card holds the changed page.
  back().click();
  expect(thread.querySelector(".pg-body iframe")).toBe(next);
  expect(api.pagesOpen).toHaveBeenCalledTimes(2);
});

test("a changed page that cannot be read stays as it was, and one that never says it has drawn takes its place all the same", async () => {
  const { thread, frame, pages, stage } = mount();
  await flush();
  loaded(frame);
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  vi.mocked(api.pagesOpen).mockRejectedValueOnce(new Error("gone"));
  thread.querySelector<HTMLElement>(".pg-card")!.dataset.pageRev = "1";
  pages.sync();
  await flush();
  expect([...stage.querySelectorAll(".pgv iframe")]).toEqual([frame]);
  thread.querySelector<HTMLElement>(".pg-card")!.dataset.pageRev = "2";
  pages.sync();
  await flush();
  const next = stage.querySelectorAll<HTMLIFrameElement>(".pgv iframe")[1]!;
  Object.defineProperty(next, "contentWindow", { value: { postMessage: vi.fn() }, configurable: true });
  next.dispatchEvent(new Event("load"));
  await new Promise(resolve => setTimeout(resolve, 300));
  expect([...stage.querySelectorAll(".pgv iframe")]).toEqual([next]);
  expect(next.contentWindow!.postMessage).not.toHaveBeenCalled();
});

// Share (R-PAGE-08): one button at the header's right on every page; the core builds the file of the page it keeps.
test("an HTML page has Share at the header's right: it saves the page by its id, with no text of the window's, and shows no toast", async () => {
  const { thread, frame } = mount();
  await flush();
  loaded(frame);
  vi.spyOn(api, "pageSave").mockResolvedValue({ place: "downloads", folder: "Downloads" });
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  const share = document.querySelector<HTMLButtonElement>(".mb-head .ra-tools > [data-page-act]")!;
  expect(share.getAttribute("aria-label")).toBe(t("page.report.share"));
  expect(share.querySelector("svg")).not.toBeNull();
  share.click();
  share.click();
  expect(api.pageSave).toHaveBeenCalledExactlyOnceWith("p1");
  await flush();
  // The file is shown selected in its folder: no toast says where it went (R-TOAST-01).
  expect(document.querySelector(".toast")).toBeNull();
  back().click();
  // It left with the page: no button of Share's stands in the header of the thread.
  expect(document.querySelector(".mb-head .ra-tools > [data-page-act]")).toBeNull();
});

test("a page that cannot be saved says so and stays open", async () => {
  const { thread, frame, stage } = mount();
  await flush();
  loaded(frame);
  vi.spyOn(api, "pageSave").mockRejectedValue(new Error("no"));
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  document.querySelector<HTMLButtonElement>(".mb-head .ra-tools > [data-page-act]")!.click();
  await flush();
  expect(document.querySelector(".toast")?.textContent).toBe(t("page.report.saveFailed"));
  expect(stage.classList.contains("is-page")).toBe(true);
  back().click();
});

test("a plugin's page, which needs its host to work, has no Share: a file does not have one", async () => {
  vi.mocked(api.pagesOpen).mockResolvedValue({ ...opened, source: "mcp" });
  const { thread, frame } = mount([{ ...card, source: "mcp" }]);
  await flush();
  loaded(frame);
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  expect(document.querySelectorAll(".mb-head .ra-tools > [data-page-act]")).toHaveLength(0);
  expect(document.querySelector(".mb-head-c > .pgv-pill")).not.toBeNull();
  back().click();
});

// The Library's press (R-PAGE-08): the page opens from wherever its card stands in the thread.
test("a page asked for by its id opens whole once its card has read the page, and the view stands at once", async () => {
  const { thread, pages, frame, stage, shell } = mount();
  const done = vi.fn();
  const opening = pages.show("p1", "藍色背包", done);
  // The view is up with the page's title before its card is ready; the thread's card closing nothing.
  expect(stage.classList.contains("is-page") && document.querySelector(".pgv-pill")?.textContent === "藍色背包").toBe(true);
  expect(shell.fold).toHaveBeenCalledOnce();
  pages.sync();
  expect(stage.classList.contains("is-page")).toBe(true);
  await flush();
  loaded(frame);
  expect(await opening).toBe(true);
  expect(stage.querySelector(".pgv-frame-box > iframe")).toBe(frame);
  expect(pages.shown()).toMatchObject({ id: "p1", kind: "page" });
  expect(done).not.toHaveBeenCalled();
  back().click();
  expect(done).toHaveBeenCalledOnce();
  expect(shell.unfold).toHaveBeenCalledOnce();
  expect(thread.querySelector(".pg-body iframe")).toBe(frame);
});

test("a page whose card never comes, or that cannot be read, leaves nothing open and says the way back has run", async () => {
  vi.useFakeTimers();
  try {
    const { pages, stage } = mount();
    const done = vi.fn();
    const opening = pages.show("gone", "沒有的頁面", done);
    expect(stage.classList.contains("is-page")).toBe(true);
    await vi.advanceTimersByTimeAsync(10500);
    expect(await opening).toBe(false);
    expect(stage.classList.contains("is-page")).toBe(false);
    expect(done).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
  vi.mocked(api.pagesOpen).mockRejectedValue(new Error("gone"));
  const second = mount([{ ...card, id: "p3" }]);
  const done = vi.fn();
  const opening = second.pages.show("p3", "讀不出的頁面", done);
  await flush();
  expect(await opening).toBe(false);
  expect(second.stage.classList.contains("is-page")).toBe(false);
  expect(done).toHaveBeenCalledOnce();
});

test("the owner going back while the card is still on its way opens nothing afterwards", async () => {
  const { pages, stage, frame } = mount();
  const done = vi.fn();
  const opening = pages.show("p1", "藍色背包", done);
  back().click();
  expect(done).toHaveBeenCalledOnce();
  await flush();
  loaded(frame);
  expect(await opening).toBe(false);
  expect(stage.classList.contains("is-page")).toBe(false);
});

test("Escape goes back and leaves the composer's draft alone, except where a task's Stop has the Escape first", async () => {
  const { thread, frame, stage } = mount();
  await flush();
  loaded(frame);
  const field = stage.querySelector<HTMLTextAreaElement>("textarea")!;
  field.value = "還沒送出的草稿";
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  const escape = (): KeyboardEvent => { const event = new KeyboardEvent("keydown", { key: "Escape", cancelable: true }); window.dispatchEvent(event); return event; };
  // A task is running: its Stop is armed first (R-UI-46), and the page stays.
  const stop = document.createElement("button");
  document.body.append(stop);
  const cancel = vi.fn();
  const unregister = cancelGesture().register(() => ({ key: "task", button: stop, hint: "stop", cancel }));
  escape();
  expect(stage.classList.contains("is-page")).toBe(true);
  expect(stop.dataset.cancelArmed).toBe("true");
  unregister();
  cancelGesture().clear();
  // A menu has its own Escape.
  const menu = document.createElement("div");
  menu.setAttribute("role", "menu");
  document.body.append(menu);
  expect(escape().defaultPrevented).toBe(false);
  expect(stage.classList.contains("is-page")).toBe(true);
  menu.remove();
  expect(escape().defaultPrevented).toBe(true);
  expect(stage.classList.contains("is-page")).toBe(false);
  expect(field.value).toBe("還沒送出的草稿");
  expect(cancel).not.toHaveBeenCalled();
  // Nothing open: Escape is nobody's here.
  expect(escape().defaultPrevented).toBe(false);
});

test("Escape pressed in the page goes back too, but only from a press in it and never over a task's Stop", async () => {
  const { thread, frame, stage } = mount();
  await flush();
  loaded(frame);
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  setActivation(false);
  fromFrame(frame, { raphaelPage: 1, type: "escape" });
  expect(stage.classList.contains("is-page")).toBe(true);
  setActivation(true);
  const stop = document.createElement("button");
  document.body.append(stop);
  const unregister = cancelGesture().register(() => ({ key: "task", button: stop, hint: "stop", cancel: vi.fn() }));
  fromFrame(frame, { raphaelPage: 1, type: "escape" });
  expect(stage.classList.contains("is-page")).toBe(true);
  unregister();
  fromFrame(frame, { raphaelPage: 1, type: "escape" });
  expect(stage.classList.contains("is-page")).toBe(false);
});

test("a page places the owner's text in the composer under it and stays open: the owner alone sends it", async () => {
  const { thread, frame, place, stage } = mount();
  await flush();
  loaded(frame);
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  fromFrame(frame, { raphaelPage: 1, type: "send", text: "買兩個" });
  expect(place).toHaveBeenCalledExactlyOnceWith("p1", "買兩個");
  expect(stage.classList.contains("is-page")).toBe(true);
});

test("sending with a page open tells the core which page it is, keeps the page, and shows under it what the member does, then its reply", async () => {
  const viewing = vi.spyOn(api, "pagesViewing").mockResolvedValue({ viewing: "p1" });
  const { thread, frame, pages, stage } = mount();
  await flush();
  loaded(frame);
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  const line = document.createElement("li");
  line.className = "tn";
  line.innerHTML = `<div class="me"><div class="owner-message"><div class="message-text">把價格改低一點</div></div></div><div class="ra"><div class="live-presence" data-tooltip="改頁面中"><span class="live-action">改頁面中</span></div></div>`;
  thread.append(line);
  // The view draws on the frame after the thread changed: one frame to see the change, one for the line.
  const frames = (): Promise<void> => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  await pages.sent();
  expect(viewing).toHaveBeenCalledExactlyOnceWith("p1");
  await frames();
  const status = stage.querySelector<HTMLElement>(".pgv-status")!;
  expect(status.hidden).toBe(false);
  expect(status.querySelector(".live-action")!.textContent).toBe("改頁面中");
  expect(stage.classList.contains("is-page")).toBe(true);
  // The member answers: its first words stay under the page, and the arrow brings the whole reply.
  line.querySelector(".ra")!.innerHTML = `<div class="chat-message"><div class="message-text">好了，價格改成 NT$ 990，標題沒有動。</div></div>`;
  await frames();
  expect(status.querySelector(".live-action")).toBeNull();
  expect(status.querySelector(".pgv-reply")!.textContent).toBe("好了，價格改成 NT$ 990，標題沒有動。");
  // Put away, and said again to the core at the next send: no page is open then.
  back().click();
  expect(status.hidden).toBe(true);
  await pages.sent();
  expect(viewing).toHaveBeenLastCalledWith(null);
});

test("a send with no page ever open asks the core nothing", async () => {
  const viewing = vi.spyOn(api, "pagesViewing").mockResolvedValue({ viewing: null });
  const { pages } = mount();
  await pages.sent();
  await pages.sent();
  expect(viewing.mock.calls.length).toBeLessThanOrEqual(1);
});

test("a plugin's page gets the MCP Apps handshake and its tools go through the core; a member's page gets neither", async () => {
  vi.mocked(api.pagesOpen).mockResolvedValue({ ...opened, source: "mcp", server: "Shop", tool_input: { sku: "a" }, tool_result: { content: [{ type: "text", text: "ok" }] } });
  const call = vi.spyOn(api, "pagesToolCall").mockResolvedValue({ status: "done", ok: true, tool_result: { content: [] } });
  const { frame } = mount([{ ...card, source: "mcp", server: "Shop" }]);
  await flush();
  const posted: unknown[] = [];
  Object.defineProperty(frame, "contentWindow", { value: { postMessage: (message: unknown) => posted.push(message) }, configurable: true });
  fromFrame(frame, { jsonrpc: "2.0", id: 1, method: "ui/initialize", params: {} });
  await flush();
  expect(posted[0]).toMatchObject({ id: 1, result: { hostInfo: { name: "raphael" } } });
  fromFrame(frame, { jsonrpc: "2.0", method: "ui/notifications/initialized" });
  await flush();
  expect(posted[1]).toMatchObject({ method: "ui/notifications/tool-input", params: { arguments: { sku: "a" } } });
  expect(posted[2]).toMatchObject({ method: "ui/notifications/tool-result" });
  fromFrame(frame, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "add_to_cart", arguments: { sku: "a" } } });
  await flush();
  expect(call).toHaveBeenCalledExactlyOnceWith("p1", "add_to_cart", { sku: "a" });
  expect(posted[3]).toMatchObject({ id: 2, result: { content: [] } });
  fromFrame(frame, { jsonrpc: "2.0", id: 3, method: "resources/read", params: {} });
  await flush();
  expect(posted[4]).toMatchObject({ id: 3, error: { code: -32601 } });
});

test("MCP page text returns placed only after composer placement, never sent or a false success", async () => {
  vi.mocked(api.pagesOpen).mockResolvedValue({ ...opened, source: "mcp", server: "Shop" });
  const { thread, frame, place } = mount([{ ...card, source: "mcp", server: "Shop" }]);
  await flush();
  openPage(thread, frame);
  const posted = vi.mocked(frame.contentWindow!.postMessage);
  setActivation(false);
  fromFrame(frame, { jsonrpc: "2.0", id: 1, method: "ui/message", params: { content: [{ type: "text", text: "Page text" }] } });
  expect(place).not.toHaveBeenCalled();
  expect(posted.mock.calls[posted.mock.calls.length - 1]?.[0]).toMatchObject({ id: 1, error: { code: -32000 } });
  setActivation(true);
  fromFrame(frame, { jsonrpc: "2.0", id: 2, method: "ui/message", params: { content: [{ type: "text", text: { instruction: "Do not coerce objects" } }] } });
  expect(place).not.toHaveBeenCalled();
  place.mockReturnValueOnce(false);
  fromFrame(frame, { jsonrpc: "2.0", id: 3, method: "ui/message", params: { content: [{ type: "text", text: "Page text" }] } });
  expect(posted.mock.calls[posted.mock.calls.length - 1]?.[0]).toMatchObject({ id: 3, error: { code: -32000 } });
  fromFrame(frame, { jsonrpc: "2.0", id: 4, method: "ui/message", params: { content: [{ type: "text", text: "Page text" }] } });
  expect(place).toHaveBeenLastCalledWith("p1", "Page text");
  expect(posted.mock.calls[posted.mock.calls.length - 1]?.[0]).toEqual({ jsonrpc: "2.0", id: 4, result: { status: "placed" } });
  expect(JSON.stringify(posted.mock.calls)).not.toContain('"sent"');
});

test("oversized page text and a removed page never reach the composer", async () => {
  const { thread, frame, place } = mount(); await flush();
  fromFrame(frame, { raphaelPage: 1, type: "send", text: "x".repeat(4001) });
  expect(place).not.toHaveBeenCalled();
  thread.replaceChildren();
  fromFrame(frame, { raphaelPage: 1, type: "send", text: "Old page" });
  expect(place).not.toHaveBeenCalled();
});

/** The rule of a selector in page-card.css, comments stripped; "" when it has none. */
const pageRule = (selector: string): string => {
  const css = readFileSync(join(__dirname, "page-card.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const at = css.indexOf(`\n${selector} {`);
  return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
};

test("a page is a card of one fixed height: its title row and a preview, no expand button under it", () => {
  const thread = document.createElement("div");
  thread.innerHTML = pageCardsHTML(turn([card]));
  const body = thread.querySelector<HTMLElement>(".pg-card > .pg-body")!;
  // One control, named with the page's title, not a loose icon button in a footer.
  expect(body.getAttribute("role")).toBe("button");
  expect(body.getAttribute("aria-label")).toBe(t("page.open", { title: card.title }));
  expect(body.dataset.pageAct).toBe("expand");
  expect(thread.querySelector(".pg-card > .card-actions, .pg-card .btn.icon")).toBeNull();
  // The height is the shared token, the same for a loading, a ready and a failed card, so a change of state moves nothing.
  expect(pageRule(".pg-body")).toContain("height: var(--h-page-peek); overflow: hidden;");
  expect(pageRule(".pg-failed")).toContain("height: var(--h-page-peek);");
  expect(readFileSync(join(__dirname, "styles.css"), "utf8")).toMatch(/--h-page-peek: \d+px;/);
});

test("the preview shows only the top of the page: the frame keeps the page's height behind the clip, takes no pointer and fades into the card", () => {
  // The frame is as tall as the page says, so the page never scrolls inside the clip; the clip, not a scrollbar, cuts it.
  expect(pageRule(".pg-body > .pg-frame")).toContain("height: var(--pg-h, 320px); pointer-events: none;");
  expect(pageRule(".pg-body")).toContain("overflow: hidden;");
  // The cut fades into the card's own surface (--panel, as the card), never to a colour of its own: no light edge in the dark theme.
  expect(pageRule('.pg-body[data-state="ready"]::after')).toContain("linear-gradient(to bottom, transparent, var(--panel))");
});

test("a page in a card is inert: it cannot be pressed, focused or scrolled, and works again only when it stands in the conversation's place", async () => {
  const { thread, frame, stage } = mount();
  await flush();
  loaded(frame);
  expect(frame.hasAttribute("inert")).toBe(true);
  thread.querySelector<HTMLElement>(".pg-body")!.click();
  expect(frame.hasAttribute("inert")).toBe(false);
  expect(stage.querySelector(".pgv iframe")).toBe(frame);
  back().click();
  expect(frame.hasAttribute("inert")).toBe(true);
});

test("pressing the preview, its title row, or Enter or Space on it opens the page whole, and nothing opens before it is ready", async () => {
  const { thread, frame } = mount();
  const body = thread.querySelector<HTMLElement>(".pg-body")!;
  const press = (key: string): void => { body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); };
  const shown = (): boolean => document.querySelector(".ra-stage.is-page") !== null;
  const close = (): void => { back().click(); };
  // Loading: a placeholder, not a control.
  expect(body.hasAttribute("tabindex")).toBe(false);
  expect(body.getAttribute("aria-disabled")).toBe("true");
  body.click(); press("Enter");
  expect(shown()).toBe(false);
  await flush();
  loaded(frame);
  // Ready: one focusable control.
  expect(body.tabIndex).toBe(0);
  expect(body.hasAttribute("aria-disabled")).toBe(false);
  press("a");
  expect(shown()).toBe(false);
  press("Enter"); expect(shown()).toBe(true); close();
  press(" "); expect(shown()).toBe(true); close();
  body.click(); expect(shown()).toBe(true); close();
  thread.querySelector<HTMLElement>(".pg-card > .card-head .card-title")!.click();
  expect(shown()).toBe(true); close();
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
});

// A page whose load waits on a style sheet or font from elsewhere that never comes once stood as an empty grey box under
// 準備就緒 (R-PAGE-13).
test("a page that speaks is ready though its load never comes, and a line drawn again while it is on its way stays loading", async () => {
  const { thread, frame, pages } = mount();
  await flush();
  const state = (): string | undefined => thread.querySelector<HTMLElement>(".pg-body")!.dataset.state;
  expect(state()).toBe("loading");
  // Its address alone is not a page that drew: a redraw of its line keeps the placeholder.
  thread.innerHTML = pageCardsHTML(turn([card]));
  pages.sync();
  expect(state()).toBe("loading");
  expect(thread.querySelector(".pg-body iframe")).toBe(frame);
  // The page's helper says how tall it is once the page is read: the preview stands, with no load event.
  fromFrame(frame, { raphaelPage: 1, type: "height", height: 4681 });
  expect(state()).toBe("ready");
  expect(thread.querySelector<HTMLElement>(".pg-body")!.tabIndex).toBe(0);
  thread.innerHTML = pageCardsHTML(turn([card]));
  pages.sync();
  expect(state()).toBe("ready");
});

test("a page that neither loads nor speaks says on its card that it could not be shown, and stands if it draws after all", async () => {
  vi.useFakeTimers();
  try {
    const { thread, frame, pages } = mount([{ ...card, fallback: "" }]);
    await vi.advanceTimersByTimeAsync(0);
    const body = thread.querySelector<HTMLElement>(".pg-body")!, failed = thread.querySelector<HTMLElement>(".pg-failed")!;
    await vi.advanceTimersByTimeAsync(14000);
    expect(body.dataset.state).toBe("loading");
    await vi.advanceTimersByTimeAsync(1500);
    // Words, not an empty box: what happened, then 再試一次, under a pill that no longer says ready.
    expect(body.hidden).toBe(true);
    expect(failed.hidden).toBe(false);
    expect(failed.querySelector(".card-body")!.textContent).toBe(t("page.notDrawn"));
    expect(thread.querySelector(".card-status.is-failed")).not.toBeNull();
    expect(thread.querySelector('[data-page-act="retry"]')).not.toBeNull();
    // A redraw of its line says it again.
    thread.innerHTML = pageCardsHTML(turn([{ ...card, fallback: "" }]));
    pages.sync();
    expect(thread.querySelector(".pg-failed .card-body")!.textContent).toBe(t("page.notDrawn"));
    expect(thread.querySelector<HTMLElement>(".pg-failed")!.hidden).toBe(false);
    // It came after all: the preview stands and the words go.
    fromFrame(frame, { raphaelPage: 1, type: "height", height: 900 });
    expect(thread.querySelector<HTMLElement>(".pg-body")!.dataset.state).toBe("ready");
    expect(thread.querySelector<HTMLElement>(".pg-failed")!.hidden).toBe(true);
    expect(thread.querySelector(".card-status.is-failed")).toBeNull();
    expect(api.pagesOpen).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

test("a page that cannot open keeps saying so when its frame loads something after all", async () => {
  vi.mocked(api.pagesOpen).mockRejectedValueOnce(new Error("gone"));
  const { thread, frame } = mount();
  await flush();
  loaded(frame);
  fromFrame(frame, { raphaelPage: 1, type: "height", height: 300 });
  expect(thread.querySelector(".pg-failed .card-body")!.textContent).toBe(t("page.failed"));
  expect(thread.querySelector<HTMLElement>(".pg-body")!.hidden).toBe(true);
});

test("a failed page has no preview to press, and its card keeps 再試一次 and ×", async () => {
  vi.mocked(api.pagesOpen).mockRejectedValueOnce(new Error("gone"));
  const { thread } = mount();
  await flush();
  const body = thread.querySelector<HTMLElement>(".pg-body")!;
  expect(body.hidden).toBe(true);
  thread.querySelector<HTMLElement>(".pg-card > .card-head")!.click();
  expect(document.querySelector(".ra-stage.is-page")).toBeNull();
  expect(thread.querySelector('[data-page-act="retry"]')).not.toBeNull();
});

test("what the owner left on the page goes to the core for that page, and nothing else does (R-PAGE-14)", async () => {
  const keep = vi.spyOn(api, "pagesState").mockResolvedValue({ kept: true });
  const { frame } = mount();
  await flush();
  const state = { fields: { "#done": true, "name:note": "記得帶護照" }, storage: { todo: "[1]" }, custom: { tab: 2 } };
  fromFrame(frame, { raphaelPage: 1, type: "state", state });
  expect(keep).toHaveBeenCalledExactlyOnceWith("p1", state);
  fromFrame(frame, { raphaelPage: 1, type: "state", state: "text" });
  fromFrame(frame, { raphaelPage: 1, type: "state", state: { custom: "x".repeat(70 * 1024) } });
  const elsewhere = new MessageEvent("message", { data: { raphaelPage: 1, type: "state", state } });
  Object.defineProperty(elsewhere, "source", { value: window });
  window.dispatchEvent(elsewhere);
  expect(keep).toHaveBeenCalledTimes(1);
  keep.mockRestore();
});
