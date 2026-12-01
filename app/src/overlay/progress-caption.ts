import type { Stage } from "./progress";

export function progressPercent(stage: Stage, fraction: number): number {
  const value = Number.isFinite(fraction) ? fraction : 0;
  return stage === "done" ? 99 : Math.min(95, Math.max(0, Math.round(value * 100)));
}

export const formatProgress = (percent: number): string => `《 ${percent} % 》`;

export const COMPLETION_MS = 900;
