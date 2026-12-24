// @vitest-environment happy-dom
import { afterEach, expect, test } from "vitest";
import { fileSize } from "./attachments";
import { chatCardsHTML } from "./chat-cards";
import { routineSentence } from "./members";
import { APP_COMMANDS } from "./app-commands";
import { modelDisplayName } from "./model-picker";
import { onboardingAbilitiesHTML, type ServicesView } from "./services";
import { bindingLabels } from "./keys";
import { roomHandoffHTML } from "./handoff-line";
import { missingHTML } from "./missing";
import { accessText } from "./skill-library";
import { openRouterBlock } from "./usage-blocks";
import type { AgentTurn, HandoffView, ServicesStatus } from "./types";
import { shopHTML } from "./cards-shop";
import type { EventPerson } from "./event-line";
import { travelHTML } from "./cards-travel";
import { formatAmount, formatBytes, formatDay, formatPercent, formatUsd, listText } from "./format";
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

test.each([
  ["de", "12.03.2027"],
  ["en", "Mar 12, 2027"],
  ["zh-TW", "2027年3月12日"],
  ["ja", "2027/03/12"],
] as const)("a day on a card is written by %s, the same in every time zone", (locale, day) => {
  setLocale(locale);
  const zone = process.env.TZ;
  try {
    for (const at of ["Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
      process.env.TZ = at;
      expect(formatDay("2027-03-12")).toBe(day);
    }
  } finally { process.env.TZ = zone; }
  expect(formatDay("next Friday")).toBe("next Friday");
  expect(formatDay("2027-02-29")).toBe("2027-02-29");
});

test("a hotel's nights, a flight's days and an event's day are dates of the language, each kept together", () => {
  setLocale("de");
  const trip = document.createElement("div");
  const stay = { name: "Bay", nightly: 1, total: 2, currency: "TWD", check_in: "2027-03-12", check_out: "2027-03-14" };
  trip.innerHTML = travelHTML({ kind: "hotels", items: [stay] } as unknown as TravelForm, "", () => "");
  expect([...trip.querySelectorAll(".trip-date")].map(date => date.textContent)).toEqual(["12.03.2027", "14.03.2027"]);
  const flight = { airline: "Sky", from: "SFO", to: "TPE", depart: "2027-02-07T22:00:00-08:00", arrive: "2027-02-09T05:00:00+08:00", stops: [], fare: 1, currency: "USD" };
  trip.innerHTML = travelHTML({ kind: "flights", items: [flight] } as unknown as TravelForm, "", () => "");
  expect([...trip.querySelectorAll(".trip-date")].map(date => date.textContent)).toEqual(["07.02.2027", "09.02.2027"]);
});

test("names are joined as the language joins a list", () => {
  setLocale("de");
  expect(listText(["Gmail", "Slack", "Drive"])).toBe("Gmail, Slack und Drive");
  setLocale("en");
  const template = { id: "t", state: "draft", name: "Editor", avatar: "", description: "", skills: 2, routines: [], connections: ["Gmail", "Slack"], findings: [], left_out: [] };
  expect(chatCardsHTML({ templates: [template] } as unknown as AgentTurn)).toContain("Needs Gmail and Slack");
  expect(accessText([1, 2], [{ id: 1, name: "Ada" }, { id: 2, name: "Bo" }] as never)).toBe("Ada and Bo");
});

test("a button that leads to the apps page carries that page's name, and one that leads to Settings says Settings", () => {
  for (const { id } of LOCALES) {
    expect((catalogs[id] as Record<string, string>)["card.openConnections"], id).toContain((catalogs[id] as Record<string, string>)["nav.apps"]);
  }
  const repair = (to: string): string => missingHTML({ resource: "composio", requirement: "composio_key", state: "missing", repair: to });
  setLocale("en");
  expect(repair("store")).toContain(">Open Connect apps</button>");
  expect(repair("connections")).toContain(">Open Connect apps</button>");
  expect(repair("models")).toContain(">Open settings</button>");
});

test("the month's spend names the service and the month as one phrase of the language", () => {
  setLocale("de");
  const block = openRouterBlock({ openrouter: { state: "ok", usage: { monthly: 1 } } } as unknown as Parameters<typeof openRouterBlock>[0])!;
  expect(block.name).toBe("OpenRouter diesen Monat");
});

test.each([["de", "08:00 ("], ["en", "08:00 ("], ["zh-TW", "08:00（"], ["ja", "08:00（"]] as const)("a routine's time zone stands in %s's brackets", (locale, opening) => {
  setLocale(locale);
  expect(routineSentence({ schedule: { kind: "daily", time: "08:00", timezone: "Asia/Taipei" } }).object).toContain(opening);
});

test("an import warning names its section as a section, in every language", () => {
  for (const { id } of LOCALES) {
    setLocale(id);
    for (const key of ["store.injection", "store.secret"] as const) expect(t(key, { p0: "X 2" }), `${id} ${key}`).toMatch(/[「“«„] ?X 2 ?[」”»“]/);
  }
});

test("the words under the app's own commands are short enough for their one line in every language", () => {
  for (const { id } of LOCALES) {
    for (const key of Object.values(APP_COMMANDS)) expect((catalogs[id] as Record<string, string>)[key].length, `${id} ${key}`).toBeLessThanOrEqual(58);
  }
});

test("the everyone choice of a group begins with a capital wherever the script has one, the mention word staying as typed", () => {
  for (const { id } of LOCALES) {
    const words = (catalogs[id] as Record<string, string>)["rooms.everyoneResponds"];
    expect(words.charAt(0), id).toBe(words.charAt(0).toLocaleUpperCase(id));
    expect(words.toLocaleLowerCase(id), id).toBe((catalogs[id] as Record<string, string>)["team.everyone"].toLocaleLowerCase(id));
  }
});

test("a group is called a group where its roles and leavers are named, and one who takes part is named as the list of them is", () => {
  setLocale("de");
  expect([t("rooms.roles"), t("rooms.blockedRevoked"), t("rooms.participant")]).toEqual(["Rollen in der Gruppe", "Nicht mehr in der Gruppe", t("rooms.members")]);
  setLocale("zh-TW");
  expect([t("rooms.roles"), t("rooms.blockedRevoked")]).toEqual(["群組角色", "已不在群組"]);
  setLocale("en");
  expect(t("rooms.roles")).toBe("Group roles");
});

test("first-run setup names the model that reads images as every other place does", () => {
  setLocale("en");
  const status = { vision: { model: "openai/gpt-6-sol", resolved_model: "openai/gpt-6-sol" }, search: {}, read: {}, pdf: {} } as unknown as ServicesStatus;
  const html = onboardingAbilitiesHTML({ status, busy: null, open: null } as unknown as ServicesView, "", null, id => modelDisplayName(null, id, []));
  expect(html).toContain("GPT-6 Sol");
  expect(html).not.toContain("gpt-6-sol<");
});

test.each([["de", "Leertaste"], ["fr", "Espace"], ["zh-TW", "空白鍵"], ["ja", "スペース"], ["en", "Space"]] as const)("the space bar is called what %s calls it", (locale, name) => {
  setLocale(locale);
  expect(bindingLabels("AltRight+Space")[1]).toBe(name);
  expect(bindingLabels("Escape")).toEqual(["Esc"]);
});

test("the note on unread tools puts the button's own name between the language's quotation marks", () => {
  for (const { id } of LOCALES) {
    const words = catalogs[id] as Record<string, string>;
    expect(words["conn.noTools"], id).toMatch(new RegExp(`[「“„«] ?${words["conn.refresh"]} ?[」”“»]`));
  }
});

test.each([
  ["zh-TW", ["Gmail", "Slack"], "Gmail 和 Slack"],
  ["zh-TW", ["Gmail", "Slack", "Drive"], "Gmail、Slack 和 Drive"],
  ["zh-TW", ["小晴", "Slack"], "小晴和 Slack"],
  ["zh-CN", ["Gmail", "小森"], "Gmail 和小森"],
  ["zh-TW", ["小晴", "小森"], "小晴和小森"],
  ["de", ["Gmail", "Slack"], "Gmail und Slack"],
  ["ja", ["Gmail", "Slack"], "Gmail、Slack"],
  ["ko", ["Gmail", "Slack"], "Gmail 및 Slack"],
] as const)("%s joins %o with a space beside a Han word only where a Latin name meets it", (locale, names, joined) => {
  setLocale(locale);
  expect(listText(names)).toBe(joined);
});

test("a line that draws people in slots spaces its list by the real names", () => {
  setLocale("zh-TW");
  const task = { from_member_id: 1, from_member_name: "Ada", member_id: 2, member_name: "Bo", state: "done", task_id: 1, work_turn_id: 1, evidence: [], result: "" };
  const host = document.createElement("div");
  host.innerHTML = roomHandoffHTML([task] as unknown as HandoffView[], id => ({ name: id === 1 ? "Ada" : "Bo", face: "", accent: "" }) as unknown as EventPerson);
  expect(host.textContent).toContain("Ada 和 Bo");
});

test("Indonesian calls skills one thing in the command menu", () => {
  setLocale("id");
  expect(t("slash.skillDoctor")).toContain(t("store.skills").split(" ")[0].toLowerCase());
});

test("a failure of unknown cause asks nothing about a conversation, since it also shows where there is none", () => {
  for (const [locale, word] of [["en", "conversation"], ["zh-TW", "對話"], ["de", "Gespräch"]] as const) {
    setLocale(locale);
    expect(t("missing.unknown")).not.toContain(word);
    expect(t("agent.reason.error")).toContain(word);
  }
});

test("an event's cast and a flight's stops are listed as the language lists them", () => {
  setLocale("de");
  const card = document.createElement("div");
  const event = { name: "Tide", venue: "Hall", start: "2027-03-12T10:00:00+08:00", cast: ["Ada", "Bo"] };
  card.innerHTML = travelHTML({ kind: "events", items: [event] } as unknown as TravelForm, "", () => "");
  expect(card.textContent).toContain("Ada und Bo");
  const flight = { airline: "Sky", from: "TPE", to: "NRT", depart: "2027-03-12T08:00:00+08:00", arrive: "2027-03-12T18:00:00+09:00", stops: ["HKG", "KIX"], fare: 1, currency: "USD" };
  card.innerHTML = travelHTML({ kind: "flights", items: [flight] } as unknown as TravelForm, "", () => "");
  expect(card.textContent).toContain("HKG und KIX");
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
