// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { setLocale } from "./i18n";
import { routineSentenceHTML, routineStatus, routineStatusHTML } from "./members";
import { routineLineHTML } from "./timeline";
import { ico } from "./ui";
import type { Routine, AgentTurn } from "./types";

test.each(["en", "zh-TW", "ja"] as const)("trigger sentences weight the verb and quiet the object in %s", locale => {
  setLocale(locale);
  const html = routineSentenceHTML({schedule:{kind:"monthly",day:31,time:"08:00"}});
  document.body.innerHTML = html;
  expect(document.querySelector('.i')).not.toBeNull();
  expect(document.querySelector('strong')!.textContent).toBeTruthy();
  expect(document.querySelector('.routine-object')!.textContent).toContain('31');
  expect(document.querySelector('.routine-object')!.textContent).toContain('08:00');
  const webhook = routineSentenceHTML({schedule:null,when:{webhook:true}} as Pick<Routine,'schedule'|'when'>);
  expect(webhook).toContain('POST');
});

test("a schedule breaks between its parts, never inside a word such as the zone's name", () => {
  const css = readFileSync(join(__dirname, "automations.css"), "utf8");
  expect(css).toMatch(/^\.routine-object \{[^}]*word-break: keep-all; overflow-wrap: anywhere;[^}]*\}/m);
});

test("a one-time sentence shows a clock and its local date and time", () => {
  setLocale("en");
  const html = routineSentenceHTML({ schedule: { kind: "once", start_date: "2026-12-20", time: "09:00" } });
  expect(html).toContain(ico("clock"));
  expect(html).not.toContain(ico("repeat"));
  document.body.innerHTML = html;
  expect(document.querySelector("strong")?.textContent).toBe("Once");
  expect(document.querySelector(".routine-object")?.textContent).toBe("2026-12-20 09:00");
  expect(routineSentenceHTML({ schedule: { kind: "daily", time: "09:00" } })).toContain(ico("repeat"));
});

test("a routine transcript line names the routine and opens the exact routine", () => {
  setLocale('en');
  const html = routineLineHTML({id:12,question:'Sample routine',routine:{id:4,schedule:null,when:{webhook:true}}} as unknown as AgentTurn);
  document.body.innerHTML=html;
  expect(document.querySelector('button[data-act="open-routine"]')?.getAttribute('data-routine')).toBe('4');
  expect(document.querySelector('.routine-origin')?.textContent).toContain('Sample routine');
  expect(document.body.textContent).not.toContain('POST');
});

test("a member's step in the task's conversation is headed by its face, its name and the goal, and has nothing to open", () => {
  const step = (member_id: number, face: string): string => routineLineHTML({ id: 12, conversation_id: 40, member_id: 0, question: "Draft the sample text",
    task_step: { task_id: 5, conversation_id: 40, member_id, member_name: "Sample" } } as unknown as Parameters<typeof routineLineHTML>[0], undefined, { memberFace: id => face && `<i class="av">${face}${id}</i>` });
  document.body.innerHTML = step(3, "face");
  expect([...document.querySelector(".routine-origin")!.children].map(part => part.textContent)).toEqual(["face3", "Sample", "Draft the sample text"]);
  expect(document.querySelector("button")).toBeNull();
  for (const plain of [step(0, "face"), step(3, "")]) {
    document.body.innerHTML = plain;
    expect(document.querySelector(".routine-origin")!.textContent).toBe("Draft the sample text");
  }
});

test("a step of Raphael's own, in the task's conversation, is headed by its goal and has nothing to open", () => {
  const step = (conversation_id: number, of: number | null = 40): string => routineLineHTML({ id: 12, conversation_id, question: "Draft the sample text", task_step: { task_id: 5, conversation_id: of } } as unknown as AgentTurn);
  document.body.innerHTML = step(40);
  expect(document.querySelector(".routine-origin")?.textContent).toBe("Draft the sample text");
  expect(document.querySelector("button")).toBeNull();
  document.body.innerHTML = step(7);
  expect(document.querySelector('button[data-rz="open-task"]')?.getAttribute("data-conversation")).toBe("40");
  const named = document.querySelector(".routine-origin")!.textContent;
  document.body.innerHTML = step(7, null);
  expect([document.querySelector(".routine-origin")!.textContent, document.querySelector("button")]).toEqual([named, null]);
});

test("a routine's facts that wrap take their dot with them, so no line ends with one", () => {
  const html = routineSentenceHTML({ schedule: { kind: "every", hours: 3, from: "09:00", to: "22:00" } as never });
  expect(html).toContain(" ·\u00a009:00–22:00");
});

const LOCALES = ["en", "zh-TW", "zh-CN", "ja", "ko", "de", "fr", "es", "pt-BR", "it", "ru", "id", "vi", "th", "tr"] as const;

test.each(LOCALES)("a routine's date and time stay in one piece in %s", locale => {
  setLocale(locale);
  const whole = () => [...document.querySelectorAll(".routine-stamp")].map(el => el.textContent);
  document.body.innerHTML = routineSentenceHTML({ schedule: { kind: "once", start_date: "2026-12-20", time: "09:00", timezone: "Asia/Tokyo" } });
  expect(whole()).toEqual(["2026-12-20 09:00"]);
  document.body.innerHTML = routineSentenceHTML({ schedule: { kind: "monthly", day: 31, time: "08:00" } });
  expect(whole()).toEqual([document.querySelector(".routine-object")!.textContent]);
  const when = { app: "Gmail", event: { tool: "t", arguments: {}, items: "m", id: "id" }, filter: {} } as never;
  const routine = { when, last_checked: 1792807200000, last_run: 1792803600000 };
  document.body.innerHTML = routineStatusHTML(routine);
  expect(whole()).toHaveLength(2);
  expect(document.body.textContent).toBe(routineStatus(routine));
  for (const stamp of whole()) expect(stamp).toMatch(/\d{2}\D\d{2}$/);
  document.body.innerHTML = routineStatusHTML({ ...routine, last_run: routine.last_checked });
  expect(whole()).toHaveLength(2);
  expect(document.querySelector(".routine-stamp .routine-stamp")).toBeNull();
});

test("a date's one piece is not broken by the panel row's rules for its lines", () => {
  const css = readFileSync(join(__dirname, "automations.css"), "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain(".routine-stamp, .mb-rt .mb-rt-main span span.routine-stamp { color: inherit; white-space: nowrap; }");
});
