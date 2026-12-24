import { dayLabel, formatAmount } from "./format";
import { t } from "./i18n";
import type { ModelCatalog } from "./types";

const decimals = (value: number): number => (String(value).split(".")[1] ?? "").length;

export function formatPerMtok(n: number): string {
  if (n === 0) return formatAmount(0, "USD", 0);
  if (n >= 100) return formatAmount(Math.round(n), "USD", 0);
  const rounded = Number(n.toPrecision(3));
  return formatAmount(rounded, "USD", Number.isInteger(rounded) && rounded >= 10 ? 0 : Math.max(2, decimals(rounded)));
}

export function formatPerMinute(n: number): string {
  if (n > 0 && n < 0.001) return formatAmount(n, "USD", 1 - Math.floor(Math.log10(n)));
  if (n > 0 && n < 0.01) return formatAmount(n, "USD", 4);
  return formatPerMtok(n);
}

const PROVIDER_NOTE = () => t("pricing.005");

export function pricingNote(pricing: Pick<ModelCatalog, "source" | "fetched_at_ms">, nowMs: number): string {
  const day = pricing.fetched_at_ms === null ? null : dayLabel(pricing.fetched_at_ms, nowMs, true);
  switch (pricing.source) {
    case "live":
      return t("pricing.006", { p0: day ?? t("format.todayInSentence"), p1: PROVIDER_NOTE() });
    case "cached":
      return day
        ? t("pricing.007", { p0: /^\d/.test(day) ? " " : "", p1: day, p2: PROVIDER_NOTE() })
        : t("pricing.008", { p0: PROVIDER_NOTE() });
    default:
      return t("pricing.009", { p0: PROVIDER_NOTE() });
  }
}
