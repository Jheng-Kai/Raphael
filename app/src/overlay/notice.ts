export const MAX_NOTICE_MS = 12_000;

export function noticeDurationMs(line: string): number {
  return Math.min(MAX_NOTICE_MS, 1500 + 150 * [...line].length);
}
