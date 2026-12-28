// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { mountConversationScroll, passWheelUnder } from "./conversation-scroll";
import { messagePlace, roomPlace } from "./message-place";
import { coverRoomOpening } from "./room-order";
import type { Room, RoomMessage } from "./types";
import { setLocale, t } from "./i18n";

afterEach(() => { localStorage.clear(); document.body.innerHTML = ""; vi.unstubAllGlobals(); setLocale("zh-TW"); });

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
  type Row = { id: number; version?: number; html: string; color?: string };
  const latest = mountConversationScroll<Row>(scroll);
  const button = document.querySelector<HTMLButtonElement>(".conversation-latest")!;
  const draw = (id: number, html: string) => `<li class="tn" data-id="${id}">${html}</li>`;
  const reply = (seq: number) => `<div class="chat-message" data-message="${seq}" data-reply="true"><div class="ans">Reply</div></div>`;
  const track = (rows: Row[]) => {
    scroll.querySelector("ol")!.innerHTML = rows.slice(0, rows.length - Number(scroll.dataset.windowLater || 0)).map(row => draw(row.id, row.html)).join("");
    latest.track(rows, row => draw(row.id, row.html), row => row.color);
  };
  const move = async (top: number) => {
    scroll.scrollTop = top;
    scroll.dispatchEvent(new Event("scroll"));
    await new Promise(requestAnimationFrame);
  };
  const open = (rows: Row[], scope: string, fallback?: number | null, lineTop = 350) => {
    const index = latest.locate(rows, row => draw(row.id, row.html), messagePlace(scope, fallback));
    track(rows);
    const line = latest.first();
    if (line) line.getBoundingClientRect = () => new DOMRect(0, lineTop - scroll.scrollTop, 400, 20);
    latest.open();
    return index;
  };
  return { latest, button, scroll, reply, track, move, open };
}

test("latest counts new bubbles during work and drops each one for good as it comes into view", async () => {
  setLocale("en");
  const { latest, button, scroll, reply, track, move } = readingUp();
  const row = { id: 5, html: reply(1) };
  track([row]);
  const other = '<div class="chat-message owner-message" data-message="question">Hello</div><div class="work-progress">Progress</div><div class="event-line">Event</div><div class="conversation-card" data-owner-kind="ask_owner"></div>';
  const work = '<div class="handoff-event" data-delegate-group="5"><button class="event-count">2 subagents</button></div><div class="tn-command">1 command running in the background</div>';
  track([{ id: 1, html: reply(1) }, { id: 5, html: row.html + other + work }]);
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

test("jumping to latest saves the last message only when the scroll reaches it", async () => {
  const view = readingUp();
  const rows = [{ id: 18, html: view.reply(1) + view.reply(2) }];
  view.open(rows, "jump", 18);
  view.scroll.scrollTo = vi.fn();
  view.button.click();
  expect(view.button.dataset.news).toBe("2");
  expect(messagePlace("jump").cursor).toBeUndefined();
  await view.move(600);
  expect(view.button.dataset.news).toBeUndefined();
  expect(messagePlace("jump").cursor).toMatchObject({ id: 18, part: "2:0" });
  view.latest();
  const reopened = readingUp();
  expect(reopened.open(rows, "jump", 18)).toBe(-1);
  reopened.latest();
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

test("opening the same turn after a restart starts at the next reply after the messages already read", async () => {
  const first = readingUp();
  const times = ["11:19:12", "11:19:42", "11:24:06", "11:24:14"];
  const turn = (count: number) => [{
    id: 17, html: '<div class="me"><div class="owner-message">11:19:05</div></div>' +
      times.slice(0, count).map((time, i) => first.reply(i + 1).replace("Reply", time)).join(""),
  }];
  expect(first.open(turn(2), "member:0")).toBe(-1);
  first.latest();
  const next = readingUp();
  expect(next.open(turn(4), "member:0", 17)).toBe(0);
  expect(next.latest.first()?.textContent).toBe(times[2]);
  expect(next.scroll.scrollTop).toBe(326);
  expect(next.button.dataset.news).toBe("2");
  const third = next.scroll.querySelector<HTMLElement>('[data-message="3"] .ans')!;
  third.getBoundingClientRect = () => new DOMRect(0, 390 - next.scroll.scrollTop, 400, 120);
  await next.move(350);
  expect(next.button.dataset.news).toBe("1");
  next.latest();
  const back = readingUp();
  back.open(turn(4), "member:0", 17, 680);
  expect(back.latest.first()?.textContent).toBe(times[3]);
  expect(back.button.dataset.news).toBeUndefined();
  expect(back.scroll.scrollTop).toBe(900);
  back.latest();
  const read = readingUp();
  expect(read.open(turn(4), "member:0", 17)).toBe(-1);
  expect(read.latest.first()).toBeUndefined();
  expect(read.scroll.scrollTop).toBe(900);
  read.latest();
});

test("the first frame counts unseen bubbles outside the mounted window and skips every question from the reader", () => {
  const view = readingUp();
  const rows = Array.from({ length: 107 }, (_, i) => ({ id: i + 1, html: i === 3 ?
    '<div class="me"><div class="owner-message">Me</div></div>' : view.reply(i), color: i === 106 ? "#ffffff" : undefined }));
  view.scroll.dataset.windowLater = "82";
  expect(view.open(rows, "member:5", 4)).toBe(4);
  expect(view.latest.first()!.closest("li")!.dataset.id).toBe("5");
  expect(view.button.dataset.news).toBe("99+");
  expect(view.button.style.getPropertyValue("--member-bubble")).toBe("#ffffff");
  expect(view.button.hidden).toBe(false);
  view.latest();
});

test("an unseen start stays unread while the window is hidden or the message only crosses the top edge", async () => {
  const view = readingUp();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  try {
    view.open([{ id: 5, html: view.reply(1) }], "member:2", 5, 650);
    expect(messagePlace("member:2").cursor).toBeUndefined();
    const node = view.scroll.querySelector<HTMLElement>(".ans")!;
    node.getBoundingClientRect = () => new DOMRect(0, 100 - view.scroll.scrollTop, 400, 150);
    hidden.mockReturnValue(false);
    await view.move(150);
    expect(messagePlace("member:2").cursor).toBeUndefined();
    await view.move(90);
    expect(messagePlace("member:2").cursor).toMatchObject({ id: 5, part: "1:0" });
  } finally { hidden.mockRestore(); view.latest(); }
});

test("reading back over a skipped start never puts a later message back in the opening count", async () => {
  const view = readingUp();
  const rows = [{ id: 7, html: view.reply(1) + view.reply(2) + view.reply(3) }];
  view.open(rows, "return", 7);
  view.scroll.querySelectorAll<HTMLElement>(".ans").forEach((node, index) => {
    node.getBoundingClientRect = () => new DOMRect(0, 220 + 340 * index - view.scroll.scrollTop, 400, 340);
  });
  await view.move(400);
  expect(view.button.dataset.news).toBe("1");
  expect(messagePlace("return").cursor?.part).toBe("2:0");
  await view.move(200);
  expect(view.button.dataset.news).toBe("1");
  view.latest();
  const reopened = readingUp();
  reopened.open(rows, "return", 7);
  expect(reopened.button.dataset.news).toBe("1");
  expect(reopened.latest.first()?.getAttribute("data-message")).toBe("3");
  reopened.latest();
});

test("replies already met elsewhere never hold the opening above the bottom, while one left waiting does", async () => {
  const view = readingUp();
  const rows = [{ id: 3, html: view.reply(1) }, { id: 4, html: view.reply(2) }, { id: 5, html: view.reply(3) }];
  view.open(rows.slice(0, 1), "voice", null);
  view.latest.reset();
  expect(view.open(rows, "voice", null)).toBe(-1);
  expect(view.latest.first()).toBeUndefined();
  expect(messagePlace("voice").cursor).toMatchObject({ id: 5 });
  view.latest.reset();
  view.open(rows.slice(0, 1), "marked", null);
  view.latest.reset();
  expect(view.open(rows, "marked", 5)).toBe(2);
  view.latest.reset();
  const grown = { id: 3, html: view.reply(1) + view.reply(4) };
  view.open(rows.slice(0, 1), "running", null);
  view.latest.reset();
  expect(view.open([grown, ...rows.slice(1)], "running", null)).toBe(0);
  view.latest.reset();
  localStorage.setItem("raphael.chat.seen.left", JSON.stringify({ id: 3, part: "1:0", waiting: true }));
  expect(view.open(rows, "left", null)).toBe(1);
  view.latest();
});

test("deleting the saved message or rewinding its turn leaves a reachable place for the next reply", () => {
  const { latest, open, reply } = readingUp();
  const first = { id: 3, html: reply(1) }, newer = { id: 4, html: reply(2) + reply(3) };
  open([first, newer], "member:9");
  latest.reset();
  expect(open([first, { id: 4, html: reply(2) + reply(5) }], "member:9")).toBe(1);
  expect(latest.first()?.getAttribute("data-message")).toBe("5");
  latest.reset();
  expect(open([first], "member:9", 3)).toBe(-1);
  expect(messagePlace("member:9").cursor?.id).toBe(3);
  latest.reset();
  expect(open([{ id: 6, html: reply(1) }], "member:9")).toBe(0);
  latest();
});

test("a room advances read through by arrival and keeps only the unfinished part of a reply locally", () => {
  const read = vi.fn();
  const message = { id: 12, arrival_id: 37, status: "running" } as RoomMessage;
  const room = { id: 2, read_message_id: 36 } as Room;
  const place = roomPlace(room, [message], read);
  expect(place.from).toBe(message.id);
  place.save(message, "0:0", true);
  expect(read).not.toHaveBeenCalled();
  const reopened = roomPlace(room, [message], read);
  expect(reopened.cursor?.part).toBe("0:0");
  reopened.save({ ...message, status: "done" }, "1:0", true);
  expect(read).toHaveBeenCalledWith(12);
  expect(roomPlace({ ...room, read_message_id: 37 }, [message], read).from).toBeUndefined();
  expect(localStorage.length).toBe(0);
});

test("an edited turn can reuse its message numbers without hiding the new answer", () => {
  const view = readingUp();
  const row = { id: 3, html: view.reply(1), version: 1 };
  view.open([row], "member:2:4");
  view.latest.reset();
  const edited = { ...row, version: 2, html: view.reply(1).replace("Reply", "Corrected") };
  expect(view.open([edited], "member:2:4")).toBe(0);
  expect(view.latest.first()?.textContent).toBe("Corrected");
  view.latest.reset();
  view.open([], "member:2:4");
  expect(messagePlace("member:2:4").cursor).toBeUndefined();
  view.track([{ id: 4, html: view.reply(2) }]);
  expect(messagePlace("member:2:4").cursor?.id).toBe(4);
  view.latest();
});

test("the opening count measures the starts visible below the header and above the composer on the first frame", () => {
  const { scroll, latest, button, reply, track } = readingUp();
  const rows = [{ id: 8, html: reply(1) + reply(2) + reply(3) }];
  scroll.style.scrollPaddingTop = "44px";
  scroll.style.scrollPaddingBottom = "60px";
  latest.locate(rows, row => row.html, messagePlace("member:3", 8));
  track(rows);
  latest.first()!.getBoundingClientRect = () => new DOMRect(0, 400 - scroll.scrollTop, 400, 20);
  scroll.querySelectorAll<HTMLElement>(".ans").forEach((node, i) => {
    node.getBoundingClientRect = () => new DOMRect(0, 420 + i * 176 - scroll.scrollTop, 400, 176);
  });
  latest.open();
  expect(scroll.scrollTop).toBe(356);
  expect(button.dataset.news).toBe("2");
  expect(messagePlace("member:3").cursor).toMatchObject({ id: 8, part: "1:0" });
  latest();
});

test("opening a room loads back through the saved arrival before counting even when message ids are reordered", async () => {
  const make = (arrival: number) => ({ id: arrival + (arrival % 2 === 0 ? 200 : 0), arrival_id: arrival } as RoomMessage);
  const rows = Array.from({ length: 100 }, (_, i) => make(102 + i));
  const earlier = vi.fn(async () => ({ messages: Array.from({ length: 100 }, (_, i) => make(i + 2)) }));
  const more = await coverRoomOpening(rows, m => m.arrival_id! > 11, earlier, () => true);
  expect(earlier.mock.calls).toEqual([[302]]);
  expect(more).toBe(true);
  expect(roomPlace({ id: 5, read_message_id: 11 } as Room, rows, vi.fn()).from).toBe(212);
});
