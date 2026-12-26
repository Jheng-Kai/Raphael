// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { mountConversationScroll, passWheelUnder } from "./conversation-scroll";
import { setLocale, t } from "./i18n";

afterEach(() => { document.body.innerHTML = ""; vi.unstubAllGlobals(); setLocale("zh-TW"); });

test("scrolling up exposes latest, incoming messages preserve position, and latest returns to the bottom", async () => {
  document.body.innerHTML = '<div><div class="ra-scroll"><ol></ol></div><form></form></div>';
  const scroller = document.querySelector<HTMLElement>(".ra-scroll")!;
  let height = 900;
  Object.defineProperty(scroller, "scrollHeight", { get: () => height });
  Object.defineProperty(scroller, "clientHeight", { value: 300 });
  scroller.scrollTop = 600;
  const scrollTo = vi.fn((options: ScrollToOptions) => {
    scroller.scrollTop = Math.min(options.top ?? 0, height - 300);
    scroller.dispatchEvent(new Event("scroll"));
  });
  Object.defineProperty(scroller, "scrollTo", { value: scrollTo });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("IntersectionObserver", undefined);
  mountConversationScroll(scroller);
  const latest = document.querySelector<HTMLButtonElement>(".conversation-latest")!;
  expect(latest.hidden).toBe(true);
  expect(scroller.tabIndex).toBe(0);
  scroller.scrollTop = 200;
  scroller.dispatchEvent(new Event("scroll"));
  await vi.waitFor(() => expect(latest.hidden).toBe(false));
  height = 1100;
  scroller.querySelector("ol")!.append(document.createElement("li"));
  await vi.waitFor(() => expect(latest.hidden).toBe(false));
  expect(scroller.scrollTop).toBe(200);
  latest.click();
  expect(scrollTo).toHaveBeenCalledWith({ top: 1100, behavior: "smooth" });
  await vi.waitFor(() => expect(latest.hidden).toBe(true));
  for (const [locale, label] of [["en", "Jump to latest"], ["ja", "最新のメッセージへ"], ["zh-TW", "跳至最新訊息"]] as const) {
    setLocale(locale);
    expect(latest.getAttribute("aria-label")).toBe(label);
  }
});


test("the composer floats over the thread: the stage hands the thread the dock's height as room at its end, and the latest button stands above the composer as the composer grows (R-UI-193)", () => {
  document.body.innerHTML = '<div class="ra-stage"><div class="ra-scroll"><ol></ol></div><div class="ra-dock"><form class="composer"></form></div></div>';
  const stage = document.querySelector<HTMLElement>(".ra-stage")!, scroller = document.querySelector<HTMLElement>(".ra-scroll")!, dock = document.querySelector<HTMLElement>(".ra-dock")!;
  let tall = 120, resize!: ResizeObserverCallback;
  const observe = vi.fn();
  Object.defineProperty(dock, "offsetHeight", { get: () => tall });
  vi.stubGlobal("IntersectionObserver", undefined);
  vi.stubGlobal("ResizeObserver", class { constructor(callback: ResizeObserverCallback) { resize = callback; } observe = observe; });
  mountConversationScroll(scroller);
  const latest = document.querySelector<HTMLButtonElement>(".conversation-latest")!;
  expect(observe).toHaveBeenCalledWith(dock);
  expect([stage.style.getPropertyValue("--ra-dock"), latest.style.bottom]).toEqual(["120px", "125px"]);
  tall = 184;
  resize([], {} as ResizeObserver);
  expect([stage.style.getPropertyValue("--ra-dock"), latest.style.bottom]).toEqual(["184px", "189px"]);
});

test("observer-driven latest visibility never measures container heights on content mutations", async () => {
  document.body.innerHTML = '<div><div class="ra-scroll"><ol></ol></div></div>';
  const scroller = document.querySelector<HTMLElement>('.ra-scroll')!;
  let update!: IntersectionObserverCallback;
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: IntersectionObserverCallback) { update = callback; }
    observe = vi.fn();
  });
  Object.defineProperty(scroller, 'scrollHeight', { get: () => { throw new Error('Unexpected container height read'); } });
  mountConversationScroll(scroller);
  const latest = document.querySelector<HTMLButtonElement>('.conversation-latest')!;
  const geometry = vi.spyOn(scroller, 'getBoundingClientRect');
  update([{isIntersecting:false} as IntersectionObserverEntry], {} as IntersectionObserver);
  expect(latest.hidden).toBe(false);
  for (let index = 0; index < 20; index++) scroller.querySelector('ol')!.append(document.createElement('li'));
  await new Promise(requestAnimationFrame);
  expect(geometry).not.toHaveBeenCalled();
  update([{isIntersecting:true} as IntersectionObserverEntry], {} as IntersectionObserver);
  expect(latest.hidden).toBe(true);
  scroller.dataset.windowLater = '20';
  await vi.waitFor(() => expect(latest.hidden).toBe(false));
});

test("an opening's return to the latest window says nothing of the bottom until the end is seen, and a later window says it is not there", async () => {
  document.body.innerHTML = '<div class="mb-chat"><div class="ra-stage"><div class="ra-scroll"><ol></ol></div></div></div>';
  const scroller = document.querySelector<HTMLElement>(".ra-scroll")!, chat = document.querySelector<HTMLElement>(".mb-chat")!;
  let update!: IntersectionObserverCallback;
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: IntersectionObserverCallback) { update = callback; }
    observe = vi.fn();
  });
  const end = (isIntersecting: boolean) => [{ isIntersecting }] as IntersectionObserverEntry[];
  scroller.dataset.windowLater = "20";
  mountConversationScroll(scroller);
  const latest = document.querySelector<HTMLButtonElement>(".conversation-latest")!;
  const said: boolean[] = [];
  scroller.addEventListener("conversation-near-bottom", event => said.push((event as CustomEvent<boolean>).detail));
  update(end(false), {} as IntersectionObserver);
  expect(said).toEqual([false]);
  chat.hidden = true;
  chat.hidden = false;
  scroller.dataset.windowLater = "0";
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
  expect(said).toEqual([false]);
  expect(latest.hidden).toBe(false);
  update(end(true), {} as IntersectionObserver);
  expect(said).toEqual([false, true]);
  expect(latest.hidden).toBe(true);
  scroller.dataset.windowLater = "20";
  await vi.waitFor(() => expect(said).toEqual([false, true, false]));
  expect(latest.hidden).toBe(false);
});

test("a wheel turned over the header moves the thread under it, or the report open in its place, and leaves a zoom alone", () => {
  document.body.innerHTML = '<section><header class="mb-head"></header><div class="ra-stage"><div class="ra-scroll"></div><div class="pgv"><div class="rp-scroll"></div></div></div></section>';
  const head = document.querySelector<HTMLElement>(".mb-head")!, stage = document.querySelector<HTMLElement>(".ra-stage")!;
  const thread = document.querySelector<HTMLElement>(".ra-scroll")!, report = document.querySelector<HTMLElement>(".rp-scroll")!;
  for (const scroller of [thread, report]) { Object.defineProperty(scroller, "scrollHeight", { value: 2000 }); Object.defineProperty(scroller, "clientHeight", { value: 600 }); scroller.scrollTop = 500; }
  passWheelUnder(head, stage);
  const wheel = (init: WheelEventInit): WheelEvent => {
    const event = new WheelEvent("wheel", { cancelable: true, bubbles: true, ...init });
    if (init.ctrlKey) Object.defineProperty(event, "ctrlKey", { value: true });
    head.dispatchEvent(event);
    return event;
  };
  expect(wheel({ deltaY: -120 }).defaultPrevented).toBe(true);
  expect(thread.scrollTop).toBe(380);
  expect(wheel({ deltaY: 3, deltaMode: 1 }).defaultPrevented).toBe(true);
  expect(thread.scrollTop).toBe(500);
  expect(wheel({ deltaY: -120, ctrlKey: true }).defaultPrevented).toBe(false);
  expect(thread.scrollTop).toBe(500);
  stage.classList.add("is-page");
  wheel({ deltaY: 100 });
  expect([thread.scrollTop, report.scrollTop]).toEqual([500, 600]);
});

test("the thread hears a wheel turned over the header before it moves, so a wheel up there lets go of the bottom too (R-FOLLOW-01)", () => {
  document.body.innerHTML = '<section><header class="mb-head"></header><div class="ra-stage"><div class="ra-scroll"></div></div></section>';
  const head = document.querySelector<HTMLElement>(".mb-head")!, stage = document.querySelector<HTMLElement>(".ra-stage")!, thread = document.querySelector<HTMLElement>(".ra-scroll")!;
  Object.defineProperty(thread, "scrollHeight", { value: 2000 }); Object.defineProperty(thread, "clientHeight", { value: 600 }); thread.scrollTop = 1400;
  const heard: [number, number][] = [];
  thread.addEventListener("wheel", event => heard.push([event.deltaY, thread.scrollTop]));
  passWheelUnder(head, stage);
  head.dispatchEvent(new WheelEvent("wheel", { cancelable: true, bubbles: true, deltaY: -40 }));
  expect(heard).toEqual([[-40, 1400]]);
  expect(thread.scrollTop).toBe(1360);
});

test("a wheel turned over the header moves neither the hidden thread nor an HTML page's area, which does not scroll: the page scrolls in its own frame (R-PAGE-10)", () => {
  document.body.innerHTML = '<section><header class="mb-head"></header><div class="ra-stage is-page"><div class="ra-scroll"></div><div class="pgv"><div class="pgv-page"></div></div></div></section>';
  const head = document.querySelector<HTMLElement>(".mb-head")!, stage = document.querySelector<HTMLElement>(".ra-stage")!;
  const thread = document.querySelector<HTMLElement>(".ra-scroll")!, area = document.querySelector<HTMLElement>(".pgv-page")!;
  for (const scroller of [thread, area]) { Object.defineProperty(scroller, "scrollHeight", { value: 2000 }); Object.defineProperty(scroller, "clientHeight", { value: 600 }); scroller.scrollTop = 500; }
  passWheelUnder(head, stage);
  const wheel = new WheelEvent("wheel", { cancelable: true, bubbles: true, deltaY: 100 });
  head.dispatchEvent(wheel);
  expect([thread.scrollTop, area.scrollTop, wheel.defaultPrevented]).toEqual([500, 500, false]);
});

test("latest follows the newest of several observer reports, so a thread back at its end after a quick change hides it", () => {
  document.body.innerHTML = '<div><div class="ra-scroll"><ol></ol></div></div>';
  const scroller = document.querySelector<HTMLElement>(".ra-scroll")!;
  let update!: IntersectionObserverCallback;
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: IntersectionObserverCallback) { update = callback; }
    observe = vi.fn();
  });
  mountConversationScroll(scroller);
  const latest = document.querySelector<HTMLButtonElement>(".conversation-latest")!;
  update([{ isIntersecting: false }, { isIntersecting: true }] as IntersectionObserverEntry[], {} as IntersectionObserver);
  expect(latest.hidden).toBe(true);
  update([{ isIntersecting: true }, { isIntersecting: false }] as IntersectionObserverEntry[], {} as IntersectionObserver);
  expect(latest.hidden).toBe(false);
});

function readingUp() {
  vi.stubGlobal("IntersectionObserver", undefined);
  document.body.innerHTML = '<div><div class="ra-scroll"><ol></ol></div></div>';
  const scroll = document.querySelector<HTMLElement>(".ra-scroll")!;
  Object.defineProperties(scroll, { scrollHeight: { value: 900 }, clientHeight: { value: 300 } });
  scroll.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300);
  const latest = mountConversationScroll<{ id: number; html: string; color?: string }>(scroll);
  const button = document.querySelector<HTMLButtonElement>(".conversation-latest")!;
  const draw = (id: number, html: string) => `<li class="tn" data-id="${id}">${html}</li>`;
  const reply = (seq: number) => `<div class="chat-message" data-message="${seq}" data-reply="true"><div class="ans">Reply</div></div>`;
  const track = (rows: { id: number; html: string; color?: string }[]) => {
    scroll.querySelector("ol")!.innerHTML = rows.slice(0, rows.length - Number(scroll.dataset.windowLater || 0)).map(row => draw(row.id, row.html)).join("");
    latest.track(rows, row => draw(row.id, row.html), row => row.color);
  };
  const move = async (top: number) => {
    scroll.scrollTop = top;
    scroll.dispatchEvent(new Event("scroll"));
    await new Promise(requestAnimationFrame);
  };
  return { latest, button, scroll, reply, track, move };
}

test("latest counts new bubbles during work and drops each one for good as it comes into view", async () => {
  setLocale("en");
  const { latest, button, scroll, reply, track, move } = readingUp();
  const row = { id: 5, html: reply(1) };
  track([row]);
  const other = '<div class="chat-message owner-message" data-message="question">Hello</div><div class="work-progress">Progress</div><div class="event-line">Event</div><div class="conversation-card" data-owner-kind="ask_owner"></div>';
  track([{ id: 1, html: reply(1) }, { id: 5, html: row.html + other }]);
  expect(button.dataset.news).toBeUndefined();
  track([{ id: 5, html: row.html + reply(2) }]);
  expect(button.textContent).toBe("New messages: 1");
  setLocale("zh-TW");
  expect(button.textContent).toBe(t("chat.moreMessages", { p0: "1" }));
  setLocale("en");
  const three = { id: 5, html: row.html + reply(2) + reply(3) };
  track([three]);
  expect(button.dataset.news).toBe("2");
  expect(button.getAttribute("aria-label")).toContain("Jump to latest");
  expect(button.getAttribute("aria-label")).toContain(button.textContent);
  expect(button.hasAttribute("aria-live")).toBe(false);
  const seen = scroll.querySelector<HTMLElement>('[data-message="2"] .ans')!;
  seen.getBoundingClientRect = () => new DOMRect(0, 299 - scroll.scrollTop, 120, 40);
  await move(30);
  expect(button.dataset.news).toBe("1");
  await move(0);
  track([{ ...three }]);
  expect(button.dataset.news).toBe("1");
  await move(600);
  expect(button.hidden).toBe(true);
  expect(button.dataset.news).toBeUndefined();
  await move(0);
  track([{ id: 6, html: reply(1) }]);
  expect(button.dataset.news).toBe("1");
  latest.reset();
  track([{ id: 6, html: reply(1) }]);
  expect(button.textContent).toBe("");
});

test("latest counts split bubbles and content once apiece and follows the newest unseen writer", () => {
  const { button, track, reply } = readingUp();
  track([{ id: 1, html: "" }]);
  const one = { id: 2, color: "#ffffff", html: reply(1).replace("Reply</div>", 'One</div><section class="rich-block"></section><div class="ans">Two</div>') };
  track([one]);
  expect(button.dataset.news).toBe("3");
  expect(button.style.getPropertyValue("--member-bubble")).toBe("#ffffff");
  const two = { id: 3, color: "#222222", html: '<div class="chat-message" data-picture data-message="1"></div><div class="chat-message" data-message="2"></div><div class="conversation-card pg-card" data-page="3"></div><div class="conversation-card" data-permission-card="4"></div>' };
  track([one, two]);
  expect(button.dataset.news).toBe("7");
  expect(button.style.getPropertyValue("--member-bubble")).toBe("#222222");
  track([one]);
  expect(button.dataset.news).toBe("3");
  expect(button.style.getPropertyValue("--member-bubble")).toBe("#ffffff");
});

test("latest keeps counting beyond the mounted window and caps the words at 99+", async () => {
  const { button, scroll, track, reply, move } = readingUp();
  const before = { id: 4, html: reply(1) };
  track([before]);
  scroll.dataset.windowLater = "1";
  await move(600);
  track([{ id: 4, html: reply(1) + reply(2) }]);
  expect(button.dataset.news).toBe("1");
  const many = { id: 4, html: Array.from({ length: 101 }, (_, i) => reply(i + 1)).join("") };
  track([many]);
  expect(button.dataset.news).toBe("99+");
  expect(button.textContent).toContain("99+");
  scroll.scrollTo = vi.fn();
  scroll.addEventListener("conversation-latest", () => { scroll.dataset.windowLater = "0"; track([many]); });
  button.click();
  expect(scroll.querySelectorAll(".chat-message")).toHaveLength(101);
  expect(button.dataset.news).toBeUndefined();
});

test("latest starts beyond eighty pixels of the padded end with the observer and with scroll measurements", async () => {
  for (const observed of [true, false]) {
    document.body.innerHTML = '<div><div class="ra-scroll"><ol></ol></div></div>';
    const scroller = document.querySelector<HTMLElement>(".ra-scroll")!;
    Object.defineProperties(scroller, { scrollHeight: { value: 900 }, clientHeight: { value: 300 } });
    let notify!: IntersectionObserverCallback, margin = 0;
    vi.stubGlobal("IntersectionObserver", observed ? class {
      constructor(callback: IntersectionObserverCallback, options: IntersectionObserverInit) {
        notify = callback; margin = parseFloat(options.rootMargin!.split(" ")[2]!);
      }
      observe = vi.fn();
      disconnect = vi.fn();
    } : undefined);
    const stop = mountConversationScroll(scroller);
    const button = document.querySelector<HTMLButtonElement>(".conversation-latest")!;
    if (observed) {
      const end = scroller.querySelector<HTMLElement>(".conversation-end")!;
      expect(parseFloat(end.style.height)).toBe(0);
      expect(end.style.top).toBe("calc(var(--ra-dock, 0px) + var(--ra-foot, 0px))");
    }
    for (const gap of [80, 80.5, 142, 79.5]) {
      scroller.scrollTop = 600 - gap;
      if (observed) notify([{ isIntersecting: gap <= margin } as IntersectionObserverEntry], {} as IntersectionObserver);
      else { scroller.dispatchEvent(new Event("scroll")); await new Promise(requestAnimationFrame); }
      expect(button.hidden).toBe(gap <= 80);
    }
    stop();
    expect(scroller.querySelector(".conversation-end")).toBeNull();
    expect(button.isConnected).toBe(false);
    const jump = vi.fn();
    scroller.addEventListener("conversation-latest", jump);
    button.click();
    expect(jump).not.toHaveBeenCalled();
  }
});
