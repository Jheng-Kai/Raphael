import { t } from "./i18n";

import { dayLabel } from "./format";
import type { ModelCatalog } from "./types";

export function formatPerMtok(n: number): string {
  if (n === 0) return "$0";
  if (n >= 100) return `$${Math.round(n)}`;
  const rounded = Number(n.toPrecision(3));
  if (rounded >= 10) return `$${rounded}`;
  const decimals = (String(rounded).split(".")[1] ?? "").length;
  return `$${decimals < 2 ? rounded.toFixed(2) : String(rounded)}`;
}

export function formatPerMinute(n: number): string {
  if (n > 0 && n < 0.001) return `$${n.toPrecision(2)}`;
  if (n > 0 && n < 0.01) return `$${n.toFixed(4)}`;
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
