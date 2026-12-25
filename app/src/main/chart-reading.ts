export function chartIndex(key: string, from: number, count: number, horizontal = 1): number | null {
  if (!count) return null;
  const next = key === "Home" ? 0 : key === "End" ? count - 1
    : key === "ArrowLeft" ? from - horizontal : key === "ArrowRight" ? from + horizontal
    : key === "ArrowUp" ? from - 1 : key === "ArrowDown" ? from + 1 : null;
  return next === null ? null : Math.max(0, Math.min(count - 1, next));
}
