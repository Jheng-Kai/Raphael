import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test("every row of the connections' menus leads with its icon", () => {
  const source = readFileSync(join(import.meta.dirname, "connections.ts"), "utf8");
  expect(source.match(/role="menuitem"[^`]*?\$\{menuWords\(/g)).toHaveLength(4);
  expect(source).not.toMatch(/role="menuitem"[^`]*?>\$\{esc\(/);
  expect(source).toContain('[["custom", "mcp.add", "plus"], ["paste", "mcp.paste", "clipboard"], ["import", "mcp.fromApps", "download"]]');
});
