// @vitest-environment happy-dom
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { createLinkPreviews } from "./link-previews";
import { messageTooltip } from "./message-tooltip";
import { closeMenu, openPopover } from "./ui";
import { messagePlainText, ownerMessageHTML, replyContentHTML } from "./message-content";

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

test("a link is a chip in the words: the site's mark, then its words or, bare, its short address", () => {
  const root = thread("看 [Google 帳戶安全通知](https://myaccount.google.com/notifications)，或 https://www.github.com/x/y，或 http://127.0.0.1:5173/tool");
  const [named, bare, local] = chips(root);
  expect(named!.querySelector(".link-name")!.textContent).toBe("Google 帳戶安全通知");
  expect(bare!.querySelector(".link-name")!.textContent).toBe("github.com/x/y");
  expect(bare!.querySelector(".link-mark.logo-mono svg")).not.toBeNull();
  expect(local!.querySelector(".link-name")!.textContent).toBe("127.0.0.1:5173/tool");
  for (const chip of chips(root)) expect(chip.querySelector(".link-mark")).not.toBeNull();
  expect(root.querySelector(".preview-cards, .preview-card")).toBeNull();
});

test.each([
  ["https://app.asana.com/1/180400157951549/project/12193/task/12164", "app.asana.com/project/task"],
  ["https://www.example.com/", "example.com"],
  ["https://example.com/a/b/?q=1#part", "example.com/a/b"],
  ["https://example.com/doc/123e4567-e89b-12d3-a456-426614174000/commit/9fceb02d/added", "example.com/doc/commit/added"],
  ["https://docs.google.com/document/d/1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT1uV/edit", "docs.google.com/document/d/edit"],
  ["https://example.com/a-rather-long-section/another-section/the-page", "example.com/…/the-page"],
  ["https://example.com/a-section/an-extremely-long-name-of-a-page-that-goes-on", "example.com/…/an-extremely-long-name-of-a-pag…"],
  ["https://example.com/%E6%96%87%E4%BB%B6/decade", "example.com/文件/decade"],
  ["http://192.168.1.4/a/123456789", "192.168.1.4/a/123456789"],
])("a bare address %s says %s, is never read on sight and copies whole", (address, words) => {
  const root = thread(address);
  expect(chips(root)[0]!.querySelector(".link-name")!.textContent).toBe(words);
  expect(chips(root)[0]!.hasAttribute("data-link-bare")).toBe(true);
  const fetch = vi.fn();
  createLinkPreviews(root, fetch).sync();
  expect(fetch).not.toHaveBeenCalled();
  expect(messagePlainText(address, true)).toBe(address);
});

test("a page that lands on a sign-in, or has nothing to show, is previewed by its address, and never takes markup", async () => {
  vi.useFakeTimers();
  const root = thread("[mail](https://mail.google.com/mail/u/0/) [odd](https://example.com/a)");
  const fetch = vi.fn(async (url: string) => url.includes("mail")
    ? { url: "https://accounts.google.com/v3/signin/identifier", site: "accounts.google.com", title: "Gmail", description: "Sign in", thumbnail: null }
    : { url, site: "Example", title: "<img onerror=alert(1)>", description: "", thumbnail: null });
  const previews = createLinkPreviews(root, fetch); previews.sync();
  const [mail, odd] = chips(root);
  mail!.dispatchEvent(new Event("pointerover", { bubbles: true }));
  await vi.advanceTimersByTimeAsync(400);
  expect(document.querySelector(".link-hover .preview-title")?.textContent).toBe("mail.google.com/mail/u/0/");
  odd!.dispatchEvent(new Event("pointerover", { bubbles: true }));
  await vi.advanceTimersByTimeAsync(400);
  expect(document.querySelector(".link-hover .preview-title")?.textContent).toBe("<img onerror=alert(1)>");
  expect(document.querySelector(".link-hover [onerror]")).toBeNull();
  expect(odd!.querySelector(".link-name")!.textContent).toBe("odd");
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

test("a pending read draws nothing in a hidden thread, and is reused when shown", async () => {
  vi.useFakeTimers();
  let resolve!: (value: null) => void;
  const fetch = vi.fn(() => new Promise<null>(r => { resolve = r; }));
  const root = thread("https://example.com");
  const previews = createLinkPreviews(root, fetch); previews.sync();
  const point = () => chips(root)[0]!.dispatchEvent(new Event("pointerover", { bubbles: true }));
  point(); await vi.advanceTimersByTimeAsync(400);
  previews.pause(); resolve(null);
  await settle();
  expect(document.querySelector(".link-hover")).toBeNull();
  previews.sync(); point(); await vi.advanceTimersByTimeAsync(400);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(document.querySelector(".link-hover")).not.toBeNull();
  previews.pause();
});

test("a read is kept for one day", async () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  vi.useFakeTimers(); vi.setSystemTime(0);
  const root = thread("");
  const fetch = vi.fn().mockResolvedValue({ url: "https://example.com/", site: "Site", title: "Article", description: "Summary", thumbnail: null });
  const previews = createLinkPreviews(root, fetch);
  const draw = async () => {
    root.innerHTML = replyContentHTML("https://example.com"); previews.sync();
    chips(root)[0]!.dispatchEvent(new Event("pointerover", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(400); await settle();
    root.dispatchEvent(new Event("click"));
  };
  await draw(); expect(fetch).toHaveBeenCalledTimes(1);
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

const sheet = (name: string): string => readFileSync(join(__dirname, name), "utf8").replace(/\r\n/g, "\n");

test("a link's words take the colour around them over one faint line that grows full under the pointer, never under the mark", () => {
  const styles = sheet("styles.css"), agent = sheet("agent.css");
  expect(styles).toContain("--mark-radius: 5px;");
  expect(styles).toContain("\n.message-link { overflow-wrap: anywhere; color: inherit; text-decoration: underline 1px color-mix(in srgb, currentColor 22%, transparent); text-underline-offset: 4px; cursor: pointer; }");
  expect(styles).toContain("\n.message-link:hover { text-decoration-color: currentColor; }");
  expect(agent).toContain("\n.message-link.link-chip, .message-link.link-chip:hover { text-decoration: none; }");
  expect(agent).toContain("\n.link-chip .link-name { text-decoration: underline 1px color-mix(in srgb, currentColor 14%, transparent); text-underline-offset: 4px; }");
  expect(agent).toContain("\n.link-chip:hover .link-name { text-decoration-color: currentColor; }");
  expect(agent).toContain("\n.link-chip { font-weight: var(--weight-medium); }");
  expect(agent).not.toMatch(/\.message-link[^{}]*\{[^}]*var\(--link\)/);
});

test("the mark is a logo of 11 px in a tile of 16 px, the plain glyph quieter than the words", () => {
  const agent = sheet("agent.css");
  expect(agent).toContain('\n.link-chip .link-mark::before { content: ""; position: absolute; top: 50%; left: 0; box-sizing: border-box; width: 16px; height: 16px; margin-top: -8px; border: 1px solid color-mix(in srgb, currentColor 7%, transparent); border-radius: var(--mark-radius); }');
  expect(agent).toContain("\n.link-chip .link-mark > * { position: absolute; top: 50%; left: 2.5px; width: 11px; height: 11px; margin-top: -5.5px; }");
  expect(agent).toContain("\n.link-chip .link-mark > .i { color: var(--text-2); }");
  expect(agent).toContain("\n.link-chip .link-mark.logo-mono[style] { color: var(--brand); }");
});

test("a mail address has no mark and no line until the pointer is on it, in the member's readable colour", () => {
  const root = thread("write [sample@example.com](mailto:sample@example.com)");
  expect(chips(root)[0]!.querySelector(".link-mark")).toBeNull();
  const styles = sheet("styles.css"), agent = sheet("agent.css");
  expect(styles).toContain('\n.message-link:is([href^="mailto:"], [href^="tel:"]) { color: var(--member-accent, var(--link)); text-decoration-color: transparent; }');
  expect(styles).toContain('\n.message-link:is([href^="mailto:"], [href^="tel:"]):hover { text-decoration-color: currentColor; }');
  expect(agent).toContain('\n.link-chip[href^="mailto:"] .link-name { text-decoration-color: transparent; }');
  expect(sheet("owner-bubble.ts")).toContain("light-dark(");
  for (const [file, words] of [["group-chats.ts", "--member-accent:${nameAccent(member)}"], ["room-thread.ts", "--member-accent:${nameAccent(member)}"], ["peer-chat.ts", "--member-accent:${esc(person.accent)}"]] as const) expect(sheet(file)).toContain(words);
  expect(agent).toContain("\n.owner-message .bubble .message-link { color: inherit; text-decoration: underline; text-underline-offset: auto; }");
});

test("product photos wait for proximity and share three guarded preview slots with the day cache", async () => {
  let enter: (entries: Partial<IntersectionObserverEntry>[]) => void;
  const observed = new Set<Element>();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: typeof enter) { enter = callback; }
    observe(node: Element) { observed.add(node); }
    unobserve(node: Element) { observed.delete(node); }
    disconnect() { observed.clear(); }
  });
  const root = thread(Array.from({ length: 5 }, (_, i) => `- [Item](https://example.org/${i}), USD 20`).join("\n"));
  const finish: Array<() => void> = [];
  const fetch = vi.fn((url: string) => new Promise<import("./link-previews").LinkPreview>(resolve => {
    finish.push(() => resolve({ url, title: "Photo", site: "", description: "", thumbnail: url.endsWith("1") ? "https://example.org/photo" : "data:image/png;base64,cG5n" }));
  }));
  const previews = createLinkPreviews(root, fetch);
  previews.photos(false);
  previews.sync();
  expect(observed.size).toBe(0);
  previews.photos(true);
  expect(observed.size).toBe(5);
  await settle();
  expect(fetch).not.toHaveBeenCalled();
  enter!([...observed].map(target => ({ target, isIntersecting: true })));
  await settle();
  expect(fetch).toHaveBeenCalledTimes(3);
  finish.splice(0).forEach(done => done());
  await settle();
  expect(fetch).toHaveBeenCalledTimes(5);
  finish.splice(0).forEach(done => done());
  await settle();
  expect(root.querySelectorAll(".shop-photo img")).toHaveLength(4);
  expect(root.querySelectorAll(".shop-photo")).toHaveLength(5);
  root.querySelectorAll("img").forEach(img => img.remove());
  previews.sync();
  enter!([...observed].map(target => ({ target, isIntersecting: true })));
  await settle();
  expect(fetch).toHaveBeenCalledTimes(5);
  expect(root.querySelectorAll(".shop-photo img")).toHaveLength(4);
  previews.pause();
});
