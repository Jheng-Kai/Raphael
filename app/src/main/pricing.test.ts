import { describe, expect, it } from "vitest";
import { setLocale } from "./i18n";
import { formatPerMinute, formatPerMtok, pricingNote } from "./pricing";
import type { ModelCatalog } from "./types";

describe("formatPerMtok", () => {
  it("keeps two decimals for small round prices", () => {
    expect(formatPerMtok(0.1)).toBe("US$0.10");
    expect(formatPerMtok(0.5)).toBe("US$0.50");
    expect(formatPerMtok(2.5)).toBe("US$2.50");
    expect(formatPerMtok(1)).toBe("US$1.00");
  });
  it("shows up to three significant digits", () => {
    expect(formatPerMtok(0.075)).toBe("US$0.075");
    expect(formatPerMtok(0.0375)).toBe("US$0.0375");
    expect(formatPerMtok(1.234)).toBe("US$1.23");
    expect(formatPerMtok(0.123456)).toBe("US$0.123");
  });
  it("drops decimals that say nothing for larger prices", () => {
    expect(formatPerMtok(15)).toBe("US$15");
    expect(formatPerMtok(12.5)).toBe("US$12.50");
    expect(formatPerMtok(120.4)).toBe("US$120");
  });
  it("shows a free model as $0", () => {
    expect(formatPerMtok(0)).toBe("US$0");
  });
});

describe("formatPerMinute", () => {
  it("has four decimals under a cent", () => {
    expect(formatPerMinute(0.0019)).toBe("US$0.0019");
    expect(formatPerMinute(0.006)).toBe("US$0.0060");
    expect(formatPerMinute(0.0018)).toBe("US$0.0018");
  });
  it("keeps two significant digits under a tenth of a cent", () => {
    expect(formatPerMinute(0.00045)).toBe("US$0.00045");
    expect(formatPerMinute(0.0001998)).toBe("US$0.00020");
  });
  it("from a cent on, reads like the token prices", () => {
    expect(formatPerMinute(0.01)).toBe("US$0.01");
    expect(formatPerMinute(0.024)).toBe("US$0.024");
    expect(formatPerMinute(0)).toBe("US$0");
  });
});

describe("pricingNote", () => {
  const now = new Date(2026, 9, 18, 12).getTime();
  const base: Pick<ModelCatalog, "source" | "fetched_at_ms"> = { fetched_at_ms: now - 3600_000, source: "live" };
  it("says the prices are fresh", () => {
    expect(pricingNote(base, now)).toBe("價格來自 OpenRouter，今天更新。實際花費依 OpenRouter 選用的供應商而定。");
  });
  it("dates a cached copy", () => {
    const fetched = new Date(2026, 9, 15, 9).getTime();
    expect(pricingNote({ ...base, source: "cached", fetched_at_ms: fetched }, now)).toBe(
      "價格是 10 月 15 日從 OpenRouter 取得的，現在連不上，先顯示這份。實際花費依 OpenRouter 選用的供應商而定。",
    );
    expect(pricingNote({ ...base, source: "cached", fetched_at_ms: now - 86_400_000 }, now)).toMatch(/^價格是昨天從 OpenRouter/);
    expect(pricingNote({ ...base, source: "cached", fetched_at_ms: null }, now)).toContain("之前");
  });
  it("writes today and yesterday in the middle of an English sentence in small letters", () => {
    setLocale("en");
    try {
      expect(pricingNote(base, now)).toBe("Prices from OpenRouter, updated today. Actual cost depends on the provider selected by OpenRouter.");
      expect(pricingNote({ ...base, source: "cached", fetched_at_ms: now - 86_400_000 }, now)).toMatch(/^Showing OpenRouter prices from yesterday while offline\./);
    } finally {
      setLocale("zh-TW");
    }
  });
  it("warns that built-in prices may be old", () => {
    expect(pricingNote({ ...base, source: "builtin", fetched_at_ms: null }, now)).toContain("內建");
    expect(pricingNote(base, now)).toContain("供應商");
  });
});
