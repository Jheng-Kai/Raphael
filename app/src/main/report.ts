import { formatPercent } from "./format";
import { t } from "./i18n";

import { WARN_FROM, spentShare } from "./spend";
import type { Status } from "./types";

export interface Report {
  text: string;
  action?: { label: string; target: "settings" | "usage" | "retry" };
}

const SET_KEY = { get label() { return t("report.001"); }, target: "settings" } as const;
const SET_MODEL = { get label() { return t("report.setModel"); }, target: "settings" } as const;
const RETRY = { get label() { return t("report.002"); }, target: "retry" } as const;
const ADJUST_LIMIT = { get label() { return t("report.003"); }, target: "usage" } as const;


export function buildReport(s: Status, nowMs: number): Report {
  const { openrouter, spend } = s;

  if (openrouter.state === "error") {
    if (openrouter.error === "auth") return { text: t("report.badKey"), action: SET_KEY };
    return { text: t("report.offline"), action: RETRY };
  }

  if (s.cleanup_ready === false || s.cleanup_ready === undefined && openrouter.state === "no_key") return { text: t("report.noKey"), action: SET_MODEL };

  const { month_usd: month, limit_usd: limit } = spend;
  if (limit === null) return { text: t("report.allWellNoLimit") };
  if (month >= limit) return { text: t("report.limitReached"), action: ADJUST_LIMIT };

  const share = spentShare(month, limit);
  const p = Math.round(share * 100);
  if (share >= WARN_FROM) {
    const { m, d } = runOutDay(month, limit, nowMs);
    return { text: t("report.limitSoon", { p0: formatPercent(p), p1: m, p2: d }), action: ADJUST_LIMIT };
  }

  return { text: t("report.allWell", { p0: formatPercent(p) }) };
}

export function runOutDay(month: number, limit: number, nowMs: number): { m: number; d: number } {
  const now = new Date(nowMs);
  const perDay = month / now.getDate();
  const days = perDay > 0 ? Math.ceil((limit - month) / perDay) : 0;
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  return { m: day.getMonth() + 1, d: day.getDate() };
}

export function coreDownReport(): Report {
  return { text: t("report.coreDown"), action: RETRY };
}
