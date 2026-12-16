type Rating = { value: number; scale: number; count?: number };
type Price = { currency: string; total: number };
export type Flight = {
  airline: string; logo?: string; from: string; to: string; depart: string; arrive: string; stops: string[];
  fare: number; currency: string; leg?: "outbound" | "return"; bags?: string; changes?: string; refund?: string;
  fees?: { name: string; amount: number }[]; tags?: string[]; url?: string;
};
export type Hotel = {
  name: string; photos?: string[]; stars?: number; rating?: Rating; area?: string; distance?: string;
  check_in: string; check_out: string; url?: string;
} & ((Price & { nightly: number; sold_out?: boolean }) | { sold_out: true });
export type Rental = Price & {
  company: string; size: string; model: string; seats: number; bags: number; transmission: string; photo?: string;
  daily: number; pay: "counter" | "now"; pickup: string; opens?: string; closes?: string; phone?: string; url?: string;
};
export type TripEvent = {
  type: "movie" | "concert" | "game"; title: string; start: string; venue: string; photo?: string; url?: string;
  synopsis?: string; cast?: string[]; director?: string; runtime?: number; rating?: Rating; showtimes?: string[];
};
type Items = { flights: Flight; hotels: Hotel; cars: Rental; events: TripEvent };
export type TravelForm = { [K in keyof Items]: { kind: K; items: Items[K][]; title?: string; source?: string } }[keyof Items];

type Fields = Record<string, unknown>;
type Check = (value: unknown) => boolean;
function record(value: unknown, required: Record<string, Check>, optional: Record<string, Check> = {}): value is Fields {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const fields = { ...required, ...optional };
  return Object.keys(required).every(k => Object.prototype.hasOwnProperty.call(value, k)) &&
    Object.entries(value).every(([k, v]) => Object.prototype.hasOwnProperty.call(fields, k) && fields[k](v));
}
const list = (check: Check, max: number, min = 1): Check => v => Array.isArray(v) && v.length >= min && v.length <= max && v.every(item => check(item));
const words = (v: unknown, max = 160): v is string => typeof v === "string" && !!v.trim() && !/[\u0000-\u001f\ud800-\udfff]/u.test(v) && [...v].length <= max;
const url: Check = v => {
  if (typeof v !== "string" || !words(v, 2000) ||
    !/^https:\/\/(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z][a-zA-Z0-9-]{0,62}(?::[1-9][0-9]{0,4})?(?:[/?#][^\s<>"'\\\x7f]*)?$/.test(v)) return false;
  try { return !!new URL(v).hostname; } catch { return false; }
};
const source: Check = v => words(v) && (!/^\s*(?:[a-zA-Z][a-zA-Z0-9+.-]*:\S|\/\/)/.test(v) || url(v));
const date = (v: unknown): v is string => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v) || v.startsWith("0000")) return false;
  const d = new Date(v + "T00:00Z");
  return Number.isFinite(+d) && d.toISOString().startsWith(v);
};
const time: Check = v => typeof v === "string" && date(v.slice(0, 10)) &&
  /^.{10}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.test(v) && Number.isFinite(Date.parse(v));
const integer = (min: number, max: number): Check => v => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const price: Check = v => typeof v === "number" && v >= 0 && v <= 1e12;
const currency: Check = v => typeof v === "string" && /^[A-Z]{3}$/.test(v);
const count = integer(0, 1e9);
const rating = (hotel: boolean): Check => v => record(v, { value: price, scale: hotel ? n => n === 5 : integer(1, 100), ...(hotel ? { count } : {}) }, { count }) &&
  Number(v.value) <= Number(v.scale);
const phone: Check = v => typeof v === "string" && /^\+?\d[() \d-]{4,30}\d$/.test(v) && /^\d{6,15}$/.test(v.replace(/\D/g, ""));
const flight: Check = v => record(v, {
  airline: words, from: words, to: words, depart: time, arrive: time, stops: list(words, 8, 0), fare: price, currency,
}, {
  logo: url, leg: l => l === "outbound" || l === "return", bags: words, changes: words, refund: words,
  fees: list(f => record(f, { name: words, amount: price }), 8), tags: list(words, 8), url,
}) && Date.parse(String(v.arrive)) > Date.parse(String(v.depart));
const hotel: Check = v => record(v, { name: words, check_in: date, check_out: date }, {
  photos: list(url, 12), stars: integer(1, 5), rating: rating(true), area: words, distance: words,
  sold_out: s => typeof s === "boolean", nightly: price, total: price, currency, url,
}) && String(v.check_in) < String(v.check_out) &&
  (["nightly", "total", "currency"].every(k => k in v) || (v.sold_out === true && !["nightly", "total", "currency"].some(k => k in v)));
const rental: Check = v => record(v, {
  company: words, size: words, model: words, seats: integer(1, 50), bags: integer(0, 50), transmission: words,
  daily: price, total: price, currency, pay: p => p === "counter" || p === "now", pickup: words,
}, { photo: url, opens: time, closes: time, phone, url }) &&
  (!("opens" in v || "closes" in v) || Date.parse(String(v.opens)) < Date.parse(String(v.closes)));
const film: Record<string, Check> = {
  synopsis: v => words(v, 1200), cast: list(words, 20), director: words, runtime: integer(1, 1440), rating: rating(false), showtimes: list(time, 96),
};
const event: Check = v => record(v, {
  type: t => t === "movie" || t === "concert" || t === "game", title: words, start: time, venue: words,
}, { photo: url, url, ...film }) && (v.type === "movie" || !Object.keys(film).some(k => k in v));
const checks = { flights: flight, hotels: hotel, cars: rental, events: event };

export function parseTravel(kind: string, v: Fields): TravelForm | null {
  if (!Object.prototype.hasOwnProperty.call(checks, kind)) return null;
  return record(v, { items: list(checks[kind as keyof Items], 24) }, { title: words, source }) ? { kind, ...v } as TravelForm : null;
}

const line = (...parts: (string | undefined)[]): string => parts.filter(Boolean).join(" · ");
const ratingLine = (r?: Rating): string | undefined => r && `${r.value}/${r.scale}${r.count === undefined ? "" : ` (${r.count})`}`;
export const duration = (item: Flight): number => Math.max(1, Math.round((Date.parse(item.arrive) - Date.parse(item.depart)) / 60000));
export function flightLine(f: Flight): string {
  const min = duration(f);
  return line(f.airline, `${f.from} ${f.depart} → ${f.to} ${f.arrive}`, `${Math.floor(min / 60)} h ${min % 60} min`,
    f.stops.join(", ") || "Nonstop", ...f.tags ?? [], f.bags && "Bags: " + f.bags, f.changes && "Changes: " + f.changes,
    f.refund && "Refund: " + f.refund, ...f.fees?.map(fee => `${fee.name}: ${f.currency} ${fee.amount}`) ?? [], `${f.currency} ${f.fare}`);
}
export const hotelLine = (h: Hotel): string => line(h.name, `${h.check_in} – ${h.check_out}`, h.area, h.distance, h.stars ? h.stars + " stars" : undefined,
  h.sold_out ? "Sold out" : `${h.currency} ${h.nightly} per night · ${h.currency} ${h.total} total`, ratingLine(h.rating));
export const rentalLine = (c: Rental): string => line(c.company, c.size, c.model, `${c.seats} seats`, `${c.bags} bags`, c.transmission,
  `${c.currency} ${c.daily} per day`, `${c.currency} ${c.total} total`, c.pay === "now" ? "Pay now" : "Pay at the counter",
  c.pickup, c.opens && `${c.opens} – ${c.closes}`, c.phone);
export const eventLine = (e: TripEvent): string => line(e.title, e.start, e.venue, e.synopsis, e.director && "Director: " + e.director,
  e.cast && "Cast: " + e.cast.join(", "), e.runtime ? e.runtime + " min" : undefined, e.showtimes && "Showtimes: " + [...e.showtimes].sort().join(", "), ratingLine(e.rating));

export function flightLegs(items: Flight[]): { name?: "outbound" | "return"; flights: Flight[] }[] {
  const back = items.filter(f => f.leg === "return"), out = items.filter(f => f.leg !== "return");
  if (!back.length) return [{ flights: out }];
  return out.length ? [{ name: "outbound", flights: out }, { name: "return", flights: back }] : [{ name: "return", flights: back }];
}

export function travelText(form: TravelForm): string {
  const lines = [form.title ?? form.kind[0].toUpperCase() + form.kind.slice(1)];
  const add = <T extends { url?: string }>(items: T[], describe: (item: T) => string): void => {
    for (const item of items) {
      lines.push(describe(item));
      if (item.url) lines.push("   " + item.url);
    }
  };
  if (form.kind === "flights") {
    for (const leg of flightLegs(form.items)) {
      if (leg.name) lines.push(leg.name === "return" ? "Return" : "Outbound");
      add(leg.flights, flightLine);
    }
  } else if (form.kind === "hotels") add(form.items, hotelLine);
  else if (form.kind === "cars") add(form.items, rentalLine);
  else add(form.items, eventLine);
  if (form.source) lines.push("Source: " + form.source);
  return lines.join("\n");
}
