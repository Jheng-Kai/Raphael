import { getLocale, t } from "./i18n";
import { backendMessage } from "./i18n/backend";

const pad = (n: number): string => String(n).padStart(2, "0");
const originalLocale = (): boolean => ["zh-TW", "en", "ja"].includes(getLocale());

export const MB = 1_000_000;
export const GB = 1_000_000_000;

export function formatNumber(n: number, most = 0, least = 0, signed = false): string {
  return new Intl.NumberFormat(getLocale(), {
    minimumFractionDigits: least, maximumFractionDigits: most, signDisplay: signed ? "exceptZero" : "auto",
  }).format(n);
}

export function formatPercent(percent: number, most = 0, signed = false): string {
  return new Intl.NumberFormat(getLocale(), {
    style: "percent", maximumFractionDigits: most, signDisplay: signed ? "exceptZero" : "auto",
  }).format(percent / 100);
}

export function formatAmount(n: number, currency = "USD", places?: number): string {
  const coded = { style: "currency", currency, currencyDisplay: "code" } as const;
  const digits = places ?? (Number.isInteger(n) ? 0 : new Intl.NumberFormat("en", coded).resolvedOptions().maximumFractionDigits ?? 2);
  if (currency === "USD" && originalLocale()) return `US$${formatNumber(n, digits, digits)}`;
  return new Intl.NumberFormat(getLocale(), { ...coded, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);
}

export function formatUsd(n: number, places = n > 0 && n < 0.01 ? 4 : 2): string {
  return formatAmount(n, "USD", places);
}

export function formatBytes(bytes: number, base: 1000 | 1024 = 1024): string {
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes, unit = 0;
  while (value >= base && unit < units.length - 1) { value /= base; unit++; }
  return `${formatNumber(value, unit ? 1 : 0)} ${units[unit]}`;
}

export function formatClock(ms: number): string {
  const d = new Date(ms);
  if (!originalLocale()) return new Intl.DateTimeFormat(getLocale(), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const TWO_HALVES: Record<string, string> = { "zh-TW": "zh-HK" };

function withTime(ms: number, day: Intl.DateTimeFormatOptions = {}): string {
  const locale = getLocale();
  return new Intl.DateTimeFormat(TWO_HALVES[locale] ?? locale, { ...day, hour: "numeric", minute: "2-digit" }).format(ms);
}

export const formatTime = (ms: number): string => withTime(ms);

export function formatShortDateTime(ms: number, nowMs = Date.now()): string {
  const date = new Date(ms);
  if (!originalLocale()) return new Intl.DateTimeFormat(getLocale(), {
    calendar: "gregory", ...(date.getFullYear() === new Date(nowMs).getFullYear() ? {} : { year: "numeric" }),
    month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(date);
  const year = date.getFullYear() === new Date(nowMs).getFullYear() ? "" : `${date.getFullYear()}/`;
  return `${year}${date.getMonth() + 1}/${date.getDate()} ${formatClock(ms)}`;
}

export function formatDate(value: string | number): string {
  const date = new Date(typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value);
  if (!Number.isFinite(date.getTime())) return "";
  const locale = getLocale();
  if (!originalLocale()) return new Intl.DateTimeFormat(locale, { calendar: "gregory", year: "numeric", month: "short", day: "numeric" }).format(date);
  return locale === "en"
    ? date.toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" })
    : `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())}`;
}

export function formatDay(day: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return day;
  const at = new Date(`${day}T00:00:00Z`);
  if (!Number.isFinite(at.getTime()) || at.toISOString().slice(0, 10) !== day) return day;
  return new Intl.DateTimeFormat(getLocale(), { calendar: "gregory", dateStyle: "medium", timeZone: "UTC" }).format(at);
}

export function dayNumber(ms: number): number {
  const d = new Date(ms);
  return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000);
}

export function dayBounds(date: string): [number, number] {
  const [year, month, day] = date.split("-").map(Number);
  return [new Date(year, month - 1, day).getTime(), new Date(year, month - 1, day + 1).getTime()];
}

export function dayLabel(ms: number, nowMs: number, inSentence = false): string {
  const days = dayNumber(nowMs) - dayNumber(ms);
  if (days === 0) return t(inSentence ? "format.todayInSentence" : "format.001");
  if (days === 1) return t(inSentence ? "format.yesterdayInSentence" : "format.002");
  const d = new Date(ms);
  if (!originalLocale()) return new Intl.DateTimeFormat(getLocale(), {
    calendar: "gregory", month: "short", day: "numeric",
    ...(d.getFullYear() === new Date(nowMs).getFullYear() ? {} : { year: "numeric" }),
  }).format(d);
  const date = t("format.003", { p0: d.getMonth() + 1, p1: d.getDate() });
  return d.getFullYear() === new Date(nowMs).getFullYear() ? date : t("format.004", { p0: d.getFullYear(), p1: date });
}

export function momentLabel(ms: number, nowMs: number): string {
  const days = dayNumber(nowMs) - dayNumber(ms);
  if (days === 0 || days === 1) return `${dayLabel(ms, nowMs)} ${formatTime(ms)}`;
  return withTime(ms, {
    calendar: "gregory", weekday: "short", month: "short", day: "numeric",
    ...(new Date(ms).getFullYear() === new Date(nowMs).getFullYear() ? {} : { year: "numeric" }),
  }).replace(/(?<=日) (?=[週周])/, "");
}

export function formatSeconds(ms: number): string {
  return t("format.005", { p0: originalLocale() ? (ms / 1000).toFixed(2)
    : new Intl.NumberFormat(getLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(ms / 1000) });
}

export const KEEP_FOREVER_DAYS = 36_500;

export function formatRetention(days: number): string {
  if (days >= KEEP_FOREVER_DAYS) return t("format.006");
  if (days === 1) return t("format.007");
  if (days === 365) return t("format.008");
  return t("format.009", { p0: days });
}

export const isKeychainRefusal = (err: unknown): boolean => String(err instanceof Error ? err.message : err).includes("keychain_refused");

export const isMemberChanged = (err: unknown): boolean => String(err instanceof Error ? err.message : err).includes("the member changed; read it again before writing");

export function describeError(err: unknown): string {
  if (err instanceof Error && ["NotAllowedError", "NotFoundError", "NotReadableError"].includes(err.name)) return t("missing.microphone");
  const text = err instanceof Error ? err.message : typeof err === "string" ? err : asText(err);
  if (text.includes("core is not running") || text.startsWith("[-32000]")) return t("format.010");
  if (text.startsWith("[-32001]")) return t("format.011");
  return backendMessage(text.replace(/^\[-?\d+\] /, ""));
}

function asText(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

export function formatLimit(limit: number): string {
  if (!originalLocale()) return new Intl.NumberFormat(getLocale(), {
    useGrouping: false, minimumFractionDigits: Number.isInteger(limit) ? 0 : 2, maximumFractionDigits: 2,
  }).format(limit);
  return Number.isInteger(limit) ? String(limit) : limit.toFixed(2);
}

export function parseLimit(text: string): number | null {
  const trimmed = text.trim().replace(/^(\d+),(\d{1,2})$/, "$1.$2");
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  const limit = Number(trimmed);
  return Number.isFinite(limit) ? limit : null;
}

export function keyReasonText(reason: string): string {
  if (reason === "auth") return t("format.012");
  if (reason === "credits") return t("format.013");
  return t("format.014");
}

export function listText(items: readonly string[], draw: (item: string, index: number) => string = item => item): string {
  let at = 0;
  return new Intl.ListFormat(getLocale(), { style: "long", type: "conjunction" }).formatToParts(items).map(part => {
    if (part.type === "element") return draw(items[at], at++);
    if (!/^\p{Script=Han}+$/u.test(part.value)) return part.value;
    const spaced = /[\p{Script=Latin}\d]/u;
    return (spaced.test(items[at - 1]?.slice(-1) ?? "") ? " " : "") + part.value + (spaced.test(items[at]?.slice(0, 1) ?? "") ? " " : "");
  }).join("");
}
