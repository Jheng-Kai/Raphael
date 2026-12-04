// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { skillReportHTML, type SkillReport } from "./skill-report";

const REPORT: SkillReport = {
  budget: 2000,
  tokens: 1500,
  skills: [
    { name: "release", plugin: "ship-kit", tokens: 900, described: true, uses: 0 },
    { name: "code-review", tokens: 500, described: true, uses: 3 },
    { name: "notes", tokens: 100, described: false, uses: 0 },
  ],
};

const card = (report: SkillReport): HTMLElement => {
  document.body.innerHTML = skillReportHTML(report);
  return document.querySelector<HTMLElement>(".sr-card")!;
};

test("the report shows the listing's share of its budget and one row per skill, each bar sized by its cost", () => {
  const shown = card(REPORT);
  expect(shown.querySelector(".sr-head")!.textContent).toContain("佔 1,500 / 2,000 tokens");
  const rows = [...shown.querySelectorAll<HTMLElement>(".sr-rows > li")];
  expect(rows.map(row => row.querySelector(".sr-name")!.textContent)).toEqual(["/releaseship-kit", "/code-review", "/notes"]);
  expect(rows.map(row => row.querySelector<HTMLElement>(".sr-cost > i")!.style.width)).toEqual(["100.00%", "55.56%", "11.11%"]);
  expect([...shown.querySelectorAll<HTMLElement>(".sr-bar > i")].map(part => part.style.width)).toEqual(["45.00%", "25.00%", "5.00%"]);
});

test("a skill never used is marked, one listed without its description says so, and the hint says where to turn them off", () => {
  const shown = card(REPORT);
  const uses = [...shown.querySelectorAll(".sr-uses")].map(cell => cell.textContent);
  expect(uses).toEqual(["從未用過", "用過 3 次", "從未用過 · 只列名字"]);
  expect([...shown.querySelectorAll(".sr-rows > li")].map(row => row.hasAttribute("data-never"))).toEqual([true, false, true]);
  expect(shown.querySelector(".sr-note")!.textContent).toContain("成員設定");
});

test("with every skill used there is no hint, and with no skills the card says so", () => {
  expect(card({ ...REPORT, skills: [REPORT.skills[1]!] }).querySelector(".sr-note")).toBeNull();
  const empty = card({ budget: 2000, tokens: 0, skills: [] });
  expect(empty.querySelector(".sr-rows")).toBeNull();
  expect(empty.querySelector(".sr-note")!.textContent).toBe("沒有啟用的技能");
});
