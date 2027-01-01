export type MessageValue = string | number | (() => string | number);

const UNSPACED: ReadonlySet<string> = new Set(["zh-TW", "zh-CN", "ja"]);
const WIDE = "[\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Hangul}ー\\u3000-\\u303f\\uff00-\\uff60]";
const WIDE_FIRST = new RegExp(`^${WIDE}`, "u");
const WIDE_LAST = new RegExp(`${WIDE}$`, "u");

export function interpolate(message: string, locale: string, values?: Record<string, MessageValue>): string {
  const parts = message.split(/(\{\w+\})/);
  for (let slot = 1; slot < parts.length; slot += 2) {
    const value = values?.[parts[slot].slice(1, -1)];
    if (value !== undefined) parts[slot] = String(typeof value === "function" ? value() : value);
  }
  if (UNSPACED.has(locale)) for (let slot = 1; slot < parts.length; slot += 2) {
    const before = parts[slot - 1], after = parts[slot + 1];
    if (before.endsWith(" ") && WIDE_LAST.test(before.slice(0, -1) || (parts[slot - 2] ?? "")) && WIDE_FIRST.test(parts[slot])) parts[slot - 1] = before.slice(0, -1);
    if (after.startsWith(" ") && WIDE_LAST.test(parts[slot]) && WIDE_FIRST.test(after.slice(1) || (parts[slot + 2] ?? ""))) parts[slot + 1] = after.slice(1);
  }
  return parts.join("");
}
