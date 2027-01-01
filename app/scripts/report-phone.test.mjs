import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";
import { beforeAll, expect, test } from "vitest";
import { reportPhone, words } from "./report-phone.mjs";

const MAIN = join(import.meta.dirname, "../src/main");
const REPORT = {
  as_of: "2027-01-01T09:00:00+08:00",
  sections: [
    { kind: "findings", title: "Findings", callout: "One thing to know", items: [{ title: "Boats run", text: "Every hour", status: "done" }] },
    { kind: "table", title: "Fares", columns: ["Route", "Fare", "Deck"], filter: "Deck", rows: [
      { cells: ["Night ferry", "120", "Upper"], member_id: 7, group: "North", status: "waiting" },
      { cells: [{ text: "Day ferry", url: "https://example.com/day" }, "90", "Lower"], group: "South" },
    ] },
    { kind: "team", title: "Crew", nodes: [{ id: "a", member_id: 7 }, { id: "b", owner: true }, { id: "c", member_id: 9 }], edges: [{ from: "a", to: "b", label: "reports" }, { from: "c", to: "a" }] },
    { kind: "text", title: "Notes", text: "Bring a coat." },
    { kind: "stats", title: "Numbers", tiles: [{ name: "Trips", value: "12", delta: "+2", trend: [1, 3, 2], status: "running" }] },
    { kind: "callout", title: "Warning", tone: "warn", heading: "Wind", text: "May be late." },
    ...["line", "area", "bar", "stacked", "hbar", "pie", "donut"].map(type => ({ kind: "chart", type, labels: ["Mon", "Tue"], series: [{ name: "Riders", values: [3, 5] }] })),
  ],
};
const PEOPLE = [{ id: 7, name: "Mira", colour: "#905AFB" }];

let files, catalog;

beforeAll(async () => {
  files = await reportPhone();
  catalog = await words();
}, 60_000);

function open() {
  const window = new Window({ width: 390 });
  new Function("window", "document", "getComputedStyle", "requestAnimationFrame", "PointerEvent", files["report.js"])(
    window, window.document, window.getComputedStyle.bind(window), window.requestAnimationFrame.bind(window), window.PointerEvent);
  const draw = (locale, theme = "light", report = REPORT) => window.raphaelReport.draw({ title: "Ferries", report, people: PEOPLE, locale, theme, owner: "Sam" });
  return { window, document: window.document, draw };
}

test("the phone's bundle draws every kind of section with the desktop's drawing", () => {
  const { window, document, draw } = open();
  draw("en", "dark");
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect([...new Set([...document.querySelectorAll(".rp-sec")].map(section => section.dataset.kind))].sort())
    .toEqual(["callout", "chart", "findings", "stats", "table", "team", "text"]);
  expect(document.querySelectorAll("[data-report-chart]")).toHaveLength(7);
  expect([...document.querySelectorAll(".rp-node b")].map(name => name.textContent)).toEqual(["Mira", "Sam", catalog.en["page.report.gone"]]);
  expect(document.querySelector(".rp-dot").getAttribute("style")).toContain("#905AFB");
  expect(document.querySelectorAll("button.sel")).toHaveLength(0);
  const select = document.querySelector("select.sel");
  select.value = "Lower";
  select.dispatchEvent(new window.Event("change"));
  expect([...document.querySelectorAll(".rp-table tbody tr")].map(row => row.hidden)).toEqual([true, false]);
  const posted = [];
  window.postMessage = data => posted.push(data);
  document.querySelector("a[data-report-link]").click();
  expect(posted).toEqual([{ raphaelPage: 1, type: "open", url: "https://example.com/day" }]);
});

test("a finger on a chart shows its numbers and they stay when it lifts", async () => {
  const { window, document, draw } = open();
  draw("en");
  const chart = document.querySelector('[data-type="pie"] .rc-parts li');
  chart.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }));
  await new Promise(resolve => window.requestAnimationFrame(resolve));
  document.querySelector(".rp-phone").dispatchEvent(new window.PointerEvent("pointerleave", { pointerType: "touch" }));
  expect(document.querySelector(".rc-tip").textContent).toContain("Mon");
});

test("every word the drawing uses exists in every language and is shown in it", () => {
  const { document, draw } = open();
  const ids = [...readFileSync(join(MAIN, "i18n/index.ts"), "utf8").matchAll(/\{ id: "([\w-]+)", native/g)].map(match => match[1]);
  expect(Object.keys(catalog).sort()).toEqual([...ids].sort());
  const used = ["report-page.ts", "report-chart.ts"].flatMap(name => [...readFileSync(join(MAIN, name), "utf8").matchAll(/(?<![\w.])"((?:page\.(?:report|chart|status)|conn)\.\w+)"/g)].map(match => match[1]));
  const onlyDesktop = ["page.report.share", "page.report.saveFailed"];
  for (const locale of ids) {
    for (const key of used) if (!onlyDesktop.includes(key)) expect(catalog[locale][key], `${locale} ${key}`).toBeTruthy();
    for (const value of Object.values(catalog[locale])) expect(value).toBeTruthy();
    draw(locale);
    expect(document.documentElement.lang).toBe(locale);
    expect(document.body.textContent).toContain(catalog[locale]["page.report.contents"]);
    expect(document.body.textContent).not.toMatch(/page\.(report|chart|status)\./);
  }
});

test("the bundle is small and needs no network, shell or evaluation", () => {
  expect(Object.keys(files).sort()).toEqual(["report.css", "report.js"]);
  expect(Object.values(files).reduce((sum, text) => sum + Buffer.byteLength(text), 0)).toBeLessThan(200 * 1024);
  expect(files["report.js"]).not.toMatch(/__TAURI__|\beval\(|new Function|\bfetch\(|XMLHttpRequest|WebSocket|\bimport\(/);
  expect(files["report.css"]).not.toMatch(/@import|url\((?!["']?data:)/);
  expect(readdirSync(MAIN).filter(name => /^report-phone.*\.ts$/.test(name)).map(name => readFileSync(join(MAIN, name), "utf8")).join("")).not.toMatch(/tauri/i);
});
