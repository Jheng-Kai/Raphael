/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// R-FLOAT-01: everything that floats stands on one surface with one edge.
const read = (file: string): string => readFileSync(join(__dirname, file), "utf8").replace(/\r\n/g, "\n");
const strip = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");
const styles = strip(read("styles.css"));

const block = (css: string, opener: RegExp): string => {
  const match = opener.exec(css);
  expect(match, String(opener)).not.toBeNull();
  const start = css.indexOf("{", match!.index) + 1;
  return css.slice(start, css.indexOf("\n}", start));
};
const light = block(styles, /^:root\s*\{/m);
const dark = block(styles, /^:root\[data-theme="dark"\]\s*\{/m);
const token = (body: string, name: string): string | undefined => new RegExp(`--${name}:\\s*([^;]+);`).exec(body)?.[1]?.trim();

/** The floating surfaces, the file and selector whose rule draws each one, and its layer: a dialog is the middle layer (--dialog); a menu, a popover, a floating card and a tooltip the card layer (--float). */
const SURFACES: [file: string, selector: string, scope: string, layer: "dialog" | "float"][] = [
  ["styles.css", ".menu", ".menu", "float"],
  ["styles.css", ".modal", ".modal", "dialog"],
  ["members.css", ".mb-dialog", ".mb-dialog", "dialog"],
  ["members.css", ".menu.side-search", ".menu", "dialog"],
  ["connections.css", ".cs-dialog", ".cs-dialog", "dialog"],
  ["avatar.css", ".av-crop", ".av-crop", "dialog"],
  ["automations.css", ".au-pop", ".au-pop", "float"],
  ["composer-brain.css", ".cb-card", ".cb-card", "float"],
  ["agent.css", ".link-hover", ".link-hover", "float"],
  ["agent.css", ".message-tooltip", ".message-tooltip", "float"],
  ["styles.css", ".toast", ".toast", "float"],
];

const ruleOf = (file: string, selector: string): string => {
  const css = strip(read(file));
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  expect(match, `${file}: ${selector}`).not.toBeNull();
  return match![1]!;
};

describe("everything that floats", () => {
  test("the tokens are fixed greys in the dark theme and a white surface in the light one", () => {
    // Settings in the dark theme: the dialog and its nav #121212, the cards on it #1f1f1f with a #2b2b2b edge.
    expect(token(dark, "dialog")).toBe("#121212");
    expect(token(dark, "float")).toBe("#1f1f1f");
    expect(token(dark, "float-edge")).toBe("#2b2b2b");
    expect(token(dark, "float-ctl")).toBe("#282828");
    expect(token(dark, "float-hover")).toBe("#292929");
    expect(token(dark, "float-sel")).toBe("#f5f5f5");
    expect(token(dark, "float-on-sel")).toBe("#0a0a0a");
    expect(token(light, "dialog")).toBe("#f5f5f5");
    expect(token(light, "float")).toBe("#ffffff");
    expect(token(light, "float-edge")).toBe("#e5e5e5");
    expect(token(light, "float-sel")).toBe("#0a0a0a");
    expect(token(light, "float-on-sel")).toBe("#ffffff");
    // The old menu surface is the floating one, so a menu nobody remembered follows the rule.
    expect(token(light, "menu")).toBe("var(--float)");
    expect(token(dark, "menu")).toBe("var(--float)");
    // Both themes say every token of the rule.
    for (const name of ["dialog", "float", "float-edge", "float-ctl", "float-ctl-hover", "float-hover", "float-pressed", "float-sel", "float-on-sel"]) {
      expect(token(light, name), `light --${name}`).toBeTruthy();
      expect(token(dark, name), `dark --${name}`).toBeTruthy();
    }
  });

  test("every floating surface stands on the floating tokens and says it in one scope", () => {
    const scope = [...styles.matchAll(/^:where\(([^()]*)\)\s*\{([^}]*)\}/gm)]
      .find(([, selectors]) => selectors!.split(",").some((selector) => selector.trim() === ".menu"));
    expect(scope, "the shared scope of the floating surfaces").toBeDefined();
    const listed = scope![1]!.split(",").map((part) => part.trim());
    const body = scope![2]!;
    // Inside a floating surface the ordinary tokens point at the floating ones.
    for (const pair of ["--btn: var(--float-ctl)", "--hover: var(--float-hover)", "--edge: var(--float-edge)", "--line: var(--float-edge)", "--panel: var(--float)", "--field: var(--float-ctl)"]) expect(body).toContain(pair);
    for (const [file, selector, name, layer] of SURFACES) {
      expect(listed, `${selector} is in the scope`).toContain(name);
      const rule = ruleOf(file, selector);
      expect(rule, `${file}: ${selector} background`).toMatch(new RegExp(`background:\\s*var\\(--${layer}\\)`));
      expect(rule, `${file}: ${selector} must not draw its own surface`).not.toMatch(/background:\s*var\(--(?:panel|content|menu|side|surface-2)\)/);
      // A tooltip may go without an edge (the home chart's has a shadow) but never with another colour of it.
      expect(rule, `${file}: ${selector} edge`).not.toMatch(/border(?:-color)?:[^;]*var\(--(?:edge|line|btn-edge|edge-rim)\)/);
    }
  });

  test("no later rule gives a dialog another surface: in every stylesheet a dialog is on --dialog", () => {
    // A later duplicate rule wins, so every rule of every stylesheet whose last compound is a dialog says --dialog (or nothing, or transparent).
    const dialogs = /\.(?:modal|mb-dialog|cs-dialog|av-crop)(?![\w-])|\.menu\.side-search(?![\w-])/;
    const seen: string[] = [];
    for (const file of readdirSync(__dirname).filter((name) => name.endsWith(".css"))) {
      for (const [, selectors, body] of strip(read(file)).matchAll(/(?:^|\n)([^{}@\n][^{}]*)\{([^{}]*)\}/g)) {
        for (const selector of selectors!.split(/,(?![^(]*\))/)) {
          const last = selector.trim().split(/\s*>\s*|\s+/).filter(Boolean).pop() ?? "";
          const given = /(?:^|;|\s)background(?:-color)?:\s*([^;]+)/.exec(body!)?.[1]?.trim();
          if (!dialogs.test(last) || !given) continue;
          seen.push(`${file}: ${selector.trim()} ${given}`);
          expect(given, `${file}: ${selector.trim()}`).toMatch(/^(?:var\(--dialog\)|transparent)$/);
        }
      }
    }
    expect(seen.length).toBeGreaterThanOrEqual(6);
  });

  test("the chosen chip, a button on a floating surface and the white tile of a mark use the rule's tokens", () => {
    const css = strip(read("connections.css"));
    expect(css).toMatch(/\.cs-chip\[aria-pressed="true"\][^{]*\{[^}]*color:\s*var\(--float-on-sel\)[^}]*background:\s*var\(--float-sel\)/);
    expect(css).toMatch(/\.cs-tile\s*\{[^}]*background:\s*var\(--tile\)/);
    // A button's hover and press come from the surface it stands on.
    expect(styles).toMatch(/\.btn:hover:not\(:disabled\)\s*\{\s*background:\s*var\(--btn-hover, var\(--hover\)\)/);
  });
});

// R-FLOAT-02: inside a floating surface an inner card is the surface itself with a 1 px hairline and its radius,
// a control is filled with the control colour, and nothing wears a light outline but a focus ring.
describe("inner cards on a floating surface", () => {
  const rule = (file: string, selector: string): string => ruleOf(file, selector);

  test("a card stands on the surface with a hairline, a field and a control on the control fill", () => {
    expect(rule("styles.css", ":is(.modal-body, .svc-page, .ms-pane) .slist")).toMatch(/border:\s*1px solid var\(--float-edge\)[^}]*background:\s*var\(--panel\)/);
    expect(rule("styles.css", ".modal-nav")).toMatch(/background:\s*transparent/);
    expect(rule("styles.css", ".field")).toMatch(/background:\s*var\(--field, var\(--panel\)\)/);
    expect(rule("members.css", ".mb-fin")).toMatch(/background:\s*var\(--field, var\(--panel\)\)/);
  });

  test("the model chooser is one tone with a hairline between its columns, the chosen row the selected fill and no light edge", () => {
    expect(rule("model-picker.css", ".mc-rail")).toMatch(/background:\s*transparent[^}]*border-right:\s*1px solid var\(--line\)/);
    expect(rule("model-picker.css", ".mc-pane")).toMatch(/background:\s*transparent/);
    expect(rule("model-picker.css", '.mc-row[aria-checked="true"]')).toMatch(/background:\s*var\(--float-hover\)[^}]*border-color:\s*var\(--line\)/);
    expect(rule("model-picker.css", '.mc-rail .btn.mc-source[aria-pressed="true"]')).toMatch(/background:\s*var\(--float-hover\)[^}]*border-color:\s*transparent/);
    expect(rule("model-picker.css", '.lm-row:has(.lm-main[aria-checked="true"])')).toMatch(/border-color:\s*var\(--line\)/);
    for (const file of ["model-picker.css", "members.css", "automations.css", "composer-brain.css", "connections.css"]) {
      const light = [...strip(read(file)).matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selector, body]) => !/focus|outline/.test(selector!) && /border(?:-color)?\s*:[^;]*var\(--(?:accent-text|text)\)/.test(body!) && /aria-(?:checked|pressed|selected)/.test(selector!));
      expect(light.map(([, selector]) => `${file}: ${selector!.trim()}`), file).toEqual([]);
    }
  });
});
