import { interpolate, type MessageValue } from "./i18n/interpolate";

let locale = "en";

export function setPhoneLocale(value: string): void {
  locale = window.raphaelReportWords?.[value] ? value : "en";
  document.documentElement.lang = locale;
}

export const getLocale = (): string => locale;

export function t(key: string, values?: Record<string, MessageValue>): string {
  return interpolate(window.raphaelReportWords?.[locale]?.[key] ?? key, locale, values);
}

declare global {
  interface Window { raphaelReportWords?: Record<string, Record<string, string>> }
}
