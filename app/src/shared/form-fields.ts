export const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export const keys = (v: Record<string, unknown>, required: string[], optional: string[] = []): boolean => required.every(k => Object.prototype.hasOwnProperty.call(v, k)) && Object.keys(v).every(k => required.includes(k) || optional.includes(k));
export const word = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= 160;
export const number = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 1e12;
export const list = (v: unknown, max: number, min = 1): v is unknown[] => Array.isArray(v) && v.length >= min && v.length <= max;
export const maybe = (o: Record<string, unknown>, k: string, valid: (v: unknown) => boolean): boolean => !(k in o) || valid(o[k]);

export type Check = (value: unknown) => boolean;
type Checks = Record<string, Check>;
export function fields(value: unknown, required: Checks, optional: Checks = {}): value is Record<string, unknown> {
  if (!object(value) || !keys(value, Object.keys(required), Object.keys(optional))) return false;
  const checks = { ...required, ...optional };
  return Object.entries(value).every(([key, item]) => checks[key](item));
}
export const rows = (check: Check, max: number, min = 1): Check => v => list(v, max, min) && v.every(item => check(item));
export const integer = (min: number, max: number): Check => v => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
export const amount = (v: unknown): v is number => number(v) && v >= 0;
export const currency: Check = v => typeof v === "string" && /^[A-Z]{3}$/.test(v);
export const date = (v: unknown): v is string => {
  if (typeof v !== "string" || !/^\d{4}-\d\d-\d\d$/.test(v) || v.startsWith("0000")) return false;
  const day = new Date(v);
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === v;
};
