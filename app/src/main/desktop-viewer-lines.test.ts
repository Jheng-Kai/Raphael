import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";

test("the lines under the computer's screen share one size, line height and colour", () => {
  const sheet = readFileSync(resolve(__dirname, "desktop-viewer.css"), "utf8").replace(/\r\n/g, "\n");
  expect(sheet).toContain(".desktop-under > p, .desktop-notes > p, .desktop-notes .missing-note { color: var(--text-2); font-size: var(--fs-sm); line-height: 1.45; }\n.desktop-under > p, .desktop-notes > p { margin: 0; }");
  for (const line of ["docker-setup", "caption", "notice", "request", "recording", "teach-missing"]) {
    const own = [...sheet.matchAll(new RegExp(`^\\.desktop-${line}(?:\\[[\\w-]+\\])? \\{([^}]*)\\}`, "gm"))].map(match => match[1]).join(" ");
    expect(own, line).not.toMatch(/(?:^|[ ;])(?:color|font|font-size|line-height|margin):/);
  }
});
