import { duration, eventLine, flightLegs, flightLine, hotelLine, rentalLine, type Flight, type FlightSegment, type Hotel, type Rental, type TravelForm, type TripEvent } from "../shared/cards-travel";
import { formatAmount, formatDay, formatNumber, listText } from "./format";
import { getLocale, t } from "./i18n";
import { esc, ico, iconButton } from "./ui";
import "./cards-travel.css";

type Point = (label: string, text: string) => string;
const detail = (value: string): string => `<span class="trip-meta">${esc(value)}</span>`;
const fact = (label: string, value: string): string => `<span><span class="trip-label">${esc(label)}</span> ${esc(value)}</span>`;
const link = (url?: string, label = t("card.details")): string => url
  ? `<a class="message-link" href="${esc(url)}" data-act="open-url" data-url="${esc(url)}" rel="noreferrer noopener">${esc(label)}</a>` : "";
const seller = (url?: string, label?: string): string => url ? link(url, label || new URL(url).hostname) : label ? detail(label) : "";
const unit = (amount: number, unit: "hour" | "minute"): string => amount.toLocaleString(getLocale(), { style: "unit", unit, unitDisplay: "short" });
const day = (date: string): string => `<span class="trip-date">${esc(formatDay(date))}</span>`;
const clock = (iso: string): string => `<time datetime="${esc(iso)}" title="${esc(iso)}">${esc(iso.slice(11, 16))}</time>`;
const stars = (r?: Hotel["rating"]): string => r ? `<span class="trip-rating">${formatNumber(r.value, 2)}/${formatNumber(r.scale, 2)}${r.count === undefined ? "" : ` (${r.count.toLocaleString(getLocale())})`}</span>` : "";
const picture = (src: string, index = 0): string =>
  `<span class="trip-picture" aria-hidden="true"${index ? " hidden" : ""}>${ico("image")}<img alt="" loading="lazy" referrerpolicy="no-referrer" src="${esc(src)}"></span>`;
const more = (label: string): string => `<button class="btn sm trip-more" type="button" data-rich-act="trip-more">${esc(label)}</button>`;

function segment(f: FlightSegment, logo?: string): string {
  const minutes = duration(f);
  const length = [minutes >= 60 && unit(Math.floor(minutes / 60), "hour"), minutes % 60 && unit(minutes % 60, "minute")].filter(Boolean).join(" ");
  const stops = f.stops.length ? t("forms.stops", { p0: f.stops.length, p1: listText(f.stops) }) : t("forms.nonstop");
  const airport = (code: string, iso: string) =>
    `<span class="trip-airport"><b>${clock(iso)}</b> ${esc(code)}<span class="trip-meta">${day(iso.slice(0, 10))}</span></span>`;
  return `<span class="trip-carrier">${logo ? picture(logo) : ""}<strong>${esc(f.airline)}</strong></span>` +
    `<span class="trip-route">${airport(f.from, f.depart)}<span class="trip-path">${esc(length)}${detail(stops)}</span>${airport(f.to, f.arrive)}</span>`;
}

function flight(f: Flight, index: number, point: Point): string {
  const rules = [
    f.bags && fact(t("forms.bags"), f.bags), f.changes && fact(t("forms.changes"), f.changes),
    f.refund && fact(t("forms.refund"), f.refund), ...f.fees?.map(fee => fact(fee.name, formatAmount(fee.amount, f.currency))) ?? [],
  ].filter(Boolean).join("");
  const name = `${f.airline} · ${f.from} → ${f.to}`;
  return `<article class="trip-row trip-flight" tabindex="0"${point(name, flightLine(f) + (f.url ? "\n   " + f.url : ""))}${index >= 8 ? " hidden" : ""}>` +
    segment(f, f.logo) + (f.inbound ? segment(f.inbound) : "") +
    `<span class="trip-terms">${(f.tags ?? []).map(tag => `<span class="trip-tag">${esc(tag)}</span>`).join("")}` +
    (rules ? `<button type="button" class="btn sm" data-rich-act="trip-rules" aria-expanded="false">${esc(t("cards.show"))}</button>` : "") + `</span>` +
    (rules ? `<span class="trip-rules" hidden>${rules}</span>` : "") +
    `<span class="trip-fare"><strong>${esc(formatAmount(f.fare, f.currency))}</strong>${seller(f.url, f.seller)}</span></article>`;
}

function hotel(h: Hotel, single: boolean, point: Point): string {
  const pictures = single ? h.photos : h.photos?.slice(0, 1);
  const cost = h.sold_out ? `<strong>${esc(t("forms.hotelSoldOut"))}</strong>` :
    `<strong>${esc(t("forms.nightly", { p0: formatAmount(h.nightly, h.currency) }))}</strong>${detail(t("forms.total", { p0: formatAmount(h.total, h.currency) }))}`;
  return `<article class="trip-row trip-hotel" tabindex="0"${h.sold_out ? " data-sold-out" : ""}${point(h.name, hotelLine(h) + (h.url ? "\n   " + h.url : ""))}>` +
    `<span class="trip-gallery">${pictures?.map(picture).join("") ?? ""}</span><strong>${esc(h.name)}</strong>` +
    `<span class="trip-score">${h.stars ? `<span class="trip-stars">${"★".repeat(h.stars)}</span>` : ""}${stars(h.rating)}</span>` +
    detail([h.area, h.distance].filter(Boolean).join(" · ")) + `<span class="trip-meta">${day(h.check_in)} – ${day(h.check_out)}</span>` +
    `<span class="trip-cost">${cost}${seller(h.url, h.seller)}</span></article>`;
}

function rental(c: Rental, index: number, point: Point): string {
  const hours = c.opens && c.closes ? detail(`${c.opens.slice(11, 16)} – ${c.closes.slice(11, 16)}`) : "";
  const phone = c.phone ? link("tel:" + c.phone.replace(/[^+0-9]/g, ""), c.phone) : "";
  return `<article class="trip-row" tabindex="0"${point(c.model, rentalLine(c) + (c.url ? "\n   " + c.url : ""))}${index >= 4 ? " hidden" : ""}>` +
    (c.photo ? picture(c.photo) : "") + `<strong>${esc(c.model)}</strong>${detail([c.size, c.company].join(" · "))}` +
    detail(`${t("forms.seats")} ${c.seats} · ${t("forms.bags")} ${c.bags} · ${c.transmission}`) +
    `<span class="trip-cost"><strong>${esc(t("forms.dailyPrice", { p0: formatAmount(c.daily, c.currency) }))}</strong>` +
    detail(t("forms.total", { p0: formatAmount(c.total, c.currency) })) + detail(c.pay === "counter" ? t("forms.payCounter") : t("forms.payNow")) + `</span>` +
    fact(t("forms.pickup"), c.pickup) + hours + phone + link(c.url) + `</article>`;
}

function showtimes(times: string[]): string {
  const days = new Map<string, string[]>();
  for (const time of [...times].sort()) {
    const date = time.slice(0, 10);
    if (!days.has(date)) days.set(date, []);
    days.get(date)!.push(time);
  }
  return [...days].map(([date, entries]) =>
    `<section class="trip-day"><strong>${day(date)}</strong><span class="trip-times">` +
    entries.map((time, i) => `<time datetime="${esc(time)}" title="${esc(time)}"${i >= 8 ? " hidden" : ""}>${esc(time.slice(11, 16))}</time>`).join("") +
    `</span>${entries.length > 8 ? more(t("chat.showAll")) : ""}</section>`).join("");
}

function event(e: TripEvent, point: Point): string {
  return `<article class="trip-row" tabindex="0"${point(e.title, eventLine(e) + (e.url ? "\n   " + e.url : ""))}>` +
    (e.photo ? picture(e.photo) : "") + `<strong>${esc(e.title)}</strong>` +
    `<span>${day(e.start.slice(0, 10))} ${clock(e.start)} · ${esc(e.venue)}</span>` +
    (e.runtime || e.rating ? `<span class="trip-score">${e.runtime ? esc(unit(e.runtime, "minute")) : ""}${stars(e.rating)}</span>` : "") +
    (e.synopsis ? `<span>${esc(e.synopsis)}</span>` : "") +
    (e.director ? fact(t("forms.director"), e.director) : "") + (e.cast ? fact(t("forms.cast"), listText(e.cast)) : "") +
    (e.showtimes ? showtimes(e.showtimes) : "") + link(e.url, t("forms.tickets")) + `</article>`;
}

export function travelHTML(form: TravelForm, source: string, point: Point): string {
  const titles = { flights: "forms.flights", hotels: "forms.hotels", cars: "forms.cars", events: "forms.events" } as const;
  const title = form.title ?? t(titles[form.kind]);
  let body: string, controls = "";
  const count = form.items.length;
  if (form.kind === "flights") {
    body = flightLegs(form.items).map(({ name, flights }) =>
      `<section class="trip-leg">${name ? `<strong>${esc(t(name === "return" ? "forms.return" : "forms.outbound"))}</strong>` : ""}<div class="trip-list">` +
      flights.map((f, i) => flight(f, i, point)).join("") + `</div>${flights.length > 8 ? more(t("forms.moreFlights")) : ""}</section>`).join("");
  } else {
    let rows: string;
    if (form.kind === "hotels") {
      const photos = form.items[0].photos?.length ?? 0;
      if (count === 1 && photos > 1) {
        controls = `<div class="trip-controls"><span aria-live="polite">1 / ${photos}</span>` +
          iconButton("left", t("agent.previousImage"), ' data-rich-act="trip-photo" data-trip-step="-1"') +
          iconButton("right", t("agent.nextImage"), ' data-rich-act="trip-photo" data-trip-step="1"') + "</div>";
      }
      rows = form.items.map(h => hotel(h, count === 1, point)).join("");
    } else if (form.kind === "cars") rows = form.items.map((c, i) => rental(c, i, point)).join("");
    else rows = form.items.map(e => event(e, point)).join("");
    const layout = count >= 4 ? "trip-rail" : count > 1 && form.kind === "hotels" ? "trip-compare" : "trip-list";
    body = `<div class="${layout}" role="group" aria-label="${esc(title)}">${rows}</div>` +
      (form.kind === "cars" && count > 4 ? more(t("forms.viewAll")) : "");
  }
  const credit = form.source?.startsWith("https://") ? link(form.source, form.source) : esc(form.source ?? "");
  const foot = credit ? `<footer class="wx-foot"><span>${credit}</span></footer>` : "";
  return `<section class="rich-block rich-form message-${form.kind} trip" data-source="${esc(source)}">` +
    `<header class="rich-head"><span>${esc(title)}</span>${controls}</header>${body}${foot}</section>`;
}

export function travelAction(block: HTMLElement, button: HTMLElement): void {
  if (button.dataset.richAct === "trip-rules") {
    const rules = button.closest(".trip-row")!.querySelector<HTMLElement>(".trip-rules")!;
    rules.hidden = !rules.hidden;
    button.setAttribute("aria-expanded", String(!rules.hidden));
    button.textContent = t(rules.hidden ? "cards.show" : "cards.hide");
  } else if (button.dataset.richAct === "trip-photo") {
    const pictures = [...block.querySelectorAll<HTMLElement>(".trip-picture")];
    const current = pictures.findIndex(p => !p.hidden);
    const next = (current + Number(button.dataset.tripStep) + pictures.length) % pictures.length;
    pictures[current].hidden = true;
    pictures[next].hidden = false;
    block.querySelector(".trip-controls span")!.textContent = `${next + 1} / ${pictures.length}`;
  } else {
    const extra = button.previousElementSibling!.querySelectorAll<HTMLElement>(":scope > [hidden]");
    extra.forEach(item => { item.hidden = false; });
    if (button.matches(":focus-visible")) extra[0]?.focus({ preventScroll: true });
    button.hidden = true;
  }
}
