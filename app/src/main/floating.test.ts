/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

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

const flat = (selector: string): string => { let out = selector; for (let before = ""; before !== out;) { before = out; out = out.replace(/\(([^()]*)\)/g, (_, inner: string) => `[${inner.replace(/[\s,>]/g, "_")}]`); } return out; };
const parts = (selectors: string): { selector: string; last: string }[] => {
  const cuts = flat(selectors).split(",").map((part) => part.length);
  let at = 0;
  return cuts.map((length) => { const selector = selectors.slice(at, at + length).trim(); at += length + 1; return { selector, last: selector.slice(selector.length - flat(selector).split(/[\s>]+/).pop()!.length) }; });
};

const SURFACES: [file: string, selector: string, scope: string, layer: "dialog" | "float"][] = [
  ["styles.css", ".menu", ".menu", "float"],
  ["styles.css", ".modal", ".modal", "dialog"],
  ["styles.css", ".mb-dialog, .cs-dialog", ".mb-dialog", "dialog"],
  ["styles.css", ".mb-dialog, .cs-dialog", ".cs-dialog", "dialog"],
  ["avatar.css", ".av-crop", ".av-crop", "dialog"],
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
  test("buttons floating above text or media keep an opaque surface on hover and press", () => {
    const actions = ".page-agent .btn:is(.quote-action, .conversation-latest, .attachment-video .attachment-open)";
    for (const [state, name] of [["hover", "float-hover"], ["active", "float-pressed"]] as const) {
      const rule = ruleOf("agent.css", `${actions}:${state}:not(:disabled)`);
      expect(rule).toContain(`background: var(--${name});`);
      for (const theme of [light, dark]) expect(token(theme, name)).toMatch(/^#[0-9a-f]{6}$/);
    }
    expect(ruleOf("agent.css", ".page-agent .quote-pill")).toContain("background: var(--float);");
    const found = new Set<string>();
    for (const file of readdirSync(__dirname).filter(name => name.endsWith(".css"))) {
      for (const [, selectors, body] of strip(read(file)).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!/position:\s*(fixed|absolute)/.test(body!) || !/background:\s*var\(--(panel|rise|float)\)/.test(body!)) continue;
        for (const { last } of parts(selectors!)) {
          const button = /\.btn(\.[\w-]+)/.exec(last);
          if (button && !last.includes("::")) found.add(button[1]!);
        }
      }
    }
    expect([...found].sort()).toEqual([".attachment-open", ".conversation-latest", ".waiting-cards"]);
  });

  test("the tokens are fixed greys in the dark theme and a white surface in the light one", () => {
    expect(token(dark, "dialog")).toBe("#121212");
    expect(token(dark, "float")).toBe("#1f1f1f");
    expect(token(dark, "float-edge")).toBe("#393939");
    expect(token(dark, "float-ctl")).toBe("#303030");
    expect(token(dark, "float-hover")).toBe("#303030");
    expect(token(dark, "float-pressed")).toBe("#2a2a2a");
    expect(token(dark, "float-sel")).toBe("#f5f5f5");
    expect(token(dark, "float-on-sel")).toBe("#0a0a0a");
    expect(token(light, "dialog")).toBe("#f8f8f8");
    expect(token(light, "float")).toBe("#ffffff");
    expect(token(light, "float-edge")).toBe("#e0e0e0");
    expect(token(light, "float-sel")).toBe("#0a0a0a");
    expect(token(light, "float-on-sel")).toBe("#ffffff");
    expect(token(light, "menu")).toBe("var(--float)");
    expect(token(dark, "menu")).toBe("var(--float)");
    for (const name of ["dialog", "float", "float-edge", "float-ctl", "float-ctl-hover", "float-hover", "float-pressed", "float-rise", "float-sel", "float-on-sel"]) {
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
    for (const pair of ["--hover: var(--float-hover)", "--pressed: var(--float-pressed)", "--edge: var(--float-edge)", "--line: var(--row-line)", "--panel: var(--float)", "--rise: var(--float-rise)", "--field: var(--well)"]) expect(body).toContain(pair);
    expect(body, "a button is a share of the words' colour on every surface").not.toContain("--btn:");
    for (const [name, share] of [["fill", 8], ["fill-hover", 12], ["fill-press", 16]] as const) expect(token(light, name)).toBe(`color-mix(in srgb, var(--text) ${share}%, transparent)`);
    expect([token(light, "btn"), token(light, "btn-hover"), token(light, "btn-pressed")]).toEqual(["var(--fill)", "var(--fill-hover)", "var(--fill-press)"]);
    for (const [file, selector, name, layer] of SURFACES) {
      expect(listed, `${selector} is in the scope`).toContain(name);
      const rule = ruleOf(file, selector);
      expect(rule, `${file}: ${selector} background`).toMatch(new RegExp(`background:\\s*var\\(--${layer}\\)`));
      expect(rule, `${file}: ${selector} must not draw its own surface`).not.toMatch(/background:\s*var\(--(?:panel|content|menu|side|surface-2)\)/);
      expect(rule, `${file}: ${selector} edge`).not.toMatch(/border(?:-color)?:[^;]*var\(--(?:edge|line|btn-edge|edge-rim)\)/);
    }
  });

  test("no later rule gives a dialog another surface: in every stylesheet a dialog is on --dialog", () => {
    const dialogs = /\.(?:modal|mb-dialog|cs-dialog|av-crop)(?![\w-])/;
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
    expect(seen.length).toBeGreaterThanOrEqual(5);
  });

  test("every menu wears the one surface: the search card alone has a finer edge and dims the window, and only a picker drawn inside a page takes the surface off", () => {
    const changed: string[] = [];
    for (const file of readdirSync(__dirname).filter((name) => name.endsWith(".css"))) {
      for (const [, selectors, body] of strip(read(file)).matchAll(/(?:^|\n)([^{}@\n][^{}]*)\{([^{}]*)\}/g)) {
        for (const { selector, last } of parts(selectors!)) {
          if (!/\.menu(?![\w-])/.test(last) || (file === "styles.css" && selector === ".menu")) continue;
          for (const [, property, value] of body!.matchAll(/(?:^|;|\s)(background(?:-color)?|border(?:-color)?|box-shadow):\s*([^;]+)/g)) changed.push(`${selector} ${property}: ${value!.trim()}`);
        }
      }
    }
    const inPage = [".cr-dialog .menu.mb-avpop.cr-picker:has(.mb-slime-tabs)", ".ob .menu.mb-avpop.ob-first-picker:has(.mb-slime-tabs)"];
    expect(changed.sort()).toEqual([
      ...inPage.flatMap((selector) => ["background: transparent", "border: 0", "box-shadow: none"].map((rule) => `${selector} ${rule}`)),
      ".menu.side-search border: var(--hair) solid var(--dialog-edge)", ".menu.side-search box-shadow: 0 0 0 100vmax var(--scrim), var(--pop)",
    ].sort());
  });

  test("the chosen chip, a button on a floating surface and the white tile of a mark use the rule's tokens", () => {
    const css = strip(read("connections.css"));
    expect(css).toMatch(/\.cs-chip\[aria-pressed="true"\][^{]*\{[^}]*color:\s*var\(--float-on-sel\)[^}]*background:\s*var\(--float-sel\)/);
    expect(css).toMatch(/\.cs-tile\s*\{[^}]*background:\s*var\(--tile\)/);
    expect(styles).toMatch(/\.btn:hover:not\(:disabled\)\s*\{\s*background:\s*var\(--btn-hover, var\(--hover\)\)/);
  });
});

describe("inner cards on a floating surface", () => {
  const rule = (file: string, selector: string): string => ruleOf(file, selector);

  test("a card stands on the surface with a hairline, a field and a control on the control fill", () => {
    expect(rule("styles.css", ":is(.modal-body, .svc-page, .ms-pane, .mb-dlg-body) .slist")).toMatch(/border-radius:\s*var\(--r-card\);\s*border:\s*var\(--hair\) solid var\(--chip-edge\)[^}]*background:\s*var\(--panel\)/);
    expect(rule("styles.css", ".modal-nav")).toMatch(/background:\s*transparent/);
    expect(rule("styles.css", ".field")).toMatch(/background:\s*var\(--field, var\(--panel\)\)/);
    expect(rule("members.css", ".mb-fin")).toMatch(/background:\s*var\(--field, var\(--panel\)\)/);
  });

  test("the model chooser is one tone with a hairline between its columns, the chosen row told by its check alone and no light edge", () => {
    expect(rule("model-picker.css", ".mc-rail")).toMatch(/background:\s*transparent[^}]*border-right:\s*var\(--hair\) solid var\(--row-line\)/);
    expect(rule("model-picker.css", ".mc-pane")).toMatch(/background:\s*transparent/);
    expect(strip(read("model-picker.css"))).not.toMatch(/\.(?:mc-row|lm-row|lm-main)[^{}]*aria-checked[^{}]*\{[^{}]*background/);
    expect(rule("model-picker.css", '.mc-rail .btn.mc-source[aria-pressed="true"]')).toMatch(/^\s*background:\s*var\(--fill\);\s*$/);
    expect(rule("model-picker.css", ".mc-row, .model-chooser .lm-main")).toMatch(/border:\s*0;/);
    for (const file of ["model-picker.css", "members.css", "automations.css", "composer-brain.css", "connections.css"]) {
      const light = [...strip(read(file)).matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selector, body]) => !/focus|outline/.test(selector!) && /border(?:-color)?\s*:[^;]*var\(--(?:accent-text|text)\)/.test(body!) && /aria-(?:checked|pressed|selected)/.test(selector!));
      expect(light.map(([, selector]) => `${file}: ${selector!.trim()}`), file).toEqual([]);
    }
  });
});

test("a menu's row steps back while pressed, the completion lists and the language rows included, and a row that is off never lights under the pointer", () => {
  const lines = styles.split("\n");
  const at = (start: string): number => lines.findIndex(line => line.startsWith(start));
  const hover = at('.menu button:where(:not(.lang-variant-sel, :disabled, [aria-disabled="true"])):hover {');
  const pressed = at('.menu button:where(:not(.lang-variant-sel, .btn, .cb-src, .cb-persist, .cb-pick)):active:not(:disabled, [aria-disabled="true"]) { background: var(--pressed); }');
  expect(hover).toBeGreaterThanOrEqual(0);
  expect(pressed).toBeGreaterThan(at(".completion-menu button:hover:not(.is-active) {"));
  expect(styles).not.toContain(".menu button:where(:not(.lang-variant-sel)):hover {");
  expect(at('.menu .lang-row:has(> .lang-item:active:not([aria-disabled="true"])) { background: var(--pressed); }')).toBeGreaterThan(at(".menu .lang-row:hover:not("));
  expect(styles).toContain('> button:hover:not([aria-expanded="true"], :active) { background: transparent; }');
  expect(token(dark, "float-pressed")).not.toBe(token(dark, "float-hover"));
  expect(token(light, "float-pressed")).not.toBe(token(light, "float-hover"));
});

test("under forced colours the row the keyboard stands on has a system-colour outline in every menu", () => {
  const rule = styles.split("\n").find(line => line.startsWith("@media (forced-colors: active)") && line.includes(".completion-menu"));
  expect(rule).toBeDefined();
  for (const row of [".menu button:focus-visible", ".menu .emoji-cell:focus-visible", ".menu .lang-row:has(> .lang-item:focus-visible)", ".completion-menu button.is-active"]) expect(rule).toContain(row);
  expect(rule).toContain("outline: 2px solid Highlight; outline-offset: -2px;");
  expect(styles.indexOf(rule!)).toBeGreaterThan(styles.indexOf(".menu button:where(:not(.lang-variant-sel)):focus-visible { outline: none; }"));
});

test("the member search lights one row, and the last input decides which", () => {
  const css = strip(read("members.css"));
  expect(css).toContain(".menu.side-search .side-search-rows > button:hover { background: transparent; }\n.menu.side-search .side-search-rows > button[data-lit] { background: var(--hover); }");
  expect(css).not.toMatch(/side-search-rows[^{}]*:(first-of-type|focus)/);
});
