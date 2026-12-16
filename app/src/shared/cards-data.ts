import { keys, list, maybe, number, object, word } from "./form-fields";

export const ranges = ["1D", "5D", "1M", "6M", "1Y"] as const;
const stats = ["open", "high", "low", "volume", "yearHigh", "yearLow"] as const;
export type Quote = {
  name: string; symbol: string; exchange: string; currency: string; price: number; previous: number;
  updated: string; series: Record<typeof ranges[number], number[]>;
} & Record<typeof stats[number], number | null>;
export type Position = { name: string; symbol: string; shares: number; avgCost: number; value: number; gain: number; percent: number | null };
export type Spending = { category: string; amount: number; share: number };
export type Balance = { name: string; kind: "cash" | "checking" | "savings" | "credit_card"; balance: number };
export type Transaction = { date: string; merchant: string; category: string; amount: number };
export type Team = { name: string; logo?: string; score?: number };
export type Game = { teams: Team[]; status: "scheduled" | "live" | "final" | "postponed" | "canceled"; start: string; detail?: string; venue?: string };
export type Finance = { currency?: string; period?: string; total: number } & (
  | { kind: "holdings"; rows: Position[] }
  | { kind: "balances"; rows: Balance[] }
  | { kind: "spending"; rows: Spending[] }
  | { kind: "transactions"; rows: Transaction[] }
);
export type DataCard = Finance | { kind: "stock"; source: "Yahoo Finance"; quotes: Quote[] } | { kind: "scores"; league: string; games: Game[] };

const amount = (v: unknown): v is number => number(v) && v >= 0;
const date = (v: unknown): boolean => word(v) && /^\d{4}-\d\d-\d\d$/.test(v) && !v.startsWith("0000") && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
const time = (v: unknown): boolean => word(v) && date(v.slice(0, 10)) && /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):\d\d:\d\d(?:Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v));
const ordered = (a: unknown, b: unknown): boolean => a === null || b === null || amount(a) && amount(b) && a <= b;

function quote(q: unknown): boolean {
  const words = ["name", "symbol", "exchange", "currency"];
  return object(q) && keys(q, [...words, ...stats, "price", "previous", "updated", "series"]) &&
    words.every(k => word(q[k])) && time(q.updated) && amount(q.price) && amount(q.previous) && q.previous > 0 &&
    stats.every(k => q[k] === null || amount(q[k])) && ordered(q.low, q.high) && ordered(q.yearLow, q.yearHigh) &&
    object(q.series) && keys(q.series, [...ranges]) && Object.values(q.series).every(a => list(a, 48) && a.every(amount));
}

const logo = (v: unknown): boolean => word(v) && /^https:\/\/a\.espncdn\.com\/i\/teamlogos\/(?:[\w-]+\/){1,6}[\w-]+\.png$/.test(v);
function game(g: unknown): boolean {
  if (!object(g) || !keys(g, ["teams", "start", "status"], ["venue", "detail"]) || !time(g.start) ||
      !word(g.status) || !["live", "scheduled", "final", "postponed", "canceled"].includes(g.status) ||
      !maybe(g, "venue", word) || !maybe(g, "detail", word) || g.status === "live" && !word(g.detail) ||
      !Array.isArray(g.teams) || g.teams.length !== 2) return false;
  const played = g.status === "live" || g.status === "final";
  return g.teams.every(team => object(team) && keys(team, played ? ["name", "score"] : ["name"], ["logo"]) &&
    word(team.name) && maybe(team, "logo", logo) && (!played || amount(team.score) && Number.isInteger(team.score) && team.score <= 999));
}

const matches = (v: unknown, actual: number, tolerance = 1e-12): boolean =>
  number(v) && Number.isFinite(actual) && Math.abs(v - actual) <= tolerance + Math.abs(actual) * Number.EPSILON * 16;

function validFinance(kind: string, v: Record<string, unknown>): boolean {
  if (!keys(v, ["rows", "total"], ["period", "currency"]) || !number(v.total) || !list(v.rows, 100) ||
      !maybe(v, "currency", c => word(c) && /^[A-Z]{3}$/.test(c)) || !maybe(v, "period", word)) return false;
  const categories = new Set<string>();
  let total = 0, last = "";
  for (const row of v.rows) {
    if (!object(row)) return false;
    switch (kind) {
      case "holdings": {
        if (!keys(row, ["name", "symbol", "shares", "avgCost", "value", "gain", "percent"]) ||
            !word(row.name) || !word(row.symbol) || !amount(row.shares) || !row.shares || !amount(row.avgCost) || !amount(row.value)) return false;
        const cost = row.shares * row.avgCost;
        if (!matches(row.gain, row.value - cost, 1e-12 + cost * Number.EPSILON) ||
            !(cost ? matches(row.percent, (row.value - cost) / cost * 100, 0.00500001) : row.percent === null)) return false;
        total += row.value;
        break;
      }
      case "spending":
        if (!keys(row, ["category", "amount", "share"]) || !word(row.category) || categories.has(row.category) ||
            !amount(row.amount) || !amount(row.share) || row.share > 100 || !matches(row.share, v.total ? row.amount / v.total * 100 : 0, 0.00500001)) return false;
        categories.add(row.category);
        total += row.amount;
        break;
      case "balances":
        if (!keys(row, ["name", "kind", "balance"]) || !word(row.name) || !word(row.kind) ||
            !["cash", "checking", "savings", "credit_card"].includes(row.kind) || !number(row.balance)) return false;
        total += row.balance;
        break;
      case "transactions":
        if (!keys(row, ["merchant", "category", "date", "amount"]) || !word(row.merchant) || !word(row.category) ||
            !word(row.date) || !date(row.date) || last && row.date > last || !number(row.amount)) return false;
        last = row.date;
        total += row.amount;
        break;
      default: return false;
    }
  }
  return matches(v.total, total);
}

export function parseDataCard(kind: string, v: Record<string, unknown>): DataCard | null {
  const valid = kind === "stock" ? keys(v, ["quotes", "source"]) && v.source === "Yahoo Finance" && list(v.quotes, 5) && v.quotes.every(quote)
    : kind === "scores" ? keys(v, ["league", "games"]) && word(v.league) && list(v.games, 64) && v.games.every(game)
    : validFinance(kind, v);
  return valid ? { kind, ...v } as DataCard : null;
}

export const priceChange = (q: Quote) => {
  const delta = q.price - q.previous;
  return { mark: delta < 0 ? "▼" : delta > 0 ? "▲" : "–", amount: +Math.abs(delta).toFixed(8), percent: +(Math.abs(delta) / q.previous * 100).toFixed(2) };
};
export function quoteLine(q: Quote): string {
  const change = priceChange(q);
  return `${q.name} (${q.symbol}, ${q.exchange}) · ${q.price} ${q.currency} · ${change.mark} ${change.amount} (${change.percent}%)`;
}
export const positionLine = (r: Position): string => `${r.name} (${r.symbol}) · ${r.shares} shares · average cost ${r.avgCost} · value ${r.value} · return ${r.gain}` + (r.percent === null ? "" : ` (${r.percent}%)`);
export const balanceLine = (r: Balance): string => `${r.name} · ${r.kind.replace("_", " ")} · ${r.balance}`;
export const spendingLine = (r: Spending): string => `${r.category} · ${r.amount} (${r.share}%)`;
export const transactionLine = (r: Transaction): string => `${r.date} · ${r.merchant} · ${r.category} · ${r.amount >= 0 ? "+" : ""}${r.amount}`;
export function gameLine(game: Game): string {
  const teams = game.teams.map(t => [t.name, t.score].filter(v => v !== undefined).join(" ")).join(" vs ");
  return [teams, game.status === "scheduled" ? game.start : title(game.status), game.detail, game.venue].filter(Boolean).join(" · ");
}
const title = (s: string) => s[0].toUpperCase() + s.slice(1);

export function dataText(card: DataCard): string {
  if (card.kind === "stock") return card.quotes.map(q => {
    const labels = ["Open", "High", "Low", "Volume", "52-week high", "52-week low"];
    const values = stats.flatMap((k, i) => q[k] === null ? [] : [`${labels[i]} ${q[k]}`]);
    return [quoteLine(q), [`Previous close ${q.previous}`, ...values].join(" · "), `${card.source} · ${q.updated}`].join("\n");
  }).join("\n");
  if (card.kind === "scores") return [card.league, ...card.games.map(gameLine)].join("\n");
  const rows = card.kind === "holdings" ? card.rows.map(positionLine) : card.kind === "balances" ? card.rows.map(balanceLine)
    : card.kind === "spending" ? card.rows.map(spendingLine) : card.rows.map(transactionLine);
  return [[title(card.kind), card.period, card.currency, String(card.total)].filter(Boolean).join(" · "), ...rows].join("\n");
}
