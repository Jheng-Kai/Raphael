import { deliverySteps, directions, discount, placeLine, placeNumber, productLine, shipmentLine, type Place, type Product, type Shipment, type ShopForm } from "../shared/cards-shop";
import type { ListedProduct } from "./shop-list";
import { pointAttrs } from "./message-point";
import { formatAmount, formatDay, formatPercent } from "./format";
import { getLocale, t } from "./i18n";
import { esc, ico, iconButton } from "./ui";
import "./cards-shop.css";

type Point = (label: string, line: string) => string;
export const shopCaption = (form: ShopForm): string => form.title ?? t(form.kind === "shipment" ? "forms.shipment" : form.kind === "places" ? "forms.places" : "forms.products");
const link = (url: string, label: string, cls = "btn sm"): string =>
  `<a class="${cls}" href="${esc(url)}" data-act="open-url" data-url="${esc(url)}" rel="noreferrer noopener">${esc(label)}</a>`;
const photo = (url?: string, page?: string): string =>
  `<span class="shop-photo" aria-hidden="true"${page ? ` data-product-page="${esc(page)}"` : ""}>${ico("image")}${url ? `<img alt="" loading="lazy" referrerpolicy="no-referrer" draggable="false" src="${esc(url)}">` : ""}</span>`;
const rating = (r: Product["rating"]): string => r
  ? `<span class="shop-rating">${ico("star")}${r.value.toLocaleString(getLocale())} (${r.count.toLocaleString(getLocale())})${r.source ? " · " + esc(r.source) : ""}</span>` : "";

function options(label: string, choices?: string[]): string {
  if (!choices) return "";
  const values = choices.map((value, i) => `<span class="shop-option"${i >= 4 ? " data-extra hidden" : ""}>${esc(value)}</span>`).join("");
  return `<div class="shop-options"><span>${esc(label)}</span>${values}` +
    (choices.length > 4 ? `<button class="btn sm" type="button" data-rich-act="show-options" aria-expanded="false">${esc(t("forms.showAll"))}</button>` : "") + "</div>";
}

function product(p: Product | ListedProduct, point: Point): string {
  const listed = "line" in p;
  const details = listed ? undefined : p;
  const money = (value: number) => esc(formatAmount(value, details!.currency!));
  const price = listed ? esc(p.price) : p.price === undefined ? "" : money(p.price);
  const amount = details?.sold_out ? `<s>${price}</s><b>${esc(t("forms.soldOut"))}</b>` : `<b>${price}</b>`;
  const deal = details?.old_price && details.price !== undefined ? `<span class="shop-deal"><s>${money(details.old_price)}</s> <span class="shop-off">▼ ${esc(formatPercent(discount(details.price, details.old_price)))}</span></span>` : "";
  const line = listed ? p.line : productLine(p) + "\n   " + p.url;
  return `<article class="shop-item" tabindex="0"${details?.sold_out ? " data-sold-out" : ""}${point(p.title, line)}>${photo(details?.photo, listed ? p.url : undefined)}` +
    `<div class="shop-info"><strong class="shop-title" title="${esc(p.title)}">${esc(p.title)}</strong>` +
    (price || details?.sold_out ? `<div class="shop-price">${amount}${deal}</div>` : "") + rating(details?.rating) + `<div class="shop-rest">` +
    `${options(t("forms.size"), details?.sizes)}${options(t("forms.colour"), details?.colours)}` +
    (p.about ? `<div class="shop-about">${listed ? "" : `<b>${esc(t("forms.about"))}</b> `}${esc(p.about)}</div>` : "") +
    `<div class="shop-links">${link(p.url, p.store, "btn sm shop-store")}</div></div></div></article>`;
}

export function listedProductsHTML(items: ListedProduct[], source: string): string {
  return `<section class="rich-block rich-form message-products" data-product-list data-source="${esc(source)}">` +
    `<header class="rich-head"><span>${esc(t("forms.products"))}</span></header>${row(items, item => product(item, pointAttrs))}</section>`;
}

function row<T>(items: T[], render: (item: T, index: number) => string, group?: string): string {
  const layout = group || items.length >= 4 ? "shop-rail" : items.length === 1 ? "shop-wide" : "shop-compare";
  return (group ? `<div class="shop-heading">${esc(group)}</div>` : "") +
    `<div class="shop-row ${layout}">${items.map(render).join("")}</div>`;
}

const statusLabel = {
  ordered: "forms.ordered", shipped: "forms.shipped", in_transit: "forms.in_transit",
  out_for_delivery: "forms.out_for_delivery", delivered: "forms.delivered", problem: "forms.problem",
} as const;

function shipment(s: Shipment, point: Point): string {
  const steps: readonly Shipment["status"][] = s.status === "problem" ? ["ordered", "problem", "delivered"] : deliverySteps;
  const active = steps.indexOf(s.status);
  const timeline = steps.map((step, index) =>
    `<li data-status="${step}"${index === active ? ' aria-current="step"' : index < active ? ' class="shop-done"' : ""}>${esc(t(statusLabel[step]))}</li>`).join("");
  const arrival = s.arrival && formatDay(s.arrival);
  return `<article class="shop-order" tabindex="0"${point(s.order, shipmentLine(s))}>` +
    `<div class="shop-order-head"><strong>${esc(s.store)}</strong><span>#${esc(s.order)}</span>` +
    iconButton("copy", t("forms.copyOrder"), ` data-rich-act="copy-order" data-order="${esc(s.order)}"`) + "</div>" +
    `<ol class="shop-steps">${timeline}</ol>` +
    (arrival ? `<div class="shop-arrival">${esc(t("forms.expected"))} <time datetime="${s.arrival}">${esc(arrival)}</time></div>` : "") +
    `<div class="shop-delivery">${(s.photos ?? []).map(url => photo(url)).join("")}${s.tracking ? link(s.tracking, t("forms.track")) : ""}</div></article>`;
}

function place(p: Place, i: number, point: Point): string {
  const pin = placeNumber(p, i);
  const mark = pin ? `<span class="map-dot" data-kind="pin">${pin}</span>` : "";
  const state = p.opens_at ? t("forms.opens", { p0: p.opens_at }) : p.status === "open" ? t("forms.openNow") : p.status ? t("forms.closed") : "";
  const distance = p.distance ? `${esc(p.distance.label)} · ${esc(p.distance.km.toLocaleString(getLocale(), { style: "unit", unit: "kilometer" }))}` : "";
  return `<article class="shop-item" tabindex="0"${point(p.name, placeLine(p, i) + "\n" + (p.website || directions(p)))}>${photo(p.photo)}` +
    `<div class="shop-info"><div class="shop-place">${mark}<strong>${esc(p.name)}</strong></div>` +
    `<span class="shop-category">${esc(p.category)}${p.price_level ? " · " + "$".repeat(p.price_level) : ""}</span>${rating(p.rating)}` +
    (state ? `<strong class="shop-hours">${esc(state)}</strong>` : "") +
    `<span class="shop-address">${esc(p.address)}</span>${distance ? `<span class="shop-distance">${distance}</span>` : ""}` +
    `<div class="shop-links">${p.phone ? link("tel:" + p.phone, t("forms.call")) : ""}${p.website ? link(p.website, t("forms.website")) : ""}` +
    `${link(directions(p), t("forms.directions"))}</div></div></article>`;
}

export function shopHTML(form: ShopForm, point: Point): string {
  const render = (p: Product) => product(p, point);
  const body = form.kind === "places" ? row(form.items, (p, i) => place(p, i, point))
    : form.kind === "shipment" ? shipment(form.items[0], point) : row(form.items, render) +
    (form.verdict ? `<div class="shop-verdict">${esc(form.verdict)}</div>` : "") +
    (form.similar ? row(form.similar, render, t("forms.similar")) : "") +
    (form.pairs ? row(form.pairs, render, t("forms.pairs")) : "");
  return body + (form.source ? `<footer class="wx-foot"><span>${esc(form.source)}</span></footer>` : "");
}

export function mountShopCards(root: HTMLElement): void {
  root.addEventListener("error", event => {
    const image = event.target;
    if (image instanceof HTMLImageElement && image.matches(".shop-photo > img")) image.remove();
  }, true);
}

export function toggleOptions(button: HTMLElement): void {
  const expanded = button.getAttribute("aria-expanded") !== "true";
  for (const choice of button.parentElement!.querySelectorAll<HTMLElement>("[data-extra]")) choice.hidden = !expanded;
  button.setAttribute("aria-expanded", String(expanded));
  button.textContent = t(expanded ? "forms.showLess" : "forms.showAll");
}
