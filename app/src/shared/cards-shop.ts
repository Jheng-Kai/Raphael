import { amount as price, currency, date, fields, integer, rows, type Check } from "./form-fields";

type Rating = { value: number; count: number; source?: string };
export type Product = {
  title: string; store: string; url: string; photo?: string; currency?: string; price?: number; old_price?: number;
  sold_out?: boolean; rating?: Rating; sizes?: string[]; colours?: string[]; about?: string;
};
export const deliverySteps = ["ordered", "shipped", "in_transit", "out_for_delivery", "delivered"] as const;
export type Shipment = {
  store: string; order: string; status: (typeof deliverySteps)[number] | "problem"; arrival?: string; photos?: string[]; tracking?: string;
};
export type Place = {
  name: string; category: string; address: string; pin?: number | null; photo?: string; website?: string; phone?: string;
  rating?: Rating & { source: string }; price_level?: number; distance?: { label: string; km: number };
  status?: "open" | "closed"; opens_at?: string;
};
type Heading = { title?: string; source?: string };
export type ShopForm = Heading & (
  | { kind: "places"; items: Place[] }
  | { kind: "shipment"; items: [Shipment] }
  | { kind: "products"; items: Product[]; similar?: Product[]; pairs?: Product[]; verdict?: string }
);

const word: Check = v => typeof v === "string" && v.trim() !== "" && [...v].length <= 160 && !/[\x00-\x1f\x7f\u2028\u2029\ud800-\udfff]/u.test(v);
const url: Check = v => typeof v === "string" && [...v].length <= 2000 &&
  /^https:\/\/(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}(?:[/?#][^\s\x00-\x1f\x7f<>"'\\]*)?$/.test(v);
const number = (max: number, min = 0): Check => v => typeof v === "number" && v >= min && v <= max;
const score = { value: number(5), count: integer(0, 1e9) };
const heading = { title: word, source: word };
const products = rows(v => fields(v, { title: word, store: word, url },
  { price, currency, photo: url, old_price: price, sold_out: s => typeof s === "boolean", rating: r => fields(r, score),
    sizes: rows(word, 24), colours: rows(word, 24), about: word }) && ("price" in v) === ("currency" in v) && (!("old_price" in v) || Number(v.old_price) > Number(v.price)), 12);

const shipment = rows(v => fields(v, { store: word, order: word, status: s => s === "problem" || deliverySteps.some(step => step === s) },
  { arrival: date, photos: rows(url, 4), tracking: url }), 1);

export const phone: Check = v => typeof v === "string" && /^\+?[0-9]{3,15}$/.test(v);
const places = rows(v => fields(v, { name: word, category: word, address: word }, {
  pin: integer(1, 12), photo: url, website: url, phone, price_level: integer(1, 4),
  status: s => s === "open" || s === "closed", opens_at: word,
  distance: d => fields(d, { label: word, km: number(50000) }), rating: r => fields(r, { ...score, source: word }),
}) && (!v.opens_at || v.status === "closed"), 12);

export function parseShopForm(kind: string, v: Record<string, unknown>): ShopForm | null {
  if (kind === "places" && fields(v, { items: places }, heading)) {
    const items = v.items as Place[];
    if (new Set(items.map((p, i) => p.pin ?? i + 1)).size === items.length) return { kind, ...v } as ShopForm;
  }
  if (kind === "shipment" && fields(v, { items: shipment }, heading)) return { kind, ...v } as ShopForm;
  if (kind === "products" && fields(v, { items: products }, { ...heading, similar: products, pairs: products, verdict: word }) &&
    (!v.verdict || Array.isArray(v.items) && v.items.length >= 2 && v.items.length <= 4)) return { kind, ...v } as ShopForm;
  return null;
}

export const discount = (price: number, earlier: number): number => Math.round(100 * (earlier - price) / earlier);
const ratingLine = (r: Rating): string => `${r.value}/5 (${r.count})${r.source ? " · " + r.source : ""}`;
export const productLine = (p: Product): string => [p.title, p.price !== undefined && `${p.currency} ${p.price}`,
  p.old_price && p.price !== undefined && `was ${p.currency} ${p.old_price} (${discount(p.price, p.old_price)}% off)`, p.sold_out && "Sold out",
  p.rating && ratingLine(p.rating), p.store, p.sizes && "Sizes: " + p.sizes.join(", "), p.colours && "Colours: " + p.colours.join(", "), p.about,
].filter(Boolean).join(" · ");

export const shipmentLine = (s: Shipment): string => [s.store, "#" + s.order, s.status.replace(/_/g, " "),
  s.arrival && "Expected " + s.arrival].filter(Boolean).join(" · ");

export const directions = (p: Place): string => "https://www.google.com/maps/dir/?api=1&destination=" +
  encodeURIComponent(p.address).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
export const placeNumber = (p: Place, index: number): number | null => p.pin === undefined ? index + 1 : p.pin;
export const placeLine = (p: Place, index: number): string => [p.pin === null ? p.name : `${placeNumber(p, index)}. ${p.name}`, p.category,
  p.rating && ratingLine(p.rating), p.opens_at ? "Opens at " + p.opens_at : p.status === "open" ? "Open now" : p.status && "Closed",
  p.price_level && "$".repeat(p.price_level), p.address, p.distance && `${p.distance.label} ${p.distance.km} km`, p.phone,
].filter(Boolean).join(" · ");

export function shopText(form: ShopForm): string {
  const products = (items: Product[]) => items.map(p => `${productLine(p)}\n   ${p.url}`);
  const lines = form.kind === "places" ? form.items.flatMap((p, i) => [placeLine(p, i), p.website, directions(p)])
    : form.kind === "shipment" ? [shipmentLine(form.items[0]), form.items[0].tracking] : [...products(form.items), form.verdict,
    ...(form.similar ? ["Similar", ...products(form.similar)] : []),
    ...(form.pairs ? ["Pairs well with", ...products(form.pairs)] : [])];
  return [form.title, ...lines, form.source && "Source: " + form.source].filter(Boolean).join("\n");
}
