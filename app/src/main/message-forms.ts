import { formatNumber, formatPercent } from "./format";
import { dataCardHTML } from "./cards-data";
import { pointAttrs } from "./message-point";
import { shopCaption, shopHTML } from "./cards-shop";
import { travelHTML } from "./cards-travel";
import { getLocale, t } from "./i18n";
import { ICON } from "./icon-set";
import { dotted, esc, ico } from "./ui";

import { answerFormText, boardLine, chartLine, mapLine, type AnswerForm, type MapPoint } from "../shared/answer-forms";

type Forecast = Extract<AnswerForm, { kind: "forecast" }>;
export type MapForm = Extract<AnswerForm, { kind: "map" }>;

function forecastDay(day: string): string {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T12:00:00`) : null;
  return date && Number.isFinite(date.getTime()) ? date.toLocaleDateString(getLocale(), { weekday: "short" }) : day;
}

export type Sky = "clear" | "night" | "partly" | "cloud" | "rain" | "storm" | "snow" | "fog";
export function skyOf(condition: string, hour?: number): Sky {
  const c = condition.toLowerCase();
  if (/thunder|storm|lightning|雷/.test(c)) return "storm";
  if (/snow|sleet|ice|雪|霰|冰/.test(c)) return "snow";
  if (/rain|drizzle|shower|雨/.test(c)) return "rain";
  if (/fog|mist|haze|smog|霧|霾|靄/.test(c)) return "fog";
  if (/partly|partial|mostly (?:sunny|clear)|few clouds|scattered|晴時|時晴|晴.*雲|雲.*晴|晴れ時々|晴れ一時/.test(c)) return "partly";
  if (/cloud|overcast|陰|雲|曇/.test(c)) return "cloud";
  if (/clear|sun|fair|晴/.test(c)) return hour !== undefined && (hour >= 18 || hour < 6) ? "night" : "clear";
  return "partly";
}

const CLOUD = '<path class="wx-cloud" d="M6.4 20.2h11.4a4.7 4.7 0 0 0 .62-9.36A6.3 6.3 0 0 0 6.4 12.4a3.9 3.9 0 0 0 0 7.8z"/>';
const SMALL_CLOUD = `<g transform="translate(4.4 3.9) scale(.8)">${CLOUD}</g>`;
const RAYS = [0, 45, 90, 135, 180, 225, 270, 315].map(a => `<line class="wx-ray" x1="12" y1="2.6" x2="12" y2="4.6" transform="rotate(${a} 12 12)"/>`).join("");
const GLYPHS: Record<Sky, string> = {
  clear: `<circle class="wx-sun" cx="12" cy="12" r="4.6"/>${RAYS}`,
  night: '<path class="wx-moon" d="M15.6 17.8A7 7 0 0 1 10.2 5a7.4 7.4 0 1 0 8.6 9.7 7 7 0 0 1-3.2 3.1z"/>',
  partly: `<g transform="translate(-3 -3) scale(.82)"><circle class="wx-sun" cx="12" cy="12" r="4.6"/>${RAYS}</g>${SMALL_CLOUD}`,
  cloud: CLOUD,
  rain: `<g transform="translate(1.2 -1.8) scale(.9)">${CLOUD}</g><path class="wx-drop" d="M8.6 19.6l-1 2.4M12.6 19.6l-1 2.4M16.6 19.6l-1 2.4"/>`,
  storm: `<g transform="translate(1.2 -1.8) scale(.9)">${CLOUD}</g><path class="wx-bolt" d="M13.2 15.8l-2.8 4.1h2.3l-1.3 3.4 3.7-4.8h-2.4l1.5-2.7z"/>`,
  snow: `<g transform="translate(1.2 -1.8) scale(.9)">${CLOUD}</g><g class="wx-flake"><circle cx="8.6" cy="20.6" r="1.05"/><circle cx="12.6" cy="22" r="1.05"/><circle cx="16.6" cy="20.6" r="1.05"/></g>`,
  fog: `<g transform="translate(1.2 -3) scale(.9)">${CLOUD}</g><path class="wx-mist" d="M4.5 18.8h15M7 21.6h10"/>`,
};
const glyph = (sky: Sky, size: "sm" | "lg" = "sm"): string =>
  `<svg class="wx-glyph wx-${size}" viewBox="0 0 24 24" aria-hidden="true" data-sky="${sky}">${GLYPHS[sky]}</svg>`;

const degrees = (value: number): string => `${Math.round(value)}°`;
const rainChance = (rain?: number): string => rain !== undefined && rain >= 10 ? `<small class="wx-rain">${formatPercent(rain)}</small>` : "";
function hourOf(time: string): number | undefined {
  const match = /(\d{1,2})(?::\d{2})?\s*(am|pm|AM|PM)?/.exec(time);
  if (!match) return undefined;
  const hour = Number(match[1]) % 12 + (/pm/i.test(match[2] ?? "") ? 12 : 0);
  return match[2] ? hour : Number(match[1]) % 24;
}
function heat(value: number, units: string): string {
  const celsius = /f/i.test(units) && !/c/i.test(units) ? (value - 32) * 5 / 9 : value;
  const stops: [number, number][] = [[-5, 215], [5, 192], [12, 162], [18, 96], [24, 46], [30, 24], [36, 4]];
  const at = Math.max(stops[0]![0], Math.min(stops[stops.length - 1]![0], celsius));
  const i = Math.max(0, stops.findIndex(([t]) => t >= at) - 1), [t0, h0] = stops[i]!, [t1, h1] = stops[i + 1] ?? stops[i]!;
  return `hsl(${Math.round(h0 + (h1 - h0) * ((at - t0) / (t1 - t0 || 1)))} 78% 55%)`;
}

const tied = (words: string): string => words.replace(/ (?=[+\-−]?\d)|(?<=\d) (?=\p{L})/gu, "\u00a0");

function forecastHTML(form: Forecast): string {
  const now = new Date(), today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const first = form.days[0]!, current = form.now;
  const parts: string[] = [];
  if (current) {
    const todayRow = form.days.find(d => d.day === today) ?? first;
    const lines = [
      [current.feels === undefined ? "" : t("forms.feels", { p0: degrees(current.feels) }), t("forms.highLow", { p0: degrees(todayRow.high), p1: degrees(todayRow.low) })],
      [current.wind ? t("forms.wind", { p0: current.wind }) : "", current.humidity === undefined ? "" : t("forms.humidity", { p0: formatPercent(current.humidity) })],
    ].map(line => dotted(line.filter(Boolean).map(tied).join(" · "))).filter(Boolean);
    parts.push(`<div class="wx-now">${glyph(skyOf(current.condition, now.getHours()), "lg")}<b class="wx-temp">${esc(degrees(current.temp))}</b>` +
      `<div class="wx-now-words"><strong>${esc(current.condition)}</strong>${lines.map(line => `<span>${esc(line)}</span>`).join("")}</div></div>`);
  }
  if (form.hours?.length) {
    const hours = form.hours.map(h => `<div class="wx-hour" title="${esc(h.condition)}"><span class="wx-when">${esc(h.time)}</span>` +
      `<span class="wx-sky">${glyph(skyOf(h.condition, hourOf(h.time)))}${rainChance(h.rain)}</span><b>${esc(degrees(h.temp))}</b></div>`).join("");
    parts.push(`<section class="wx-part"><h4>${esc(t("forms.hourly"))}</h4><div class="wx-hours" tabindex="0" role="region" aria-label="${esc(t("forms.hourly"))}">${hours}</div></section>`);
  }
  const low = Math.min(...form.days.map(d => d.low)), high = Math.max(...form.days.map(d => d.high)), span = high - low || 1;
  const days = form.days.map(d => {
    const left = (d.low - low) / span * 100, width = Math.max((d.high - d.low) / span * 100, 2);
    const bar = `<span class="wx-range" aria-hidden="true"><i style="left:${left.toFixed(1)}%;width:${width.toFixed(1)}%;background:linear-gradient(90deg, ${heat(d.low, form.units)}, ${heat(d.high, form.units)})"></i></span>`;
    return `<div class="wx-day"${d.day === today ? ' aria-current="date"' : ""} title="${esc(`${d.day} · ${d.condition}`)}">` +
      `<span class="wx-name">${esc(d.day === today ? t("forms.today") : forecastDay(d.day))}</span>` +
      `<span class="wx-sky">${glyph(skyOf(d.condition))}${rainChance(d.rain)}</span>` +
      `<span class="wx-low">${esc(degrees(d.low))}</span>${bar}<span class="wx-high">${esc(degrees(d.high))}</span></div>`;
  }).join("");
  parts.push(`<section class="wx-part"><h4>${esc(t("forms.daily"))}</h4><div class="wx-days">${days}</div></section>`);
  const unit = /^[cf]$/i.test(form.units.trim()) ? `°${form.units.trim().toUpperCase()}` : form.units;
  const foot = [unit, form.source].filter(Boolean).join(" · ");
  parts.push(`<footer class="wx-foot"><span>${esc(foot)}</span>${form.updated ? `<span>${esc(t("forms.updated", { p0: form.updated }))}</span>` : ""}</footer>`);
  return parts.join("");
}

export { pointAttrs, POINT_LABEL_MAX } from "./message-point";

export function chartSVG(form: Extract<AnswerForm, { kind: "chart" }>, texts?: readonly string[]): string {
  const values = form.series.flatMap(s => s.values), min = Math.min(0, ...values), max = Math.max(0, ...values);
  const range = max - min || 1, y = (v: number) => 200 - (v - min) / range * 168;
  const step = 480 / form.labels.length, x = (i: number) => 56 + step * (i + .5);
  let content = (max > 0 ? `<path class="chart-grid" d="M56 ${y(max)}H536"/>` : "") + `<path class="chart-axis" d="M56 32V200H536M56 ${y(0)}H536"/>`;
  for (const value of [max, min]) content += `<text x="50" y="${y(value) + 4}" text-anchor="end">${esc(Number(value.toPrecision(4)))}</text>`;
  form.series.forEach((series, index) => {
    const cls = `chart-series chart-series-${index}`;
    if (form.type === "line") content += `<polyline class="${cls}" fill="none" points="${series.values.map((v, i) => `${x(i)},${y(v)}`).join(" ")}"/>`;
    series.values.forEach((v, i) => {
      const words = `${series.name} · ${form.labels[i]}: ${v} ${form.units}`.trim(), title = `<title>${esc(words)}</title>`;
      const point = pointAttrs(form.series.length > 1 ? `${series.name} · ${form.labels[i]}` : form.labels[i]!, texts?.[i] ?? chartLine(form, i).trim());
      if (form.type === "line") content += `<circle class="${cls}" cx="${x(i)}" cy="${y(v)}" r="4" tabindex="0"${point}>${title}</circle>`;
      else {
        const width = step * .72 / form.series.length;
        content += `<rect class="${cls}" x="${x(i) - step * .36 + index * width}" y="${Math.min(y(v), y(0))}" width="${Math.max(1, width - 2)}" height="${Math.max(1, Math.abs(y(v) - y(0)))}" rx="2" tabindex="0"${point}>${title}</rect>`;
      }
    });
  });
  form.labels.forEach((label, i) => {
    if (i % Math.ceil(form.labels.length / 6) === 0 || i === form.labels.length - 1) content += `<text x="${x(i)}" y="222" text-anchor="middle"><title>${esc(label)}</title>${esc(label.length > 10 ? label.slice(0, 9) + "…" : label)}</text>`;
  });
  return `<svg class="form-chart" viewBox="0 0 560 242" role="img" aria-label="${esc(answerFormText(form))}"><title>${esc(form.title)}</title>${content}</svg>`;
}

const MAP_TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const MAP_CREDIT = "© OpenStreetMap contributors";
const MAP_CREDIT_PAGE = "https://www.openstreetmap.org/copyright";
const MAP_W = 768, MAP_H = 384, MAP_TILE = 256, MAP_EDGE = 56, MAP_ZOOM = 16;

function mapSpot(point: { lat: number; lng: number }, zoom: number): [number, number] {
  const size = MAP_TILE * 2 ** zoom, sin = Math.sin(Math.max(-85.0511, Math.min(85.0511, point.lat)) * Math.PI / 180);
  return [(point.lng + 180) / 360 * size, (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size];
}

export function mapFrame(points: MapPoint[]): { zoom: number; left: number; top: number } {
  const bounds = (zoom: number): [number, number, number, number] => {
    const spots = points.map(point => mapSpot(point, zoom)), xs = spots.map(([x]) => x), ys = spots.map(([, y]) => y);
    return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  };
  let zoom = MAP_ZOOM;
  for (; zoom > 0; zoom--) {
    const [x0, x1, y0, y1] = bounds(zoom);
    if (x1 - x0 <= MAP_W - 2 * MAP_EDGE && y1 - y0 <= MAP_H - 2 * MAP_EDGE) break;
  }
  const [x0, x1, y0, y1] = bounds(zoom), world = MAP_TILE * 2 ** zoom;
  const inWorld = Math.max(0, Math.min(world - MAP_H, Math.round((y0 + y1) / 2 - MAP_H / 2)));
  return { zoom, left: Math.round((x0 + x1) / 2 - MAP_W / 2), top: Math.max(Math.ceil(y1 + MAP_EDGE - MAP_H), Math.min(Math.floor(y0 - MAP_EDGE), inWorld)) };
}

export function mapTiles(form: MapForm): { src: string; left: number; top: number }[] {
  const { zoom, left, top } = mapFrame(form.points), count = 2 ** zoom, tiles: { src: string; left: number; top: number }[] = [];
  for (let y = Math.floor(top / MAP_TILE); y * MAP_TILE < top + MAP_H; y++) {
    for (let x = Math.floor(left / MAP_TILE); x * MAP_TILE < left + MAP_W; x++) {
      if (y < 0 || y >= count) continue;
      const src = MAP_TILES.replace("{z}", String(zoom)).replace("{x}", String(((x % count) + count) % count)).replace("{y}", String(y));
      tiles.push({ src, left: (x * MAP_TILE - left) / MAP_W * 100, top: (y * MAP_TILE - top) / MAP_H * 100 });
    }
  }
  return tiles;
}

function mapHTML(form: MapForm): string {
  const { zoom, left, top } = mapFrame(form.points);
  const numbers = new Map<MapPoint, number>();
  for (const point of form.points) if (point.kind === "pin") numbers.set(point, numbers.size + 1);
  const mark = (point: MapPoint): string => {
    const [x, y] = mapSpot(point, zoom), cx = (x - left).toFixed(1), cy = (y - top).toFixed(1);
    const inside = point.kind === "pin" ? `<text x="${cx}" y="${cy}" dy=".35em" text-anchor="middle">${numbers.get(point)}</text>`
      : `<g transform="translate(${(x - left - 8).toFixed(1)} ${(y - top - 8).toFixed(1)}) scale(.6667)">${ICON[point.kind]}</g>`;
    return `<g class="map-mark" data-kind="${point.kind}" tabindex="0"${about(point)}><circle cx="${cx}" cy="${cy}" r="13"/>${inside}</g>`;
  };
  const fromOf = (point: MapPoint): string => (point.from ?? []).map(away => `${away.label} ${formatNumber(away.km, 1)} km`).join(" · ");
  const about = (point: MapPoint): string => pointAttrs(point.label, mapLine(point, numbers.get(point)));
  const marks = [...form.points.filter(point => point.kind === "pin"), ...form.points.filter(point => point.kind !== "pin")].map(mark).join("");
  const rows = form.points.map(point => {
    const dot = `<span class="map-dot" data-kind="${point.kind}">${point.kind === "pin" ? numbers.get(point) : ico(point.kind)}</span>`;
    const name = point.url
      ? `<a class="message-link" href="${esc(point.url)}" data-act="open-url" data-url="${esc(point.url)}" rel="noreferrer noopener">${esc(point.label)}</a>`
      : `<strong>${esc(point.label)}</strong>`;
    const from = fromOf(point);
    return `<li class="map-row" tabindex="0"${about(point)}>${dot}<span class="map-words">${name}${point.line ? `<span>${esc(point.line)}</span>` : ""}</span>${from ? `<span class="map-from">${esc(from)}</span>` : ""}</li>`;
  }).join("");
  return `<div class="map-view"><div class="map-tiles"></div>` +
    `<svg class="map-marks" viewBox="0 0 ${MAP_W} ${MAP_H}" role="img" aria-label="${esc(answerFormText(form))}">${marks}</svg>` +
    `<a class="message-link map-credit" href="${MAP_CREDIT_PAGE}" data-act="open-url" data-url="${MAP_CREDIT_PAGE}" rel="noreferrer noopener">${esc(MAP_CREDIT)}</a></div>` +
    `<ol class="map-list">${rows}</ol>${form.source ? `<footer class="wx-foot"><span>${esc(form.source)}</span></footer>` : ""}`;
}

function boardHTML(form: Extract<AnswerForm, { kind: "board" }>): string {
  const card = (item: (typeof form.columns)[number]["cards"][number]): string =>
    `<article class="board-card" tabindex="0"${pointAttrs(item.title, boardLine(item))}>` +
    `<strong>${esc(item.title)}</strong>${item.line ? `<p>${esc(item.line)}</p>` : ""}${item.owner ? `<span>${esc(item.owner)}</span>` : ""}</article>`;
  return `<div class="board-columns" role="group" aria-label="${esc(t("forms.board"))}">${form.columns.map(c =>
    `<section class="board-column"><h4>${esc(c.title)}<small>${c.cards.length}</small></h4>${c.cards.map(card).join("")}</section>`).join("")}</div>`;
}

export function chartLegendHTML(form: Extract<AnswerForm, { kind: "chart" }>): string {
  return `<div class="chart-legend${form.type === "bar" ? " chart-legend-bar" : ""}">${form.series.map((s, i) => `<span class="chart-key chart-key-${i}">${esc(s.name)}</span>`).join("")}${form.units ? `<span>${esc(form.units)}</span>` : ""}</div>`;
}

export function answerFormHTML(form: AnswerForm, source: string): string {
  const shop = form.kind === "products" || form.kind === "shipment" || form.kind === "places";
  const caption = shop ? shopCaption(form) : form.kind === "forecast" ? form.place : "title" in form ? form.title : "";
  let body: string;
  if (form.kind === "forecast") body = forecastHTML(form);
  else if (form.kind === "map") body = mapHTML(form);
  else if (form.kind === "board") body = boardHTML(form);
  else if (form.kind === "chart") body = chartLegendHTML(form) + chartSVG(form);
  else if (form.kind === "flights" || form.kind === "hotels" || form.kind === "cars" || form.kind === "events") return travelHTML(form, source, pointAttrs);
  else if (shop) body = shopHTML(form, pointAttrs);
  else body = dataCardHTML(form);
  return `<section class="rich-block rich-form message-${form.kind}" data-source="${esc(source)}">${caption ? `<header class="rich-head"><span>${esc(caption)}</span></header>` : ""}${body}</section>`;
}
