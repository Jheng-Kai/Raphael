// @vitest-environment happy-dom
import { afterEach, expect, test } from "vitest";
import { fileSize } from "./attachments";
import { shopHTML } from "./cards-shop";
import { travelHTML } from "./cards-travel";
import { formatAmount, formatBytes, formatPercent, formatUsd } from "./format";
import { catalogs, LOCALES, setLocale, t } from "./i18n";
import { formatSize } from "./local-models";
import type { ShopForm } from "../shared/cards-shop";
import type { TravelForm } from "../shared/cards-travel";

afterEach(() => setLocale("zh-TW"));

const plain = (text: string): string => text.replace(/[\u00a0\u202f]/g, " ");

test.each([
  ["de", "3.600 TWD", "3.600,50 TWD", "1,31 USD"],
  ["zh-TW", "TWD 3,600", "TWD 3,600.50", "US$1.31"],
  ["en", "TWD 3,600", "TWD 3,600.50", "US$1.31"],
] as const)("an amount in %s is in that language's order, with decimals only when it is not whole", (locale, whole, cents, usd) => {
  setLocale(locale);
  expect(plain(formatAmount(3600, "TWD"))).toBe(whole);
  expect(plain(formatAmount(3600.5, "TWD"))).toBe(cents);
  expect(plain(formatUsd(1.31))).toBe(usd);
});

test("a currency without small units gets no decimals", () => {
  setLocale("en");
  expect(plain(formatAmount(1200.4, "JPY"))).toBe("JPY 1,200");
});

test("a shop card and a hotel card write one amount the same way", () => {
  setLocale("de");
  const item = { title: "Bag", price: 720, currency: "TWD", store: "Loom", url: "https://example.org/bag" };
  const shop = document.createElement("div");
  shop.innerHTML = shopHTML({ kind: "products", items: [item] } as unknown as ShopForm, () => "");
  expect(plain(shop.querySelector(".shop-price")!.textContent!)).toBe("720 TWD");
  const stay = { name: "Bay", nightly: 3600, total: 7200, currency: "TWD", check_in: "2027-03-12", check_out: "2027-03-14", rating: { value: 4.6, scale: 5 } };
  const trip = document.createElement("div");
  trip.innerHTML = travelHTML({ kind: "hotels", items: [stay] } as unknown as TravelForm, "", () => "");
  expect(plain(trip.querySelector(".trip-cost strong")!.textContent!)).toBe("3.600 TWD pro Nacht");
  expect(trip.querySelector(".trip-rating")!.textContent).toBe("4,6/5");
});

test.each([
  ["de", "1,8 GB", "256 MB", "6 %"],
  ["en", "1.8 GB", "256 MB", "6%"],
  ["fr", "1,8 GB", "256 MB", "6 %"],
  ["tr", "1,8 GB", "256 MB", "%6"],
] as const)("sizes and percentages are written by %s", (locale, big, even, percent) => {
  setLocale(locale);
  expect(formatSize(1_775_001_000)).toBe(big);
  expect(formatBytes(256 * 1024 * 1024)).toBe(even);
  expect(fileSize(256 * 1024 * 1024)).toBe(even);
  expect(plain(formatPercent(6))).toBe(percent);
});

test("a share that is used is written by the language and named with one word", () => {
  for (const { id } of LOCALES) {
    for (const key of ["overview.used", "usage.left", "usage.limitUsed", "local.stateDownloading", "report.allWell", "report.limitSoon"]) {
      expect((catalogs[id] as Record<string, string>)[key], `${id} ${key}`).not.toContain("%");
    }
  }
  setLocale("de");
  expect(plain(t("overview.used", { p0: formatPercent(65) }))).toBe("65 % genutzt");
  expect(plain(t("usage.limitUsed", { p0: "1 USD", p1: formatPercent(6) }))).toBe("Limit 1 USD, 6 % genutzt");
});
