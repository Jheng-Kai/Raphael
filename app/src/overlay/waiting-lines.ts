export const WAITING_LINE_MS = 1500;

export function nextWaitingLine(lines: readonly string[], previous: string | null, random: () => number = Math.random): string {
  const others = lines.filter((line) => line !== previous);
  const pool = others.length > 0 ? others : lines;
  const value = random();
  const at = Number.isFinite(value) ? Math.floor(value * pool.length) : 0;
  return pool[Math.min(pool.length - 1, Math.max(0, at))];
}
