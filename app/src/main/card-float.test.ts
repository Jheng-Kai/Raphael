// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { core } from "./api";
import { cardAttempt, cardCloseHTML, cardFailure, cardHTML, carryCardFailures } from "./card";
import { mountCardFloat, waitingCard } from "./card-float";
import { setLocale } from "./i18n";
import { memberColor, ownerBubble } from "./owner-bubble";

vi.mock("./api", () => ({ core: vi.fn(async () => ({})) }));

let watched: Element[] = [];
let margin: string | undefined;
let callback: ((entries: { isIntersecting: boolean; target: Element }[]) => void) | null = null;
class FakeObserver {
  constructor(fn: typeof callback, options: IntersectionObserverInit) { callback = fn; margin = options.rootMargin; }
  observe(target: Element) { watched.push(target); }
  unobserve(target: Element) { watched = watched.filter(other => other !== target); }
  disconnect() { watched = []; }
}
const sight = (visible: boolean) => callback?.(watched.map(target => ({ isIntersecting: visible, target })));
const frame = () => new Promise(resolve => setTimeout(resolve, 20));

const card = (status: string) =>
  `<li><section class="conversation-card"><header class="card-head"><div class="card-heading"><b class="card-title">儲存金鑰</b></div>` +
  `<span class="card-status is-${status}"></span></header><input data-secret-input="1"></section></li>`;

beforeEach(() => {
  setLocale("zh-TW");
  vi.clearAllMocks();
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false })));
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0));
  watched = []; callback = null;
});
afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

function mount(html: string, member = { id: 1, avatar: "slime:color:lime" }) {
  document.body.innerHTML = `<div class="ra-stage"><div class="ra-scroll"><div class="ra-col"><ol class="thread">${html}</ol></div></div></div>`;
  const stage = document.querySelector<HTMLElement>(".ra-stage")!, thread = document.querySelector<HTMLElement>(".thread")!;
  const float = mountCardFloat({ stage, scroller: document.querySelector<HTMLElement>(".ra-scroll")!, thread, memberOfCard: () => member });
  return { stage, thread, float, pill: stage.querySelector<HTMLElement>(".card-float")! };
}

test("the pill watches only the readable area as the header and dock change", async () => {
  const { stage, float, pill } = mount(card("waiting"));
  const scroll = stage.querySelector<HTMLElement>(".ra-scroll")!;
  scroll.getBoundingClientRect = () => new DOMRect(0, 20, 600, 500);
  scroll.style.scrollPaddingTop = "104px";
  scroll.style.scrollPaddingBottom = "106px";
  float.sync();
  await frame();
  expect(margin).toBe("-104px 0px -106px 0px");
  const stale = callback;
  scroll.style.scrollPaddingTop = "12px";
  scroll.style.scrollPaddingBottom = "172px";
  float.sync();
  await frame();
  expect(margin).toBe("-12px 0px -172px 0px");
  sight(false);
  stale?.(watched.map(target => ({ target, isIntersecting: true })));
  expect(pill.hidden).toBe(false);
  sight(true);
  expect(pill.hidden).toBe(true);
});

test("a waiting card scrolled out of sight is named by a pill at the top, and a press stands the card itself over the thread", async () => {
  const { pill, thread } = mount(`<li>reply</li>${card("waiting")}<li>later</li>`);
  expect(pill.hidden).toBe(true);
  sight(false);
  expect(pill.hidden).toBe(false);
  expect(pill.querySelector(".card-float-title")!.textContent).toBe("儲存金鑰");
  expect(pill.querySelector(".card-float-back")!.getAttribute("aria-label")).toBe("回到原位");
  const open = pill.querySelector<HTMLElement>(".card-float-open")!;
  open.click();
  const shown = thread.querySelector<HTMLElement>(".conversation-card")!;
  expect(shown.classList.contains("is-floating")).toBe(true);
  expect(shown.previousElementSibling?.classList.contains("card-float-place")).toBe(true);
  expect(thread.contains(shown) && shown.querySelector("[data-secret-input]")).toBeTruthy();
  expect(open.getAttribute("aria-expanded")).toBe("true");
  open.click();
  expect(shown.classList.contains("is-floating")).toBe(false);
  expect(thread.querySelector(".card-float-place")).toBeNull();
});

test("lifting a card leaves its exact box and margins in the thread and none on the floating card", () => {
  const { thread, pill } = mount(card("waiting"));
  const shown = thread.querySelector<HTMLElement>(".conversation-card")!;
  shown.style.marginTop = "8px";
  shown.style.marginBottom = "3.5px";
  shown.getBoundingClientRect = () => new DOMRect(56, -270, 420.75, 181.375);
  pill.getBoundingClientRect = () => new DOMRect(200, 68, 120, 40.5);
  sight(false);
  const open = pill.querySelector<HTMLElement>(".card-float-open")!;
  open.click();
  const place = thread.querySelector<HTMLElement>(".card-float-place")!;
  expect([place.style.height, place.style.width]).toEqual(["181.375px", "420.75px"]);
  expect([place.style.marginTop, place.style.marginBottom]).toEqual(["8px", "3.5px"]);
  expect([shown.style.marginTop, shown.style.marginBottom]).toEqual(["0px", "0px"]);
  expect(shown.style.getPropertyValue("--float-top")).toBe("116.5px");
  open.click();
  expect([shown.style.marginTop, shown.style.marginBottom]).toEqual(["8px", "3.5px"]);
  expect(shown.style.marginLeft).toBe("");
});

test.each([
  { id: 1, avatar: "slime:color:gold" },
  { id: 2, avatar: "slime:violet-plain" },
  { id: 0, avatar: "slime:color:yellow" },
])("the pill wears the fill and the words of that member's own bubbles, with no warning dot: member %j", member => {
  const { pill } = mount(card("waiting"), member);
  sight(false);
  const bubble = ownerBubble(memberColor(member));
  expect(pill.style.getPropertyValue("--card-float-fill")).toBe(bubble.fill);
  expect(pill.dataset.words).toBe(bubble.words);
  expect(pill.querySelector(".card-float-dot")).toBeNull();
});

test("the pill's words are the owner bubble's white or near black, and a press shades away from them", () => {
  const css = readFileSync(join(__dirname, "card.css"), "utf8");
  expect(css).toMatch(/\.card-float \{[^}]*--card-float-ink: var\(--on-tint-light\); --card-float-shade: var\(--on-tint-dark\); \}/);
  expect(css).toMatch(/\.card-float\[data-words="dark"\] \{ --card-float-ink: var\(--on-tint-dark\); --card-float-shade: var\(--on-tint-light\); \}/);
  expect(css).toMatch(/\.card-float \.btn:hover:not\(:disabled\) \{ background: color-mix\(in srgb, var\(--card-float-shade\) 16%, transparent\); \}/);
  expect(css).toMatch(/\.card-float \.btn:active:not\(:disabled\) \{ background: color-mix\(in srgb, var\(--card-float-shade\) 24%, transparent\); \}/);
});

test("the pill stands one gap below whatever hangs over the thread: the top row, Raphael's tabs, the search box", () => {
  const css = readFileSync(join(__dirname, "card.css"), "utf8");
  expect(css).toMatch(/\.card-float \{[^}]*top: calc\(var\(--row-lead, var\(--pa-top\)\) \+ var\(--find-room, 0px\) \+ var\(--sp-2\)\)/);
  expect(readFileSync(join(__dirname, "members.css"), "utf8")).toMatch(/\.mb-chat \{[^}]*--row-lead: calc\(var\(--pa-top\) \+ var\(--row-hang\)\)/);
});

const cancellableCard = () => `<li>${cardHTML({ title: "Save a key", status: "waiting", close: cardCloseHTML("key") })}</li>`;

test("the floating card's close collapses it without sending a cancel and leaves the pill and card waiting", () => {
  const { pill, thread } = mount(cancellableCard());
  const shown = thread.querySelector<HTMLElement>(".conversation-card")!;
  const close = shown.querySelector<HTMLButtonElement>(".card-close")!;
  const open = pill.querySelector<HTMLButtonElement>(".card-float-open")!;
  sight(false);
  open.click();
  close.querySelector("svg")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  expect(shown.classList.contains("is-floating")).toBe(false);
  expect(thread.querySelector(".card-float-place")).toBeNull();
  expect(open.getAttribute("aria-expanded")).toBe("false");
  expect(pill.hidden).toBe(false);
  expect(waitingCard(shown)).toBe(true);
  expect(close.disabled).toBe(false);
  expect(core).not.toHaveBeenCalled();
});

test("the close is named collapse while floating and cancels as before back in the thread", () => {
  const { pill, thread } = mount(cancellableCard());
  const close = thread.querySelector<HTMLButtonElement>(".card-close")!;
  expect(close.getAttribute("aria-label")).toBe("取消");
  sight(false);
  pill.querySelector<HTMLButtonElement>(".card-float-open")!.click();
  expect(close.getAttribute("aria-label")).toBe("收起");
  expect(close.title).toBe("收起");
  close.click();
  sight(true);
  expect(close.getAttribute("aria-label")).toBe("取消");
  expect(close.title).toBe("取消");
  close.click();
  expect(core).toHaveBeenCalledExactlyOnceWith("integrations.card_close", { id: "key" });
});

test("the pill pops once per waiting card when motion is allowed", async () => {
  const { pill, thread } = mount(card("waiting"));
  const animate = pill.animate = vi.fn();
  sight(false);
  sight(true);
  sight(false);
  expect(animate).toHaveBeenCalledTimes(1);
  thread.insertAdjacentHTML("beforeend", card("waiting"));
  await frame();
  sight(false);
  expect(animate).toHaveBeenCalledTimes(2);
  thread.lastElementChild!.remove();
  await frame();
  sight(false);
  expect(animate).toHaveBeenCalledTimes(2);
});

test("the pill appears without a pop under reduced motion", () => {
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true })));
  const { pill } = mount(card("waiting"));
  const animate = pill.animate = vi.fn();
  sight(false);
  expect(pill.hidden).toBe(false);
  expect(animate).not.toHaveBeenCalled();
});

test("redrawing the same waiting card does not replay its pop", async () => {
  const { pill, thread } = mount(cancellableCard());
  const animate = pill.animate = vi.fn();
  sight(false);
  thread.innerHTML = cancellableCard();
  await frame();
  sight(false);
  expect(pill.hidden).toBe(false);
  expect(animate).toHaveBeenCalledTimes(1);
});

test("回到原位 scrolls back to the card where it was born and marks it for a moment, back in sight the pill goes", async () => {
  const { pill, thread } = mount(card("waiting"));
  const shown = thread.querySelector<HTMLElement>(".conversation-card")!;
  shown.scrollIntoView = vi.fn();
  sight(false);
  pill.querySelector<HTMLElement>(".card-float-open")!.click();
  pill.querySelector<HTMLElement>(".card-float-back")!.click();
  expect(shown.scrollIntoView).toHaveBeenCalledWith({ block: "center" });
  expect(shown.classList.contains("is-floating")).toBe(false);
  expect(shown.classList.contains("is-flash")).toBe(true);
  sight(true);
  expect(pill.hidden).toBe(true);
});

test("an answered card takes its pill away, and a card that waits for nothing never floats", async () => {
  const { pill, thread, float } = mount(card("waiting"));
  sight(false);
  expect(pill.hidden).toBe(false);
  thread.querySelector(".card-status")!.setAttribute("class", "card-status is-done");
  float.sync();
  await frame();
  expect(pill.hidden).toBe(true);
  const done = mount(card("done"));
  sight(false);
  expect(done.pill.hidden).toBe(true);
});

test("a waiting question leaves no pill, since its own row names it, while the waiting card before it keeps one", async () => {
  const question = `<li><section class="conversation-card" data-owner-question="q1" data-owner-kind="ask_owner" data-card-state="asked"><header class="card-head"><b class="card-title">要哪一天？</b><span class="card-status is-waiting"></span></header></section></li>`;
  const only = mount(question);
  sight(false);
  expect(only.pill.hidden).toBe(true);
  const { pill, thread, float } = mount(`${card("waiting")}${question}`);
  sight(false);
  expect(pill.hidden).toBe(false);
  expect(pill.querySelector(".card-float-title")!.textContent).toBe("儲存金鑰");
  thread.querySelector("[data-owner-kind]")!.setAttribute("data-owner-kind", "show_page");
  float.sync();
  await frame();
  sight(false);
  expect(pill.querySelector(".card-float-title")!.textContent).toBe("要哪一天？");
});

test("the floating card stands centred under the pill, as wide as it was, and never past the conversation's edge", () => {
  const { pill, stage, thread } = mount(`<li>reply</li>${card("waiting")}<li>later</li>`);
  sight(false);
  const shown = thread.querySelector<HTMLElement>(".conversation-card")!;
  const rect = (left: number, width: number, top = 0, height = 40) => ({ left, width, right: left + width, top, height, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
  Object.defineProperty(pill, "offsetParent", { configurable: true, get: () => stage });
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(rect(300, 900, 0, 800));
  vi.spyOn(shown, "getBoundingClientRect").mockReturnValue(rect(340, 420, 500, 200));
  const at = (pillLeft: number) => {
    vi.spyOn(pill, "getBoundingClientRect").mockReturnValue(rect(pillLeft, 160, 20, 36));
    pill.querySelector<HTMLElement>(".card-float-open")!.click();
    const left = shown.style.getPropertyValue("--float-left"), width = shown.style.getPropertyValue("--float-width");
    pill.querySelector<HTMLElement>(".card-float-open")!.click();
    return [left, width];
  };
  expect(at(670)).toEqual(["540px", "420px"]);
  expect(at(1020)).toEqual(["772px", "420px"]);
});

test("an animation that only says where it starts never fills past its end, so no turn holds a floating card", () => {
  const sheets = (readdirSync(__dirname, { recursive: true }) as string[])
    .filter(name => name.endsWith(".css")).map(name => [name, readFileSync(join(__dirname, name), "utf8")] as const);
  const startOnly = new Set<string>();
  for (const [, css] of sheets) {
    for (const [, name, body] of css.matchAll(/@keyframes ([\w-]+) \{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)) {
      if (/^\s*from \{[^{}]*\}\s*$/.test(body!)) startOnly.add(name!);
    }
  }
  expect([...startOnly]).toEqual(expect.arrayContaining(["ra-turn-in", "ra-step-in", "peer-in"]));
  const filling = sheets.flatMap(([file, css]) => [...css.matchAll(/animation:([^;}]*)/g)]
    .flatMap(([, value]) => value!.split(/,(?![^(]*\))/))
    .filter(one => /\b(both|forwards)\b/.test(one) && one.trim().split(/\s+/).some(word => startOnly.has(word)))
    .map(one => `${file}: ${one.trim()}`));
  expect(filling).toEqual([]);
});

test("both handovers take the full thread width only before they float", () => {
  const sheet = readFileSync(join(__dirname, "desktop-viewer.css"), "utf8").replace(/\r\n/g, "\n");
  const rules = [...sheet.matchAll(/([^{}]*\.computer-card[^{}]*)\{[^}]*width: 100%;[^}]*\}/g)].map(match => match[1]!.trim());
  for (const attrs of ['data-work-state="waiting_control"', 'data-card-state="control"']) {
    const { thread, stage, pill } = mount(`<li>${cardHTML({ title: "Control", status: "waiting", cls: "computer-card", attrs: " " + attrs })}</li>`);
    stage.classList.add("page-agent");
    const shown = thread.querySelector<HTMLElement>(".conversation-card")!;
    expect(rules.some(rule => shown.matches(rule))).toBe(true);
    stage.getBoundingClientRect = () => new DOMRect(220, 0, 650, 600);
    shown.getBoundingClientRect = () => new DOMRect(245, -500, 600, 400);
    pill.getBoundingClientRect = () => new DOMRect(485, 64, 120, 40);
    sight(false);
    pill.querySelector<HTMLButtonElement>(".card-float-open")!.click();
    expect(rules.some(rule => shown.matches(rule))).toBe(false);
    expect([shown.style.getPropertyValue("--float-left"), shown.style.getPropertyValue("--float-width")]).toEqual(["245px", "600px"]);
  }
});

test("a failed permission stays lifted with its retry through a replacement until settled", async () => {
  const html = () => `<li>${cardHTML({ title: "Allow", status: "waiting", cls: "permission-card", attrs: ' data-permission-card="ask"' })}</li>`;
  const { thread, pill } = mount(html());
  const current = () => thread.querySelector<HTMLElement>(".conversation-card")!;
  sight(false);
  pill.querySelector<HTMLButtonElement>(".card-float-open")!.click();
  thread.innerHTML = html();
  const retry = vi.fn();
  cardFailure(current(), retry);
  await frame();
  expect(current().classList.contains("is-floating")).toBe(true);
  current().querySelector<HTMLButtonElement>("[data-card-retry]")!.click();
  expect(retry).toHaveBeenCalledOnce();
  cardFailure(current(), retry);
  current().querySelector<HTMLButtonElement>(".card-close")!.click();
  expect(current().querySelector(".card-failure")).toBeNull();
  expect(current().querySelector(".is-waiting")).not.toBeNull();
  thread.replaceChildren();
  await frame();
  expect(pill.hidden).toBe(true);
});

test("a lifted form follows the pill, pane and readable foot without losing focus or its scroll", async () => {
  const observed = new Set<Element>();
  let layout!: () => void;
  vi.stubGlobal("ResizeObserver", class {
    constructor(fn: () => void) { layout = fn; }
    observe(el: Element) { observed.add(el); }
    unobserve(el: Element) { observed.delete(el); }
  });
  const { stage, thread, pill } = mount(card("waiting"));
  const scroll = stage.querySelector<HTMLElement>(".ra-scroll")!, field = thread.querySelector<HTMLInputElement>("input")!;
  const shown = thread.querySelector<HTMLElement>(".conversation-card")!;
  const strip = document.createElement("div");
  strip.className = "pending-questions";
  scroll.before(strip);
  await frame();
  expect(observed.has(strip) && observed.has(pill)).toBe(true);
  stage.getBoundingClientRect = () => new DOMRect(250, 0, 620, 700);
  scroll.getBoundingClientRect = stage.getBoundingClientRect;
  scroll.style.scrollPaddingBottom = "172px";
  shown.getBoundingClientRect = () => new DOMRect(280, -800, 560, 750);
  pill.getBoundingClientRect = () => new DOMRect(510, 68, 100, 40);
  sight(false);
  pill.querySelector<HTMLButtonElement>(".card-float-open")!.click();
  const box = () => ["left", "width", "top", "height"].map(key => parseFloat(shown.style.getPropertyValue("--float-" + key)));
  expect(box()).toEqual([280, 560, 116, 412]);
  field.focus(); shown.scrollTop = 85;
  scroll.style.scrollPaddingBottom = "260px";
  stage.getBoundingClientRect = () => new DOMRect(300, 0, 420, 700);
  pill.getBoundingClientRect = () => new DOMRect(460, 122.5, 100, 40);
  layout();
  expect(box()).toEqual([308, 404, 170.5, 269.5]);
  scroll.style.scrollPaddingBottom = "88px";
  window.dispatchEvent(new Event("resize"));
  expect(box()).toEqual([308, 404, 170.5, 441.5]);
  expect(document.activeElement).toBe(field);
  expect(shown.scrollTop).toBe(85);
  expect(shown.classList.contains("is-floating")).toBe(true);
});

test("a lifted card and its retry find the same replacement for every kind of card", async () => {
  const kinds = ["permission-card", "owner-question", "connector", "secret-card", "mail-card", "mail-offer",
    "mcp-proposal", "computer-card", "desktop-work", "pairing-card", "template-card-id", "rz-key", "bgq-card", "close", "line"];
  for (const kind of kinds) {
    const row = (id: string, waiting: boolean) => cardHTML({
      title: "Review", status: waiting ? "waiting" : "done",
      attrs: kind === "close" || kind === "line" ? "" : ` data-${kind}="${id}"`,
      close: kind === "close" ? cardCloseHTML(id) : "",
      actions: '<button data-act="allow">Allow</button>',
    });
    const cards = () => row("first", false) + row("second", true);
    const { thread, pill } = mount(`<li${kind === "line" ? ' data-key="turn"' : ""}>${cards()}</li>`);
    const current = () => thread.querySelector<HTMLElement>(".conversation-card:last-child")!;
    const retry = vi.fn();
    sight(false);
    pill.querySelector<HTMLButtonElement>(".card-float-open")!.click();
    const failed = cardAttempt(thread, current().querySelector("[data-act]")!, retry);
    current().scrollTop = 27;
    thread.querySelector("li")!.innerHTML = cards();
    expect(failed("Try again"), kind).toBe(true);
    await frame();
    expect(current().classList.contains("is-floating"), kind).toBe(true);
    expect(current().scrollTop, kind).toBe(27);
    const button = current().querySelector("[data-act]")!;
    current().querySelector<HTMLButtonElement>("[data-card-retry]")!.click();
    expect(retry, kind).toHaveBeenCalledWith(button);
  }
});

test("another question on the same step inherits neither the lift nor the retry", async () => {
  const contents = (id: string) => `<div data-bgq-card="${id}">${cardHTML({
    title: "Review", status: "waiting", attrs: ' data-permission-card="approval"', actions: '<button data-act="allow">Allow</button>',
  })}</div>`;
  const { thread, pill } = mount(`<li data-rz-key="step">${contents("first")}</li>`);
  sight(false);
  pill.querySelector<HTMLButtonElement>(".card-float-open")!.click();
  const failed = cardAttempt(thread, thread.querySelector("[data-act]")!);
  expect(failed()).toBe(true);
  thread.querySelector("li")!.innerHTML = contents("second");
  carryCardFailures(thread);
  await frame();
  expect(thread.querySelector(".is-floating, .card-failure")).toBeNull();
  expect(pill.hidden).toBe(true);
});
