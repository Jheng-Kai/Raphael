import { formatClock, formatShortDateTime } from "./format";
import { getLocale, t } from "./i18n";
import type { MainEvent } from "./types";
import { esc, toaster } from "./ui";
import { PERIODS, subscriptionName } from "./usage-analytics";

export type QuotaWarning = Extract<MainEvent, { type: "QuotaWarning" }>;

const DAY_MS = 86_400_000;

export function quotaWarningText(warning: QuotaWarning, nowMs = Date.now()): string {
  const left = new Intl.NumberFormat(getLocale(), { style: "percent", maximumFractionDigits: 0 }).format(warning.remaining_percent / 100);
  const reset = warning.resets_at ? warning.resets_at * 1000 : null;
  const when = reset === null ? "" : t("chat.quotaReset", { p0: reset - nowMs < DAY_MS ? formatClock(reset) : formatShortDateTime(reset, nowMs) });
  return t("chat.quotaLow", { p0: subscriptionName(warning.provider), p1: t(PERIODS[warning.period]), p2: left }) + when;
}

export function warnQuota(warning: QuotaWarning, doc: Document = document): void {
  const show = (): void => {
    if (doc.hidden) return;
    doc.removeEventListener("visibilitychange", show);
    if (warning.resets_at && warning.resets_at * 1000 <= Date.now()) return;
    toaster.notice(() => `<span class="quota-warning" role="status">${esc(quotaWarningText(warning))}</span>`);
  };
  if (doc.hidden) doc.addEventListener("visibilitychange", show);
  else show();
}
