// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { beforeEach, expect, test, vi } from "vitest";
import { formatTime } from "./format";
import { t } from "./i18n";
import { NEWS, openNews, tellNews, unseenNews, type News } from "./whats-new";

const app = vi.hoisted(() => ({ version: "3.3.0" }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => app.version }));

const seen = (): string | null => localStorage.getItem("raphael.news.seen");
const FEATURES = NEWS.filter(news => news.items);
const dialog = (): HTMLElement | null => document.querySelector<HTMLElement>(".nw-dialog");

beforeEach(() => {
  document.querySelector<HTMLElement>('.nw-dialog [data-dlg="close"]')?.click();
  localStorage.clear();
  app.version = FEATURES[0]!.version;
});

test("only versions newer than the last one seen and no newer than this one have news", () => {
  const all: News[] = ["3.3.0", "3.10.0", "3.4.0"].map(version => ({ version, items: [] }));
  const versions = (last: string | null, now: string): string[] => unseenNews(last, now, all).map(news => news.version);
  expect(versions("3.2.1", "3.10.0")).toEqual(["3.10.0", "3.4.0", "3.3.0"]);
  expect(versions("3.3.0", "3.4.1")).toEqual(["3.4.0"]);
  expect(versions("3.4.0", "3.4.1")).toEqual([]);
  expect(versions("3.4.0", "3.3.0")).toEqual([]);
  expect(versions(null, "3.4.1")).toEqual(["3.4.0"]);
  expect(versions("3.2.1", "3.3.0-rc.1")).toEqual(["3.3.0"]);
});

test("an updated app tells its news once: they stay until they are closed and never come back", async () => {
  await tellNews(false);
  expect(dialog()!.querySelector("h2")!.textContent).toBe(t("news.title", { p0: app.version }));
  expect([...dialog()!.querySelectorAll(".nw-list b")].map(title => title.textContent)).toEqual(FEATURES[0]!.items!.map(item => t(item.title)));
  expect(seen()).toBeNull();
  const close = [...dialog()!.querySelectorAll<HTMLElement>('[data-dlg="close"]')];
  expect(close[close.length - 1]!.textContent).toBe(t("learnHint.dismiss"));
  close[close.length - 1]!.click();
  expect([dialog(), seen()]).toEqual([null, app.version]);
  await tellNews(false);
  expect(dialog()).toBeNull();
});

test("the news of several versions are told in one dialog, newest first and at most five", () => {
  const told = NEWS.find(news => news.picture)!;
  openNews(["3.4.0", "3.3.1", "3.3.0"].map(version => ({ ...told, version })), () => {});
  expect(dialog()!.querySelector("h2")!.textContent).toBe(t("news.title", { p0: "3.4.0" }));
  expect([dialog()!.querySelectorAll(".nw-list > li").length, dialog()!.querySelectorAll(".nw-pic").length]).toEqual([5, 1]);
});

test("a version of repairs names them in one plain line each, with no word of new things and no picture", async () => {
  localStorage.setItem("raphael.news.seen", "3.3.1");
  app.version = "3.3.3";
  await tellNews(false);
  expect(dialog()!.querySelector("h2")!.textContent).toBe(t("news.fixes", { p0: "3.3.3" }));
  expect([...dialog()!.querySelectorAll(".nw-fixes > li")].map(line => line.textContent)).toEqual([t("news.fixGlide"), t("news.fixFingers"), t("news.fixSmooth")]);
  expect(dialog()!.querySelector(".nw-pic, .nw-list, .i-clock, b, p")).toBeNull();
});

test("new things are told the first time only, without the repairs that came after them", () => {
  const versions = (last: string | null, now: string): string[] => unseenNews(last, now).map(news => news.version);
  expect(versions("3.2.1", "3.3.3")).toEqual(["3.3.1", "3.3.0"]);
  expect(versions(null, "3.3.3")).toEqual(["3.3.1"]);
  expect(versions("3.3.1", "3.3.3")).toEqual(["3.3.3", "3.3.2"]);
  expect(versions("3.3.2", "3.3.3")).toEqual(["3.3.3"]);
  const pictures = NEWS.flatMap(news => news.picture ?? []);
  expect(new Set(pictures).size).toBe(pictures.length);
});

test("a first run and a version without news show nothing and are remembered", async () => {
  app.version = NEWS[0]!.version;
  await tellNews(true);
  expect([dialog(), seen()]).toEqual([null, app.version]);
  app.version = "99.0.0";
  await tellNews(false);
  expect([dialog(), seen()]).toEqual([null, "99.0.0"]);
});

test("the moving picture is decoration, and stands still with the times in view under reduced motion", () => {
  openNews(NEWS, () => {});
  const picture = dialog()!.querySelector(".nw-pic")!;
  expect(picture.getAttribute("aria-hidden")).toBe("true");
  expect([...picture.querySelectorAll(".nw-time")].map(time => time.textContent)).toEqual([38, 41, 44].map(minute => formatTime(new Date(2026, 0, 1, 14, minute).getTime())));
  const css = readFileSync("src/main/whats-new.css", "utf8").replace(/\r\n/g, "\n");
  const moving = css.slice(css.indexOf("@media (prefers-reduced-motion: no-preference)"));
  expect(css.replace(moving, "")).not.toMatch(/animation|\.nw-time \{[^}]*opacity/);
  expect(css).toContain("\n.nw-me { translate: calc(-1 * var(--nw-pull)) 0; }");
});

test("the window tells the news after its first view, never over the first-run guide or an offered tour", () => {
  const main = readFileSync("src/main/main.ts", "utf8").replace(/\r\n/g, "\n");
  expect(main).toMatch(/startGuide\(\);\n\s+news\(true\);/);
  expect(main).toMatch(/tour\?\.offerOnce\(\);\n\s+if \(device\.get\(\)\.tour_offered\) news\(false\);/);
});
