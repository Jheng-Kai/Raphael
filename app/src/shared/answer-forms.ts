import { object, keys, word, number, list, maybe } from "./form-fields";
import { dataText, parseDataCard, type DataCard } from "./cards-data";
import { parseShopForm, shopText, type ShopForm } from "./cards-shop";
import { parseTravel, travelText, type TravelForm } from "./cards-travel";

type Day = { day: string; condition: string; high: number; low: number; rain?: number };
type Hour = { time: string; condition: string; temp: number; rain?: number };
type Now = { temp: number; condition: string; feels?: number; humidity?: number; wind?: string };
type Card = { title: string; line?: string; owner?: string };
type Series = { name: string; values: number[] };
export type MapPoint = { label: string; kind: "home" | "work" | "pin"; lat: number; lng: number; line?: string; url?: string; from?: { label: string; km: number }[] };
export type AnswerForm =
  | DataCard
  | ShopForm
  | TravelForm
  | { kind: "forecast"; place: string; units: string; days: Day[]; now?: Now; hours?: Hour[]; source?: string; updated?: string }
  | { kind: "board"; columns: { title: string; cards: Card[] }[] }
  | { kind: "chart"; type: "bar" | "line"; title: string; units: string; labels: string[]; series: Series[] }
  | { kind: "map"; title: string; points: MapPoint[]; source?: string };

const temperature = (v: unknown): v is number => number(v) && Math.abs(v) <= 1000;
const percent = (v: unknown): boolean => number(v) && v >= 0 && v <= 100;
const forecastDay = (d: unknown): boolean => object(d) && keys(d, ["day", "condition", "high", "low"], ["rain"]) && word(d.day) && word(d.condition) &&
  temperature(d.high) && temperature(d.low) && d.high >= d.low && maybe(d, "rain", percent);
const forecastHour = (h: unknown): boolean => object(h) && keys(h, ["time", "condition", "temp"], ["rain"]) && word(h.time) && word(h.condition) &&
  temperature(h.temp) && maybe(h, "rain", percent);
const forecastNow = (n: unknown): boolean => object(n) && keys(n, ["temp", "condition"], ["feels", "humidity", "wind"]) && temperature(n.temp) && word(n.condition) &&
  maybe(n, "feels", temperature) && maybe(n, "humidity", percent) && maybe(n, "wind", word);

const between = (v: unknown, low: number, high: number): boolean => number(v) && v >= low && v <= high;
const httpsUrl = (v: unknown): boolean => typeof v === "string" && /^https:\/\/[^\s<>"']{1,1990}$/.test(v);
const mapPoint = (p: unknown): boolean => object(p) && keys(p, ["label", "kind", "lat", "lng"], ["line", "url", "from"]) && word(p.label) &&
  (p.kind === "home" || p.kind === "work" || p.kind === "pin") && between(p.lat, -90, 90) && between(p.lng, -180, 180) && maybe(p, "line", word) && maybe(p, "url", httpsUrl) &&
  maybe(p, "from", f => list(f, 4) && f.every(d => object(d) && keys(d, ["label", "km"]) && word(d.label) && between(d.km, 0, 50000)));

export const isAnswerFormKind = (info: string): boolean => /^(forecast|board|chart|map|stock|holdings|spending|balances|transactions|scores|products|shipment|places|flights|hotels|cars|events):?$/i.test(info);

export function parseAnswerForm(info: string, source: string): AnswerForm | null {
  if (!isAnswerFormKind(info) || source.length > 24000) return null;
  const kind = info.toLowerCase().replace(/:$/, "");
  try {
    const v: unknown = JSON.parse(source);
    if (!object(v)) return null;
    if (kind === "products" || kind === "shipment" || kind === "places") return parseShopForm(kind, v);
    if (kind === "forecast" && keys(v, ["place", "units", "days"], ["now", "hours", "source", "updated"]) && word(v.place) && word(v.units) &&
      list(v.days, 7) && v.days.every(forecastDay) && maybe(v, "now", forecastNow) && maybe(v, "hours", h => list(h, 24) && h.every(forecastHour)) &&
      maybe(v, "source", word) && maybe(v, "updated", word)) return { kind, ...v } as AnswerForm;
    if (kind === "board" && keys(v, ["columns"]) && list(v.columns, 5) && v.columns.every(c => object(c) && keys(c, ["title", "cards"]) && word(c.title) && Array.isArray(c.cards) && c.cards.length <= 20 && c.cards.every(card => object(card) && keys(card, ["title"], ["line", "owner"]) && word(card.title) && (card.line === undefined || word(card.line)) && (card.owner === undefined || word(card.owner))))) return { kind, ...v } as AnswerForm;
    if (kind === "chart" && keys(v, ["type", "title", "units", "labels", "series"]) && (v.type === "bar" || v.type === "line") && word(v.title) && word(v.units) && list(v.labels, 24) && v.labels.every(word) && list(v.series, 2) && v.series.every(s => object(s) && keys(s, ["name", "values"]) && word(s.name) && Array.isArray(s.values) && s.values.length === (v.labels as unknown[]).length && s.values.every(number))) return { kind, ...v } as AnswerForm;
    if (kind === "map" && keys(v, ["title", "points"], ["source"]) && word(v.title) && list(v.points, 12) && v.points.every(mapPoint) && maybe(v, "source", word)) return { kind, ...v } as AnswerForm;
    return parseDataCard(kind, v) ?? parseTravel(kind, v);
  } catch { }
  return null;
}

type Chart = Extract<AnswerForm, { kind: "chart" }>;
export const chartLine = (form: Chart, i: number): string => `${form.labels[i]}: ${form.series.map(s => `${s.name} ${s.values[i]} ${form.units}`).join("; ")}`;
export const boardLine = (card: Card): string => `${card.title}${card.line ? ` — ${card.line}` : ""}${card.owner ? ` (${card.owner})` : ""}`;
export const mapLine = (p: MapPoint, pin?: number): string => {
  const line = p.line ? ` — ${p.line}` : "";
  return p.kind === "pin" ? `${pin}. ${p.label}${line}${(p.from ?? []).map(f => ` · ${f.label} ${f.km} km`).join("")}` : `${p.label}${line}`;
};

export function answerFormText(form: AnswerForm): string {
  if (form.kind === "products" || form.kind === "shipment" || form.kind === "places") return shopText(form);
  if (form.kind === "forecast") {
    const now = form.now, rain = (r?: number): string => r === undefined ? "" : ` (${r}%)`;
    return [form.place,
      ...(now ? [`Now: ${now.condition} ${now.temp}${now.feels === undefined ? "" : ` (feels ${now.feels})`}${now.humidity === undefined ? "" : `, humidity ${now.humidity}%`}${now.wind ? `, wind ${now.wind}` : ""}`] : []),
      ...(form.hours ? [`Hours: ${form.hours.map(h => `${h.time} ${h.condition} ${h.temp}${rain(h.rain)}`).join(", ")}`] : []),
      ...form.days.map(d => `${d.day}: ${d.condition}, ${d.high} / ${d.low} ${form.units}${d.rain === undefined ? "" : ` rain ${d.rain}%`}`),
      ...(form.source || form.updated ? [`Source: ${[form.source, form.updated && `updated ${form.updated}`].filter(Boolean).join(", ")}`] : []),
    ].join("\n");
  }
  if (form.kind === "board") return form.columns.map(c => [c.title, ...c.cards.map(card => `- ${boardLine(card)}`)].join("\n")).join("\n\n");
  if (form.kind === "map") {
    let pin = 0;
    return [form.title, ...form.points.flatMap(p => {
      const head = mapLine(p, p.kind === "pin" ? ++pin : undefined);
      return p.url ? [head, `   ${p.url}`] : [head];
    }), ...(form.source ? [`Source: ${form.source}`] : [])].join("\n");
  }
  if (form.kind === "flights" || form.kind === "hotels" || form.kind === "cars" || form.kind === "events") return travelText(form);
  if (form.kind !== "chart") return dataText(form);
  return [form.title, ...form.labels.map((_, i) => chartLine(form, i))].join("\n");
}

export function alignPlacePins(forms: (AnswerForm | string)[]): void {
  const pins = new Map<string, number>();
  for (const form of forms) {
    if (typeof form === "string" || form.kind !== "map") continue;
    let i = 0;
    for (const p of form.points) if (p.kind === "pin") {
      i++;
      pins.set(p.label, pins.has(p.label) ? 0 : i);
    }
  }
  if (!pins.size) return;
  for (const form of forms) {
    if (typeof form === "string" || form.kind !== "places") continue;
    const numbers = form.items.map(p => pins.get(p.name));
    if (numbers.some(Boolean)) {
      form.items.forEach((p, i) => {
        const n = numbers[i];
        p.pin = n && numbers.indexOf(n) === numbers.lastIndexOf(n) ? n : null;
      });
    }
  }
}

export function formsPlainText(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n"), out: (string | AnswerForm)[] = [];
  for (let i = 0; i < lines.length; i++) {
    const fence = /^[ \t]*(`{3,}|~{3,})[ \t]*([^`]*)$/.exec(lines[i]);
    if (!fence) { out.push(lines[i]); continue; }
    const start = i, source: string[] = [], end = new RegExp(`^[ \t]*${fence[1][0]}{${fence[1].length},}[ \t]*$`);
    while (++i < lines.length && !end.test(lines[i])) source.push(lines[i]);
    const form = i < lines.length ? parseAnswerForm(fence[2].trimEnd(), source.join("\n")) : null;
    out.push(form ?? lines.slice(start, Math.min(i + 1, lines.length)).join("\n"));
  }
  alignPlacePins(out);
  return out.map(item => typeof item === "string" ? item : answerFormText(item)).join("\n");
}
