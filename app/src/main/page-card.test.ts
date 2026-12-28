// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cancelGesture } from "../shared/cancel-gesture";
import * as api from "./api";
import { mountStageDrop } from "./attachments";
import { t } from "./i18n";
import { replyContentHTML } from "./message-content";
import { mountPages, pageCardsHTML } from "./page-card";
import { carryCardFailures } from "./card";
import type { AgentTurn, PageCard } from "./types";

const card: PageCard = { id: "p1", title: "藍色背包 <b>", rev: 0, height: 400, source: "html", server: null, fallback: "背包 1,200 元" };
const turn = (cards: PageCard[]): AgentTurn => ({ pages: cards }) as unknown as AgentTurn;
const opened = { url: "http://127.0.0.1:9/p/abc?theme=light", title: "藍色背包", rev: 0, height: 400, source: "html", server: null } as const;
const flush = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

const focusOn = (element: Element): void => {
  Object.defineProperty(document, "activeElement", { value: element, configurable: true });
};
const pointerAt = (x: number, y: number): void => { window.dispatchEvent(new MouseEvent("pointermove", { clientX: x, clientY: y })); };

const mounted = new Set<ReturnType<typeof mountPages>>();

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
  mounted.add(pages);
  pages.sync();
  const frame = thread.querySelector("iframe")!;
  Object.defineProperty(frame, "contentWindow", { value: { postMessage: vi.fn() }, configurable: true });
  focusOn(frame);
  pointerAt(10, 10);
  return { thread, place, pages, frame, stage, shell };
}

function fromFrame(frame: HTMLIFrameElement, data: unknown): void {
  const event = new MessageEvent("message", { data });
  Object.defineProperty(event, "source", { value: frame.contentWindow });
  window.dispatchEvent(event);
}

const loaded = (frame: HTMLIFrameElement): void => { frame.dispatchEvent(new Event("load")); };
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

afterEach(() => { mounted.forEach(pages => pages.dispose()); mounted.clear(); vi.restoreAllMocks(); document.body.innerHTML = ""; Reflect.deleteProperty(document, "activeElement"); });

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
  expect(failed.firstElementChild!.matches('.card-body[role="alert"]')).toBe(true);
  expect(failed.firstElementChild!.textContent).toBe(t("page.failed"));
  expect(failed.querySelector(".pg-fallback")!.textContent).toBe("背包 1,200 元");
  expect(thread.querySelector<HTMLElement>(".pg-body")!.hidden).toBe(true);
  thread.querySelector<HTMLElement>('[data-page-act="retry"]')!.click();
  await flush();
  expect(failed.hidden).toBe(true);
  expect(api.pagesOpen).toHaveBeenCalledTimes(2);
});

test("a page that cannot open says it once, in the preview's place, with no status beside its title", async () => {
  vi.mocked(api.pagesOpen).mockRejectedValueOnce(new Error("gone"));
  const { thread } = mount();
  await flush();
  const head = thread.querySelector<HTMLElement>(".pg-card > .card-head")!;
  expect(head.querySelector(".card-status")).toBeNull();
  expect([...thread.querySelectorAll('.pg-card [role="alert"], .pg-card [role="status"]')].map(node => node.textContent)).toEqual([t("page.failed")]);
  thread.querySelector<HTMLElement>('[data-page-act="retry"]')!.click();
  await flush();
  expect([...head.querySelectorAll(".card-heading + .card-status.is-ready")]).toHaveLength(1);
});

test("a page with no words of its own only says it cannot open", async () => {
  for (const fallback of ["", ` ${card.title} `]) {
    vi.mocked(api.pagesOpen).mockRejectedValueOnce(new Error("gone"));
    const { thread } = mount([{ ...card, fallback }]);
    await flush();
    const failed = thread.querySelector<HTMLElement>(".pg-failed")!;
    expect(failed.textContent).toContain(t("page.failed"));
    expect(failed.querySelector(".pg-fallback, .card-well")).toBeNull();
  }
});

test("a page carries its × only while it failed, so a link that fails keeps its own ×", async () => {
  const { thread, frame } = mount();
  await flush();
  const head = thread.querySelector<HTMLElement>(".pg-card > .card-head")!;
  expect(head.querySelector(".card-close")).toBeNull();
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
  expect(thread.querySelector(".pg-card .card-status")).toBeNull();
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

test("an open page runs under the composer: the view says how tall the composer's dock and the answer line over it are, and forgets it when the page is put away", async () => {
  vi.spyOn(api, "pagesViewing").mockResolvedValue({ viewing: "p1" });
  const { thread, frame, pages, stage } = mount();
  await flush();
  loaded(frame);
  Object.defineProperty(stage.querySelector(".ra-dock"), "offsetHeight", { value: 132, configurable: true });
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  expect(stage.style.getPropertyValue("--pgv-dock")).toBe("132px");
  expect(stage.style.getPropertyValue("--pgv-say")).toBe("0px");
  const status = stage.querySelector<HTMLElement>(".pgv-status")!;
  const heights = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("pgv-strip") ? 42 : 0; });
  await pages.sent();
  const line = document.createElement("li");
  line.innerHTML = `<div class="ra"><div class="live-presence"><span class="live-action">改頁面中</span></div></div>`;
  thread.append(line);
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  expect(status.hidden).toBe(false);
  expect(stage.style.getPropertyValue("--pgv-say")).toBe("42px");
  heights.mockRestore();
  back().click();
  expect(stage.style.getPropertyValue("--pgv-dock")).toBe("");
  expect(stage.style.getPropertyValue("--pgv-say")).toBe("");
});

test("the page runs to the window's foot under a floating composer: the dock is no band and takes no pointer, and the page's frame runs to the foot with nothing painted behind it", () => {
  const css = readFileSync(join(__dirname, "page-view.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  expect(css).toContain(".ra-stage.is-page > .pgv { position: absolute; inset: 0; }");
  expect(css).toMatch(/\.ra-stage\.is-page > \.ra-dock \{[^}]*z-index: 2;[^}]*background: none;[^}]*pointer-events: none;/);
  expect(css).toContain(".ra-stage.is-page > .ra-dock > * { pointer-events: auto; }");
  expect(css.match(/^\.ra-stage\.is-page \{[^}]*\}/m)?.[0]).not.toContain("display:");
  expect(css).toContain(".ra-stage.is-page > .ra-scroll { visibility: hidden; }");
  expect(css).toMatch(/\.pgv-page \{[^}]*overflow: hidden;[^}]*padding: 0;/);
  expect(css).not.toMatch(/\.pgv-page \{[^}]*padding:[^;}]*(--pgv-under|--row-lead)/);
  expect(css).toContain(".pgv-frame-box { position: relative; width: 100%; height: 100%; }");
  expect(css).not.toMatch(/--pgv-h\b|pgv-frame-box::after/);
  expect(css).not.toMatch(/\.pgv-page::(before|after)|--pgv-bg/);
  expect(css).toMatch(/\.pgv-head, \.pgv-foot \{[^}]*position: absolute;[^}]*visibility: hidden;[^}]*pointer-events: none;/);
  expect(css).toMatch(/\.pgv-foot \{[^}]*height: var\(--pgv-under, 0px\);/);
  expect(css).toMatch(/\.pgv-head \{[^}]*top: 0;[^}]*height: var\(--row-lead\);/);
  expect(css).toMatch(/:root\[data-page-tone="light"\] \.window-chrome \.window-button \{ color: var\(--caption-ink-on-light\); \}/);
  expect(css).toMatch(/:root\[data-page-tone="dark"\] \.window-chrome \.window-button \{ color: var\(--caption-ink-on-dark\); \}/);
  expect(css).toMatch(/\.window-button:not\(\.window-close\):hover[^{]*\{ background: color-mix\(in srgb, currentColor 14%, transparent\); \}/);
  expect(css).toMatch(/\[data-page-tone="mixed"\] \.window-chrome\[data-conversation-caption\] \.window-controls \{[^}]*background: var\(--rise\);/);
  expect(css).not.toMatch(/has\(\.mb-chat\[data-conversation-page\]\) \.window-chrome/);
  expect(css).toMatch(/\.ra-stage\.is-page \.rp-scroll \{[^}]*padding-bottom: var\(--pgv-under\);/);
  expect(css).toMatch(/\.pgv-status \{[^}]*position: absolute;[^}]*bottom: calc\(var\(--pgv-pill-gap\) - var\(--pgv-join\)\);[^}]*pointer-events: none;/);
  expect(css).toMatch(/\.pgv-join \{[^}]*width: calc\(min\(100%, var\(--pgv-pill-max\)\) \+ 2 \* var\(--pgv-join\)\);[^}]*border: var\(--hair\) solid var\(--edge\);[^}]*background: var\(--panel\);[^}]*box-shadow: var\(--composer-shadow\);/);
});

test("the way back is the round arrow at the header's top left, named 返回, where the status light stood", async () => {
  vi.mocked(api.pagesOpen).mockResolvedValueOnce({ ...opened, title: card.title });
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
  const css = readFileSync(join(__dirname, "page-view.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  expect(css).toContain('.mb-chat[data-conversation-page] .mb-head [data-act="status"] { display: none; }');
  const pill = document.querySelector<HTMLElement>(".mb-head-c > .pgv-pill")!;
  expect(pill.hidden).toBe(false);
  expect(pill.textContent).toBe("藍色背包 <b>");
  expect(pill.querySelector("svg")).not.toBeNull();
  expect(document.querySelector(".pgv-title")).toBeNull();
  expect(document.querySelector(".pgv")!.getAttribute("aria-label")).toBe("藍色背包 <b>");
  arrow.click();
  expect(arrow.isConnected).toBe(false);
  expect(pill.isConnected).toBe(false);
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
  const source = ["page-card.ts", "page-frame.ts", "file-html.ts"].map(file => readFileSync(join(__dirname, file), "utf8")).join("\n");
  expect(source.match(/openDialog\(/g)).toHaveLength(1);
});

test("an open page's frame is the page's window: it is no taller for what the page says, and the card follows once it is back", async () => {
  const { thread, frame, stage } = mount();
  await flush();
  const card = thread.querySelector<HTMLElement>(".pg-card")!;
  loaded(frame);
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  const box = stage.querySelector<HTMLElement>(".pgv-frame-box")!;
  for (const height of [243.4, 9000, 99999]) {
    fromFrame(frame, { raphaelPage: 1, type: "height", height });
    expect(box.style.getPropertyValue("--pgv-h")).toBe("");
    expect(box.getAttribute("style")).toBeNull();
    expect(stage.querySelector<HTMLElement>(".pgv-page")!.style.getPropertyValue("--pgv-h")).toBe("");
  }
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
  expect(posted).not.toHaveBeenCalled();
  const area = stage.querySelector<HTMLElement>(".pgv-page")!;
  area.scrollTop = 99;
  area.dispatchEvent(new Event("scroll"));
  fromFrame(frame, { raphaelPage: 1, type: "scroll", y: 520.4 });
  fromFrame(frame, { raphaelPage: 1, type: "scroll", y: "far" });
  back().click();
  expect(posted).toHaveBeenCalledOnce();
  expect(posted).toHaveBeenLastCalledWith({ raphaelPage: 1, type: "scroll-to", y: 0 }, "*");
  fromFrame(frame, { raphaelPage: 1, type: "scroll", y: 0 });
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  expect(posted).toHaveBeenCalledTimes(2);
  expect(posted).toHaveBeenLastCalledWith({ raphaelPage: 1, type: "scroll-to", y: 520 }, "*");
  frame.dispatchEvent(new Event("load"));
  expect(posted).toHaveBeenCalledTimes(3);
  expect(posted).toHaveBeenLastCalledWith({ raphaelPage: 1, type: "scroll-to", y: 520 }, "*");
  back().click();
});

class Watching {
  static all: Watching[] = [];
  constructor(readonly callback: () => void) { Watching.all.push(this); }
  observe(): void { }
  disconnect(): void { Watching.all = Watching.all.filter(item => item !== this); }
}

test("the page is told how much of its foot the composer and of its head the header covers, as they change, and is told they are its own again when it is put away (R-PAGE-11, R-PAGE-16)", async () => {
  vi.stubGlobal("ResizeObserver", Watching);
  try {
    const { thread, frame, stage } = mount();
    await flush();
    loaded(frame);
    const posted = vi.mocked(frame.contentWindow!.postMessage);
    const probe = (foot: number, head: number): void => {
      Object.defineProperty(stage.querySelector<HTMLElement>(".pgv-foot")!, "offsetHeight", { value: foot, configurable: true });
      Object.defineProperty(stage.querySelector<HTMLElement>(".pgv-head")!, "offsetHeight", { value: head, configurable: true });
      for (const watch of Watching.all) watch.callback();
    };
    const said = (): unknown[] => posted.mock.calls.map(([message]) => message);
    thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
    expect(posted).not.toHaveBeenCalled();
    probe(96, 60);
    expect(said()).toEqual([{ raphaelPage: 1, type: "foot", y: 96 }, { raphaelPage: 1, type: "head", y: 60 }]);
    probe(96, 60);
    expect(posted).toHaveBeenCalledTimes(2);
    probe(140, 60);
    expect(said().slice(-2)).toEqual([{ raphaelPage: 1, type: "foot", y: 140 }, { raphaelPage: 1, type: "head", y: 60 }]);
    frame.dispatchEvent(new Event("load"));
    expect(said().slice(-2)).toEqual([{ raphaelPage: 1, type: "foot", y: 140 }, { raphaelPage: 1, type: "head", y: 60 }]);
    probe(99999, 99999);
    expect(said().slice(-2)).toEqual([{ raphaelPage: 1, type: "foot", y: 2000 }, { raphaelPage: 1, type: "head", y: 2000 }]);
    probe(96, 60);
    back().click();
    expect(said()).toContainEqual({ raphaelPage: 1, type: "foot", y: 0 });
    expect(said()).toContainEqual({ raphaelPage: 1, type: "head", y: 0 });
    expect(Watching.all).toHaveLength(0);
    const told = posted.mock.calls.length;
    frame.dispatchEvent(new Event("load"));
    expect(posted.mock.calls).toHaveLength(told);
  } finally {
    vi.unstubAllGlobals();
    Watching.all = [];
  }
});

const settled = async (): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, 260));
  await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));
};

test("the window's buttons take the ink of the tone the page says: set while the page stands, cleared with it, never from a card or from anything else (R-PAGE-17)", async () => {
  const { thread, frame, stage } = mount();
  await flush();
  loaded(frame);
  const tone = (): string | undefined => document.documentElement.dataset.pageTone;
  fromFrame(frame, { raphaelPage: 1, type: "tone", tone: "dark" });
  expect(tone()).toBeUndefined();
  thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
  fromFrame(frame, { raphaelPage: 1, type: "tone", tone: "mixed" });
  await settled();
  for (const good of ["light", "dark", "mixed"]) { fromFrame(frame, { raphaelPage: 1, type: "tone", tone: good }); expect(tone()).toBe(good); }
  fromFrame(frame, { raphaelPage: 1, type: "tone", tone: "light" });
  for (const bad of ["red", "rgb(0, 0, 0)", "light; x", 3, null, { tone: "dark" }]) { fromFrame(frame, { raphaelPage: 1, type: "tone", tone: bad }); expect(tone()).toBe("light"); }
  back().click();
  expect(tone()).toBeUndefined();
  expect(stage.classList.contains("is-page")).toBe(false);
});

test("an opened page shows the loading bars while it settles, then appears whole once it has said its tone and stayed quiet, the window's buttons in its tone with it (R-PAGE-20)", async () => {
  const { thread, frame, stage } = mount();
  await flush();
  loaded(frame);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
  try {
    thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
    const area = stage.querySelector<HTMLElement>(".pgv-page")!;
    const tone = (): string | undefined => document.documentElement.dataset.pageTone;
    expect(area.hasAttribute("data-settling")).toBe(true);
    expect(area.querySelector(':scope > .page-loading[role="status"] .loading-line')).not.toBeNull();
    expect(readFileSync(join(__dirname, "page-view.css"), "utf8")).toContain(".pgv-page:not([data-settling]) > .page-loading { display: none; }");
    expect(area.querySelector(".pgv-frame-box > .pg-frame")).toBe(frame);
    fromFrame(frame, { raphaelPage: 1, type: "tone", tone: "dark" });
    await vi.advanceTimersByTimeAsync(150);
    fromFrame(frame, { raphaelPage: 1, type: "tone", tone: "light" });
    await vi.advanceTimersByTimeAsync(150);
    expect(area.hasAttribute("data-settling")).toBe(true);
    expect(tone()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(100);
    expect(area.hasAttribute("data-settling")).toBe(false);
    expect(tone()).toBe("light");
    fromFrame(frame, { raphaelPage: 1, type: "tone", tone: "dark" });
    expect(tone()).toBe("dark");
    back().click();
    expect(tone()).toBeUndefined();
  } finally { vi.useRealTimers(); }
});

test("an opened page that never says its tone still appears after three seconds, and one put away before that never appears late (R-PAGE-20)", async () => {
  const { thread, frame, stage } = mount();
  await flush();
  loaded(frame);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
  try {
    const expand = (): HTMLElement => {
      thread.querySelector<HTMLElement>('[data-page-act="expand"]')!.click();
      return stage.querySelector<HTMLElement>(".pgv-page")!;
    };
    let area = expand();
    await vi.advanceTimersByTimeAsync(2900);
    expect(area.hasAttribute("data-settling")).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(area.hasAttribute("data-settling")).toBe(false);
    back().click();
    area = expand();
    fromFrame(frame, { raphaelPage: 1, type: "tone", tone: "dark" });
    back().click();
    await vi.advanceTimersByTimeAsync(3500);
    expect(document.documentElement.dataset.pageTone).toBeUndefined();
    expect(area.hasAttribute("data-settling")).toBe(true);
  } finally { vi.useRealTimers(); }
});

test("a page settles behind the area's background: its frame box is hidden, never removed, while the page lays itself out (R-PAGE-20)", () => {
  const css = readFileSync(join(__dirname, "page-view.css"), "utf8");
  expect(css).toMatch(/\.pgv-page\[data-settling\] > \.pgv-frame-box \{ visibility: hidden; \}/);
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
  expect(frames).toHaveLength(2);
  const next = frames[1]!;
  expect(frames[0]).toBe(frame);
  expect(next.getAttribute("src")).toBe("http://127.0.0.1:9/p/changed?theme=light");
  expect(next.style.visibility).toBe("hidden");
  expect(next.hasAttribute("inert")).toBe(false);
  Object.defineProperty(next, "contentWindow", { value: { postMessage: vi.fn() }, configurable: true });
  fromFrame(next, { raphaelPage: 1, type: "height", height: 1500 });
  fromFrame(next, { raphaelPage: 1, type: "scroll", y: 3 });
  expect(next.contentWindow!.postMessage).not.toHaveBeenCalled();
  next.dispatchEvent(new Event("load"));
  expect(next.contentWindow!.postMessage).toHaveBeenCalledWith({ raphaelPage: 1, type: "scroll-to", y: 420 }, "*");
  expect(frame.isConnected).toBe(true);
  await new Promise(resolve => setTimeout(resolve, 300));
  expect([...stage.querySelectorAll(".pgv iframe")]).toEqual([next]);
  expect(next.style.visibility).toBe("");
  fromFrame(next, { raphaelPage: 1, type: "scroll", y: 430 });
  expect(thread.querySelector<HTMLElement>(".pg-card")!.style.getPropertyValue("--pg-h")).toBe("400px");
  expect(stage.classList.contains("is-page") && !stage.querySelector<HTMLElement>(".pgv")!.hidden).toBe(true);
  expect(thread.querySelectorAll(".pg-card")).toHaveLength(1);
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
  expect(document.querySelector(".toast")).toBeNull();
  back().click();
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

test("a page asked for by its id opens whole once its card has read the page, and the view stands at once", async () => {
  const { thread, pages, frame, stage, shell } = mount();
  const done = vi.fn();
  const opening = pages.show("p1", "藍色背包", done);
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
  const stop = document.createElement("button");
  document.body.append(stop);
  const cancel = vi.fn();
  const unregister = cancelGesture().register(() => ({ key: "task", button: stop, hint: "stop", cancel }));
  escape();
  expect(stage.classList.contains("is-page")).toBe(true);
  expect(stop.dataset.cancelArmed).toBe("true");
  unregister();
  cancelGesture().clear();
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
  const frames = (): Promise<void> => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  await pages.sent();
  expect(viewing).toHaveBeenCalledExactlyOnceWith("p1");
  await frames();
  const status = stage.querySelector<HTMLElement>(".pgv-status")!;
  expect(status.hidden).toBe(false);
  expect(status.querySelector(".live-action")!.textContent).toBe("改頁面中");
  expect(status.querySelector(".live-action.shimmer > .shimmer-mask .shimmer-copy")!.getAttribute("data-words")).toBe("改頁面中");
  expect(stage.classList.contains("is-page")).toBe(true);
  line.querySelector(".ra")!.innerHTML = `<div class="chat-message">${replyContentHTML("好了，價格改成 NT$ 990。\n\n| 方案 | 價格 |\n| --- | --- |\n| 月付 | 990 |\n| 年付 | 9900 |\n\n```css\n.price { color: red; }\n```\n\n標題沒有動。")}</div>`;
  await frames();
  expect(status.querySelector(".live-action")).toBeNull();
  expect(status.querySelector(".pgv-reply")!.textContent).toBe("好了，價格改成 NT$ 990。 標題沒有動。");
  expect(status.querySelector(":scope > .pgv-join > .pgv-strip > .pgv-reply")).not.toBeNull();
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

const pageRule = (selector: string): string => {
  const css = readFileSync(join(__dirname, "page-card.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const at = css.indexOf(`\n${selector} {`);
  return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
};

test("a page is a card of one fixed height: its title row and a preview, no expand button under it", () => {
  const thread = document.createElement("div");
  thread.innerHTML = pageCardsHTML(turn([card]));
  const body = thread.querySelector<HTMLElement>(".pg-card > .pg-body")!;
  expect(body.getAttribute("role")).toBe("button");
  expect(body.getAttribute("aria-label")).toBe(t("page.open", { title: card.title }));
  expect(body.dataset.pageAct).toBe("expand");
  expect(thread.querySelector(".pg-card > .card-actions, .pg-card .btn.icon")).toBeNull();
  expect(pageRule(".pg-body")).toContain("height: var(--h-page-peek); overflow: hidden;");
  expect(pageRule(".pg-failed")).toContain("height: var(--h-page-peek);");
  expect(readFileSync(join(__dirname, "styles.css"), "utf8")).toMatch(/--h-page-peek: \d+px;/);
});

test("the preview shows only the top of the page: the frame keeps the page's height behind the clip, takes no pointer and fades into the card", () => {
  expect(pageRule(".pg-body > .pg-frame")).toContain("height: var(--pg-h, 320px); pointer-events: none;");
  expect(pageRule(".pg-body")).toContain("overflow: hidden;");
  expect(pageRule('.pg-body[data-state="ready"]::after')).toContain("linear-gradient(to bottom, transparent, var(--rise))");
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
  expect(body.hasAttribute("tabindex")).toBe(false);
  expect(body.getAttribute("aria-disabled")).toBe("true");
  body.click(); press("Enter");
  expect(shown()).toBe(false);
  await flush();
  loaded(frame);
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

test("a page that speaks is ready though its load never comes, and a line drawn again while it is on its way stays loading", async () => {
  const { thread, frame, pages } = mount();
  await flush();
  const state = (): string | undefined => thread.querySelector<HTMLElement>(".pg-body")!.dataset.state;
  expect(state()).toBe("loading");
  thread.innerHTML = pageCardsHTML(turn([card]));
  pages.sync();
  expect(state()).toBe("loading");
  expect(thread.querySelector(".pg-body iframe")).toBe(frame);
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
    expect(body.hidden).toBe(true);
    expect(failed.hidden).toBe(false);
    expect(failed.querySelector(".card-body")!.textContent).toBe(t("page.notDrawn"));
    expect(thread.querySelector(".pg-card .card-status")).toBeNull();
    expect(thread.querySelector('[data-page-act="retry"]')).not.toBeNull();
    thread.innerHTML = pageCardsHTML(turn([{ ...card, fallback: "" }]));
    pages.sync();
    expect(thread.querySelector(".pg-failed .card-body")!.textContent).toBe(t("page.notDrawn"));
    expect(thread.querySelector<HTMLElement>(".pg-failed")!.hidden).toBe(false);
    fromFrame(frame, { raphaelPage: 1, type: "height", height: 900 });
    expect(thread.querySelector<HTMLElement>(".pg-body")!.dataset.state).toBe("ready");
    expect(thread.querySelector<HTMLElement>(".pg-failed")!.hidden).toBe(true);
    expect(thread.querySelector(".card-status.is-ready")).not.toBeNull();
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

test("closing a page restores the original header and releases its controls on every visit", async () => {
  const { thread, frame, pages } = mount();
  await flush();
  const head = document.querySelector(".mb-head")!, before = head.innerHTML;
  const save = vi.spyOn(api, "pageSave").mockResolvedValue({ place: "downloads", folder: "Downloads" });
  let oldBack: HTMLButtonElement | undefined, oldShare: HTMLButtonElement | undefined;
  for (let visit = 0; visit < 10; visit++) {
    openPage(thread, frame);
    oldBack?.click();
    oldShare?.click();
    expect(pages.shown()?.id).toBe("p1");
    expect(save).not.toHaveBeenCalled();
    expect(head.querySelectorAll("[data-page-back]")).toHaveLength(1);
    oldBack = back();
    oldShare = head.querySelector<HTMLButtonElement>(".pgv-act")!;
    if (visit === 9) pages.dispose(); else pages.close();
    expect(head.innerHTML).toBe(before);
  }
  expect(document.querySelector(".pgv")).toBeNull();
});

test("only the newest refresh can replace a page through both the request and frame load", async () => {
  const { thread, frame, pages, stage } = mount();
  await flush();
  openPage(thread, frame);
  const refresh = (rev: number) => {
    thread.querySelector<HTMLElement>(".pg-card")!.dataset.pageRev = String(rev);
    pages.sync();
  };
  const frames = () => [...stage.querySelectorAll<HTMLIFrameElement>(".pgv iframe")];
  const label = document.querySelector<HTMLElement>(".pgv-pill-t")!, action = document.querySelector<HTMLButtonElement>(".pgv-act")!;
  const titles = () => [label.textContent, stage.querySelector(".pgv")?.getAttribute("aria-label"), pages.shown()?.title];
  Reflect.deleteProperty(document, "activeElement");
  action.focus();
  let finish!: () => void;
  vi.mocked(api.pagesOpen).mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ ...opened, rev: 1 }); }))
    .mockResolvedValueOnce({ ...opened, rev: 2, title: "Second" }).mockResolvedValueOnce({ ...opened, rev: 3, title: "Third" });
  refresh(1); refresh(2); refresh(2);
  await flush();
  const second = frames()[1]!;
  expect(second.title).toBe("Second");
  finish(); await flush();
  expect(frames()).toEqual([frame, second]);
  loaded(second);
  refresh(3);
  await flush();
  const third = frames()[1]!;
  expect(third.title).toBe("Third");
  expect(second.isConnected).toBe(false);
  expect(titles()).toEqual([opened.title, opened.title, opened.title]);
  loaded(third);
  expect(titles()).toEqual([opened.title, opened.title, opened.title]);
  await new Promise(done => requestAnimationFrame(done));
  expect(frames()).toEqual([third]);
  expect(titles()).toEqual(["Third", "Third", "Third"]);
  expect(document.activeElement).toBe(action);
  expect(document.querySelector(".pgv-pill-t")).toBe(label);
  refresh(3);
  expect(api.pagesOpen).toHaveBeenCalledTimes(4);
  pages.dispose();
});

test("a failed refresh keeps the current page and retries the same revision on the next change", async () => {
  const { thread, frame, pages, stage } = mount();
  await flush();
  openPage(thread, frame);
  vi.mocked(api.pagesOpen).mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValue({ ...opened, rev: 1 });
  thread.querySelector<HTMLElement>(".pg-card")!.dataset.pageRev = "1";
  pages.sync(); await flush();
  expect([...stage.querySelectorAll(".pgv iframe")]).toEqual([frame]);
  pages.sync(); await flush();
  expect(api.pagesOpen).toHaveBeenCalledTimes(3);
  loaded(stage.querySelectorAll<HTMLIFrameElement>(".pgv iframe")[1]!);
  await new Promise(done => requestAnimationFrame(done));
  pages.sync();
  expect(api.pagesOpen).toHaveBeenCalledTimes(3);
  expect(frame.isConnected).toBe(false);
  pages.dispose();
});

test("an undrawn replacement times out without taking the visible page or its retry away", async () => {
  const { thread, frame, pages, stage } = mount();
  await flush();
  openPage(thread, frame);
  vi.useFakeTimers();
  try {
    thread.querySelector<HTMLElement>(".pg-card")!.dataset.pageRev = "1";
    pages.sync();
    await vi.advanceTimersByTimeAsync(0);
    const stalled = stage.querySelectorAll<HTMLIFrameElement>(".pgv iframe")[1]!;
    await vi.advanceTimersByTimeAsync(15000);
    expect(stalled.isConnected).toBe(false);
    loaded(stalled);
    expect([...stage.querySelectorAll(".pgv iframe")]).toEqual([frame]);
    pages.sync();
    expect(api.pagesOpen).toHaveBeenCalledTimes(3);
  } finally { pages.dispose(); vi.useRealTimers(); }
});

test("an unready page remembers each failed revision and theme until Retry or a new target", async () => {
  vi.useFakeTimers();
  const { thread, pages } = mount();
  const root = document.documentElement, theme = root.dataset.theme;
  const node = thread.querySelector<HTMLElement>(".pg-card")!;
  const failed = async (calls: number) => {
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 3; i++) {
      pages.sync();
      expect(node.querySelector<HTMLElement>(".pg-failed")!.hidden).toBe(false);
    }
    expect(api.pagesOpen).toHaveBeenCalledTimes(calls);
  };
  try {
    await vi.advanceTimersByTimeAsync(0);
    vi.mocked(api.pagesOpen).mockRejectedValue(new Error("Unavailable"));
    node.dataset.pageRev = "1";
    pages.sync();
    await failed(2);
    node.dataset.pageRev = "2";
    pages.sync();
    await failed(3);
    root.dataset.theme = "dark";
    pages.sync();
    await failed(4);
    expect(api.pagesOpen).toHaveBeenLastCalledWith("p1", "dark");
    vi.mocked(api.pagesOpen).mockResolvedValue({ ...opened, rev: 2 });
    node.querySelector<HTMLElement>('[data-page-act="retry"]')!.click();
    await vi.advanceTimersByTimeAsync(15000);
    await failed(5);
    node.querySelector<HTMLElement>('[data-page-act="retry"]')!.click();
    await vi.advanceTimersByTimeAsync(0);
    loaded(node.querySelector("iframe")!);
    pages.sync();
    expect(node.querySelector<HTMLElement>(".pg-body")!.dataset.state).toBe("ready");
    expect(api.pagesOpen).toHaveBeenCalledTimes(6);
  } finally {
    pages.dispose();
    if (theme === undefined) delete root.dataset.theme; else root.dataset.theme = theme;
    vi.useRealTimers();
  }
});

test("Back keeps the requested revision for the preview even before the read returns", async () => {
  const { thread, frame, pages } = mount();
  await flush();
  openPage(thread, frame);
  let finish!: () => void;
  const url = "http://127.0.0.1:9/p/new";
  vi.mocked(api.pagesOpen).mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ ...opened, rev: 1, url }); }));
  thread.querySelector<HTMLElement>(".pg-card")!.dataset.pageRev = "1";
  pages.sync();
  back().click();
  finish(); await flush();
  expect(thread.querySelector("iframe")?.src).toBe(url);
  loaded(frame);
  pages.sync();
  openPage(thread, frame);
  expect(document.querySelector<HTMLIFrameElement>(".pgv iframe")?.src).toBe(url);
  back().click();
  expect(api.pagesOpen).toHaveBeenCalledTimes(2);
});

test("Back uses a theme replacement already read without reopening the page or accepting its stale frame", async () => {
  const { thread, frame, pages, stage } = mount();
  await flush();
  openPage(thread, frame);
  const root = document.documentElement, theme = root.dataset.theme;
  const url = "http://127.0.0.1:9/p/new?theme=dark";
  try {
    vi.mocked(api.pagesOpen).mockResolvedValueOnce({ ...opened, url });
    root.dataset.theme = "dark";
    pages.sync(); await flush();
    const next = stage.querySelectorAll("iframe")[1]!;
    back().click();
    expect(next.isConnected).toBe(false);
    loaded(next);
    expect(thread.querySelector(".pg-body")?.getAttribute("aria-disabled")).toBe("true");
    expect(frame.src).toBe(url);
    loaded(frame);
    pages.sync();
    expect(api.pagesOpen).toHaveBeenCalledTimes(2);
    expect(api.pagesOpen).toHaveBeenLastCalledWith("p1", "dark");
    expect(pages.shown()).toBeNull();
  } finally {
    pages.dispose();
    if (theme === undefined) delete root.dataset.theme; else root.dataset.theme = theme;
  }
});

test("reopening at once lets the in-flight revision replace the open frame once", async () => {
  const { thread, frame, pages, stage } = mount();
  await flush();
  openPage(thread, frame);
  vi.mocked(api.pagesOpen).mockResolvedValueOnce({ ...opened, rev: 2, title: "Latest" });
  thread.querySelector<HTMLElement>(".pg-card")!.dataset.pageRev = "2";
  pages.sync();
  back().click();
  thread.querySelector<HTMLElement>(".pg-body")!.click();
  await flush();
  const next = stage.querySelectorAll<HTMLIFrameElement>(".pgv iframe")[1]!;
  loaded(next);
  await new Promise(done => requestAnimationFrame(done));
  expect(stage.querySelector(".pgv iframe")).toBe(next);
  back().click();
  pages.sync();
  expect(thread.querySelector("iframe")?.title).toBe("Latest");
  expect(api.pagesOpen).toHaveBeenCalledTimes(2);
});

test.each([false, true])("files dragged onto a page's own frame raise the conversation's drop surface, which takes the drop (opened: %s)", async opened => {
  const { thread, frame, stage, pages } = mount();
  await flush();
  if (opened) openPage(thread, frame);
  const add = vi.fn();
  const drop = mountStageDrop(stage, () => stage.querySelector("textarea")!, add);
  const surface = stage.querySelector<HTMLElement>(".attachment-drop")!;
  const drag = (type: string, files: File[] = []): void => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files } });
    surface.dispatchEvent(event);
  };
  fromFrame(frame, { raphaelPage: 2, type: "drag" });
  window.dispatchEvent(new MessageEvent("message", { data: { raphaelPage: 1, type: "drag" } }));
  expect(surface.hidden).toBe(true);
  vi.useFakeTimers();
  fromFrame(frame, { raphaelPage: 1, type: "drag", files: [new File(["x"], "forged.txt")] });
  expect([surface.hidden, surface.dataset.framed, add.mock.calls.length]).toEqual([false, "", 0]);
  drag("dragenter");
  drag("dragover");
  vi.advanceTimersByTime(5000);
  expect(surface.hidden).toBe(false);
  drag("dragleave");
  expect(surface.hidden).toBe(true);
  fromFrame(frame, { raphaelPage: 1, type: "drag" });
  vi.advanceTimersByTime(600);
  expect(surface.hidden).toBe(true);
  fromFrame(frame, { raphaelPage: 1, type: "drag" });
  drag("dragenter");
  const file = new File(["x"], "a.txt");
  drag("drop", [file]);
  expect([surface.hidden, add.mock.calls]).toEqual([true, [[[file]]]]);
  vi.useRealTimers();
  drop.dispose();
  pages.dispose();
  expect(readFileSync(join(__dirname, "agent.css"), "utf8").replace(/\r\n/g, "\n")).toContain(".attachment-drop[data-framed] { pointer-events: auto; }");
});

test("a link that fails after its card's line is drawn again shows on the card in sight and retries", async () => {
  let refuse!: (error: Error) => void;
  const openLink = vi.spyOn(api, "openExternalUrl").mockReturnValueOnce(new Promise((_, reject) => { refuse = reject; })).mockResolvedValue();
  const { thread, frame, pages } = mount();
  const line = `<li data-key="turn:1">${pageCardsHTML(turn([card]))}</li>`;
  thread.querySelector(".pg-card")!.closest("li")?.setAttribute("data-key", "turn:1");
  const redraw = (): void => { thread.innerHTML = line; pages.sync(); carryCardFailures(thread); };
  thread.classList.add("thread");
  redraw();
  await flush();
  const shown = thread.querySelector("iframe") ?? frame;
  Object.defineProperty(shown, "contentWindow", { value: { postMessage: vi.fn() }, configurable: true });
  focusOn(shown);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
  fromFrame(shown, { raphaelPage: 1, type: "open", url: "https://example.invalid/guide" });
  await vi.waitFor(() => expect(openLink).toHaveBeenCalledTimes(1));
  redraw();
  refuse(new Error("Unavailable"));
  await vi.waitFor(() => expect(thread.querySelector(".card-failure")).not.toBeNull());
  redraw();
  thread.querySelector<HTMLButtonElement>("[data-card-retry]")!.click();
  await vi.waitFor(() => expect(openLink).toHaveBeenCalledTimes(2));
});
