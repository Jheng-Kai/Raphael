import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const read = (name: string): string => readFileSync(join(__dirname, name), "utf8").replace(/\r\n/g, "\n");
const strip = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");
const agent = strip(read("agent.css"));
const members = strip(read("members.css"));
const both = agent + "\n" + members + "\n" + strip(read("conversations.css")) + "\n" + strip(read("message-rich.css")) + "\n" + strip(read("member-settings.css"));

const block = /(\.page-agent, \.side, \.mb-scrim[^{]*)\{([^{}]*)\}/.exec(agent);

function value(name: string): string {
  const m = new RegExp(`--${name}: ([^;]+);`).exec(block![2]);
  if (!m) throw new Error(`--${name} is not set`);
  return m[1];
}

describe("the page's responsive sizes", () => {
  test("the tokens are on the page and what it opens at the body, never on :root", () => {
    expect(block).not.toBeNull();
    const selectors = block![1].split(",").map((s) => s.trim());
    expect(selectors).toEqual([".page-agent", ".side", ".mb-scrim", ".menu.mb-avpop", ".menu.mb-menu", ".menu.side-search", ".toasts"]);
    expect(/(^|[\s,])(:root|html|body|\*)([\s,{]|$)/.test(block![1])).toBe(false);
  });

  test("the sizes are the same at every window width: no size follows the window", () => {
    expect(block![2]).not.toMatch(/--pa-[tu]:/);
    for (const name of ["agent.css", "members.css", "conversations.css", "automations.css", "member-panel.css", "page-card.css", "slime.css"]) {
      expect(read(name), name).not.toContain("var(--pa-u)");
    }
  });

  test("the global sidebar is fixed and the details retain responsive width", () => {
    expect(read("styles.css")).toContain("--sidebar-width: 300px;");
    expect(block![2]).toContain("--pa-det: 301px;");
    expect(members).toContain(".page.page-agent { position: relative; max-width: none; height: 100%; padding: 0; display: grid; grid-template-columns: minmax(0, 1fr);");
    expect(members).toContain('.page.page-agent[data-det="open"]:not(.is-room) { grid-template-columns: minmax(0, 1fr) var(--panel-live, var(--pa-det)); }');
    expect(members).not.toContain("--pa-conv-min");
  });

  test("a closing details panel leaves the flow at its edge, takes no press, and keeps the narrow window's scrim until it has gone", () => {
    expect(members).toContain(".page.page-agent > .mb-det.leaving { position: absolute; top: 0; right: 0; bottom: 0; z-index: 20; }");
    expect(members).toContain(".mb-det.leaving { pointer-events: none; }");
    expect(members).toContain(".page-agent[data-det-overlay]:has(> .mb-det.leaving) > .mb-det-scrim { pointer-events: none; }");
  });

  test("the header, composer and bubbles keep one size at every width", () => {
    const wanted: Record<string, string> = {
      "pa-tool": "36px", "pa-pill-av": "24px", "pa-cmp-btn": "28px", "pa-cmp-r": "22px", "pa-cmp-p": "8px", "pa-cmp-py": "4px",
      "pa-cmp-fs": "var(--fs-sm)", "pa-cmp-lh": "20px", "pa-dock-x": "16px", "pa-dock-bottom": "16px", "pa-chat-pad": "16px",
      "pa-lh-a": "22px", "pa-lh-b": "22px", "pa-bpy": "8px", "pa-bpx": "14px", "pa-bj": "6px", "pa-bw": "560px", "pa-gap": "var(--sp-4)", "pa-det-av": "64px",
    };
    for (const [name, size] of Object.entries(wanted)) expect(value(name), name).toBe(size);
    expect(agent).toContain(".bubble { max-width: min(var(--pa-bw), 88%, 100% - 82px);");
  });

  test("the composer's hint is the words' own colour at 38 percent", () => {
    expect(strip(read("composer-rich.css"))).toMatch(/\.cmp-input \.cmp-empty::before \{[^}]*color: color-mix\(in srgb, var\(--text\) 36%, transparent\);/);
  });

  test("the conversation's thread measure stops growing with the window", () => {
    expect(block![2]).toContain("--pa-colw: var(--layout-thread-max);");
    expect(read("styles.css")).toContain("--layout-thread-max: calc(24 * var(--sp-6));");
    expect(agent).toMatch(/\.ra-col \{ max-width: var\(--pa-colw\)/);
    expect(agent).toMatch(/\.composer \{[^}]*max-width: var\(--layout-thread-max\)/);
  });

  test("a reply card aligns with prose, and a bubble with a table in sight is exactly as wide as the widest bubble, never wider", () => {
    const rich = strip(read("message-rich.css"));
    expect(rich).toContain(".chat-message:has(> .rich-block) > .rich-block { width: var(--reply-width, 100%); max-width: 100%; }");
    expect(rich).toContain(".ans:has(.message-table:not(details:not([open]) .message-table)) { width: var(--reply-width, 100%); }");
    expect(rich).not.toContain("100cqi - 82px");
    expect(rich).not.toMatch(/\.ans > \.message-text > [^{]*\{[^}]*(max-)?width:/);
    expect(rich).toContain(".message-table table { width: 100%; border-collapse: collapse; table-layout: auto; }");
  });

  test("a table wider than its card always shows the app's own bar to drag, never the system's that shows only while scrolling", () => {
    const rich = strip(read("message-rich.css")), styles = strip(read("styles.css"));
    expect(rich).toContain(".rich-scroll { overflow-x: auto; max-width: 100%; }");
    expect(rich).toContain(".rich-scroll, .rich-scroll:hover, .cmp-input table { scrollbar-width: auto; scrollbar-color: auto; }");
    expect(rich).not.toMatch(/(rich-scroll|owner-table|cmp-input table)[^{]*\{[^}]*scrollbar-width: (thin|none)/);
    expect(styles).toContain("*::-webkit-scrollbar { width: 8px; height: 8px; }");
    expect(styles).toMatch(/\*::-webkit-scrollbar-thumb \{ background: var\(--scroll-thumb\);/);
  });

  test("reply words leave space for actions and dates span the conversation (R-UI-45)", () => {
    const rich = strip(read("message-rich.css")), css = strip(agent);
    expect(rich).toContain(".chat-message > .ans, .ans-line > .ans { max-width: var(--reply-width, 100%); }");
    expect(css).toMatch(/\.chat-message \{[^}]*grid-template-columns: minmax\(0, max-content\) auto;[^}]*max-width: 100%/);
    expect(css).not.toMatch(/\.chat-message \{[^}]*fit-content\(60ch\)/);
    expect(css).toMatch(/\.ra-body > \.ans \{[^}]*max-width: 100%/);
    expect(css).toMatch(/\.thread \.day \{[^}]*align-self: stretch; text-align: center;/);
  });

  test("the date line and the times of a swipe are written in the same small letters", () => {
    const css = strip(agent);
    expect(css).toContain(".message-times, .thread .day { color: var(--text-2); font: var(--weight-medium) var(--pa-day)/1.6 var(--ui); }");
    expect(css).toContain("--pa-day: var(--fs-2xs);");
    for (const own of css.matchAll(/^(?:\.message-times|\.thread \.day) \{([^}]*)\}/gm)) expect(own[1]).not.toMatch(/font|color|line-height/);
  });

  test("every token a rule reads is set, and every token set is read", () => {
    const set = new Set([...block![2].matchAll(/--(pa-[\w-]+):/g)].map((m) => m[1]));
    const used = new Set([...both.matchAll(/var\(--(pa-[\w-]+)\)/g)].map((m) => m[1]));
    expect([...used].filter((name) => !set.has(name))).toEqual([]);
    expect([...set].filter((name) => !used.has(name))).toEqual([]);
  });

  test("a face follows the sizes by --av, set again with !important over the markup's own, and nothing else is !important", () => {
    const important = [...both.matchAll(/([^;{}]+!important)/g)].map((m) => m[1].trim());
    const strays = important.filter((d) => !/^--av: var\(--pa-[\w-]+\) !important$/.test(d) && !/^animation: none !important$/.test(d) && !/^transition: none !important$/.test(d));
    expect(strays).toEqual([]);
    for (const selector of [".nav.mb-row > .av", ".conversation-trigger .mb-pill .av", ".page-agent .btn.mb-avbtn .av", ".ra-face .av"]) {
      expect(both, selector).toContain(`${selector} { --av: var(--pa-`);
    }
  });

  test("the panel overlays compact chat and the sidebar becomes an 88 px rail of faces under 768 px", () => {
    expect(members).toMatch(/\.page-agent\[data-det-overlay\] > \.mb-det \{ position: absolute;[^}]*width: var\(--panel-live, var\(--pa-det\)\)/);
    expect(read("sidebar.css")).toContain("@media (max-width: 767px) { :root { --sidebar-width: 88px; } }");
    expect(read("sidebar.css")).not.toContain("translateX(-100%)");
  });

  test("icons stay at 16 or 20 px: they step at 1280 px wide instead of following the fluid sizes", () => {
    expect(agent).toMatch(/@media \(min-width: 1280px\) \{[^@]*\.ra-tool \.i \{ width: 20px; height: 20px; \}/);
    expect(members).toMatch(/@media \(min-width: 1280px\) \{[^@]*\.mb-tool \.i[^{]*\{ width: 20px; height: 20px; \}/);
  });

  test("no wide-window block: the sizes do not change with the window", () => {
    expect(agent).not.toMatch(/@media \(min-width: 1440px\)/);
  });

  test("Raphael's thread keeps its bare style: no frame, background, border or shadow on its lines or its face", () => {
    for (const selector of [".ra", ".ra-face", ".ra-body", ".ans"]) {
      const rule = new RegExp(`(^|\\n)${selector.replace(".", "\\.")} \\{([^}]*)\\}`).exec(agent);
      expect(rule, selector).not.toBeNull();
      expect(rule![2], selector).not.toMatch(/(^|[\s;])(background|border|box-shadow|outline|filter)[\w-]*\s*:/);
    }
  });
});

test("the composer field sizes itself to its text, so a keystroke never lays out the thread from script", () => {
  expect(read("agent.css")).toMatch(/\.cmp-input \{[^}]*max-height: calc\([^}]*field-sizing: content;[^}]*overflow-y: auto;/);
  for (const source of [read("pages/agent.ts"), read("chat-composer.ts"), read("composer-rich-field.ts"), read("composer-rich-views.ts")]) {
    expect(source).not.toMatch(/input\.style\.height|input\.scrollHeight/);
  }
});

test("the composer field grows a line at a time with its words up to five lines and scrolls past them on the app's own bar", () => {
  expect(agent).toMatch(/\.cmp-input \{[^}]*max-height: calc\(5 \* var\(--pa-cmp-lh\)\); margin-block: var\(--pa-cmp-py\);/);
  expect(agent).toMatch(/\.cmp-input \{[^}]*padding: 0 4px;/);
  expect([value("pa-cmp-lh"), value("pa-cmp-py")]).toEqual(["20px", "4px"]);
  expect(agent).toContain(".cmp-input, .cmp-input:hover { scrollbar-width: auto; scrollbar-color: auto; }");
  expect(agent).not.toMatch(/\.cmp-input[^{]*\{[^}]*scrollbar-width: (thin|none)/);
  const styles = strip(read("styles.css"));
  expect(styles).toContain("*::-webkit-scrollbar { width: 8px; height: 8px; }");
  expect(styles).toMatch(/\*::-webkit-scrollbar-thumb \{ background: var\(--scroll-thumb\); border: 2px solid transparent; background-clip: padding-box; border-radius: var\(--r-lg\); \}/);
  expect(styles).toContain("*::-webkit-scrollbar-thumb:hover { background-color: var(--scroll-hover); }");
});

test("the field of a message being edited spans its whole bubble, so a press anywhere on the row types in it, and the bubble keeps the size of its words", () => {
  const rule = /\n\.msg-editor-input \{([^}]*)\}/.exec(agent)?.[1] ?? "";
  expect(rule).toContain("width: auto; min-width: 100%; max-width: 100%;");
  expect(rule).toContain("field-sizing: content;");
});

test("in a group chat a slime stands level with the last line of its last bubble, whether that bubble's buttons stand beside it or under it", () => {
  const room = strip(read("automations.css")), rich = strip(read("message-rich.css"));
  expect(agent).toMatch(/\.ra-body \{\s*container-type: inline-size;/);
  expect(room).toContain(".au-room-thread .au-room-thinking { display: flex; flex-direction: row; align-items: center; gap: var(--sp-3); color: var(--text-2); font-size: var(--fs-xs); }");
  expect(strip(read("conversations.css"))).toContain("height: 28px; margin-top: var(--sp-3);");
  expect(room).toContain(".au-room-thread .au-room-thinking > .ra-body { flex: 1; }");
  expect(room).toContain(".au-room-thread .au-room-thinking .live-presence > .av { --av: var(--room-face) !important; position: absolute; left: calc(-1 * var(--room-gutter)); top: 0; bottom: 0; margin-block: auto; }");
  expect(room).toContain("--face-foot: calc(var(--pa-br) - var(--room-face) / 2 + var(--actions-under) + var(--chip-row, 0px));");
  expect(room).toMatch(/\.au-room-thread \.tn > \.ra > \.ra-face \{[^}]*position: absolute;[^}]*bottom: var\(--face-foot\);/);
  expect(room).toContain(".room-side-thread .tn > .ra > .ra-face { position: absolute; left: calc(-1 * (var(--pa-ra-face) + var(--sp-1))); bottom: var(--face-foot); margin: 0; }");
  expect(agent).toContain("padding: var(--sp-5) var(--sp-5) var(--sp-5) var(--side-lead);");
  expect(agent).toContain(".room-thread-dock { padding: var(--sp-3) var(--sp-5) var(--pa-dock-bottom) var(--side-lead); }");
  expect(agent).toContain("mask-image: linear-gradient(to bottom, transparent, var(--text) var(--sp-2));");
  for (const [scope, where] of [[".au-room-pane.has-side-thread { --actions-under: var(--actions-row); }", room], [":where(.main.is-snug) .au-room-pane { --actions-under: var(--actions-row); }", room],
    ["@media (hover: none) {\n  .au-room-pane.has-side-thread .ans-line:has(> .shared-actions), ", rich], [":where(.main.is-snug) .au-room-pane .ans-line:has(> .shared-actions) { flex-direction: column; align-items: flex-start; }", rich]] as const) expect(where).toContain(scope);
  expect(rich).toContain(":where(.main.is-snug) .au-room-pane .ans-line:has(> .shared-actions) > .message-actions.shared-actions { margin-inline-start: 0; }");
});

test("a side thread beside a room ends its composer and starts its first message where the room does", () => {
  expect(agent).toContain(".room-thread-dock { padding: var(--sp-3) var(--sp-5) var(--pa-dock-bottom) var(--side-lead); }");
  expect(agent).toContain(".ra-stage, .room-side-thread { --pa-dock-bottom: var(--sp-3); }");
  expect(agent).toContain("padding: var(--sp-5) var(--sp-5) var(--sp-5) var(--side-lead);");
  expect(agent).toContain("mask-image: linear-gradient(to bottom, transparent, var(--text) var(--sp-2));");
  expect(agent).toContain("margin-top: calc(-1 * (var(--sp-4) + var(--sp-1))); padding: var(--sp-5)");
  expect(agent).toContain(".room-side-thread > header > .btn { position: relative; z-index: 1; }");
});

test("a reply's words keep their spacing on a page that sets no conversation sizes, such as a skill's", () => {
  const rich = strip(read("message-rich.css"));
  expect(rich).toContain(":is(.ans, .message-details) { --part-gap: 10px; --list-indent: 20px; }");
  expect(rich).toContain(":is(.ans, .message-details) .message-text > * + :is(*, .rich-block), ");
  expect(rich).toContain("> * + :is(*, .rich-block) { margin-block-start: var(--part-gap); }");
  expect([...rich.matchAll(/var\((--pa-[\w-]+)\)/g)].map(([, name]) => name)).toEqual([]);
});

test("the words of a numbered and of a bulleted list in a reply begin on one line, and a number stands clear of them", () => {
  const rich = strip(read("message-rich.css")), start = (selector: string): number =>
    Number(rich.split(`:is(.ans, .message-details) .message-text ${selector} {`)[1]!.split("}")[0]!.match(/padding-inline-start: (\d+)/)![1]);
  const indent = Number(rich.match(/--list-indent: (\d+)px/)![1]);
  expect(rich).toContain(":is(.ans, .message-details) .message-text :is(ul, ol) { padding-inline-start: var(--list-indent); }");
  expect([indent, start("li")]).toEqual([20, 0]);
  expect(start("ol") + start("ol > li")).toBe(20);
  expect(start("ol > li")).toBe(2);
});

test("a closed work section takes no room, so a message with nothing answered yet leaves no gap under it", () => {
  const work = strip(read("conversations.css"));
  expect(work).toContain(".work-section:not(.is-open) { display: none; }");
  expect(agent).toContain(".tn.is-owner-only > .ra:not(:has(.live-presence, .routine-origin, .conversation-card, .chat-message, .work-section.is-open, .turn-question)) { display: none; }");
  expect(agent).toContain(".tn > .ra:not(:has(> .ra-face, > .ra-body > :not(.work-section:not(.is-open), [data-desktop-slot]:empty))) { display: none; }");
});

test("the subagent controls fit a narrow window and a full desktop at 140 percent zoom", () => {
  const sheet = read("styles.css"), peer = read("conversations.css");
  expect(peer).toMatch(/\.peer-head \{[^}]*min-width: 0;[^}]*padding: 0 var\(--sp-3\)/);
  expect(peer).toContain(".peer-head:has(.subagent-pill) { position: relative; gap: var(--sp-2); }");
  expect(peer).toMatch(/\.subagent-facts \{[^}]*max-width: calc\(100% - 2 \* var\(--sp-4\)\);[^}]*height: 28px;/);
  expect(peer).toContain(".subagent-model { min-width: 0; overflow: hidden; text-overflow: ellipsis; }");
  expect(peer).toContain(".subagent-index { flex: none; color: var(--text-3); }");
  expect(sheet).toContain("--layout-card-max: calc(12 * var(--sp-6));");
  const space = (n: number) => Number(new RegExp(`--sp-${n}: (\\d+)px`).exec(sheet)![1]);
  const diameter = Number(/\.peer-chat > header,[^{}]*\.btn\.icon,[^{]*\{ flex: none; width: (\d+)px;/.exec(sheet)![1]);
  const width = 12 * space(6) + 2 * (space(2) + space(3) + diameter + parseInt(value("pa-chat-pad")));
  const narrowBar = Number(/max-width: 767px\) \{ :root \{ --sidebar-width: (\d+)px/.exec(read("sidebar.css"))![1]);
  const wideBar = Number(/--sidebar-width: (\d+)px/.exec(sheet)![1]);
  expect(width + narrowBar).toBeLessThanOrEqual(720);
  expect(width + wideBar + parseInt(value("pa-det"))).toBeLessThanOrEqual(1920 / 1.4);
});

test("in a conversation between members a small face stands level with the last line of its bubble, and the way to the newest message clears the close button", () => {
  const peer = strip(read("conversations.css"));
  expect(peer).toMatch(/\.page-agent \.tn\.peer-line > \.ra \{ --pa-ra-face: 24px;[^}]*align-items: end;/);
  expect(peer).toContain(".peer-line .ra:has(> .ra-body > .chat-message:last-child) > .ra-face { margin-block-end: calc(var(--pa-br) - var(--pa-ra-face) / 2); }");
  const close = /\.btn\.peer-close \{ height: (\d+px);/.exec(peer)![1]!;
  expect(peer).toContain(`.peer-chat > .btn.peer-latest { bottom: calc(var(--sp-4) + 4px + ${close} + 6px); }`);
  expect(peer).toContain(".peer-foot { display: flex; justify-content: center; padding: var(--sp-3) 0 calc(var(--sp-4) + 4px); }");
  expect(peer.match(/\.peer-latest[^{]*\{/g)).toHaveLength(1);
  expect(strip(read("conversation-view.ts"))).toContain('"conversation-latest peer-latest"');
  expect(strip(read("agent.css"))).toContain(".page-agent .btn.conversation-latest { left: 50%; transform: translateX(-50%); }");
});

test("a side chat aligns answers, activity and the composer with the Details padding", () => {
  const css = read("side-chat.css");
  expect(css).toContain(".side-chat > :is(.room-side-scroll, .room-thread-dock) { padding-inline: var(--pa-dpad); }");
  expect(css).toContain(".side-chat .room-side-scroll { margin-top: 0;");
  expect(css).not.toContain("--side-lead");
});

test("a member's conversation wears its colour on selected words in the owner's bubble, send, stop and its computer", () => {
  const css = read("agent.css");
  expect(css).toContain(":is(.mb-chat, .side-chat)[data-member-bubble] .owner-message { --bubble: var(--member-bubble); }");
  for (const ink of ["light", "dark"]) {
    expect(css).toContain(`:is(.mb-chat, .side-chat)[data-member-bubble="${ink}"] .owner-message { --on-bubble: var(--on-tint-${ink}); }`);
  }
  expect(css).toContain(":is(.mb-chat, .side-chat)[data-member-bubble] .owner-message :is(.bubble, .bubble *)::selection { background: var(--on-bubble); color: var(--member-bubble); }");
  expect(css).toContain(':is(.mb-chat, .side-chat)[data-member-bubble] .composer .cmp-pair { --round-fill: var(--member-bubble); --round-ink: var(--mic-ink); }');
  expect(read("pages/agent.ts")).toContain('memberChat.style.setProperty("--member-accent", memberAccent(color));');
});

test("under a pointer a reply's buttons stay one row beside its bubble in a room of any width and in its side thread", () => {
  const rich = read("message-rich.css").replace(/\r\n/g, "\n"), room = read("automations.css").replace(/\r\n/g, "\n");
  const hover = rich.slice(rich.indexOf("@media (hover: hover) {"), rich.indexOf("\n}\n", rich.indexOf("@media (hover: hover) {")));
  expect(hover).not.toMatch(/grid-row: auto|position: relative|\.main\.is-|has-side-thread/);
  expect(hover).toContain(".au-room-pane .ra-body > .chat-message { --row-need: calc(5 * var(--h-ctl-sm) + 5 * var(--sp-1) + var(--sp-3)); }");
  expect(hover).toContain(".au-room-pane .room-side-thread .ra-body > .chat-message { --row-need: calc(3 * var(--h-ctl-sm) + 3 * var(--sp-1) + var(--sp-3)); }");
  expect(hover).toContain("> .chat-message:not(:has(> .rich-block)):has(> .ans-line) { grid-template-columns: minmax(0, max-content); }");
  expect(hover).not.toContain(".message-table");
  expect(hover).not.toContain("--quote-gap:");
  expect(hover).toContain("> .ans-line > .ans { flex: none; max-width: max(calc(10 * var(--sp-5)), min(var(--reply-width, 100%), 100cqi - var(--row-need) - var(--reaction-clear, 0px))); }");
  expect(hover).toContain("> .ans-line > .shared-actions { flex: 0 1 auto; flex-wrap: wrap; row-gap: var(--sp-1); min-width: 0; clip-path: inset(calc(var(--hair) - var(--sp-1))); }");
  expect(hover).toContain("> .ans-line > .shared-actions::after { margin-inline-start: 0; }");
  expect(room).toContain("@media (hover: none) {\n.au-room-pane.has-side-thread { --actions-under: var(--actions-row); }");
});

test("the message box's buttons stand the same 8 px from its outer edge whatever the edge's width", () => {
  const css = readFileSync("src/main/agent.css", "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain(".composer { --cmp-edge: 1px; width: 100%;");
  expect(css).toContain("border: var(--cmp-edge) solid var(--composer-edge); border-radius: var(--pa-cmp-r); padding: calc(var(--pa-cmp-p) - var(--cmp-edge));");
  expect(css).toContain("@media (min-resolution: 2dppx), (-webkit-min-device-pixel-ratio: 2) { .composer { --cmp-edge: var(--hair); } }");
});

test("the pane's layout classes leave the shared bubble width alone", () => {
  expect(agent).not.toMatch(/\.main\.(?:is-snug|is-slim|can-split-thread)\) \.(bubble|owner-message|ra) \{[^}]*\bwidth:/);
});


test("side cards fill the available panel up to the conversation width and let long words wrap", () => {
  const sheet = strip(read("side-chat.css"));
  expect(sheet).toMatch(/\.side-chat [^{]*\.conversation-card[^{]*\{[^}]*width: 100%;[^}]*max-width: min\(100%, var\(--pa-bw\)\);/);
  expect(sheet).toMatch(/\.side-chat [^{]*\.conversation-card[^{]*\.btn[^{]*\{[^}]*white-space: normal;[^}]*overflow-wrap: anywhere;/);
});
