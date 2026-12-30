/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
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
  for (const body of [light, dark]) expect(token(body, "edge-rim")).not.toBe(token(body, "rise"));
  expect(token(dark, "edge-rim")).toBe("#2b2b2b");
});

test("in the light theme the sidebar's own white controls take the field's edge, and its app marks a darker tile edge at rest", () => {
  expect([token(light, "tile-edge"), token(dark, "tile-edge")]).toEqual(["rgba(0, 0, 0, 0.15)", "rgba(0, 0, 0, 0.08)"]);
  const sidebar = read("sidebar.css");
  for (const selector of [".side .btn.icon.mb-tool[data-col], :root:not([data-sidebar-collapsed]) .side .mb-top .rz-entry", ".side .side-foot .sidebar-apps"]) {
    expect(rule(sidebar, selector), selector).toContain("box-shadow: inset 0 0 0 1px light-dark(var(--field-edge), var(--edge-rim))");
  }
  expect(rule(sidebar, ".sidebar-app-mark")).toContain("box-shadow: inset 0 0 0 1px var(--tile-edge)");
  expect(rule(sidebar, ".sidebar-app-marks")).toContain("gap: 2px;");
});

test("the Connections pill wears the rim in the list and none on the rail, and the composer's plus is a lighter round with its own hairline", () => {
  const sidebar = read("sidebar.css");
  expect(rule(sidebar, ".side .side-foot .sidebar-apps")).toContain("box-shadow: inset 0 0 0 1px light-dark(var(--field-edge), var(--edge-rim))");
  expect(rule(sidebar, ':root[data-sidebar-collapsed] .side .side-foot :is(.btn.icon[data-col="add"], .sidebar-apps, .sidebar-update-btn)')).toContain("box-shadow: none");
  expect(rule(styles, ".page-agent .cmp-bar .btn:is(.cmp-attach, .cmp-voice)")).toContain("border: var(--hair) solid light-dark(var(--key-edge), var(--float-edge)); background: light-dark(var(--well), var(--float-ctl)); box-shadow: none");
});

test("what stands on the page by itself is a step lighter than the page in both themes, with a hairline edge, and grows a little deeper under the pointer", () => {
  const lightness = (hex: string): number => parseInt(hex.slice(1, 3), 16);
  for (const body of [light, dark]) {
    for (const ground of ["content", "side"]) expect(lightness(token(body, "rise")!), ground).toBeGreaterThan(lightness(token(body, ground)!));
    expect(token(body, "float-ctl-hover")).not.toBe(token(body, "float-ctl"));
  }
  const standing: Record<string, string[]> = {
    "sidebar.css": [".side .btn.icon.mb-tool[data-col], :root:not([data-sidebar-collapsed]) .side .mb-top .rz-entry", ".side .side-foot .sidebar-apps"],
    "conversations.css": [".conversation-trigger .mb-pill::before", ".peer-pill"],
    "agent.css": [".page-agent .btn.waiting-cards, .page-agent .btn.conversation-latest", ".composer"],
    "member-panel.css": [".mb-det .mb-card"],
    "proactive.css": [".rz-card"],
  };
  for (const [file, selectors] of Object.entries(standing)) for (const selector of selectors) expect(rule(read(file), selector), selector).toContain("background: var(--rise)");
  const heads = ":is(.page-agent .mb-det-head, .page-agent .mb-head .ra-tools, .page-agent .mb-head .mb-head-l, .page-agent .mb-head .room-picker, .peer-chat > header, .lb-head, .room-side-thread > header, .desktop-panel[data-expanded] .desktop-dock, .ms-bar, .ms-cover, .store-dialog) .btn.icon";
  expect(rule(styles, `${heads}, .page-agent .cmp-bar .btn:is(.cmp-attach, .cmp-voice)`)).toContain("border: var(--hair) solid var(--row-line); border-radius: var(--r-pill); background: var(--rise);");
  expect(rule(styles, `${heads}:is(:hover, [aria-expanded="true"]):not(:disabled)`)).toContain("background: var(--rise-wash)");
  expect(rule(styles, '.page-agent .cmp-bar .btn:is(.cmp-attach, .cmp-voice):is(:hover, [aria-expanded="true"]):not(:disabled)')).toContain("background: var(--float-ctl-hover)");
  expect(rule(read("members.css"), ".mb-det")).toContain("background: var(--content)");
});

test("a placeholder starts one step right of the caret, in typed fields and in the composer, and a centred field starts its empty words at the caret", () => {
  expect(styles).toContain("input::placeholder, textarea::placeholder { padding-inline-start: 2px; }");
  expect(read("composer-rich.css")).toContain("float: inline-start; height: 0; margin-inline-start: 2px;");
  expect(rule(styles, "input.field-centred:placeholder-shown")).toBe(" text-align: start; padding-inline-start: calc(50% - var(--ph-half, 0px)); ");
});

test("of a row of tabs only the chosen one has a fill, a dialog's title is 17 px and a page's 22 px, and the sidebar's list fades out above its foot", () => {
  expect(rule(styles, ".tabs .tab")).toContain("background: transparent;");
  expect(rule(styles, ".tabs .tab:hover")).toBe(" background: var(--wash); color: var(--text); ");
  expect(rule(styles, ".tabs .tab")).toContain("padding: 0 var(--card-pad);");
  expect(styles).not.toContain(".modal-body .tabs .tab");
  expect(rule(styles, '.tabs .tab:is([aria-selected="true"], [aria-pressed="true"])')).toBe(" background: color-mix(in srgb, var(--text) 8%, transparent); color: var(--text); ");
  expect(styles).not.toContain(".tabs.plain");
  expect(styles).toContain("--fs-lg: 17px; --fs-xl: 20px; --fs-h1: 22px;");
  expect(rule(styles, ".mb-dlg-head > h2, .cs-dlg-head > h2")).toContain("font: 400 var(--fs-lg)/22px var(--display)");
  expect(rule(styles, ".modal-body h1:not(:where(.message-text *))")).toContain("font: 400 var(--fs-h1)/28px var(--display)");
  const sidebar = read("sidebar.css");
  expect(rule(sidebar, ".side .mb-scroll")).toBe(" padding: 4px 0 var(--side-fade); scroll-padding-block: var(--sp-5) var(--side-fade); mask-image: linear-gradient(to top, transparent, var(--text) var(--side-fade)); ");
  expect(rule(sidebar, ".side")).toMatch(/--side-fade: 48px;.* gap: 0;/);
  expect(rule(sidebar, ".side .side-foot")).toContain("padding: 0 var(--sp-2) 8px");
  expect(rule(sidebar, ".side .side-foot"), "the update row stands over its neighbours as far as they stand apart").toContain("gap: var(--sp-2)");
  expect(rule(sidebar, ".sidebar-foot-row")).toContain("gap: var(--sp-2)");
});

test("Raphael's dot on the folded list stands in the column of the other dots", () => {
  const right = (css: string, selector: string) => /right: ([^;]+);/.exec(rule(css, selector))![1];
  expect(right(read("proactive.css"), ":root[data-sidebar-collapsed] .side .mb-top .rz-entry .mb-dot"))
    .toBe(right(read("sidebar.css"), ":root[data-sidebar-collapsed] .side .mb-row .mb-dot"));
});

test("the marks of Connect apps start at the edge of its title, its search and its chips, and only a row's hover reaches past it, by the same 12 px on both sides", () => {
  const apps = read("connections.css");
  for (const selector of [".cs-top", ".cs-chips", ".cs-results", ".cs-sec-head"]) expect(rule(apps, selector), selector).not.toMatch(/margin-inline|margin-left|padding/);
  expect(rule(apps, ".cs-grid")).toBe(" display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 2px var(--sp-6); ");
  expect(rule(apps, ".cs-card, .cs-linked")).toContain("margin-inline: calc(-1 * var(--sp-3)); padding-inline: var(--sp-3);");
});

test("the header's name and its round buttons are centred in the first row's height, so a second row beneath it never moves them", () => {
  expect(rule(read("members.css"), ".page-head.mb-head")).toContain("grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); grid-template-rows: 100%; align-items: center");
  for (const file of ["conversations.css", "proactive.css"]) expect(read(file)).not.toMatch(/\.mb-head[^{]*\{[^}]*grid-template(?:-rows)?:/);
});

test("a task's line stands beneath Raphael's own name without moving it, and its checklist is no wider than the conversation, so both stay centred there", () => {
  const css = read("proactive.css"), line = rule(css, ".rz-task-pill");
  expect(line).toContain("position: absolute; top: calc(var(--pa-top) - var(--sp-1)); left: 50%; translate: -50%");
  expect(line).toContain("width: max-content; max-width: calc(100% - 2 * var(--sp-4))");
  expect(css).not.toMatch(/\.mb-head[^{]*\{[^}]*grid-template-columns/);
  expect(css).not.toMatch(/\.conversation-trigger[^{]*\{[^}]*display: none/);
  expect(rule(css, ".rz-plan-pop")).toContain("width: min(560px, calc(100vw - var(--sidebar-width) - 2 * var(--sp-4)))");
});

test("a waiting effect appears only once a read has taken 0.4 s, and with reduced motion it stands still", () => {
  expect(rule(styles, ":is(.page-loading, .settings-loading, .settings-skeleton)")).toBe(" animation: wait-shown 200ms ease-out 400ms backwards; ");
  expect(rule(read("agent.css"), '.spin[role="status"]')).toContain("wait-shown 200ms ease-out 400ms backwards");
  expect(styles).toContain("@keyframes wait-shown { from { opacity: 0; } }");
  expect(styles).toContain("*, *::before, *::after { transition: none !important; animation: none !important; }");
});

test("whatever has to be waited for moves: only a status inside a row that stands there anyway, or the heading over a skeleton, says it in words alone", () => {
  const still = readdirSync(__dirname, { recursive: true, encoding: "utf8" })
    .filter(file => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .flatMap(file => readFileSync(join(__dirname, file), "utf8").split("\n")
      .filter(line => /"[a-z]+\.loading"/.test(line) && !/loadingHTML\(|spinnerHTML\(|class="spin"/.test(line) && !line.trimStart().startsWith('"'))
      .map(() => file.replace(/\\/g, "/")));
  expect([...new Set(still)].sort()).toEqual(["cli-brains.ts", "conversation-find.ts", "loading.ts", "model-picker.ts", "onboarding/screens.ts", "pages/settings-view.ts"]);
});

test("under the pointer the sidebar's rows, tiles, folder headings and round buttons take a 6 percent wash of the words' colour, the owner's face 4 percent, and a heading's arrow is no button of its own", () => {
  expect(token(light, "wash")).toBe("color-mix(in srgb, var(--text) 6%, transparent)");
  expect(token(light, "rise-wash")).toBe("color-mix(in srgb, var(--text) 6%, var(--rise))");
  expect(token(light, "icon-ink")).toBe("color-mix(in srgb, var(--text) 90%, transparent)");
  expect(token(light, "wash-soft")).toBe("color-mix(in srgb, var(--text) 4%, transparent)");
  const sidebar = read("sidebar.css"), conversations = read("conversations.css");
  for (const selector of [".side .nav.mb-row:hover", ".side .mb-ghead:hover"]) expect(rule(sidebar, selector), selector).toContain("background: var(--wash)");
  expect(rule(sidebar, ".side .sidebar-account:is(:hover, :active)")).toContain("background: var(--wash-soft)");
  expect(rule(sidebar, '.side .nav.mb-row[aria-current="true"]')).toContain("color-mix(in srgb, var(--text) 8%, transparent)");
  expect(rule(sidebar, '.side :is(.mb-item, .au-room-row):has([data-member-more][aria-expanded="true"], [data-room-more][aria-expanded="true"]) > .nav.mb-row:not([aria-current="true"])')).toBe(" background: var(--wash); ");
  expect(rule(sidebar, ".side .mb-ghead .btn.icon, .side .mb-ghead .btn.icon:is(:hover, :active):not(:disabled)")).toContain("background: transparent; color: var(--text-2)");
  expect(rule(sidebar, '.side .btn.icon.mb-tool[data-col]:hover:not(:disabled), :root:not([data-sidebar-collapsed]) .side .mb-top .rz-entry:hover:not([aria-current="true"])')).toBe(" background: var(--rise-wash); color: var(--icon-ink); ");
  expect(rule(sidebar, ".side .sidebar-apps:is(:hover, :active)")).toContain("background: var(--rise-wash)");
  expect(rule(conversations, ".page-agent .btn.conversation-trigger:is(:hover, :focus-visible) .mb-pill::before")).toContain("background: var(--rise-wash)");
});

test("the list stands apart by a hairline of the words' colour at 6 percent, and the rail draws one faint line at each break, none for an empty folder, over a bare plus and Connections icon", () => {
  const sidebar = read("sidebar.css");
  expect(rule(sidebar, ".side-edge::after")).toContain("border-right: 0.5px solid var(--wash)");
  expect(rule(sidebar, ":root[data-keys] .side-edge:focus-visible")).toContain("outline-offset: -2px");
  expect(rule(sidebar, ".side-edge")).not.toContain("outline");
  expect(rule(read("members.css"), ".det-edge")).not.toContain("outline");
  expect(rule(read("members.css"), ":root[data-keys] .det-edge:focus-visible")).toContain("outline-offset: -2px");
  expect(rule(sidebar, ":root[data-sidebar-narrow] .side")).toContain("border-right: 0.5px solid var(--wash)");
  expect(rule(sidebar, ":root[data-sidebar-collapsed] .side .mb-top")).toContain("min-height: 52px");
  expect(rule(sidebar, ":root[data-sidebar-collapsed] .side .mb-pinned")).toContain("gap: 4px; padding: 0");
  expect(sidebar).toContain('.mb-sec[data-open="true"]:has(.mb-item) ~ .mb-sec[data-open="true"]:has(.mb-item)');
  expect(sidebar).toContain("height: 0; border-top: 0.5px solid color-mix(in srgb, var(--text) 10%, transparent)");
  expect(sidebar).toContain(':root[data-sidebar-collapsed] .side .mb-sec:is([data-open="false"], .mb-hidden, :not(:has(.mb-item)))');
  expect(rule(sidebar, ":root[data-sidebar-collapsed] .side .mb-pinned::after")).toContain("margin: 11px auto 12px");
  expect(rule(sidebar, ":root[data-sidebar-collapsed] .side .mb-sec::before")).toContain("margin: 11px auto 16px");
  const foot = ':root[data-sidebar-collapsed] .side .side-foot :is(.btn.icon[data-col="add"], .sidebar-apps, .sidebar-update-btn)';
  expect(rule(sidebar, foot)).toContain("width: 28px; min-height: 28px; height: 28px; padding: 0; border-radius: var(--r-pill); background: transparent; box-shadow: none; color: color-mix(in srgb, var(--text) 64%, transparent)");
  expect(rule(sidebar, foot + ":is(:hover, :active):not(:disabled)")).toBe(" background: var(--wash-soft); color: var(--icon-ink); ");
  expect(rule(sidebar, ":root[data-sidebar-collapsed] .side .side-foot")).toContain("gap: var(--sp-3); padding: 0");
  expect(rule(sidebar, ":root[data-sidebar-collapsed] .side .side-foot .sidebar-account")).toContain("margin-top: calc(-1 * var(--sp-1)); width: var(--side-row); min-height: 0; height: var(--side-row)");
});

test("the keyboard's ring on a row of the list is drawn inside the row, which the list and a folder would cut outside it", () => {
  expect(rule(styles, ":where(:root[data-keys]) .side .mb-scroll .nav.mb-row:focus-visible")).toBe(" outline-offset: -2px; ");
  expect(styles.indexOf(".side .mb-scroll .nav.mb-row:focus-visible")).toBeGreaterThan(styles.indexOf(".side .nav:focus-visible {"));
});

test("a folder has 12 px of air above it and tells how many it holds only while it is folded", () => {
  const sidebar = read("sidebar.css");
  expect(rule(sidebar, ".side .mb-sec:has(> .mb-ghead)")).toBe(" margin-top: var(--sp-3); ");
  expect(rule(sidebar, '.side .mb-ghead:is(:hover, :focus-within) .mb-gcount, .side .mb-sec[data-open="true"] > .mb-ghead .mb-gcount')).toBe(" opacity: 0; ");
});

test("an empty place for a computer card under a reply takes no room, so a starting turn is as tall as the message being sent", () => {
  expect(read("agent.css")).toContain(".ra-body > [data-desktop-slot]:empty { display: none; }");
});

test("Send and Stop share the member's colour where there is one and the theme's primary pair elsewhere", () => {
  const agent = read("agent.css");
  const round = ".composer .cmp-bar .cmp-pair .btn.task-action";
  expect(rule(agent, round)).toContain("width: var(--pa-cmp-btn); height: var(--pa-cmp-btn);");
  expect(rule(agent, round)).toContain("border-radius: var(--r-pill); background: var(--round-fill, var(--accent)); box-shadow: none; color: var(--round-ink, var(--on-accent));");
  expect(agent).toContain(":is(.mb-chat, .side-chat)[data-member-bubble] .composer .cmp-pair { --round-fill: var(--member-bubble); --round-ink: var(--mic-ink); }");
  expect(agent).toContain(":is(.mb-chat, .side-chat)[data-member-bubble] .cmp-bar { --mic-ink: var(--on-tint-light); }");
  expect(agent).toContain(':is(.mb-chat, .side-chat)[data-member-bubble="dark"] .cmp-bar { --mic-ink: var(--on-tint-dark); }');
  expect(agent).not.toMatch(/\.cmp-pair \.(?:btn\.)?cmp-(?:send|voice)[^{]*\{[^}]*(?:width:|background:)/);
});

test("latest wears the member's colour and its arrow the words of that member's bubble once news came while the owner read further up", () => {
  const agent = read("agent.css");
  const marked = ".page-agent :is(.mb-chat, .room-side-thread) .btn:is(.conversation-latest[data-news], .waiting-cards)";
  const body = (selector: string): string => new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}, [^{]*\\{([^}]*)\\}`).exec(agent)?.[1] ?? "";
  expect(body(marked)).toContain("background: var(--member-bubble)");
  expect(body(marked)).toContain("color: var(--member-ink)");
  expect(rule(agent, ":is(.mb-chat, .side-chat)[data-member-bubble]")).toContain("--member-ink: var(--on-tint-light)");
  expect(rule(agent, ':is(.mb-chat, .side-chat)[data-member-bubble="dark"]')).toContain("--member-ink: var(--on-tint-dark)");
  expect(rule(agent, ".page-agent .btn.waiting-cards, .page-agent .btn.conversation-latest")).toContain("height: 32px");
  expect(rule(agent, ".page-agent .btn.waiting-cards .i, .page-agent .btn.conversation-latest .i")).toContain("width: 20px");
  for (const style of ["width: auto", "max-width: 100%", "white-space: nowrap", "font-size: var(--fs-sm)", "font-weight: var(--weight-medium)"]) expect(rule(agent, marked)).toContain(style);
  expect(agent).toContain(`${marked}:is(:hover, :active):not(:disabled) {`);
  expect(agent).not.toMatch(/conversation-latest\[data-news\][^{]*\{[^}]*color-mix/);
});

test("a dropdown whose menu is open is lit: the neutral fill, a brighter rim and its arrow in the colour of its words", () => {
  const open = '.sel[aria-expanded="true"]:not(:disabled)';
  expect(rule(styles, open)).toBe(" border-color: var(--line-lit); background-color: var(--fill); ");
  expect(rule(styles, `${open} > .i`)).toBe(" color: var(--text); ");
  expect(rule(styles, ".sel:hover:not(:disabled)")).toBe(" background-color: var(--wash); ");
  for (const body of [light, dark]) expect(token(body, "line-lit")).not.toBe(token(body, "chip-edge"));
});

test("the track of a switch that is off is a wash over its ground, so a hovered row cannot swallow it", () => {
  expect(light).toContain("--tg-off: color-mix(in srgb, var(--text) 18%, transparent);");
  expect(dark).toContain("--tg-off: color-mix(in srgb, var(--text) 8%, transparent);");
  expect(styles).toContain('.tg[aria-checked="false"]:hover:not(:disabled) { background: light-dark(');
});

test("in the dark theme the composer's edge and the jump button's edge are the measured greys", () => {
  expect([token(dark, "composer-edge"), token(dark, "line-lit"), token(dark, "float-edge")]).toEqual(["#393939", "#4a4a4a", "#393939"]);
  expect(rule(read("agent.css"), ".page-agent .btn.waiting-cards, .page-agent .btn.conversation-latest")).toContain("border: 1px solid var(--float-edge)");
});

test("the hidden folder takes no room on the rail, open or not", () => {
  expect(read("sidebar.css")).toContain(':root[data-sidebar-collapsed] .side .mb-sec:is([data-open="false"], .mb-hidden, :not(:has(.mb-item))), ');
});

test("a group's row is a member's row, chosen or not, and groups stand 58 px apart inside the hidden folder too", () => {
  const sidebar = read("sidebar.css");
  for (const name of ["sidebar.css", "automations.css", "members.css"]) expect(read(name), name).not.toMatch(/(au-room-row|\.mb-row)\s?\[aria-current="true"\](:active)? \{ background: var\(--/);
  expect(rule(sidebar, '.side .nav.mb-row[aria-current="true"]')).toContain("color-mix(in srgb, var(--text) 8%, transparent)");
  expect(rule(sidebar, ".mb-hidden-rooms")).not.toContain("gap");
  expect(rule(sidebar, ".side .mb-hidden-rooms > .au-room-row:first-child")).toBe(" margin-top: 0; ");
});

test("no rule styles an element that a sidebar row or tile does not draw", () => {
  for (const name of ["sidebar.css", "members.css"]) expect(read(name), name).not.toMatch(/\.mb-row-t i\b|\.mb-tile small\b/);
});
