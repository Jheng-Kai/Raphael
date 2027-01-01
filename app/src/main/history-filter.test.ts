// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AppContext, HistoryItem } from "./types";

const api = vi.hoisted(() => ({ historyList: vi.fn(), historyDelete: vi.fn() }));
vi.mock("./api", () => api);

let seen: ((entries: { isIntersecting: boolean }[]) => void) | null = null;
let sentinel: Element | null = null;
vi.stubGlobal("IntersectionObserver", class {
  constructor(callback: (entries: { isIntersecting: boolean }[]) => void) { seen = callback; }
  observe(element: Element): void { sentinel = element; }
  disconnect(): void {}
});

import { Cleared } from "./cleared";
import { setLocale } from "./i18n";
import { createHistory, type HistoryPage } from "./pages/history";

const flush = async (): Promise<void> => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
const NOW = 1_800_000_000_000;
let dictations: HistoryItem[];
let page: HistoryPage;

const dictation = (id: number, cleaned: boolean): HistoryItem =>
  ({ id, text: `dictation ${id}`, raw_text: `dictation ${id}`, cleaned, created_at_ms: NOW - id * 60_000, target_app: "com.apple.notes", kind: "dictation" }) as unknown as HistoryItem;
async function reachTheEnd(): Promise<void> {
  if (sentinel && !(sentinel as HTMLElement).hidden) seen?.([{ isIntersecting: true }]);
  await flush();
}
const shown = (): string[] => [...page.el.querySelectorAll(".hrow .txt")].map(row => row.textContent!);

beforeEach(async () => {
  setLocale("en");
  api.historyList.mockImplementation(async (query: { limit: number; before_ms?: number; before_id?: number }) =>
    ({ items: dictations.filter(item => query.before_ms === undefined || item.created_at_ms < query.before_ms || (item.created_at_ms === query.before_ms && item.id < (query.before_id ?? 0))).slice(0, query.limit) }));
  page = createHistory({ cleared: new Cleared(), device: () => ({ dictation_keys: ["AltRight"], dictation_mode: "hold" }) } as unknown as AppContext);
  document.body.append(page.el);
  page.el.hidden = false;
});
afterEach(() => { page.hide(); document.body.innerHTML = ""; setLocale("zh-TW"); });

async function openAndFilter(filter: string): Promise<void> {
  page.show(); await flush();
  page.el.querySelector<HTMLElement>(`[data-filter="${filter}"]`)!.click(); await flush();
  await reachTheEnd(); await reachTheEnd();
}

test("the filter finds a dictation that was not cleaned up behind the newest fifty", async () => {
  dictations = Array.from({ length: 70 }, (_, i) => dictation(i + 1, i + 1 !== 60));
  await openAndFilter("raw");
  const says = page.el.querySelector<HTMLElement>(".empty")!;
  expect({ rows: shown(), saysNone: !says.hidden }).toEqual({ rows: ["dictation 60"], saysNone: false });
});

test("switching back to all shows older dictations too", async () => {
  dictations = Array.from({ length: 70 }, (_, i) => dictation(i + 1, i + 1 !== 40));
  await openAndFilter("raw");
  expect(shown()).toEqual(["dictation 40"]);
  page.el.querySelector<HTMLElement>('[data-filter="all"]')!.click(); await flush();
  await reachTheEnd();
  expect(shown()).toHaveLength(70);
});

test("cleaned history crosses empty pages and keeps ties at a page boundary", async () => {
  dictations = Array.from({ length: 170 }, (_, i) => ({ ...dictation(170 - i, i === 0 || i >= 100), created_at_ms: NOW }));
  page.show();
  await flush();
  page.el.querySelector<HTMLElement>('[data-filter="cleaned"]')!.click();
  await flush();
  expect(shown()).toHaveLength(51);
  await reachTheEnd();
  expect(shown()).toEqual(dictations.filter(item => item.cleaned).map(item => item.text));
});

test("history keeps the current rows until the newest filter answers", async () => {
  dictations = [dictation(1, false), dictation(2, true)];
  page.show();
  await flush();
  const first = page.el.querySelector(".hrow");
  let finishRaw!: () => void;
  api.historyList.mockImplementationOnce(() => new Promise(resolve => {
    finishRaw = () => resolve({ items: dictations });
  }));
  page.el.querySelector<HTMLElement>('[data-filter="raw"]')!.click();
  await flush();
  expect(shown()).toEqual(["dictation 1", "dictation 2"]);
  expect(page.el.querySelector(".hrow")).toBe(first);
  page.el.querySelector<HTMLElement>('[data-filter="cleaned"]')!.click();
  expect(page.el.querySelector(".hrow")).toBe(first);
  await flush();
  expect(shown()).toEqual(["dictation 2"]);
  finishRaw();
  await flush();
  expect(shown()).toEqual(["dictation 2"]);
});

test("reopening history keeps the rows until a failed read shows the error", async () => {
  dictations = [dictation(1, true)];
  page.show();
  await flush();
  page.hide();
  api.historyList.mockRejectedValueOnce(new Error("offline"));
  page.show();
  expect(shown()).toEqual(["dictation 1"]);
  await flush();
  expect(shown()).toEqual([]);
  expect(page.el.querySelector<HTMLElement>(".empty")!.hidden).toBe(false);
  expect(page.el.querySelector(".empty")!.textContent).toContain("Cannot load history");
});
