import { t } from "./i18n";

import type { StatsSummary } from "./types";

export const formatCount = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

export const periodSpeed = (p: { words: number; audio_seconds: number }): number | null =>
  p.audio_seconds > 0 ? p.words / (p.audio_seconds / 60) : null;

export function durationParts(seconds: number): [string, string][] {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return [[String(s), t("unit.seconds")]];
  const minutes = Math.floor(s / 60);
  if (minutes < 60) return [[String(minutes), t("unit.minutes")]];
  const parts: [string, string][] = [[String(Math.floor(minutes / 60)), t("unit.hours")]];
  if (minutes % 60) parts.push([String(minutes % 60), t("unit.minutes")]);
  return parts;
}

export function longDate(date: string): string {
  const [, m, d] = date.split("-").map(Number);
  return t("format.003", { p0: m, p1: d });
}

export const hasDictations = (s: StatsSummary): boolean => s.all.dictations > 0;
