import { afterEach, expect, test } from "vitest";
import { entryLabel } from "./apps-inventory";
import { cardStateText } from "./connector-card";
import { relativeTime } from "./conversation-list";
import { catalogs, LOCALES, setLocale } from "./i18n";
import { sourceStatus } from "./model-picker";

afterEach(() => setLocale("zh-TW"));

const DAY = 86_400_000, NOW = 10 * DAY;

test.each([
  ["en", "1 day ago", "1 hr ago", "2 days ago"],
  ["de", "Vor 1 Tag", "Vor 1 Std.", "Vor 2 Tagen"],
  ["it", "1 giorno fa", "1 ora fa", "2 giorni fa"],
  ["es", "Hace 1 día", "Hace 1 h", "Hace 2 días"],
  ["fr", "Il y a 1 jour", "Il y a 1 h", "Il y a 2 jours"],
  ["pt-BR", "Há 1 dia", "Há 1 h", "Há 2 dias"],
] as const)("%s writes one day and one hour in the singular", (locale, day, hour, days) => {
  setLocale(locale);
  expect(relativeTime(NOW - DAY, NOW)).toBe(day);
  expect(relativeTime(NOW - 3_600_000, NOW)).toBe(hour);
  expect(relativeTime(NOW - 2 * DAY, NOW)).toBe(days);
});

test("one model, one connected app and one tool are counted in the singular", () => {
  setLocale("de");
  const source = { id: "openai", group: "providers", models: [{}] } as unknown as Parameters<typeof sourceStatus>[0];
  const look = {} as Parameters<typeof sourceStatus>[1];
  expect(sourceStatus(source, look)).toBe("1 Modell");
  expect(sourceStatus({ ...source, models: [] }, look)).toBe("0 Modelle");
  setLocale("en");
  expect(entryLabel({ state: "complete", count: 1, apps: [] } as unknown as Parameters<typeof entryLabel>[0])).toBe("Connect apps, 1 connected");
  const card = { state: "connected", tool_count: 1 } as Parameters<typeof cardStateText>[0];
  expect(cardStateText(card)).toBe("Connected · 1 tool");
  expect(cardStateText({ ...card, tool_count: 2 })).toBe("Connected · 2 tools");
  expect(cardStateText({ ...card, reconnect: true })).toBe("Reconnected · 1 tool");
});

test("every word for one stands beside its counted word in all fifteen languages", () => {
  for (const { id } of LOCALES) {
    const messages = catalogs[id] as Record<string, string>;
    for (const key of ["conversations.dayOne", "rooms.threadCountOne", "providers.countOne", "chooser.modelCountOne", "work.tools"]) {
      expect(messages[key], `${id} ${key}`).toContain("1");
    }
  }
});
