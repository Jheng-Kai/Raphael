import { getLocale, t } from "./i18n";
import type { SpendPart } from "./usage-analytics-types";

const WORDS = {
  system: "analysis.system", skills: "analysis.skills", memory: "usage.memory", messages: "analysis.messages",
  harness: "analysis.harness", output: "analysis.output", unknown: "analysis.unknown",
} as const;

export function partLabel(part: SpendPart, name: string | null): string {
  if (part === "tools") return t(name === "connected" ? "analysis.toolsConnected" : "analysis.toolsBuiltin");
  if (part === "tool_results") return t("analysis.toolResult", { p0: name && name !== "other" ? name : t("usage.other") });
  return t(WORDS[part] ?? "analysis.unknown");
}

export const tokenCount = (n: number): string => new Intl.NumberFormat(getLocale()).format(n);
export const tokenShort = (n: number): string =>
  new Intl.NumberFormat(getLocale(), { notation: "compact", maximumFractionDigits: 1 }).format(n);
