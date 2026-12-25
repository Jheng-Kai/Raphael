import { getLocale, t } from "./i18n";
import { openLanguagePicker } from "./language-picker";

export const detectedTimezone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;
export function zoneLabel(zone: string): string {
  return zone === "Asia/Taipei" && getLocale() === "zh-TW" ? t("zone.taipei") : zone;
}
const offsets = new Map<string, string>();
let offsetHour = -1;

export function zoneOffset(zone: string, now = new Date()): string {
  const hour = Math.floor(now.getTime() / 3_600_000);
  if (hour !== offsetHour) { offsets.clear(); offsetHour = hour; }
  const cached = offsets.get(zone);
  if (cached !== undefined) return cached;
  const offset = readOffset(zone, now);
  offsets.set(zone, offset);
  return offset;
}

function readOffset(zone: string, now: Date): string {
  try {
    const name = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" }).formatToParts(now).find(part => part.type === "timeZoneName")?.value ?? "";
    return name === "GMT" ? "GMT+00:00" : name;
  } catch {
    return "";
  }
}
export function openTimezoneMenu(anchor: HTMLElement, current: string, pick: (value: string) => void, query = ""): void {
  const now = new Date(), detected = detectedTimezone();
  const zones = [...new Set(["UTC", detected, current, ...Intl.supportedValuesOf("timeZone")])].filter(Boolean);
  openLanguagePicker(anchor, [{ value: "", label: t("zone.auto"), lead: zoneOffset(detected, now) }, ...zones.map(value => ({ value, label: zoneLabel(value), english: value, lead: zoneOffset(value, now) }))], current, pick,
    { label: t("zone.title"), search: t("zone.search"), none: t("zone.empty") }, query);
}
