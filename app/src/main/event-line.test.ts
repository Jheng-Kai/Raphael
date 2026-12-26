// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { eventPeopleHTML } from "./event-line";

test.each([
  ["小晴", "小晴", ""],
  ["Alex Rivera", "Alex", " Rivera"],
  ["Rindfleischetikettierungsgesetz", "Rind", "fleischetikettierungsgesetz"],
  ["ผู้ช่วยนักวิจัยข้อมูลส่วนตัวของฉัน", "ผู้ช่วย", "นักวิจัยข้อมูลส่วนตัวของฉัน"],
  ["👩‍👩‍👧‍👦".repeat(17), "👩‍👩‍👧‍👦".repeat(4), "👩‍👩‍👧‍👦".repeat(13)],
])("the face stays with the first word of %s", (name, head, rest) => {
  const root = document.createElement("div");
  root.innerHTML = eventPeopleHTML("\u00000\u0000 done", [{ name, face: "<i></i>" }]);
  const person = root.querySelector(".event-person")!;
  expect(person.querySelector("b")!.textContent).toBe(name);
  expect(person.querySelector(".event-rest.is-cut") !== null).toBe(name !== "小晴" && name !== "Alex Rivera");
  expect(person.querySelector("b > .event-lead")!.textContent).toBe(head);
  expect(person.querySelector("b > .event-lead")!.firstElementChild!.tagName).toBe("I");
  expect(person.querySelector(".event-rest")?.textContent ?? "").toBe(rest);
  const css = readFileSync("src/main/automations.css", "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain(".event-person { display: inline; white-space: nowrap; overflow-wrap: anywhere; }");
  expect(css).toContain(".event-rest { white-space: normal; }");
  expect(css).toContain(".event-rest.is-cut { word-break: break-all; }");
  expect(css).toContain(".event-lead { display: inline-block; white-space: nowrap; }");
});

test("a background wait stands in the middle in the size of the line between two members", () => {
  const read = (name: string): string => readFileSync(`src/main/${name}`, "utf8").replace(/\r\n/g, "\n");
  const wait = /\.tn-command \.ra-body \{([^}]*)\}/.exec(read("conversations.css"))![1]!;
  const peers = /\.sys\.event-line, \.bot-renamed \{([^}]*)\}/.exec(read("automations.css"))![1]!;
  expect(wait).toContain("justify-content: center;");
  for (const name of ["font-size", "line-height", "color"]) {
    const value = (css: string): string => new RegExp(`${name}: ([^;]+);`).exec(css)![1]!;
    expect(value(wait), name).toBe(value(peers));
  }
  expect(read("conversations.css")).toContain(".tn-command .ra-body:has(> .btn) { padding-inline-start: calc(var(--h-ctl-sm) + var(--sp-1)); }");
});
