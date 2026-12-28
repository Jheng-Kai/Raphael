/// <reference types="node" />

import { describe, expect, test } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = import.meta.dirname;

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return cssFiles(full);
    return entry.name.endsWith(".css") ? [full] : [];
  });
}

const strip = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");
const read = (file: string): string => strip(readFileSync(file, "utf8"));
const rel = (file: string): string => relative(SRC, file).split("\\").join("/");

interface Rule { file: string; selectors: string[]; body: string }

const rules: Rule[] = cssFiles(SRC).flatMap((file) =>
  [...read(file).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) => ({
    file: rel(file),
    selectors: selectors.split(/,(?![^()]*\))/).map((one) => one.trim()),
    body,
  })),
);

function rings(body: string): string[] {
  const found: string[] = [];
  for (const [, property, value] of body.matchAll(/([\w-]+)\s*:\s*([^;]+)/g)) {
    const v = value.trim();
    if (/^outline(-style|-width)?$/.test(property) && !/^(none|0(px)?)$/.test(v)) found.push(`${property}: ${v}`);
    else if (property === "box-shadow" && v !== "none") found.push(`${property}: ${v}`);
    else if (/^border(-top|-right|-bottom|-left)?(-color)?$/.test(property)) found.push(`${property}: ${v}`);
    else if (/^stroke(-width)?$/.test(property)) found.push(`${property}: ${v}`);
  }
  return found;
}

const FOCUS = /:focus(-visible|-within)?\b/;
const GATE = /^(:where\(:root\[data-keys\]\)|:root\[data-keys\])\s/;

const SOFT = new Map([
  [".conversation-card .mail-in.mb-fin:focus", /^border-color: var\(--line-focus\)$/],
  [".conversation-card .mail-body.mb-fin:focus", /^border-color: var\(--line-focus\)$/],
  [".conversation-card .draft-name.mb-fin:focus", /^border-color: var\(--line-focus\)$/],
  [".owner-question .question-own:focus-within", /^border-color: var\(--line-focus\)$/],
  [".draft-group-pill:focus-within", /^border-color: var\(--line-focus\)$/],
  [".draft-more-body .mb-fin:focus", /^border-color: var\(--line-focus\)$/],
  [".mb-fin:focus", /^border-color: var\(--line-focus\)$/],
  [".field:focus-within", /^border-color: var\(--line-focus\)$/],
  [".cs-form .field:focus-within", /^border-color: var\(--line-focus\)$/],
  [".field.search:focus-within", /^border-color: var\(--line-focus\)$/],
]);

describe("focus rings follow the keyboard only", () => {
  test("the stylesheets were found", () => {
    const files = new Set(rules.map((rule) => rule.file));
    for (const file of ["main/styles.css", "main/agent.css", "main/model-picker.css", "overlay/overlay.css"]) {
      expect(files.has(file), file).toBe(true);
    }
  });

  test("every frame drawn on focus is gated on :root[data-keys]", () => {
    const bad: string[] = [];
    for (const rule of rules) {
      const drawn = rings(rule.body);
      if (!drawn.length) continue;
      for (const selector of rule.selectors.filter((one) => FOCUS.test(one) && !GATE.test(one))) {
        const soft = SOFT.get(selector);
        if (soft && drawn.every((one) => soft.test(one))) continue;
        bad.push(`${rule.file}: ${selector} { ${drawn.join("; ")} }`);
      }
    }
    expect(bad).toEqual([]);
  });

  test("the browser's own ring is turned off, and the app's ring comes back under the keyboard alone", () => {
    const styles = rules.filter((rule) => rule.file === "main/styles.css");
    const base = styles.find((rule) => rule.selectors.length === 1 && rule.selectors[0] === ":focus");
    expect(base?.body).toMatch(/outline:\s*none/);
    const keyed = styles.find((rule) => rule.selectors.includes(":where(:root[data-keys]) :focus-visible"));
    expect(keyed?.body).toMatch(/outline:\s*2px solid var\(--focus\)/);
    const overlay = rules.filter((rule) => rule.file === "overlay/overlay.css");
    expect(overlay.find((rule) => rule.selectors.includes(":focus-visible"))?.body).toMatch(/outline:\s*none/);
  });

  test("an open dropdown and the search pill draw no frame, even under the keyboard, and a field typed into only brightens the line it has", () => {
    const quiet = [
      /^\.sel\[aria-expanded="true"\]$/,
      /\.mp-dd\[aria-expanded="true"\]$/,
      /^(:where\(:root\[data-keys\]\) )?\.field:focus-within$/,
      /^(:where\(:root\[data-keys\]\) )?\.mb-fin:focus$/,
      /^(:where\(:root\[data-keys\]\) )?\.ra-find:focus-within$/,
      /^(:where\(:root\[data-keys\]\) )?\.trybox:focus$/,
      /^(:where\(:root\[data-keys\]\) )?\.mem-(body|title):focus$/,
    ];
    const bad = rules.flatMap((rule) =>
      rule.selectors.filter((one) => quiet.some((q) => q.test(one)) && rings(rule.body).some((drawn) => !SOFT.get(one)?.test(drawn))).map((one) => `${rule.file}: ${one}`),
    );
    expect(bad).toEqual([]);
    expect(rules.find((rule) => rule.file === "main/styles.css" && rule.selectors.includes(".field:focus-within"))?.body.trim()).toBe("border-color: var(--line-focus);");
    expect(rules.find((rule) => rule.file === "main/members.css" && rule.selectors.includes(".mb-fin:focus"))?.body.trim()).toBe("border-color: var(--line-focus);");
  });

  test("a jump lights nothing: the composer looks the same focused, and the opened turn has no tint", () => {
    const composerFocus = rules.filter((rule) => rule.selectors.some((one) => /\.composer:focus(-within|-visible)?\b/.test(one)));
    expect(composerFocus.map((rule) => `${rule.file}: ${rule.selectors.join(", ")}`)).toEqual([]);
    const composer = rules.filter((rule) => rule.selectors.includes(".composer") && /box-shadow/.test(rule.body));
    expect(composer.length).toBeGreaterThan(0);
    for (const rule of composer) expect(rule.body).not.toMatch(/box-shadow:[^;]*var\(--text\)/);
    const tokens = rules.flatMap((rule) => [...rule.body.matchAll(/--composer-shadow\s*:\s*([^;]+)/g)].map(([, value]) => value.trim()));
    expect(tokens.length).toBeGreaterThanOrEqual(2);
    for (const value of tokens) expect(value).toMatch(/^0 6px 20px rgba\(0, 0, 0, 0\.\d+\)$/);
    const target = rules.filter((rule) => rule.selectors.some((one) => one.includes("is-search-target")));
    expect(target.map((rule) => `${rule.file}: ${rule.selectors.join(", ")} { ${rule.body.trim()} }`)).toEqual([]);
  });

  test("the composer and the controls inside it stand on a hairline at rest, half a pixel on a dense screen: the line brightens under the pointer and while the owner is in it, attach and microphone are rimmed rounds, mode, folder and model are rimmed pills and Send and Stop are filled rounds (R-UI-118, R-UI-16)", () => {
    const body = (file: string, selector: string): string => rules.filter((rule) => rule.file === file && rule.selectors.includes(selector)).map((rule) => rule.body).join(";");
    expect(body("main/agent.css", ".composer")).toMatch(/--cmp-edge: 1px;.*border: var\(--cmp-edge\) solid var\(--composer-edge\)/);
    expect(body("main/agent.css", ".composer:hover")).toMatch(/border-color: var\(--line-lit\)/);
    expect(readFileSync(join(SRC, "main", "agent.css"), "utf8")).toContain("@media (min-resolution: 2dppx), (-webkit-min-device-pixel-ratio: 2) { .composer { --cmp-edge: var(--hair); } }");
    expect(body("main/agent.css", ".composer[data-engaged]")).toMatch(/border-color: var\(--line-lit\)/);
    for (const selector of [".composer .btn.cmp-work", ".composer .btn.cmp-mode", ".cmp-model .sel.mp-trigger"]) expect(body("main/agent.css", selector), selector).toMatch(/border-color: var\(--key-edge\); border-radius: var\(--r-pill\)/);
    expect(body("main/styles.css", ".page-agent .cmp-bar .btn:is(.cmp-attach, .cmp-voice)")).toMatch(/border: var\(--hair\) solid light-dark\(var\(--key-edge\), var\(--float-edge\)\); background: light-dark\(var\(--well\), var\(--float-ctl\)\); box-shadow: none/);
    const right = body("main/agent.css", ".composer .cmp-bar .cmp-pair .btn.task-action");
    expect(right).toMatch(/border: 0; border-radius: var\(--r-pill\); background: var\(--round-fill, var\(--accent\)\); box-shadow: none/);
  });
});

test("a name or role that can be edited draws the ring, and a row that fills a card draws it whole, inside its edges", () => {
  const css = (file: string): string => read(join(SRC, "main", file)).replace(/\r\n/g, "\n");
  expect(css("members.css")).not.toMatch(/\.mb-edit[^{]*\{[^}]*outline/);
  for (const [file, row] of [["automations.css", ".au-group-dialog .btn.room-row"], ["member-store.css", ".tpr-row.btn"], ["member-panel.css", ".mb-det .mb-rt.btn"]] as const) {
    expect(css(file), file).toContain(`\n:root[data-keys] ${row}:focus-visible { outline-offset: -2px; }\n`);
  }
});
