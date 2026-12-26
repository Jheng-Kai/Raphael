// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { beforeEach, expect, test, vi } from "vitest";
import { setLocale } from "./i18n";
import { menuReactionsHTML, mountMessageMetadata, ownReaction, reactionControlHTML, reactionRowHTML, withReactions } from "./message-metadata";
import { withFilesHTML } from "./timeline";
import { closeMenu } from "./ui";

beforeEach(() => { closeMenu(); document.body.innerHTML = ""; setLocale("en"); });
const flush = async (): Promise<void> => { for (let i=0;i<8;i++) await Promise.resolve(); };

test("the react button opens the quick bar, a reaction only updates its message while decision cards remain untouched", async () => {
  const host = document.createElement("section"); document.body.append(host);
  host.innerHTML = `<div class="chat-message"><div class="message-actions">${reactionControlHTML()}</div>${reactionRowHTML(["👍"])}</div><button data-permission>Approve</button><input data-question value="Unanswered"><textarea data-draft>Unsent</textarea>`;
  const react = vi.fn().mockResolvedValue({ok:true}), refresh = vi.fn(), fail = vi.fn();
  const unmount = mountMessageMetadata(host, () => ({reactions:["👍"],react}), refresh, fail);
  host.querySelector<HTMLButtonElement>('[data-act="react-message"]')!.click();
  const bar = document.querySelector<HTMLElement>("#app-popover.reaction-bar")!;
  const trigger = host.querySelector('[data-act="react-message"]')!;
  expect(trigger.hasAttribute("aria-haspopup")).toBe(false);
  expect(trigger.getAttribute("aria-controls")).toBe(bar.id);
  expect(bar.getAttribute("role")).toBe("group");
  expect(bar.getAttribute("aria-label")).toBeTruthy();
  bar.querySelector("button")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  expect(document.activeElement).toBe(bar.querySelector('[data-quick="+"]'));
  expect([...bar.querySelectorAll<HTMLElement>("[data-quick]")].map(b => b.dataset.quick)).toEqual(["👍", "😂", "👎", "❤️", "🎉", "+"]);
  expect(bar.querySelector('[data-quick="👍"]')!.getAttribute("aria-pressed")).toBe("true");
  bar.querySelector<HTMLButtonElement>('[data-quick="🎉"]')!.click(); await flush();
  expect(react).toHaveBeenCalledExactlyOnceWith("🎉",true);
  expect(document.querySelector("#app-popover")).toBeNull();
  expect(refresh).toHaveBeenCalledOnce(); expect(fail).not.toHaveBeenCalled();
  expect(host.querySelector<HTMLInputElement>('[data-question]')!.value).toBe("Unanswered");
  expect(host.querySelector<HTMLTextAreaElement>('[data-draft]')!.value).toBe("Unsent");
  host.querySelector<HTMLButtonElement>('[data-reaction="👍"]')!.click(); await flush();
  expect(host.querySelector('[data-reaction="👍"]')?.getAttribute("aria-pressed")).toBe("true");
  expect(host.querySelector('[data-reaction="👍"]')?.getAttribute("aria-label")).toBe("Reaction 👍");
  expect(react).toHaveBeenLastCalledWith("👍",false);
  unmount();
});

test("any emoji a message has shows as its one chip, and an older message that carries several shows only the newest", () => {
  const row = document.createElement("div");
  row.innerHTML = reactionRowHTML(["👨‍👩‍👧"]);
  expect([...row.querySelectorAll<HTMLElement>("[data-reaction]")].map(chip => chip.dataset.reaction)).toEqual(["👨‍👩‍👧"]);
  row.innerHTML = reactionRowHTML(["✓", "🎉", "👍"]);
  expect([...row.querySelectorAll<HTMLElement>("[data-reaction]")].map(chip => chip.dataset.reaction)).toEqual(["👍"]);
  expect(reactionRowHTML([])).toBe("");
  expect(ownReaction(undefined)).toEqual([]);
  expect(ownReaction(["✓", "🎉"])).toEqual(["🎉"]);
});

test("one reaction per message: another emoji replaces the one given, the same again takes it back, and only the newest of an older list is pressed", async () => {
  const host = document.createElement("section"); document.body.append(host);
  host.innerHTML = `<div class="chat-message"><div class="message-actions">${reactionControlHTML()}</div></div>`;
  const react = vi.fn().mockResolvedValue({ok:true});
  const unmount = mountMessageMetadata(host, () => ({reactions:["👍","❤️"],react}), vi.fn(), vi.fn());
  host.querySelector<HTMLButtonElement>('[data-act="react-message"]')!.click();
  const bar = document.querySelector<HTMLElement>("#app-popover.reaction-bar")!;
  expect([...bar.querySelectorAll<HTMLElement>("[aria-pressed='true']")].map(b => b.dataset.quick)).toEqual(["❤️"]);
  bar.querySelector<HTMLButtonElement>('[data-quick="😂"]')!.click(); await flush();
  expect(react).toHaveBeenLastCalledWith("😂", true);
  host.querySelector<HTMLButtonElement>('[data-act="react-message"]')!.click();
  document.querySelector<HTMLButtonElement>('#app-popover [data-quick="❤️"]')!.click(); await flush();
  expect(react).toHaveBeenLastCalledWith("❤️", false);
  host.querySelector<HTMLButtonElement>('[data-act="react-message"]')!.click();
  document.querySelector<HTMLButtonElement>('#app-popover [data-quick="👍"]')!.click(); await flush();
  expect(react).toHaveBeenLastCalledWith("👍", true);
  expect(menuReactionsHTML(["👍", "👎"]).match(/aria-pressed="true"/g)).toHaveLength(1);
  unmount();
});

test("reactions are drawn inside the first bubble, so what follows it never takes them from it", () => {
  const sibling = (html: string): Element[] => { const host = document.createElement("div"); host.innerHTML = html; return [...host.children]; };
  const reply = sibling(withReactions('<div class="ans"><div class="message-text">Expired</div></div><div class="turn-signin"><button>Sign in</button></div>', ["👎"]));
  expect(reply.map(part => part.className)).toEqual(["ans", "turn-signin"]);
  expect([...reply[0].children].map(part => part.className)).toEqual(["message-reactions", "message-text"]);
  expect(reply[1].querySelector(".message-reactions")).toBeNull();
  const owner = sibling(withReactions('<div class="owner-content"><div class="me-files"></div><div class="bubble"><div class="message-quote"></div><div class="message-text">Hi</div></div></div>', ["🎉"]));
  expect(owner[0].querySelector(".bubble > .message-reactions")?.querySelectorAll("[data-reaction]")).toHaveLength(1);
  expect(owner[0].querySelector(".me-files .message-reactions")).toBeNull();
  const card = sibling(withReactions('<section class="rich-block"></section>', ["👍"]));
  expect(card.map(part => part.className)).toEqual(["rich-block", "message-reactions"]);
  expect(withReactions('<div class="ans-x"></div>', ["👍"])).toBe('<div class="ans-x"></div>' + reactionRowHTML(["👍"]));
  expect(withReactions('<div class="ans"></div>', [])).toBe('<div class="ans"></div>');
  expect(withReactions('<div class="ans"></div>', undefined)).toBe('<div class="ans"></div>');
});

test("a reaction keeps its own room: it covers no quote, file or bubble above it, and the buttons beside its bubble begin past it", () => {
  const css = readFileSync("src/main/agent.css", "utf8"), space = (name: string): number => Number(new RegExp(`--sp-${name}: (\\d+)px;`).exec(readFileSync("src/main/styles.css", "utf8"))![1]);
  const [, over, out] = /\.message-reactions \{[^}]*top: -(\d+)px; inset-inline-end: -(\d+)px;/.exec(css)!.map(Number);
  expect([over, out]).toEqual([21, 15]);
  expect(css).toMatch(/\.message-reactions \.btn\.reaction \{[^}]*width: 30px; height: 30px;/);
  expect(css).toContain(`.owner-message .message-reactions { inset-inline: -${out}px auto; }`);
  expect(css).toContain(`.ans-line:has(> .ans > .message-reactions) > .message-actions { margin-inline-start: calc(${out}px - var(--sp-1)); }`);
  expect(css).toContain(`.owner-message:has(.bubble > .message-reactions) > .message-actions { padding-inline-end: ${out}px; }`);
  const room = "calc(var(--sp-5) - var(--sp-1))";
  expect(space("5")).toBeGreaterThanOrEqual(over! + 3);
  expect(css).toContain(":is(.chat-message > .message-quote:has(+ :not(.owner-content) .message-reactions), .chat-message:has(> .message-reactions) > .message-quote) { margin-block-end: var(--sp-5); }");
  expect(css).toContain(".owner-content:has(> .me-files + .bubble > .message-reactions) { gap: var(--sp-5); }");
  expect(css).toContain(`:is(.chat-message + .chat-message, [data-seq] + [data-seq] > .chat-message, .tn.is-owner-only + .tn > .me:first-child > .chat-message):not(:has(> .message-quote, > .owner-content > .me-files + .bubble)):has(.message-reactions) { margin-top: ${room}; }`);
});

test("the reaction of a message that is only files stands on the corner of its first file, not on the quote above or beside the card", () => {
  const files = '<div class="message-quote"></div><div class="owner-content"><div class="me-files"><button class="me-file"></button><button class="me-file"></button></div></div>';
  const message = document.createElement("div");
  message.className = "chat-message owner-message";
  message.innerHTML = withReactions(files, ["👍"]);
  document.body.append(message);
  const css = readFileSync("src/main/agent.css", "utf8");
  const rule = (body: string): string => new RegExp(`\\n([^\\n{]+) \\{ ${body.replace(/[()]/g, "\\$&")}`).exec(css)![1]!;
  expect([...document.querySelectorAll(rule("anchor-name: --first-file;"))]).toEqual([message.querySelector(".me-file")]);
  expect(message.matches(rule("anchor-scope: --first-file;"))).toBe(true);
  expect(message.lastElementChild!.matches(rule("grid-area: auto; position-anchor: --first-file; top: calc(anchor(top) - 21px); right: calc(anchor(right) - 15px);"))).toBe(true);
  expect(message.lastElementChild!.matches(rule("right: auto; left: calc(anchor(left) - 15px);"))).toBe(true);
  message.remove();
});

test("the reaction of a message that is one picture without words stands on the picture itself, not on the grid around it", () => {
  const file = (name: string, mime: string) => ({ id: `${"a".repeat(32)}.${name.split(".")[1]}`, name, mime, size: 1 });
  const css = readFileSync("src/main/agent.css", "utf8").replace(/\r\n/g, "\n");
  const anchored = new RegExp("\\n([^\\n{]+) \\{ anchor-name: --first-file;").exec(css)![1]!;
  const corner = (files: ReturnType<typeof file>[]): Element[] => {
    document.body.innerHTML = `<div class="chat-message owner-message">${withReactions(withFilesHTML(files, ""), ["👍"])}</div>`;
    return [...document.querySelectorAll(anchored)];
  };
  expect(corner([file("a.png", "image/png")]).map(node => node.className)).toEqual(["me-file attachment-image"]);
  expect(corner([file("a.png", "image/png"), file("b.png", "image/png")]).map(node => node.className)).toEqual(["me-file attachment-image"]);
  expect(corner([file("a.mp4", "video/mp4"), file("b.mp4", "video/mp4")]).map(node => node.className)).toEqual(["attachment-grid is-multiple"]);
});

test("a reaction on a reply wrapped by its message number keeps the same clear distance after a card as after a bubble", () => {
  const css = readFileSync("src/main/agent.css", "utf8").replace(/\r\n/g, "\n");
  const clear = [...css.matchAll(/\n([^\n{]+):not\(:has\(> \.message-quote, > \.owner-content > \.me-files \+ \.bubble\)\):has\(\.message-reactions\) \{ margin-top: calc\(var\(--sp-5\) - var\(--sp-1\)\); \}/g)].map(match => match[1]!);
  const bubble = `<div class="chat-message">${withReactions('<div class="ans"></div>', ["👍"])}</div>`;
  for (const before of ['<section class="conversation-card"></section>', `<div data-seq="1">${bubble}</div>`]) {
    document.body.innerHTML = `<div class="ra-body">${before}<div data-seq="2">${bubble}</div></div>`;
    const after = document.querySelector('[data-seq="2"] > .chat-message')!;
    expect(clear.some(selector => after.matches(selector)), before).toBe(true);
  }
});

test("member reactions have names and never take over the personal toggle", () => {
  document.body.innerHTML = withReactions("Thanks", ["❤️"], [1,2].map(member_id => ({ member_id, name: String(member_id), emoji: "👍" })));
  expect(document.querySelectorAll("[data-reaction]")).toHaveLength(1);
  expect(document.querySelector("[role=img]")?.textContent).toBe("👍 2");
  expect(document.querySelector("[role=img]")?.getAttribute("aria-label")).toContain("1, 2");
});
