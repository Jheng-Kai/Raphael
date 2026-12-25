import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const SYSTEM_STACK = '--ui: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;';

test("both windows write in the system's own interface font and bundle none", () => {
  for (const file of ["main/styles.css", "overlay/overlay.css"]) {
    const css = readFileSync(join(__dirname, file), "utf8");
    expect(css, file).toContain(SYSTEM_STACK);
    expect(css, file).not.toMatch(/@font-face|assets\/fonts|"Inter"/);
  }
  expect(existsSync(join(__dirname, "assets", "fonts"))).toBe(false);
});

test("conversation words use the interface font, Japanese its own", () => {
  const css = readFileSync(join(__dirname, "main", "styles.css"), "utf8");
  expect(css).toContain(":root { --voice: var(--ui); }");
  expect(css).toContain(':root[lang="ja"] { --voice: var(--ja); }');
  expect(css).not.toContain("--zh-sub:");
});

const HIDDEN_FIELD = 'input[type="password"]:not(:placeholder-shown)';

function selectorsOf(list: string): string[] {
  const out = [""];
  let depth = 0;
  for (const char of list) {
    depth += char === "(" ? 1 : char === ")" ? -1 : 0;
    if (char === "," && !depth) out.push("");
    else out[out.length - 1] += char;
  }
  return out.map(selector => selector.trim()).filter(Boolean);
}

function weight(selector: string): number {
  const plain = selector.replace(/:where\([^)]*\)/g, "").replace(/:(?:not|is|has)\(/g, " (");
  const ids = plain.match(/#[\w-]+/g)?.length ?? 0;
  const classes = plain.match(/\.[\w-]+|\[[^\]]*\]|(?<!:):(?!:)[\w-]+/g)?.length ?? 0;
  const names = plain.replace(/\[[^\]]*\]|[.#:][\w-]+/g, "").match(/[a-z][\w-]*/g)?.length ?? 0;
  return ids * 10000 + classes * 100 + names;
}

function reachesHiddenField(selector: string): boolean {
  const subject = selector.replace(/\([^()]*\)/g, "").split(/[\s>+~]+/).pop()!;
  if (/\[type="?(?!password)/.test(subject)) return false;
  return /password|data-secret-input|data-setup-field|\.host-browser-dialog-answer/.test(subject) || /^(\*|input)(?![\w.-])/.test(subject);
}

test("a hidden field that holds a value draws its dots in the system's own font, in every language", () => {
  const fonts = readFileSync(join(__dirname, "main", "i18n", "fonts.css"), "utf8");
  expect(fonts).toContain(`${HIDDEN_FIELD} { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }`);
  const sheets = (readdirSync(__dirname, { recursive: true }) as string[]).filter(file => file.endsWith(".css"));
  const stronger: string[] = [];
  for (const file of sheets) {
    for (const [, list, body] of readFileSync(join(__dirname, file), "utf8").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/(?:^|;)\s*font(?:-family)?\s*:/.test(body!)) continue;
      for (const selector of selectorsOf(list!)) {
        if (selector !== HIDDEN_FIELD && reachesHiddenField(selector) && weight(selector) >= weight(HIDDEN_FIELD)) stronger.push(`${file}: ${selector}`);
      }
    }
  }
  expect(stronger).toEqual([]);
});
