// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { formsPlainText, parseAnswerForm } from "../shared/answer-forms";
import { messagePlainText, replyContentHTML } from "./message-content";
import { t } from "./i18n";
import { mountOffers } from "./offer-choices";
import { mountRichContent, RICH_POINT } from "./message-rich";

const photo = "https://example.org/photo.jpg";
const bag = { title: "Linen bag", price: 30, currency: "USD", store: "Loom", url: "https://example.org/bag", photo };
const fence = (kind: string, data: unknown) => "```" + kind + "\n" + JSON.stringify(data) + "\n```";
const draw = (kind: string, data: unknown) => {
  const root = document.createElement("div");
  root.innerHTML = replyContentHTML(fence(kind, data));
  mountRichContent(root);
  return root;
};
function invalid(kind: string, data: unknown): void {
  const text = fence(kind, data);
  expect(parseAnswerForm(kind, JSON.stringify(data))).toBeNull();
  expect(formsPlainText(text)).toBe(text);
  expect(replyContentHTML(text)).toContain("<pre>");
}

test("products show a deal, whole photos, options and separate related rows", () => {
  const item = { ...bag, rating: { value: 4.5, count: 18 }, old_price: 40, about: "Hand wash",
    sizes: ["XS", "S", "M", "L", "XL"], colours: ["Black", "Gold", "Red", "Green", "Navy"] };
  const data = { title: "Bags", items: [item], similar: [{ ...bag, sold_out: true }], pairs: [bag], source: "Loom" };
  const root = draw("products", data), card = root.querySelector(".rich-block.rich-form.message-products");
  expect(card?.querySelector(".rich-head")?.textContent).toBe("Bags");
  expect(card?.querySelectorAll(".shop-rail")).toHaveLength(2);
  const main = card!.querySelector<HTMLElement>(".shop-wide [data-point]")!;
  expect(main.querySelector("s")?.textContent).toContain("40");
  expect(main.textContent).toContain("25%");
  expect(main.textContent).toContain("4.5");
  expect(main.textContent).toContain("18");
  expect(main.textContent).toContain("Hand wash");
  const sold = card!.querySelector(".shop-rail")!;
  expect(sold.querySelector("s")?.textContent).toContain("30");
  expect(sold.textContent).toContain("已售完");
  const point = vi.fn();
  root.addEventListener(RICH_POINT, point);
  const buttons = main.querySelectorAll<HTMLButtonElement>("button[aria-expanded]");
  expect(buttons).toHaveLength(2);
  expect(main.querySelectorAll(".shop-option:not([hidden])")).toHaveLength(8);
  buttons[0].click();
  expect(main.querySelectorAll(".shop-option:not([hidden])")).toHaveLength(9);
  buttons[1].click();
  expect(main.querySelectorAll(".shop-option:not([hidden])")).toHaveLength(10);
  expect(point).not.toHaveBeenCalled();
  const link = main.querySelector<HTMLAnchorElement>('a[data-act="open-url"]')!;
  expect(link.dataset.url).toBe(bag.url);
  link.addEventListener("click", e => e.preventDefault());
  link.click();
  expect(point).not.toHaveBeenCalled();
  main.click();
  expect(point.mock.calls[0][0].detail.label).toBe(bag.title);
  const words = formsPlainText(fence("products", data));
  for (const part of ["USD 30", "USD 40", "25% off", "Sold out", "Pairs well with", "Navy", "Similar", bag.url]) expect(words).toContain(part);
  expect(words).toContain(point.mock.calls[0][0].detail.text);
  expect(messagePlainText(fence("products", data), true)).not.toContain('{"');
  const img = main.querySelector("img")!;
  expect(img.getAttribute("referrerpolicy")).toBe("no-referrer");
  expect(img.getAttribute("loading")).toBe("lazy");
  expect(img.getAttribute("src")).toBe(photo);
  const box = img.parentElement!;
  img.dispatchEvent(new Event("error"));
  expect(box.querySelector("img")).toBeNull();
  expect(box.querySelector("svg")).not.toBeNull();
});

test("a comparison scrolls from four products and rejects unsafe or out of range fields", () => {
  for (const count of [2, 3, 4, 12]) {
    const data = { items: Array(count).fill(bag), ...(count <= 4 ? { verdict: "Best value" } : {}) };
    const root = draw("products", data);
    expect(root.querySelectorAll("[data-point]")).toHaveLength(count);
    expect(!!root.querySelector(".shop-rail")).toBe(count >= 4);
    expect(root.textContent?.includes("Best value")).toBe(count <= 4);
  }
  for (const patch of [{ price: true }, { price: "30" }, { price: -1 }, { old_price: 29 }, { currency: "$" },
    { rating: { value: 4 } }, { rating: { value: 5.1, count: 18 } }, { rating: { value: 4, count: -1 } },
    { sizes: [] }, { colours: Array(25).fill("Black") }, { sold_out: 1 }, { about: "x".repeat(161) }, { buy: true },
    { photo: "data:image/png,1" }, { url: "javascript:alert(1)" }, { url: "https:///" }, { url: "https://a:b@example.org" }]) {
    invalid("products", { items: [{ ...bag, ...patch }] });
  }
  invalid("products", { items: [bag], pairs: [{ ...bag, photo: "http://example.org" }] });
  invalid("products", { items: [bag], similar: [] });
  invalid("products", { items: [bag], verdict: "Only one" });
  invalid("products", { items: Array(5).fill(bag), verdict: "Too many" });
});

const order = { store: "Loom", order: "A-123", arrival: "2026-12-20", photos: [photo, photo], tracking: "https://example.org/track", status: "in_transit" };

test("shipment shows the current delivery step and copies only the order number", async () => {
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  try {
    for (const status of ["ordered", "shipped", "in_transit", "out_for_delivery", "delivered", "problem"]) {
      const data = { items: [{ ...order, status }] };
      const root = draw("shipment", data);
      expect(root.querySelectorAll('[aria-current="step"]')).toHaveLength(1);
      expect(root.querySelector('[aria-current="step"]')?.getAttribute("data-status")).toBe(status);
      expect(root.querySelectorAll(".shop-photo img")).toHaveLength(2);
      expect(root.querySelector("time")?.dateTime).toBe(order.arrival);
      expect(root.querySelector<HTMLAnchorElement>('a[data-act="open-url"]')?.dataset.url).toBe(order.tracking);
      const point = vi.fn();
      root.addEventListener(RICH_POINT, point);
      root.querySelector<HTMLButtonElement>('[data-rich-act="copy-order"]')!.click();
      await Promise.resolve();
      expect(point).not.toHaveBeenCalled();
      expect(write).toHaveBeenLastCalledWith(order.order);
      const words = formsPlainText(fence("shipment", data));
      for (const part of [order.order, order.arrival, order.store, order.tracking, status.replace(/_/g, " ")]) expect(words).toContain(part);
    }
  } finally { write.mockRestore(); }
  invalid("shipment", { items: [order, order] });
  for (const patch of [{ arrival: "2026-02-29" }, { status: "unknown" }, { order: 1 }, { tracking: "http://example.org" },
    { photos: ["data:image/png,1"] }, { photos: Array(5).fill(photo) }]) invalid("shipment", { items: [{ ...order, ...patch }] });
});

const cafe = { name: "Fern", address: "Pine Street", category: "Cafe", photo, price_level: 2, phone: "+12025550123",
  website: "https://example.org/fern", distance: { label: "Station", km: 0.7 }, status: "closed", opens_at: "08:00",
  rating: { value: 4.6, count: 128, source: "City guide" } };

test("shopping rows and actions resist selection while headings and sources stay selectable", () => {
  const style = document.createElement("style"), host = document.createElement("div");
  style.textContent = ["styles.css", "message-rich.css", "cards-shop.css"].map(file => readFileSync("src/main/" + file, "utf8")).join("\n");
  document.head.append(style);
  document.body.append(host);
  try {
    const item = { ...bag, sizes: ["XS", "S", "M", "L", "XL"] };
    for (const [kind, value] of [["products", item], ["places", cafe], ["shipment", order]] as const) {
      host.innerHTML = replyContentHTML(fence(kind, { items: [value], source: "Guide" }));
      const controls = host.querySelectorAll("[data-point], button, a.btn");
      expect(controls.length).toBeGreaterThanOrEqual(3);
      for (const control of controls) expect(getComputedStyle(control).userSelect, control.className).toBe("none");
      for (const selector of [".rich-head > span", ".wx-foot > span"])
        expect(getComputedStyle(host.querySelector(selector)!).userSelect, selector).not.toBe("none");
    }
  } finally { host.remove(); style.remove(); }
});

test("open places show their current status", () => {
  const root = draw("places", { items: [{ name: "Fern", category: "Cafe", address: "Pine Street", status: "open" }] });
  expect(root.querySelector(".shop-hours")?.textContent).toBe("營業中");
});

test("places follow map pin numbers even when reordered and keep links separate from quoting", () => {
  const data = { items: [cafe] };
  const text = fence("places", data) + "\n" + fence("map", { title: "Stops", points: [
    { label: "Home", kind: "home", lat: 10, lng: 20 }, { label: "Moss", kind: "pin", lat: 11, lng: 21 },
    { label: "Work", kind: "work", lat: 10, lng: 22 }, { label: "Fern", kind: "pin", lat: 12, lng: 23 },
  ] });
  const root = document.createElement("div");
  root.innerHTML = replyContentHTML(text);
  mountRichContent(root);
  const row = root.querySelector<HTMLElement>(".message-places .shop-wide [data-point]")!;
  expect(row?.querySelector(".map-dot")?.textContent).toBe("2");
  expect(row.textContent).toContain("08:00");
  expect(row.textContent).toContain("City guide");
  expect(row.textContent).toContain("$$");
  const point = vi.fn();
  root.addEventListener(RICH_POINT, point);
  const links = [...row.querySelectorAll<HTMLAnchorElement>('a.btn[data-act="open-url"]')];
  expect(links.map(a => a.dataset.url)).toEqual(["tel:+12025550123", cafe.website, "https://www.google.com/maps/dir/?api=1&destination=Pine%20Street"]);
  for (const a of links) {
    a.addEventListener("click", e => e.preventDefault());
    a.click();
  }
  expect(point).not.toHaveBeenCalled();
  row.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  const detail = point.mock.calls[0][0].detail;
  expect(detail.label).toBe("Fern");
  expect(detail.text).toContain("Station 0.7 km");
  for (const words of [formsPlainText(text), messagePlainText(text, true)]) {
    expect(words).toContain("2. Fern");
    expect(words).toContain(detail.text);
    expect(words).toContain(cafe.phone);
  }
  const partial = text.replace(JSON.stringify(data), JSON.stringify({ items: [cafe, { ...cafe, name: "Unresolved" }] }));
  const partialWords = formsPlainText(partial);
  expect(partialWords).toContain("2. Fern · Cafe");
  expect(partialWords).toContain("\nUnresolved · Cafe");
  root.innerHTML = replyContentHTML(partial);
  expect([...root.querySelectorAll(".message-places .map-dot")].map(mark => mark.textContent)).toEqual(["2"]);
  const list = draw("places", { items: Array.from({ length: 12 }, (_, i) => ({ ...cafe, pin: 12 - i })) });
  expect(list.querySelectorAll(".shop-rail .map-dot")).toHaveLength(12);
  expect(list.querySelector(".shop-rail .map-dot")?.textContent).toBe("12");
  for (const patch of [{ phone: "123;ext=9" }, { status: "open" }, { status: "later" }, { price_level: 5 }, { pin: 0 },
    { rating: { value: 5, count: 1 } }, { distance: { km: 1 } }, { distance: { label: "Station", km: -1 } },
    { website: "http://example.org" }, { photo: "javascript:x" }]) invalid("places", { items: [{ ...cafe, ...patch }] });
  invalid("places", { items: [{ ...cafe, pin: 2 }, { ...cafe, pin: 2 }] });
});

test("all three shop fences preserve escaped source, and an open one is a card only when whole", () => {
  const attack = '<img onerror="alert(1)"><script>bad()</script>';
  for (const [kind, item] of [["products", bag], ["shipment", order], ["places", cafe]] as const) {
    const data = { title: attack, source: attack, items: [item] };
    const root = draw(kind, data);
    expect(root.querySelector(".rich-head")?.textContent).toBe(attack);
    expect(root.querySelector("script,iframe,[onerror]")).toBeNull();
    expect(root.querySelector<HTMLElement>(".rich-form")?.dataset.source).toBe(JSON.stringify(data));
    invalid(kind, { ...data, items: Array(13).fill(item) });
    invalid(kind, { ...data, items: [] });
    invalid(kind, { ...data, title: "x".repeat(24000) });
    invalid(kind, { ...data, buy: true });
    const open = fence(kind, data).slice(0, -3);
    expect(replyContentHTML(open)).toContain(`message-${kind}`);
    expect(formsPlainText(open)).not.toContain("```");
    const torn = open.slice(0, -3);
    expect(replyContentHTML(torn)).toContain("<pre>");
    expect(formsPlainText(torn)).toBe(torn);
  }
});

test("the shopping scene replies render every shop layout with local picture fixtures", () => {
  const fixture = JSON.parse(readFileSync("scripts/look/fixture.json", "utf8"));
  const root = document.createElement("div");
  for (const [name, count] of Object.entries({ products: 4, "products-wide": 1, "products-compare": 3, shipment: 1, places: 1, "places-row": 4 })) {
    const text = fixture.richContent["form-" + name];
    expect(text).toBeTruthy();
    root.innerHTML = replyContentHTML(text);
    const card = root.querySelector(".message-" + name.split("-")[0]);
    expect(card?.querySelectorAll(":scope > .shop-row:first-of-type [data-point], :scope > .shop-order")).toHaveLength(count);
    expect(card?.querySelector("img")).not.toBeNull();
    for (const image of root.querySelectorAll("img")) expect(fixture.imageResponses[image.src]).toBeTruthy();
    expect(formsPlainText(text)).not.toContain("```");
  }
});

test("products stand level: name, price, rating and shop share their rows, and a discount stays with its struck price", () => {
  const root = draw("products", { items: [{ ...bag, old_price: 40 }, { ...bag, title: "Second" }] });
  const items = [...root.querySelectorAll(".shop-compare > .shop-item > .shop-info")];
  expect(items).toHaveLength(2);
  for (const info of items) expect([...info.children].map(child => child.className).filter(name => name !== "shop-rating")).toEqual(["shop-title", "shop-price", "shop-rest"]);
  expect(root.querySelector(".shop-deal > s + .shop-off")).not.toBeNull();
  const css = readFileSync("src/main/cards-shop.css", "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain(".message-products :is(.shop-compare, .shop-rail) > .shop-item { display: grid; grid-template-rows: subgrid;");
  expect(css).toContain(".message-products :is(.shop-compare, .shop-rail) > .shop-item > .shop-info { display: grid; grid-template-rows: subgrid;");
});

test("offers choose only available products and places in a private reply including related rows", () => {
  for (const [kind, data, count] of [
    ["products", { items: [bag], similar: [{ ...bag, sold_out: true }, bag], pairs: [bag] }, 3],
    ["products", { items: [bag] }, 0],
    ["places", { items: [cafe, { ...cafe, name: "Hill" }] }, 2],
    ["shipment", { items: [order] }, 0],
  ] as const) {
    const root = draw(kind, data);
    expect(root.querySelector(".rich-form")).not.toBeNull();
    const sync = mountOffers(root, vi.fn(), vi.fn(), () => false);
    sync();
    expect(root.querySelector("[data-choose]")).toBeNull();
    root.className = "chat-message";
    root.dataset.reply = "true";
    sync();
    sync();
    const buttons = root.querySelectorAll<HTMLButtonElement>("[data-choose]");
    expect(buttons).toHaveLength(count);
    expect(root.querySelector("[data-sold-out] button[data-choose]")).toBeNull();
    for (const button of buttons) {
      const item = button.closest<HTMLElement>("article")!;
      expect(button.tabIndex).toBe(0);
      expect(button.getAttribute("aria-label")).toContain(item.dataset.point);
      expect(item.dataset.pointText).toContain(kind === "places" ? cafe.website : bag.url);
    }
  }
});

test("a single store offer keeps its read time and can be chosen from the product page link row", () => {
  const root = draw("products", { items: [bag], source: "2028-12-15T12:30:00+08:00" });
  root.className = "chat-message";
  root.dataset.reply = "true";
  mountOffers(root, () => {}, async () => {}, () => false)();
  expect(root.querySelector(".wx-foot")?.textContent).toBe("2028-12-15T12:30:00+08:00");
  expect(root.querySelectorAll("[data-choose]")).toHaveLength(1);
  expect(root.querySelector<HTMLElement>("article")?.dataset.pointText).toContain(bag.url);
});

test("mixed stores keep their links and unavailable prices stay out of the card and the quote", () => {
  const coat = { title: "Coat", store: "Wool", url: "https://wool.example.org/coat", sold_out: true };
  const root = draw("products", { items: [bag, coat] });
  const rows = root.querySelectorAll<HTMLElement>(".shop-item");
  expect([...rows].map(row => row.querySelector(".shop-store")?.textContent)).toEqual(["Loom", "Wool"]);
  expect(rows[1].querySelector(".shop-price")?.textContent).toBe(t("forms.soldOut"));
  expect(rows[1].dataset.pointText).toContain(coat.url);
  expect(rows[1].dataset.pointText).not.toMatch(/undefined|NaN|USD/);
  for (const patch of [{ price: 10 }, { currency: "EUR" }, { old_price: 15 }]) invalid("products", { items: [{ ...coat, ...patch }] });
});
