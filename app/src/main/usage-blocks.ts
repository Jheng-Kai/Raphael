import { CLIS } from "./cli-brains";
import { formatUsd, formatPercent } from "./format";
import { getLocale, t } from "./i18n";
import type { ChatGptStatus, Status } from "./types";
import type { CliAllowanceWindow, CliAllowances, SubscriptionCredits } from "./usage-analytics-types";

export const PERIODS = { fiveHour: "runs.fiveHour", weekly: "runs.weekly", weeklyOpus: "runs.weeklyOpus", weeklySonnet: "runs.weeklySonnet", monthly: "runs.monthly" } as const;

export const subscriptionName = (id: string, fallback = id): string => id === "claude" ? "Claude" : CLIS.find((c) => c.id === id)?.name ?? fallback;

export const chatgptSignedIn = (account: ChatGptStatus | null | undefined): boolean => !!account?.signed_in && account.plan_scope_granted !== false;

export type WindowState =
  | { kind: "percent"; used: number }
  | { kind: "reset" }
  | { kind: "status"; status: NonNullable<CliAllowanceWindow["status"]> }
  | { kind: "unknown" };

export function windowState(source: string | undefined, span: CliAllowanceWindow, now = Date.now()): WindowState {
  if (source === "reported" && span.resets_at && span.resets_at * 1000 <= now) return { kind: "reset" };
  const left = span.remaining_percent;
  if (typeof left === "number" && Number.isFinite(left)) return { kind: "percent", used: Math.min(100, Math.max(0, Math.round(100 - left))) };
  if (span.status) return { kind: "status", status: span.status };
  return { kind: "unknown" };
}

export const drawsCredits = (credits: SubscriptionCredits | null | undefined): boolean => !!credits && (credits.has_credits || credits.unlimited);

export function creditsText(credits: SubscriptionCredits | null | undefined): string {
  if (!credits || !drawsCredits(credits)) return "";
  if (credits.unlimited) return t("usage.creditsUnlimited");
  return typeof credits.balance === "number" && Number.isFinite(credits.balance)
    ? t(Math.round(credits.balance) === 1 ? "usage.creditsLeftOne" : "usage.creditsLeft", { p0: new Intl.NumberFormat(getLocale(), { maximumFractionDigits: 0 }).format(credits.balance) }) : "";
}

export const spent = (state: WindowState): boolean => state.kind === "percent" ? state.used >= 100 : state.kind === "status" && state.status === "rejected";

export interface UsageBlock {
  id: string;
  name: string;
  state: "percent" | "reset" | "status" | "exhausted" | "credits" | "spend" | "unreadable";
  used?: number;
  value: string;
  resetsAt: number | null;
  detail?: string;
}

const STATUS_WORDS = { allowed: "runs.allowanceAllowed", allowed_warning: "runs.allowanceWarning", rejected: "runs.exhausted" } as const;

function standing(state: WindowState): number {
  if (state.kind === "status" && state.status === "rejected") return 1000;
  if (state.kind === "percent") return 100 + state.used;
  if (state.kind === "status") return state.status === "allowed_warning" ? 50 : 40;
  return state.kind === "reset" ? 10 : 0;
}

function subscriptionBlock(brain: CliAllowances["brains"][number], quotas: CliAllowances["quotas"], now: number): UsageBlock {
  const who = subscriptionName(brain.id, brain.name);
  let best: { span: CliAllowanceWindow; state: WindowState } | null = null;
  for (const span of brain.windows) {
    const state = windowState(brain.source, span, now);
    if (state.kind !== "unknown" && (!best || standing(state) > standing(best.state))) best = { span, state };
  }
  const named = best ? `${who} ${t(PERIODS[best.span.period])}` : who;
  const quota = quotas?.find((q) => q.provider === brain.id);
  if (quota && (!best || best.state.kind !== "percent")) return { id: brain.id, name: who, state: "exhausted", value: t("runs.exhausted"), resetsAt: quota.reset_at_ms ? quota.reset_at_ms / 1000 : null };
  if (!best) return { id: brain.id, name: who, state: "unreadable", value: t("account.unreadable"), resetsAt: null };
  const { state, span } = best;
  if (spent(state) && drawsCredits(brain.credits)) {
    const left = creditsText(brain.credits);
    return { id: brain.id, name: named, state: "credits", value: t("usage.onCredits"), resetsAt: span.resets_at, ...(left ? { detail: left } : {}) };
  }
  if (state.kind === "percent") return { id: brain.id, name: named, state: "percent", used: state.used, value: t("overview.used", { p0: formatPercent(state.used) }), resetsAt: span.resets_at };
  if (state.kind === "reset") return { id: brain.id, name: named, state: "reset", value: t("account.reset"), resetsAt: null };
  if (state.kind === "status") return { id: brain.id, name: named, state: "status", value: t(STATUS_WORDS[state.status]), resetsAt: span.resets_at };
  return { id: brain.id, name: who, state: "unreadable", value: t("account.unreadable"), resetsAt: null };
}

export function openRouterBlock(status: Status | null | undefined): UsageBlock | null {
  const key = status?.openrouter;
  if (!key || key.state === "no_key") return null;
  const monthly = key.usage?.monthly;
  if (typeof monthly === "number" && Number.isFinite(monthly) && !(key.state === "error" && key.error === "auth")) {
    const left = key.usage?.limit_remaining;
    return { id: "openrouter", name: t("account.thisMonth", { p0: "OpenRouter" }), state: "spend", value: formatUsd(monthly), resetsAt: null,
      ...(typeof left === "number" && Number.isFinite(left) ? { detail: t("usage.left", { p0: formatUsd(left) }) } : {}) };
  }
  if (key.state === "unknown") return null;
  return { id: "openrouter", name: "OpenRouter", state: "unreadable", value: t("account.unreadable"), resetsAt: null };
}

export interface UsageReadings {
  allowances: CliAllowances | null;
  chatgpt: ChatGptStatus | null;
  status: Status | null;
}

export function usageBlocks(readings: UsageReadings, now = Date.now()): UsageBlock[] {
  const blocks = (readings.allowances?.brains ?? []).map((brain) => subscriptionBlock(brain, readings.allowances?.quotas, now));
  if (chatgptSignedIn(readings.chatgpt)) blocks.push({ id: "chatgpt", name: "ChatGPT", state: "unreadable", value: t("account.unreadable"), resetsAt: null });
  const openRouter = openRouterBlock(readings.status);
  if (openRouter) blocks.push(openRouter);
  return blocks;
}
