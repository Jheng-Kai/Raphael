import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const read = (name: string): string => readFileSync(join(__dirname, name), "utf8");
const strip = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");
const agent = strip(read("agent.css"));
const members = strip(read("members.css"));
const both = agent + "\n" + members + "\n" + strip(read("conversations.css"));

const block = /(\.page-agent, \.side, \.mb-scrim[^{]*)\{([^{}]*)\}/.exec(agent);

function ends(name: string): [number, number] {
  const m = new RegExp(`--${name}: calc\\(([\\d.]+)px \\+ ([\\d.]+) \\* var\\(--pa-u\\)\\);`).exec(block![2]);
  if (!m) throw new Error(`--${name} is not a fluid token`);
  return [Number(m[1]), Number(m[1]) + Number(m[2])];
}

describe("the page's responsive sizes", () => {
  test("the tokens are on the page and what it opens at the body, never on :root", () => {
    expect(block).not.toBeNull();
    const selectors = block![1].split(",").map((s) => s.trim());
    expect(selectors).toEqual([".page-agent", ".side", ".mb-scrim", ".menu.mb-avpop", ".menu.mb-menu", ".menu.mb-toolpop", ".menu.side-search", ".toasts"]);
    expect(/(^|[\s,])(:root|html|body|\*)([\s,{]|$)/.test(block![1])).toBe(false);
  });

  test("the sizes grow from 0 at 960 px wide to the full step at 1920 px, and no further", () => {
    expect(block![2]).toContain("--pa-t: clamp(0px, calc(100vw - 960px), 960px);");
    expect(block![2]).toContain("--pa-u: calc(var(--pa-t) / 960);");
  });

  test("the global sidebar is fixed and the details retain responsive width", () => {
    expect(read("styles.css")).toContain("--sidebar-width: min(348px, calc(100vw - 604px));");
    expect(block![2]).toContain("--pa-det: clamp(300px, 24vw, 460px);");
    expect(members).toContain(".page.page-agent { position: relative; max-width: none; height: 100%; padding: 0; display: grid; grid-template-columns: minmax(0, 1fr);");
    expect(members).toContain('.page.page-agent[data-det="open"]:not(.is-room) { grid-template-columns: minmax(0, 1fr) max(300px, min(var(--panel-live, var(--pa-det)), calc(100% - var(--pa-conv-min)))); }');
    expect(block![2]).toContain("--pa-conv-min: 386px;");
  });

  test("the columns and controls retain their responsive geometry", () => {
    const wanted: Record<string, [number, number]> = {
      "pa-tool": [30, 48], "pa-pill-av": [22, 36],
      "pa-cmp-btn": [36, 44], "pa-cmp-fs": [15.5, 17],
      "pa-det-av": [64, 96],
    };
    for (const [name, [small, big]] of Object.entries(wanted)) expect(ends(name), name).toEqual([small, big]);
  });

  test("the conversation's thread measure stops growing with the window", () => {
    expect(block![2]).toContain("--pa-colw: var(--layout-thread-max);");
    expect(read("styles.css")).toContain("--layout-thread-max: calc(30 * var(--sp-6));");
    expect(agent).toMatch(/\.ra-col \{ max-width: var\(--pa-colw\)/);
    expect(agent).toMatch(/\.composer \{[^}]*max-width: var\(--layout-thread-max\)/);
  });

  test("a reply's table, diagram or code takes the composer's width, and a table's columns take the room their contents need", () => {
    const rich = strip(read("message-rich.css"));
    expect(rich).toContain(".chat-message:has(> .rich-block) > .rich-block { width: var(--layout-thread-max); max-width: 100%; }");
    expect(rich).toContain(".message-table table { width: 100%; border-collapse: collapse; table-layout: auto; }");
  });

  test("a table wider than its card always shows the app's own bar to drag, never the system's that shows only while scrolling", () => {
    const rich = strip(read("message-rich.css")), styles = strip(read("styles.css"));
    expect(rich).toContain(".rich-scroll { overflow-x: auto; max-width: 100%; }");
    expect(rich).toContain(".rich-scroll, .rich-scroll:hover, .owner-message .message-text .owner-table, .cmp-input table { scrollbar-width: auto; scrollbar-color: auto; }");
    expect(rich).not.toMatch(/(rich-scroll|owner-table|cmp-input table)[^{]*\{[^}]*scrollbar-width: (thin|none)/);
    expect(styles).toContain("*::-webkit-scrollbar { width: 8px; height: 8px; }");
    expect(styles).toMatch(/\*::-webkit-scrollbar-thumb \{ background: var\(--scroll-thumb\);/);
  });

  test("a reply's words run as wide as the column and the composer (R-UI-45), and a date stands across the same two edges", () => {
    const rich = strip(read("message-rich.css")), css = strip(agent);
    expect(rich).not.toMatch(/\.chat-message\[data-reply\] \{ grid-template-columns: fit-content/);
    expect(css).toMatch(/\.chat-message \{[^}]*grid-template-columns: minmax\(0, max-content\) auto;[^}]*max-width: 100%/);
    expect(css).not.toMatch(/\.chat-message \{[^}]*fit-content\(60ch\)/);
    expect(css).toMatch(/\.ra-body > \.ans \{[^}]*max-width: 100%/);
    expect(css).toMatch(/\.thread > \.day \{[^}]*align-self: stretch; text-align: center;/);
  });

  test("every token a rule reads is set, and every token set is read", () => {
    const set = new Set([...block![2].matchAll(/--(pa-[\w-]+):/g)].map((m) => m[1]));
    const used = new Set([...both.matchAll(/var\(--(pa-[\w-]+)\)/g)].map((m) => m[1]));
    expect([...used].filter((name) => !set.has(name))).toEqual([]);
    expect([...set].filter((name) => !used.has(name) && name !== "pa-t")).toEqual([]);
  });

  test("a face follows the sizes by --av, set again with !important over the markup's own, and nothing else is !important", () => {
    const important = [...both.matchAll(/([^;{}]+!important)/g)].map((m) => m[1].trim());
    const strays = important.filter((d) => !/^--av: var\(--pa-[\w-]+\) !important$/.test(d) && !/^animation: none !important$/.test(d) && !/^transition: none !important$/.test(d));
    expect(strays).toEqual([]);
    for (const selector of [".nav.mb-row > .av", ".conversation-trigger .mb-pill .av", ".page-agent .btn.mb-avbtn .av", ".ra-face .av", ".ask-face .av"]) {
      expect(both, selector).toContain(`${selector} { --av: var(--pa-`);
    }
  });

  test("the panel overlays compact chat and the sidebar becomes an 88 px rail of faces under 860 px", () => {
    expect(members).toMatch(/@media \(max-width: 1119px\) \{[^@]*\.mb-det \{ position: absolute;[^}]*width: var\(--panel-live, var\(--pa-det\)\)/);
    expect(read("sidebar.css")).toContain("@media (max-width: 859px) { :root { --sidebar-width: 88px; } }");
    expect(read("sidebar.css")).not.toContain("translateX(-100%)");
  });

  test("icons stay at 16 or 20 px: they step at 1280 px wide instead of following the fluid sizes", () => {
    expect(agent).toMatch(/@media \(min-width: 1280px\) \{[^@]*\.ra-tool \.i \{ width: 20px; height: 20px; \}/);
    expect(members).toMatch(/@media \(min-width: 1280px\) \{[^@]*\.mb-tool \.i[^{]*\{ width: 20px; height: 20px; \}/);
  });

  test("the wide-window block is gone: the fluid sizes cover it", () => {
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
  expect(read("agent.css")).toMatch(/\.cmp-input \{[^}]*max-height: min\([^}]*field-sizing: content;[^}]*overflow-y: auto;/);
  for (const source of [read("pages/agent.ts"), read("chat-composer.ts"), read("composer-rich-field.ts"), read("composer-rich-views.ts")]) {
    expect(source).not.toMatch(/input\.style\.height|input\.scrollHeight/);
  }
});

test("a member's conversation wears its colour on selected words in the owner's bubble, send, stop and its computer", () => {
  const css = read("agent.css");
  expect(css).toContain(".mb-chat[data-member-bubble] .owner-message :is(.bubble, .bubble *)::selection { background: var(--on-bubble); color: var(--member-bubble); }");
  expect(css).toContain('.mb-chat[data-member-bubble] .composer .cmp-pair { --accent-icon: var(--member-accent); --accent-text: var(--member-accent); }');
  expect(read("pages/agent.ts")).toContain('memberChat.style.setProperty("--member-accent", memberAccent(color));');
});
