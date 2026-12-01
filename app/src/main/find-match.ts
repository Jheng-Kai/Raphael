export const foldName = (text: string): string =>
  text.normalize("NFKD").replace(/\p{M}/gu, "").normalize("NFKC").toLocaleLowerCase();

const WORD = /[\p{L}\p{N}]+/gu;
const words = (text: string): string[] => text.match(WORD) ?? [];
const compact = (text: string): string => words(text).join("");
const LATIN = /^[\p{Script=Latin}\p{N}]+$/u;

function distance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  const rows: number[][] = [Array.from({ length: b.length + 1 }, (_, j) => j)];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(rows[i - 1]![j]! + 1, row[j - 1]! + 1, rows[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, rows[i - 2]![j - 2]! + 1);
      row.push(value);
      best = Math.min(best, value);
    }
    if (best > limit) return limit + 1;
    rows.push(row);
  }
  return rows[a.length]![b.length]!;
}

function typosAllowed(word: string): number {
  if (/^\p{N}+$/u.test(word)) return 0;
  const length = [...word].length;
  if (!LATIN.test(word)) return length >= 3 ? 1 : 0;
  return length >= 7 ? 2 : length >= 4 ? 1 : 0;
}

function inOrder(needle: string, hay: string): boolean {
  if ([...needle].length < 3 || needle[0] !== hay[0]) return false;
  let at = 0;
  for (const letter of hay) if (letter === needle[at] && ++at === needle.length) return true;
  return false;
}

export interface PreparedName { hay: string; parts: string[]; tight: string }
export const prepareName = (name: string): PreparedName => {
  const hay = foldName(name);
  const parts = words(hay);
  return { hay, parts, tight: parts.join("") };
};

function wordScore(needle: string, { hay, parts, tight: hayTight }: PreparedName): number {
  if (hay === needle) return 0;
  if (hay.startsWith(needle) || parts.some((part) => part.startsWith(needle))) return 1;
  if (hay.includes(needle)) return 2;
  const tight = compact(needle);
  if (tight && hayTight.includes(tight)) return 3;
  if (parts.some((part) => inOrder(needle, part))) return 4;
  const allowed = typosAllowed(needle);
  if (!allowed) return Infinity;
  let best = Infinity;
  for (const part of LATIN.test(needle) ? parts : [hay, ...parts]) {
    const length = [...needle].length;
    const pieces = LATIN.test(needle)
      ? [part, part.slice(0, length), part.slice(0, length + 1)]
      : Array.from({ length: Math.max(1, [...part].length - length + 1) }, (_, at) => [...part].slice(at, at + length).join(""));
    for (const piece of pieces) {
      if (!piece) continue;
      const d = distance(needle, piece, allowed);
      if (d <= allowed) best = Math.min(best, 4 + d);
    }
  }
  return best;
}

export const nameScore = (names: readonly string[], query: string): number => preparedScore(names.filter(Boolean).map(prepareName), query);

export const prepareQuery = (query: string) => {
  const whole = foldName(query).trim();
  return { whole, wanted: words(whole) };
};

export function preparedScore(names: readonly PreparedName[], query: string): number {
  return scorePreparedQuery(names, prepareQuery(query));
}

export function scorePreparedQuery(names: readonly PreparedName[], { whole, wanted }: ReturnType<typeof prepareQuery>): number {
  if (!wanted.length) return 0;
  if (names.some((name) => name.hay === whole)) return 0;
  let worst = 0;
  for (const word of wanted) {
    let best = Infinity;
    for (const name of names) best = Math.min(best, wordScore(word, name));
    if (best === Infinity) return Infinity;
    worst = Math.max(worst, best);
  }
  return worst;
}

export const findsName = (names: readonly string[], query: string): boolean => nameScore(names, query) < Infinity;
