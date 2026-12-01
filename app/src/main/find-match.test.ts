import { describe, expect, test } from "vitest";
import { findsName, foldName, nameScore } from "./find-match";

describe("finding a thing by its name forgives typing", () => {
  test.each([
    ["gamil", "Gmail"],
    ["gmial", "Gmail"],
    ["gmal", "Gmail"],
    ["gmaail", "Gmail"],
    ["notoin", "Notion"],
    ["slakc", "Slack"],
    ["calender", "Google Calendar"],
    ["goolge calendar", "Google Calendar"],
    ["googlecal", "Google Calendar"],
    ["gml", "Gmail"],
    ["telgram", "Telegram"],
    ["spotfy", "Spotify"],
    ["ＧＭＡＩＬ", "Gmail"],
    ["linar", "Linear"],
    ["行事歷", "Google 行事曆"],
  ])("「%s」 finds 「%s」", (query, name) => {
    expect(findsName([name], query)).toBe(true);
  });

  test.each([
    ["360", "Acme Ledger 350"],
    ["gm", "Game"],
    ["rev", "research"],
    ["行事", "行程"],
    ["zzzz", "Gmail"],
    ["no-such-catalog-app-xyz", "Notion"],
  ])("「%s」 does not find 「%s」", (query, name) => {
    expect(findsName([name], query)).toBe(false);
  });

  test("the exact name, then its start, then inside it, then near misses, in that order", () => {
    const score = (name: string): number => nameScore([name], "slack");
    expect(score("Slack")).toBeLessThan(score("Slack Huddles"));
    expect(score("Slack Huddles")).toBeLessThan(score("MySlackBot"));
    expect(score("MySlackBot")).toBeLessThan(nameScore(["Slack"], "slakc"));
  });

  test("every word of the query is needed, and other names of the thing count", () => {
    expect(findsName(["Google Drive", "googledrive"], "gogle drive")).toBe(true);
    expect(findsName(["Google Drive"], "google sheets")).toBe(false);
    expect(findsName(["Notion", "notes wiki"], "wikki")).toBe(true);
    expect(findsName(["Gmail"], "   ")).toBe(true);
  });

  test("folding drops case, width and accents", () => {
    expect(foldName("Ｇmáil")).toBe("gmail");
  });
});
