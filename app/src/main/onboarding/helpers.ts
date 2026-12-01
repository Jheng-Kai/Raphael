import { popularRank } from "../store-finder";
import type { StoreService } from "../types";

export const SERVICES_SHOWN = 18;

export const SERVICES_WAIT_MS = 600_000;

export function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error: unknown) => { clearTimeout(timer); reject(error); });
  });
}

const identity = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, "");

export function mergeServices(...lists: readonly (readonly StoreService[])[]): StoreService[] {
  const seen = new Set<string>();
  return lists.flatMap((list) =>
    list.filter((s) => {
      const keys = [identity(s.id), identity(s.name)];
      if (keys.some((key) => seen.has(key))) return false;
      keys.forEach((key) => seen.add(key));
      return true;
    }));
}

export function popularServices(all: readonly StoreService[], limit = SERVICES_SHOWN): StoreService[] {
  return all
    .filter((s) => (s.needs ?? "sign_in") === "sign_in")
    .map((s, at) => ({ s, at }))
    .sort((a, b) => popularRank(a.s) - popularRank(b.s) || Number(b.s.popular) - Number(a.s.popular) || a.at - b.at)
    .slice(0, limit)
    .map(({ s }) => s);
}

export function pickServices(builtin: readonly StoreService[], managed: readonly StoreService[], limit = SERVICES_SHOWN): StoreService[] {
  return popularServices(mergeServices(builtin, managed), limit);
}
