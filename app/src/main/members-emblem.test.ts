// @vitest-environment happy-dom
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { accountMenuHTML } from "./account-menu";
import { faceHTML, raphaelOf } from "./members";
import { receivedLineHTML } from "./exchange-line";
import type { AgentTurn } from "./types";

const MAIN = __dirname;
const sheets = readdirSync(MAIN)
  .filter((name) => name.endsWith(".css"))
  .map((name) => ({ name, css: readFileSync(join(MAIN, name), "utf8").replace(/\/\*[\s\S]*?\*\//g, "") }));

const rules = sheets.flatMap(({ name, css }) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selectors, body]) =>
    selectors.trim().startsWith("@") ? [] : selectors.split(",").map((selector) => ({ name, selector: selector.trim().replace(/\s+/g, " "), body })),
  ),
);

const subject = (selector: string): string => selector.split(/\s+|>|\+|~/).filter(Boolean).pop() ?? "";

function reachesEmblem(selector: string): boolean {
  if (/\.av-custom|\.mb-av\b|\.mb-av-/.test(selector)) return false;
  const last = subject(selector);
  return /\.av(?![\w-])|\.mb-pill-face|\.sys-face|\.mb-avbtn|\.ra-face|\.ask-face|\.nav-face/.test(last);
}

function framing(body: string): string[] {
  return body
    .split(";")
    .map((d) => d.trim())
    .filter((d) => /^(background|background-color|background-image|border|border-(top|right|bottom|left)|border-color|border-width|border-style|box-shadow|outline|border-radius|filter)\s*:/.test(d))
    .filter((d) => !/:\s*(transparent|none|0|0px)\s*$/.test(d));
}

describe("Raphael's emblem stands bare", () => {
  test("composite faces stay bare with visible hats and no ring, crop or filter", () => {
    const composite = rules.find(rule => rule.name === "sidebar.css" && rule.selector === ".room-avatar > .av")!;
    expect(framing(composite.body)).toEqual([]);
    expect(composite.body).toContain("overflow: visible");
    const slime = rules.find(rule => rule.name === "slime.css" && rule.selector === ".room-avatar > .av.mb-av.mb-av-slime")!;
    expect(slime.body).toContain("width: round(56%, 1px)");
    expect(slime.body).toContain("height: round(56%, 1px)");
    expect(slime.body).toContain("contain: layout");
    expect(slime.body).toContain("overflow: visible");
  });
  test("no style sheet gives the emblem, or what it is drawn into, a background, an edge, a shadow or a round crop", () => {
    const hits = rules.filter((r) => reachesEmblem(r.selector));
    expect(hits.some((r) => r.name === "avatar.css" && /^\.av$/.test(r.selector))).toBe(true);
    expect(hits.some((r) => r.name === "members.css" && /mb-row > \.av/.test(r.selector))).toBe(true);
    const bad = hits.flatMap((r) => framing(r.body).map((d) => `${r.name}: ${r.selector} { ${d} }`));
    expect(bad).toEqual([]);
  });

  test("Raphael's face is the first blue slime wherever the page draws it, its emblem only in voice", () => {
    const raphael = raphaelOf(null);
    for (const size of [22, 26, 30, 34, 64, 96]) {
      const html = faceHTML(raphael, size, { cls: "mb-pill-face" });
      expect(html).toMatch(/^<span class="av mb-av mb-av-slime mb-pill-face" data-presence-member="0"/);
      expect(html).toContain("#3DB5FF");
      expect(html).not.toContain("app-emblem");
    }
    const menu = document.createElement("div");
    menu.innerHTML = accountMenuHTML([]);
    const face = menu.querySelector('[data-account="raphael"] .ck > .av')!;
    expect(face.classList.contains("mb-av-slime")).toBe(true);
    expect(face.getAttribute("style")).toBe("--av:16px");
  });

  test("on the line of what they asked a member, too", () => {
    const line = document.createElement("ol");
    const turn: AgentTurn = { id: 5, created_at_ms: 0, question: "問", route: "exchange", prefix: "", text: "答", detail: null, status: "done", source: "member", scope: "exchange", member_id: 3, peer_id: 0 };
    line.innerHTML = receivedLineHTML(turn, { face: () => "", memberName: (id) => (id ? "小晴" : "拉斐爾"), memberFace: () => faceHTML(raphaelOf(null), 18, { cls: "sys-face" }) });
    const face = line.querySelector(".event-line .event-person > .av")!;
    expect(face.classList.contains("sys-face") && face.classList.contains("mb-av-slime")).toBe(true);
    expect(face.querySelector("svg.slime")).not.toBeNull();
  });
});
