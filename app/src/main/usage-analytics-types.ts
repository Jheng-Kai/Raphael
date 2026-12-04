export interface CliAllowanceWindow {
  period: "fiveHour" | "weekly" | "weeklyOpus" | "weeklySonnet";
  remaining_percent: number | null; resets_at: number | null;
  status?: "allowed" | "allowed_warning" | "rejected"; updated_at_ms?: number;
}
export interface SubscriptionCredits { has_credits: boolean; unlimited: boolean; balance: number | null }
export interface CliAllowances {
  quotas?: { provider: string; reset_at_ms: number | null }[];
  brains: { id: string; name: string; source?: "live" | "reported" | "unavailable"; windows: CliAllowanceWindow[]; credits?: SubscriptionCredits | null }[];
}

export interface UsageSeries { key: string; label: string; values: number[]; total: number; share: number }
export interface UsageBreakdown { total: number; series: UsageSeries[] }
export type UsageRange = "7d" | "30d";
export interface UsageAnalytics {
  range: UsageRange;
  days: string[];
  cost_by: { purpose: UsageBreakdown; model: UsageBreakdown; provider: UsageBreakdown; billing: UsageBreakdown };
  spend: { api_usd: number; plan_usd: number; unpriced: number };
  members: { id: number; name: string; role: string; turns: number; cost_usd: number; plan_usd: number; share: number; models: { model: string; turns: number; cost_usd: number | null }[] }[];
  tools: UsageBreakdown;
  messages_by: { model: UsageBreakdown; source: UsageBreakdown };
}

export type SpendPart = "system" | "tools" | "skills" | "memory" | "messages" | "tool_results" | "harness" | "output" | "unknown";
export interface SpendByPart {
  range: UsageRange;
  since_ms?: number | null;
  parts: { part: SpendPart; name: string | null; tokens: number; cost_usd: number; reported_cost_usd: number }[];
}
export interface PromptMakeup {
  estimated?: boolean;
  system?: number;
  tools?: { builtin?: number; connected?: number };
  skills?: number;
  memory?: number;
  messages?: number;
  tool_results?: Record<string, number>;
  harness?: number;
}
export interface ContextPoint { at_ms: number; turn_id: number | null; used: number; cache_read: number }
export interface ContextRequest {
  at_ms: number; model: string | null; turn_id: number | null;
  prompt: number; used: number;
  window: number; window_default: boolean; reply_reserve: number; limit_share: number;
  limit: number; conversation_limit: number | null; compacts_itself: boolean; compactions: number[];
  input: number; cache_read: number; cache_write: number; cache_write_long: number;
  output: number; reasoning: number; makeup: PromptMakeup | null;
  after?: { at_ms: number; used: number; makeup: PromptMakeup } | null;
  history: ContextPoint[];
}
export interface ConversationContext { conversation_id: number; request: ContextRequest | null }
