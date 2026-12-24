import { getLocale, t } from "./i18n";
import { openLanguagePicker } from "./language-picker";

export const detectedTimezone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;
export function zoneLabel(zone: string): string {
  return zone === "Asia/Taipei" && getLocale() === "zh-TW" ? t("zone.taipei") : zone;
}
export function openTimezoneMenu(anchor: HTMLElement, current: string, pick: (value: string) => void, query = ""): void {
  const zones = [...new Set(["UTC", detectedTimezone(), current, ...Intl.supportedValuesOf("timeZone")])].filter(Boolean);
  openLanguagePicker(anchor, [{ value: "", label: t("zone.auto") }, ...zones.map(value => ({ value, label: zoneLabel(value), english: value }))], current, pick,
    { label: t("zone.title"), search: t("zone.search"), none: t("zone.empty") }, query);
}
