/// <reference types="node" />
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const read = (file: string): string => readFileSync(join(__dirname, file), "utf8").replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");
const styles = read("styles.css");
const block = (opener: RegExp): string => {
  const match = opener.exec(styles);
  expect(match, String(opener)).not.toBeNull();
  const start = styles.indexOf("{", match!.index) + 1;
  return styles.slice(start, styles.indexOf("\n}", start));
};
const light = block(/^:root\s*\{/m);
const dark = block(/^:root\[data-theme="dark"\]\s*\{/m);
const token = (body: string, name: string): string | undefined => new RegExp(`--${name}:\\s*([^;]+);`).exec(body)?.[1]?.trim();
const rule = (css: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const bodies = [...css.matchAll(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`, "g"))].map(match => match[1]!);
  expect(bodies.length, selector).toBeGreaterThan(0);
  return bodies.join(";");
};

test("in both themes a pill's or a round button's rim is a shade off its fill, never the fill itself", () => {
  for (const body of [light, dark]) expect(token(body, "edge-rim")).not.toBe(token(body, "surface-2"));
  expect(token(dark, "edge-rim")).toBe(token(dark, "float-edge"));
  for (const body of [light, dark]) expect(token(body, "ans-edge")).not.toBe(token(body, "panel"));
});

test("the Connections pill wears the rim in the list and none on the rail, and the composer's plus and microphone are lighter rounds with their own rim", () => {
  const sidebar = read("sidebar.css");
  expect(rule(sidebar, ".side .side-foot .sidebar-apps")).toContain("box-shadow: inset 0 0 0 1px var(--edge-rim)");
  expect(rule(sidebar, ':root[data-sidebar-collapsed] .side .side-foot :is(.btn.icon[data-col="add"], .sidebar-apps, .sidebar-update-btn)')).toContain("box-shadow: none");
  expect(rule(styles, ".page-agent .cmp-bar .btn.cmp-attach, .page-agent .cmp-bar .btn.cmp-voice")).toContain("background: var(--float-ctl); box-shadow: inset 0 0 0 1px var(--key-edge)");
});

test("under the pointer the sidebar's rows, tiles, folder headings and round buttons take a 6 percent wash of the words' colour, the owner's face 4 percent, and a heading's arrow is no button of its own", () => {
  expect(token(light, "wash")).toBe("color-mix(in srgb, var(--text) 6%, transparent)");
  expect(token(light, "surface-2-wash")).toBe("color-mix(in srgb, var(--text) 6%, var(--surface-2))");
  expect(token(light, "icon-ink")).toBe("color-mix(in srgb, var(--text) 90%, transparent)");
  expect(token(light, "wash-soft")).toBe("color-mix(in srgb, var(--text) 4%, transparent)");
  const sidebar = read("sidebar.css"), conversations = read("conversations.css");
  for (const selector of [".side .nav.mb-row:hover", ".side .mb-ghead:hover"]) expect(rule(sidebar, selector), selector).toContain("background: var(--wash)");
  expect(rule(sidebar, ".side .sidebar-account:is(:hover, :active)")).toContain("background: var(--wash-soft)");
  expect(rule(sidebar, '.side .nav.mb-row[aria-current="true"]')).toContain("color-mix(in srgb, var(--text) 8%, transparent)");
  expect(rule(sidebar, ".side .mb-ghead .btn.icon, .side .mb-ghead .btn.icon:is(:hover, :active):not(:disabled)")).toContain("background: transparent; color: var(--text-2)");
  expect(rule(sidebar, ".side .btn.icon.mb-tool[data-col]:hover:not(:disabled)")).toBe(" background: var(--surface-2-wash); color: var(--icon-ink); ");
  expect(rule(sidebar, ".side .sidebar-apps:is(:hover, :active)")).toContain("background: var(--surface-2-wash)");
  expect(rule(conversations, ".page-agent .btn.conversation-trigger:is(:hover, :focus-visible) .mb-pill::before")).toContain("background: var(--surface-2-wash)");
});

test("the list stands apart by a hairline of the words' colour at 6 percent, and the rail draws one faint line at each break, none for an empty folder, over a bare plus and Connections icon", () => {
  const sidebar = read("sidebar.css");
  expect(rule(sidebar, ".side-edge::after")).toContain("border-right: 0.5px solid var(--wash)");
  expect(rule(sidebar, ":root[data-sidebar-narrow] .side")).toContain("border-right: 0.5px solid var(--wash)");
  expect(rule(sidebar, ":root[data-sidebar-collapsed] .side .mb-top")).toContain("min-height: 52px");
  expect(rule(sidebar, ":root[data-sidebar-collapsed] .side .mb-pinned")).toContain("gap: 4px; padding: 0");
  expect(sidebar).toContain('.mb-sec[data-open="true"]:has(.mb-item) ~ .mb-sec[data-open="true"]:has(.mb-item)');
  expect(sidebar).toContain("height: 0; border-top: 0.5px solid color-mix(in srgb, var(--text) 10%, transparent)");
  expect(sidebar).toContain(':root[data-sidebar-collapsed] .side .mb-sec:is([data-open="false"], :not(:has(.mb-item)))');
  expect(rule(sidebar, ":root[data-sidebar-collapsed] .side .mb-pinned::after")).toContain("margin: 6px auto 12px");
  expect(rule(sidebar, ":root[data-sidebar-collapsed] .side .mb-sec::before")).toContain("margin: 6px auto 16px");
  const foot = ':root[data-sidebar-collapsed] .side .side-foot :is(.btn.icon[data-col="add"], .sidebar-apps, .sidebar-update-btn)';
  expect(rule(sidebar, foot)).toContain("width: 28px; min-height: 28px; height: 28px; padding: 0; border-radius: var(--r-pill); background: transparent; box-shadow: none; color: color-mix(in srgb, var(--text) 64%, transparent)");
  expect(rule(sidebar, foot + ":is(:hover, :active):not(:disabled)")).toBe(" background: var(--wash-soft); color: var(--icon-ink); ");
  expect(rule(sidebar, ":root[data-sidebar-collapsed] .side .side-foot")).toContain("gap: 6px; padding: 0");
  expect(rule(sidebar, ":root[data-sidebar-collapsed] .side .side-foot .sidebar-account")).toContain("width: var(--side-row); min-height: 0; height: var(--side-row)");
});

test("an empty place for a computer card under a reply takes no room, so a starting turn is as tall as the message being sent", () => {
  expect(read("agent.css")).toContain(".ra-body > [data-desktop-slot]:empty { display: none; }");
});

test("the microphone of a member's composer wears the member's colour while it waits, the same colour when pointed at or pressed, its icon in the words of that member's bubble", () => {
  const agent = read("agent.css");
  const idle = ".mb-chat[data-member-bubble] .cmp-bar .btn.cmp-voice:not(.task-action)";
  const body = new RegExp(`${idle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}, [^{]*\\{([^}]*)\\}`).exec(agent)?.[1] ?? "";
  expect(body).toContain("background: var(--member-bubble)");
  expect(body).toContain("color: var(--mic-ink)");
  expect(agent).toContain(".mb-chat[data-member-bubble] .cmp-bar { --mic-ink: var(--on-tint-light); }");
  expect(agent).toContain('.mb-chat[data-member-bubble="dark"] .cmp-bar { --mic-ink: var(--on-tint-dark); }');
  expect(agent).toContain(`${idle}:is(:hover, :active, [aria-expanded="true"]):not(:disabled) {`);
  expect(agent).not.toMatch(/\.cmp-voice:not\(\.task-action\)[^{]*\{[^}]*color-mix/);
  expect(agent).not.toMatch(/\.mb-chat\[data-member-bubble\][^{,]*\.cmp-voice(?!:not\(\.task-action\))[^{,]*\{[^}]*--member-bubble/);
});

test("latest wears the member's colour and its arrow the words of that member's bubble once news came while the owner read further up", () => {
  const agent = read("agent.css");
  const marked = ".mb-chat[data-member-bubble] .btn.conversation-latest[data-news]";
  const body = (selector: string): string => new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}, [^{]*\\{([^}]*)\\}`).exec(agent)?.[1] ?? "";
  expect(body(marked)).toContain("background: var(--member-bubble)");
  expect(body(marked)).toContain("color: var(--on-tint-light)");
  expect(body('.mb-chat[data-member-bubble="dark"] .btn.conversation-latest[data-news]')).toContain("color: var(--on-tint-dark)");
  expect(agent).toContain(`${marked}:is(:hover, :active):not(:disabled) {`);
  expect(agent).not.toMatch(/conversation-latest\[data-news\][^{]*\{[^}]*color-mix/);
});
