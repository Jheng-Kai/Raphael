// @vitest-environment happy-dom
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { createLinkPreviews } from "./link-previews";
import { messageTooltip } from "./message-tooltip";
import { closeMenu, openPopover } from "./ui";
import { ownerMessageHTML, replyContentHTML } from "./message-content";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); document.body.innerHTML = ""; });
const settle = async (): Promise<void> => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
const thread = (text: string): HTMLElement => {
  const root = document.createElement("div"); document.body.append(root);
  root.getBoundingClientRect = () => ({ top: 0, bottom: 800 }) as DOMRect;
  root.innerHTML = replyContentHTML(text);
  for (const chip of root.querySelectorAll<HTMLElement>("a.link-chip")) chip.getBoundingClientRect = () => ({ top: 10, bottom: 30, left: 20, right: 120 }) as DOMRect;
  return root;
};
const chips = (root: ParentNode): HTMLElement[] => [...root.querySelectorAll<HTMLElement>("a.link-chip")];

test("a link is a chip in the words: the site's mark, then its words or, bare, its site", () => {
  const root = thread("看 [Google 帳戶安全通知](https://myaccount.google.com/notifications)，或 https://www.github.com/x/y，或 http://127.0.0.1:5173/tool");
  const [named, bare, local] = chips(root);
  expect(named!.querySelector(".link-name")!.textContent).toBe("Google 帳戶安全通知");
  expect(named!.hasAttribute("data-link-title")).toBe(false);
  expect(bare!.querySelector(".link-name")!.textContent).toBe("github.com");
  expect(bare!.querySelector(".link-mark.logo-mono svg")).not.toBeNull();
  expect(bare!.hasAttribute("data-link-title")).toBe(true);
  expect(local!.querySelector(".link-name")!.textContent).toBe("127.0.0.1:5173/tool");
  expect(local!.hasAttribute("data-link-title")).toBe(false);
  for (const chip of chips(root)) expect(chip.querySelector(".link-mark")).not.toBeNull();
  expect(root.querySelector(".preview-cards, .preview-card")).toBeNull();
});

test("a bare address says its page's title once read near the reader, shares cached reads and never takes markup from the page", async () => {
  let observe!: IntersectionObserverCallback;
  const watched: Element[] = [];
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: IntersectionObserverCallback) { observe = callback; }
    observe(el: Element) { watched.push(el); }
    unobserve() {} disconnect() {}
  });
  const root = thread("https://example.com/a and https://example.com/a#part and [named](https://example.com/b)");
  const fetch = vi.fn().mockResolvedValue({ url: "https://example.com/a", title: "<img onerror=alert(1)>", site: "Example", description: "A story", thumbnail: null });
  const previews = createLinkPreviews(root, fetch);
  previews.sync(); expect(fetch).not.toHaveBeenCalled(); expect(watched).toHaveLength(2);
  const first = chips(root)[0]!, html = root.innerHTML;
  observe([{ target: first, isIntersecting: true } as unknown as IntersectionObserverEntry], {} as IntersectionObserver);
  await settle();
  expect(fetch).toHaveBeenCalledExactlyOnceWith("https://example.com/a");
  expect(first.querySelector(".link-name")!.textContent).toBe("<img onerror=alert(1)>");
  expect(first.querySelector("img,[onerror]")).toBeNull();
  root.innerHTML = html; previews.sync();
  expect(chips(root)[0]!.dataset.linkState).toBe("ready");
  expect(chips(root)[1]!.querySelector(".link-name")!.textContent).toBe("<img onerror=alert(1)>");
  expect(fetch).toHaveBeenCalledTimes(1);
  previews.pause();
});

test("a link that lands on a sign-in page, or a page with nothing to show, keeps its site", async () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  const root = thread("https://mail.google.com/mail/u/0/ https://unreadable.example/status/1");
  const fetch = vi.fn(async (url: string) => url.includes("mail")
    ? { url: "https://accounts.google.com/v3/signin/identifier", site: "accounts.google.com", title: "Gmail", description: "Sign in", thumbnail: null }
    : { url, site: "unreadable.example", title: "", description: "", thumbnail: null });
  const previews = createLinkPreviews(root, fetch); previews.sync(); await settle();
  const [mail, other] = chips(root);
  expect(mail!.querySelector(".link-name")!.textContent).toBe("mail.google.com");
  expect(mail!.dataset.linkState).toBe("unavailable");
  expect(other!.querySelector(".link-name")!.textContent).toBe("unreadable.example");
  previews.pause();
});

test("the page's preview shows under the pointer after a moment, only bounded pictures, and goes with the pointer or Escape", async () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  vi.useFakeTimers();
  const root = thread("[Article](https://example.com/a) [Other](https://example.com/b)");
  const fetch = vi.fn(async (url: string) => ({ url, site: "Example", title: "Article", description: "Summary", thumbnail: url.endsWith("a") ? "data:image/png;base64,cG5n" : "https://remote.example/x.png" }));
  const previews = createLinkPreviews(root, fetch); previews.sync();
  const [a, b] = chips(root);
  a!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  expect(document.querySelector(".link-hover")).toBeNull();
  await vi.advanceTimersByTimeAsync(400);
  const card = document.querySelector<HTMLElement>(".link-hover")!;
  expect(card.getAttribute("role")).toBe("tooltip");
  expect(card.textContent).toContain("Summary");
  expect(card.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,cG5n");
  a!.dispatchEvent(new PointerEvent("pointerout", { bubbles: true }));
  expect(document.querySelector(".link-hover")).toBeNull();
  b!.setAttribute("aria-describedby", "context");
  b!.focus();
  await vi.advanceTimersByTimeAsync(400);
  const preview = document.querySelector<HTMLElement>(".link-hover")!;
  expect(preview.id).toBeTruthy();
  expect(b!.getAttribute("aria-describedby")).toBe("context " + preview.id);
  expect(document.querySelector(".link-hover img")).toBeNull();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(document.querySelector(".link-hover")).toBeNull();
  expect(b!.getAttribute("aria-describedby")).toBe("context");
  previews.pause();
});

test("a link in the owner's bubble reads its page only when the pointer rests on it, never on sight or focus", async () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  vi.useFakeTimers();
  const root = document.createElement("div"); document.body.append(root);
  root.getBoundingClientRect = () => ({ top: 0, bottom: 800 }) as DOMRect;
  root.innerHTML = ownerMessageHTML("https://example.com/a and [b](https://example.com/b)", "", []);
  const fetch = vi.fn(async (url: string) => ({ url, site: "Example", title: "Article", description: "Summary", thumbnail: null }));
  const previews = createLinkPreviews(root, fetch); previews.sync();
  const [a] = [...root.querySelectorAll<HTMLElement>("a.message-link")];
  a!.dispatchEvent(new Event("focusin", { bubbles: true }));
  await vi.advanceTimersByTimeAsync(1000);
  expect(fetch).not.toHaveBeenCalled();
  a!.dispatchEvent(new Event("pointerover", { bubbles: true }));
  await vi.advanceTimersByTimeAsync(1000);
  expect(fetch).toHaveBeenCalledExactlyOnceWith("https://example.com/a");
  expect(document.querySelector(".link-hover .preview-title")?.textContent).toBe("Article");
  expect(a!.textContent).toBe("https://example.com/a");
  previews.pause();
});

test("a pending read cannot change a hidden or replaced thread, and is reused when shown", async () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  let resolve!: (value: null) => void;
  const fetch = vi.fn(() => new Promise<null>(r => { resolve = r; }));
  const root = thread("https://example.com");
  const previews = createLinkPreviews(root, fetch); previews.sync(); await Promise.resolve();
  previews.pause(); resolve(null);
  await settle();
  expect(root.querySelector("[data-link-loaded]")).toBeNull();
  previews.sync(); expect(fetch).toHaveBeenCalledTimes(1);
  expect(root.querySelector("[data-link-state='unavailable']")).not.toBeNull();
});

test("a read is kept for one day", async () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  vi.useFakeTimers(); vi.setSystemTime(0);
  const root = thread("");
  const fetch = vi.fn().mockResolvedValue({ url: "https://example.com/", site: "Site", title: "Article", description: "Summary", thumbnail: null });
  const previews = createLinkPreviews(root, fetch);
  const draw = async () => { root.innerHTML = replyContentHTML("https://example.com"); previews.sync(); await settle(); };
  await draw(); expect(root.querySelector(".link-name")!.textContent).toBe("Article");
  vi.setSystemTime(86399_000); await draw(); expect(fetch).toHaveBeenCalledTimes(1);
  vi.setSystemTime(86401_000); await draw(); expect(fetch).toHaveBeenCalledTimes(2);
  previews.pause();
});

test("a tooltip or popover replaces a link preview before, during and after its read", async () => {
  vi.useFakeTimers();
  const root = thread("[Article](https://example.com/a)");
  const control = document.createElement("button"), link = chips(root)[0]!;
  control.dataset.tooltip = "Copy"; root.append(control);
  messageTooltip(root);
  let finish!: (value: null) => void;
  const fetch = vi.fn(() => new Promise<null>(resolve => { finish = resolve; }));
  const previews = createLinkPreviews(root, fetch); previews.sync();
  const point = (target: Element) => target.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  const open = () => openPopover(control, "", { role: "dialog", className: "menu" });
  const tips = () => [...document.querySelectorAll('[role="tooltip"]:not([hidden])')].map(el => el.className);
  try {
    point(link); await vi.advanceTimersByTimeAsync(200); open(); closeMenu();
    await vi.advanceTimersByTimeAsync(400);
    expect(fetch).not.toHaveBeenCalled();
    point(link); await vi.advanceTimersByTimeAsync(350);
    expect(fetch).toHaveBeenCalledOnce();
    point(control); finish(null); await settle();
    expect(tips()).toEqual(["message-tooltip"]);
    point(link); await vi.advanceTimersByTimeAsync(350);
    expect(tips()).toEqual(["link-hover"]);
    open();
    expect(tips()).toEqual([]);
    point(link); await vi.advanceTimersByTimeAsync(400);
    expect(tips()).toEqual([]);
  } finally { previews.pause(); closeMenu(); }
});

test("a link in a reply is in the link colour with a thin underline that grows full under the pointer", () => {
  const css = readFileSync(join(__dirname, "agent.css"), "utf8");
  expect(css).toContain("\n:is(.ans, .message-details, .message-table) .message-link { color: var(--link); text-decoration: underline 1px color-mix(in srgb, currentColor 35%, transparent); text-underline-offset: 3px; }");
  expect(css).toContain("\n:is(.ans, .message-details, .message-table) .message-link:hover { text-decoration-color: currentColor; }");
  expect(css).toContain("\n.link-chip .link-mark { display: inline-flex; vertical-align: -3px; margin-inline-end: var(--sp-1); color: inherit; }");
  expect(css).toContain("\n.link-chip .link-mark.logo-mono[style] { color: var(--brand); }");
});
