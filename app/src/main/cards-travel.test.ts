// @vitest-environment happy-dom
import { afterEach, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { formsPlainText, parseAnswerForm } from "../shared/answer-forms";
import { getLocale, setLocale } from "./i18n";
import { messagePlainText, replyContentHTML } from "./message-content";
import { mountOffers } from "./offer-choices";
import { mountRichContent, RICH_POINT } from "./message-rich";

const locale = getLocale();
test("the travel scenes draw real answer forms from the offline fixture", () => {
  const fixture = JSON.parse(readFileSync(__dirname + "/../../scripts/look/fixture.json", "utf8"));
  for (const kind of ["flights", "hotels", "cars", "events"]) {
    const reply = fixture.richContent["form-" + kind];
    expect(reply).toBeTruthy();
    const root = document.createElement("div");
    root.innerHTML = replyContentHTML(reply);
    expect(root.querySelector(".rich-form.message-" + kind)).not.toBeNull();
    const pictures = root.querySelectorAll("img");
    expect(pictures.length).toBeGreaterThan(0);
    for (const picture of pictures) expect(fixture.imageResponses[picture.src]).toBeTruthy();
  }
});
afterEach(() => { setLocale(locale); document.body.replaceChildren(); });

const photo = "https://images.example.test/trip.jpg?a=1&b=2", url = "https://example.test/details";
const start = "2027-02-07T22:00:00-08:00", end = "2027-02-09T05:00:00+08:00";
const flight = { airline: "Sky", logo: photo, from: "SFO", to: "TPE", depart: start, arrive: end, fare: 440, currency: "USD",
  stops: ["NRT"], bags: "One bag", changes: "Allowed", refund: "No refund", fees: [{ name: "Seat", amount: 12 }], tags: ["No change fee"], url };
const hotel = { name: "Bay", photos: [photo, photo + "2"], stars: 4, rating: { value: 4.5, scale: 5, count: 81 }, area: "Marina",
  distance: "1 km from port", nightly: 100, total: 210, currency: "USD", check_in: "2027-02-09", check_out: "2027-02-11", url };
const car = { company: "City", size: "Compact", model: "Iris", photo, seats: 4, bags: 2, transmission: "Manual", daily: 42.5,
  total: 100, currency: "USD", pay: "counter", pickup: "Pier", opens: start, closes: end, phone: "+1 (202) 555-0142", url };
const movie = { type: "movie", title: "Shore", venue: "Plaza", photo, start, runtime: 123, synopsis: "A trip",
  cast: ["Lee", "Yu"], director: "Kay", rating: { value: 8, scale: 10 }, showtimes: [start, end], url };
const examples = { flights: flight, hotels: hotel, cars: car, events: movie };
const fence = (kind: string, items: unknown[]) => "```" + kind + "\n" + JSON.stringify({ title: "Choices", items, source: "Guide" }) + "\n```";
function mount(kind: string, items: unknown[]) {
  setLocale("en");
  const root = document.createElement("div");
  root.innerHTML = replyContentHTML(fence(kind, items));
  document.body.append(root);
  mountRichContent(root);
  return root;
}

function travelStyles(): void {
  const style = document.createElement("style");
  style.textContent = ["styles.css", "message-rich.css", "cards-travel.css"].map(file => readFileSync(__dirname + "/" + file, "utf8")).join("\n");
  document.body.append(style);
}

test("travel rows keep both edges of the hover fill away from words, including the first and last choices", () => {
  travelStyles();
  for (const [kind, items] of [["flights", [flight]], ["hotels", [hotel]], ["hotels", [hotel, hotel]],
    ["cars", Array(4).fill(car)], ["events", [movie]]] as const) {
    const rows = mount(kind, [...items]).querySelectorAll(".trip-row");
    expect(rows).toHaveLength(items.length);
    for (const row of rows) {
      const css = getComputedStyle(row);
      expect(parseFloat(css.paddingInlineStart || css.paddingInline || "0"), kind).toBeGreaterThanOrEqual(6);
      expect(parseFloat(css.paddingInlineEnd || css.paddingInline || "0"), kind).toBeGreaterThanOrEqual(6);
    }
  }
});

test("the travel gallery counter and arrows can wrap without pushing past the header edge", () => {
  travelStyles();
  const header = mount("hotels", [hotel]).querySelector(".rich-head")!;
  const controls = getComputedStyle(header.querySelector(".trip-controls")!);
  expect(controls.marginInlineEnd).toMatch(/^0(px)?$/);
  expect(getComputedStyle(header).flexWrap).toBe("wrap");
  expect(controls.flexWrap).toBe("wrap");
  expect(controls.flexShrink).toBe("1");
});

test("travel rows, links and controls resist selection while ordinary words remain selectable", () => {
  travelStyles();
  mount("flights", Array(9).fill(flight));
  mount("hotels", [hotel]);
  mount("cars", Array(5).fill(car));
  mount("events", [{ ...movie, showtimes: Array(9).fill(start) }]);
  expect(document.querySelectorAll(".trip-more")).toHaveLength(3);
  expect(document.querySelectorAll("[data-trip-step]")).toHaveLength(2);
  for (const part of document.querySelectorAll(".trip [data-point], .trip button, .trip a")) {
    expect(getComputedStyle(part).userSelect, part.className).toBe("none");
  }
  for (const text of document.querySelectorAll(".trip, .trip .rich-head > span, .trip footer > span")) {
    expect(getComputedStyle(text).userSelect, text.className).not.toBe("none");
  }
});

for (const [kind, item] of Object.entries(examples)) {
  test(kind + " is a shared card with a safe picture, a browser link and a quotable plain line", () => {
    const root = mount(kind, [item]), text = fence(kind, [item]), plain = formsPlainText(text);
    expect(root.querySelector(".rich-block.rich-form.message-" + kind + " .rich-head")?.textContent).toContain("Choices");
    expect(plain).toBe(messagePlainText(text, true));
    expect(plain).toContain(url);
    expect(plain).not.toContain(photo);
    expect(plain).not.toContain("```");
    const row = root.querySelector<HTMLElement>("[data-point]")!, seen: string[] = [];
    root.addEventListener(RICH_POINT, e => seen.push((e as CustomEvent).detail.text));
    row.click();
    row.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    expect(row.tabIndex).toBe(0);
    const link = row.querySelector<HTMLAnchorElement>('a[data-act="open-url"][href^="https://"]')!;
    expect(link.dataset.url).toBe(url);
    link.addEventListener("click", e => e.preventDefault());
    link.click();
    expect(seen).toEqual([row.dataset.pointText, row.dataset.pointText]);
    expect(plain).toContain(seen[0]);
    const img = root.querySelector<HTMLImageElement>("img")!;
    expect(img.getAttribute("src")).toBe(photo);
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(img.getAttribute("referrerpolicy")).toBe("no-referrer");
    const box = img.parentElement!;
    img.dispatchEvent(new Event("error"));
    expect(box.isConnected && (!img.isConnected || img.hidden)).toBe(true);
  });

  test(kind + " refuses malformed fields and keeps unsafe and unfinished fences inert", () => {
    const text = fence(kind, [item]);
    expect(parseAnswerForm(kind.toUpperCase() + ":", JSON.stringify({ items: [item] }))?.kind).toBe(kind);
    const attack = '<img src="https://bad.test" onerror="alert(1)"><script>bad()</script>';
    const root = document.createElement("div");
    root.innerHTML = replyContentHTML(text.replace("Choices", JSON.stringify(attack).slice(1, -1)));
    expect(root.textContent).toContain(attack);
    expect(root.querySelector("script,[onerror],img[src^='https://bad.test']")).toBeNull();
    for (const bad of [{ book: true }, { url: "https://user:pwd@host" }, { url: "javascript:x" }, { url: "https://" },
      { url: "http://a.test" }, { url: "https://a.test/\"bad" }, { url: "https://a.test/" + "x".repeat(2000) }]) {
      const raw = fence(kind, [{ ...item, ...bad }]);
      expect(formsPlainText(raw)).toBe(raw);
      expect(replyContentHTML(raw)).toContain("<pre>");
    }
    expect(replyContentHTML(text.slice(0, -3))).toContain(`message-${kind}`);
    expect(replyContentHTML(text.slice(0, -6))).toContain("<pre>");
    expect(parseAnswerForm(kind, JSON.stringify({ items: Array(25).fill(item) }))).toBeNull();
    expect(parseAnswerForm(kind, JSON.stringify({ items: [item] }) + " ".repeat(24000))).toBeNull();
  });
}

test("only HTTPS source links reach the browser and plain source names stay text", () => {
  const text = fence("events", [movie]);
  const root = document.createElement("div");
  root.innerHTML = replyContentHTML(text.replace("Guide", url));
  expect(root.querySelector("footer a[data-act=open-url]")?.getAttribute("href")).toBe(url);
  root.innerHTML = replyContentHTML(text);
  expect(root.querySelector("footer a")).toBeNull();
  for (const bad of ["http://example.test", "javascript:alert(1)", "//example.test/path", "https://"]) {
    const raw = text.replace("Guide", bad);
    expect(formsPlainText(raw)).toBe(raw);
  }
});

test("travel fields enforce local dates, offsets, scales, prices, photos, counts and telephone syntax", () => {
  for (const [kind, item, changes] of [
    ["flights", flight, [{ depart: "2027-01-04T07:12" }, { arrive: start }, { currency: "us" }, { fare: "1" },
      { stops: [null] }, { logo: "data:image/png,test" }, { fees: [{ amount: -5, name: "Fee" }] }]],
    ["hotels", hotel, [{ check_in: "2027-02-29" }, { check_out: "2027-02-01" }, { photos: [photo, "http://a.test"] },
      { rating: { value: 4.2, count: 2 } }, { rating: { value: 6, scale: 5, count: 0 } }, { nightly: -1 }]],
    ["cars", car, [{ pay: "paid" }, { phone: "+1-800;ext=5" }, { bags: 1.5 }, { opens: "08:00" }, { total: true }]],
    ["events", movie, [{ type: "game" }, { start: "2027-01-04T07:10+25:00" }, { showtimes: [start, "08:15"] },
      { rating: { value: 11, scale: 10 } }, { cast: Array(21).fill("A") }]],
  ] as const) {
    expect(parseAnswerForm(kind, JSON.stringify({ items: [item] }))).not.toBeNull();
    for (const change of changes) expect(parseAnswerForm(kind, JSON.stringify({ items: [item, { ...item, ...change }] }))).toBeNull();
  }
});

test("flights group each leg, disclose fees above fares and expand beyond eight", () => {
  const items = [{ ...flight, leg: "return", airline: "Homebound" }, ...Array(9).fill(flight)];
  const root = mount("flights", items), legs = root.querySelectorAll(".trip-leg");
  expect(legs).toHaveLength(2);
  expect(legs[0].textContent).toContain("Outbound");
  expect(legs[1].textContent).toContain("Homebound");
  expect(legs[0].querySelectorAll(".trip-row:not([hidden])")).toHaveLength(8);
  const row = legs[0].querySelector<HTMLElement>(".trip-row")!;
  for (const word of ["Sky", "SFO", "TPE", "22:00", "05:00", "15", "NRT", "US$", "No change fee"]) expect(row.textContent).toContain(word);
  const details = row.querySelector<HTMLElement>(".trip-rules")!;
  expect(details.hidden).toBe(true);
  row.querySelector<HTMLButtonElement>("button")!.click();
  expect(details.hidden).toBe(false);
  for (const word of ["One bag", "Allowed", "No refund", "Seat", "12"]) expect(details.textContent).toContain(word);
  expect(row.textContent!.indexOf("Seat")).toBeLessThan(row.textContent!.indexOf("440"));
  legs[0].querySelector<HTMLButtonElement>(".trip-more")!.click();
  expect(legs[0].querySelectorAll(".trip-row:not([hidden])")).toHaveLength(9);
});

test("hotels cycle one gallery, compare two or three stays and scroll four with sold out in words", () => {
  const root = mount("hotels", [hotel]);
  expect(root.textContent).toContain("1 / 2");
  root.querySelector<HTMLButtonElement>('[data-trip-step="1"]')!.click();
  expect(root.textContent).toContain("2 / 2");
  expect(root.querySelector(".trip-picture:not([hidden]) img")?.getAttribute("src")).toBe(photo + "2");
  root.querySelector<HTMLButtonElement>('[data-trip-step="-1"]')!.click();
  expect(root.textContent).toContain("1 / 2");
  for (const word of ["Bay", "4.5/5", "81", "Marina", "1 km", "100", "210", "Feb 11, 2027"]) expect(root.textContent).toContain(word);
  for (const length of [2, 3]) expect(mount("hotels", Array(length).fill(hotel)).querySelectorAll(".trip-compare .trip-row")).toHaveLength(length);
  const four = mount("hotels", [{ name: "Port", sold_out: true, check_in: hotel.check_in, check_out: hotel.check_out }, hotel, hotel, hotel]);
  expect(four.querySelectorAll(".trip-rail .trip-row")).toHaveLength(4);
  expect(four.textContent).toContain("Sold out");
});

test("cars show pickup, phone, payment terms and reveal the fifth rental", () => {
  const root = mount("cars", [car, car, car, car, { ...car, pay: "now" }]);
  expect(root.querySelectorAll(".trip-rail .trip-row:not([hidden])")).toHaveLength(4);
  for (const word of ["Compact", "Iris", "City", "Manual", "42.5", "100", "Pier", "22:00", "05:00", "Pay at the counter"]) expect(root.textContent).toContain(word);
  expect(root.querySelector("a[href^='tel:']")?.getAttribute("href")).toBe("tel:+12025550142");
  root.querySelector<HTMLButtonElement>(".trip-more")!.click();
  expect(root.querySelectorAll(".trip-row:not([hidden])")).toHaveLength(5);
  expect(root.textContent).toContain("Pay now");
});

test("events group movie showtimes by venue day and reveal only that day's extra times", () => {
  const times = Array.from({ length: 10 }, (_, n) => "2027-02-07T" + (n + 13) + ":00-08:00");
  const concert = { type: "concert", start, venue: "Pier", title: "Blue", url };
  const root = mount("events", [{ ...movie, showtimes: [end, ...times] }, concert, { ...concert, type: "game", title: "Cup" }]);
  for (const word of ["Shore", "Plaza", "Lee", "Yu", "Kay", "A trip", "123", "8/10", "Blue", "Cup", "Tickets"]) expect(root.textContent).toContain(word);
  const days = root.querySelectorAll(".trip-day");
  expect(days).toHaveLength(2);
  expect(days[0].querySelectorAll("time:not([hidden])")).toHaveLength(8);
  days[0].querySelector<HTMLButtonElement>(".trip-more")!.click();
  expect(days[0].querySelectorAll("time:not([hidden])")).toHaveLength(10);
  expect(days[1].querySelectorAll("time")).toHaveLength(1);
  expect(days[1].querySelector(".trip-more")).toBeNull();
});

test("opening a flight's details leaves its price and link at the top right", () => {
  const css = readFileSync("src/main/cards-travel.css", "utf8");
  expect(css).toMatch(/\.trip-fare \{ grid-column: -2; grid-row: 1;/);
  expect(css).not.toMatch(/:has\(\.trip-rules[^)]*\)\) \.trip-fare/);
});

test("only distant gallery and event pictures take the plain travel picture height", () => {
  const sheet = document.head.appendChild(document.createElement("style"));
  const css = readFileSync(__dirname + "/cards-travel.css", "utf8").replace(/\r\n/g, "\n");
  const width = 560;
  sheet.textContent = css.replace("clamp(10rem, 42cqi, 18rem)", `${width * 0.42}px`);
  document.body.innerHTML = '<ol class="thread"><li><div class="trip-list"><div class="trip-gallery"><span class="trip-picture"></span></div></div><div class="message-events"><div class="trip-list"><span class="trip-picture"></span></div></div><div class="trip-carrier"><span class="trip-picture"></span></div></li></ol>';
  const row = document.querySelector("li")!;
  const heights = () => [...row.querySelectorAll(".trip-picture")].map(picture => getComputedStyle(picture).height);
  try {
    const before = heights();
    expect(before.slice(0, 2)).toEqual(["235.2px", "235.2px"]);
    row.toggleAttribute("data-far", true);
    const far = heights();
    expect(far[0]).toBe(far[1]);
    expect(far[0]).toMatch(/^(?:10rem|160px)$/);
    expect(far[0]).not.toBe(before[0]);
    expect(far[2]).toBe(before[2]);
    row.removeAttribute("data-far");
    expect(heights()).toEqual(before);
  } finally { sheet.remove(); document.body.replaceChildren(); }
});

test("each available travel offer can send the same quote as the row including its address", async () => {
  for (const [kind, example] of Object.entries(examples)) {
    const root = mount(kind, [example, { ...example, url: undefined }, ...(kind === "hotels" ? [{ ...hotel, sold_out: true }] : [])]);
    expect(root.querySelector("[data-choose]")).toBeNull();
    root.className = "chat-message";
    root.dataset.reply = "true";
    const taken: unknown[] = [], sent: unknown[] = [];
    mountOffers(root, point => taken.push(point), async item => { sent.push(item.quote); }, () => false)();
    expect(root.querySelectorAll("[data-choose]"), kind).toHaveLength(2);
    expect(root.querySelector("[data-sold-out] button")).toBeNull();
    const first = root.querySelector<HTMLElement>("article")!;
    first.click();
    expect(first.dataset.pointText).toContain(url);
    first.querySelector<HTMLButtonElement>("[data-choose]")!.click();
    await Promise.resolve();
    expect(taken).toHaveLength(1);
    expect(sent).toEqual(taken);
  }
});

test("a local return across the date line keeps both durations with one price and one choice", () => {
  setLocale("en");
  const outbound = { ...flight, depart: "2027-02-07T22:00", arrive: "2027-02-07T15:20", minutes: 560 };
  const inbound = { airline: "Moon", from: "TPE", to: "SFO", depart: "2027-02-09T15:00", arrive: "2027-02-10T19:00", stops: [], minutes: 600 };
  const item = { ...outbound, inbound };
  const root = document.createElement("div");
  root.className = "chat-message";
  root.dataset.reply = "true";
  root.innerHTML = replyContentHTML(fence("flights", [item]).replace("Guide", "Kiwi.com"));
  mountOffers(root, () => {}, async () => {}, () => false)();
  expect(root.querySelectorAll(".trip-route")).toHaveLength(2);
  expect(root.querySelectorAll(".trip-fare")).toHaveLength(1);
  expect(root.querySelectorAll("[data-choose]")).toHaveLength(1);
  const quote = root.querySelector<HTMLElement>("article")!.dataset.pointText!;
  expect(quote).toContain("9 h 20 min");
  expect(quote).toContain("Moon");
  expect(quote).toContain("10 h 0 min");
  expect(quote.match(/USD 440/g)).toHaveLength(1);
  for (const bad of [{ minutes: 0 }, { minutes: 10081 }, { minutes: 1.1 }, { leg: "return" }, { minutes: undefined },
    { arrive: "2027-02-30T12:00" }, { inbound: { ...inbound, fare: 10 } }, { inbound: { ...inbound, minutes: undefined } }]) {
    expect(parseAnswerForm("flights", JSON.stringify({ items: [{ ...item, ...bad }] }))).toBeNull();
  }
});

test("the hotel seller labels the offer link and a ten point score stays out of ten", () => {
  const item = { ...hotel, seller: "Inn desk", rating: { value: 8.6, count: 40, scale: 10 } };
  const root = mount("hotels", [item]);
  expect(root.querySelector(".trip-rating")?.textContent).toBe("8.6/10 (40)");
  expect(root.querySelector(".trip-cost a")?.textContent).toBe(item.seller);
  expect(root.querySelector(".trip-cost a")?.getAttribute("href")).toBe(url);
  for (const bad of [{ seller: "" }, { rating: { ...item.rating, scale: 9 } }, { rating: { ...item.rating, value: 11 } }]) {
    expect(parseAnswerForm("hotels", JSON.stringify({ items: [{ ...item, ...bad }] }))).toBeNull();
  }
});

test.each(["flights", "hotels"])("each %s offer links and quotes its own seller", kind => {
  const item = kind === "flights" ? flight : hotel;
  const items = ["Sky", "Bay"].map(seller => ({ ...item, seller, url: "https://" + seller.toLowerCase() + ".example/trip" }));
  const root = mount(kind, items);
  const rows = root.querySelectorAll<HTMLElement>("article[data-point]");
  expect(rows).toHaveLength(2);
  items.forEach(({ seller, url }, index) => {
    expect(rows[index].querySelector("a")?.textContent).toBe(seller);
    expect(rows[index].dataset.pointText).toContain(seller);
    expect(rows[index].dataset.pointText).toContain(url);
  });
});
