// @vitest-environment happy-dom
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { MemberTemplate } from "./member-templates";
import { stepOpenLayer } from "./dismissals";
import { openDialog } from "./member-dialogs";
import { clearLayerForward } from "./nav-history";
import { mountTemplateReview, reviewPageHTML } from "./template-review";

const template: MemberTemplate = {
  format: "raphael-member", version: 1, name: "Sample Planner", role: "Project planner", personality: "Calm and methodical.",
  instructions: "Plan projects with one clear goal.", reply_style: "full",
  skills: [{ text: "---\nname: Project planner getting started\ndescription: How to start a bot\n---\nAsk three questions first." }],
  routines: [{ title: "transcript-healthcheck", prompt: "Review bot conversations for friction.", schedule: { kind: "weekdays", time: "08:44" } as never, when: null }],
  connections: ["github"], description: "Plans focused sample projects.",
};
const parse = (html: string): HTMLElement => { const host = document.createElement("div"); host.innerHTML = html; return host; };

describe("the review's pages", () => {
  test("the first page: name, what it is for, and three rows saying what each holds", () => {
    const { body } = reviewPageHTML(template, { kind: "main" });
    const page = parse(body);
    expect(page.querySelector(".tpr-hero b")!.textContent).toBe("Sample Planner");
    expect(page.querySelector(".tpr-hero small")).toBeNull();
    expect(page.querySelector(".tpr-hero p")!.textContent).toBe("Plans focused sample projects.");
    expect([...page.querySelectorAll<HTMLElement>(".tpr-row")].map(row => [row.dataset.tplGo, row.querySelector(".tpr-row-t > span")!.textContent]))
      .toEqual([["context", "角色、指示、個性、技能"], ["routines", "transcript-healthcheck"], ["integrations", "GitHub"]]);
  });

  test("the review opens any supplied profile field even when there are no skills", () => {
    const empty = { ...template, skills: [], role: " ", instructions: "", personality: " " };
    const summary = (value: MemberTemplate) => parse(reviewPageHTML(value, { kind: "main" }).body).querySelector('[data-tpl-go="context"] .tpr-row-t > span');
    expect(summary(empty)).toBeNull();
    for (const [field, label] of [["role", "角色"], ["personality", "個性"], ["instructions", "指示"]] as const) {
      const recipe = { ...empty, [field]: template[field] };
      expect(summary(recipe)?.textContent).toBe(label);
      const context = parse(reviewPageHTML(recipe, { kind: "context" }).body);
      expect(context.querySelector(".tpr-box")!.textContent).toBe(template[field]);
    }
  });

  test("內容 holds the role, instructions, personality, reply style and a row per skill; a skill reads without its front matter", () => {
    const context = parse(reviewPageHTML(template, { kind: "context" }).body);
    expect([...context.querySelectorAll(".tpr-field > h4")].map(h => h.textContent)).toEqual(["角色", "指示", "個性", "回覆風格", "技能"]);
    expect(context.querySelector('[data-tpl-go="skill:0"]')!.textContent).toContain("Project planner getting started");
    const skill = reviewPageHTML(template, { kind: "skill", index: 0 });
    expect(skill.title).toBe("Project planner getting started");
    expect(parse(skill.body).textContent).toContain("Ask three questions first.");
    expect(parse(skill.body).textContent).not.toContain("---");
  });

  test("a routine: its content and its trigger in words, starting paused; an importer is asked nothing", () => {
    const routine = reviewPageHTML(template, { kind: "routine", index: 0 });
    expect(routine.title).toBe("transcript-healthcheck");
    const page = parse(routine.body);
    expect([...page.querySelectorAll(".tpr-field > h4")].map(h => h.textContent)).toEqual(["內容", "觸發方式"]);
    expect(page.textContent).toContain("08:44");
    expect(page.textContent).toContain("匯入後先暫停");
  });

  test("a template without a description reads as its role, and nothing repeats", () => {
    const old: MemberTemplate = { ...template, description: undefined,
      routines: [{ title: "Daily", prompt: "Check sources.", schedule: { kind: "daily", time: "09:00" } as never, when: null }] };
    const main = parse(reviewPageHTML(old, { kind: "main" }).body);
    expect(main.querySelector(".tpr-hero small")).toBeNull();
    expect(main.querySelector(".tpr-hero p")!.textContent).toBe("Project planner");
    const routine = parse(reviewPageHTML(old, { kind: "routine", index: 0 }).body);
    expect([...routine.querySelectorAll(".tpr-field > h4")].map(h => h.textContent)).toEqual(["內容", "觸發方式"]);
  });
});

test("an opened part's back, name and × stand on one line, with equal sides", () => {
  expect(readFileSync(join(__dirname, "member-store.css"), "utf8")).toContain('.mb-dialog.tpr:not([data-page="main"]) .mb-dlg-head { display: grid; grid-template-columns: 36px minmax(0, 1fr) 36px; align-items: center; padding: 14px 14px 0; }');
  expect(readFileSync(join(__dirname, "styles.css"), "utf8")).toContain(".mb-dlg-head > .close-button, .cs-dlg-head > .close-button { position: absolute; z-index: 5; top: 14px; right: 14px; }");
});

test("Back and Forward retrace each template page and focus the row that opened it", () => {
  const dialog = openDialog({ title: "Review", body: "", actions: {}, onAct: () => {} });
  mountTemplateReview(dialog, { ...template, skills: [...template.skills, { text: "Second" }],
    routines: [...template.routines, { ...template.routines[0]!, title: "Second" }] });
  const body = dialog.el.querySelector<HTMLElement>(".mb-dlg-body")!;
  const open = (row: string) => body.querySelector<HTMLElement>(`[data-tpl-go="${row}"]`)!.click();
  const focused = () => (document.activeElement as HTMLElement).dataset.tplGo;
  try {
    for (const [list, detail] of [["context", "skill:1"], ["routines", "routine:1"]] as const) {
      open(list);
      body.scrollTop = 125;
      open(detail);
      body.scrollTop = 42;
      dialog.el.querySelector<HTMLElement>("[data-tpl-back]")!.click();
      expect(dialog.el.dataset.page).toBe(list);
      expect(focused()).toBe(detail);
      expect(body.scrollTop).toBe(125);
      expect(stepOpenLayer("back")).toBe(true);
      expect(dialog.el.dataset.page).toBe("main");
      expect(focused()).toBe(list);
      expect(stepOpenLayer("forward")).toBe(true);
      expect(focused()).toBe(detail);
      expect(stepOpenLayer("forward")).toBe(true);
      expect(dialog.el.dataset.page).toBe(detail.split(":")[0]);
      expect(body.scrollTop).toBe(42);
      expect(stepOpenLayer("back")).toBe(true);
      expect(focused()).toBe(detail);
      expect(stepOpenLayer("back")).toBe(true);
    }
    open("integrations");
    stepOpenLayer("forward");
    expect(dialog.el.dataset.page).toBe("integrations");
    expect(stepOpenLayer("back")).toBe(true);
    expect(focused()).toBe("integrations");
  } finally {
    clearLayerForward();
    dialog.close();
  }
});

test("a file's name of any length breaks inside the dialog", () => {
  expect(readFileSync("src/main/member-store.css", "utf8")).toMatch(/^\.tpr-field h4 \{ min-width: 0; [^}]*overflow-wrap: anywhere;/m);
});
