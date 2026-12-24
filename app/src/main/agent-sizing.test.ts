import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const read = (name: string): string => readFileSync(join(__dirname, name), "utf8");
const strip = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");
const agent = strip(read("agent.css"));
const members = strip(read("members.css"));
const both = agent + "\n" + members + "\n" + strip(read("conversations.css"));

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
    expect(selectors).toEqual([".page-agent", ".side", ".mb-scrim", ".menu.mb-avpop", ".menu.mb-menu", ".menu.mb-toolpop", ".menu.side-search", ".toasts"]);
    expect(/(^|[\s,])(:root|html|body|\*)([\s,{]|$)/.test(block![1])).toBe(false);
  });

  test("the sizes are the same at every window width: no size follows the window", () => {
    expect(block![2]).not.toMatch(/--pa-[tu]:/);
    for (const name of ["agent.css", "members.css", "conversations.css", "automations.css", "member-panel.css", "page-card.css", "slime.css"]) {
      expect(read(name), name).not.toContain("var(--pa-u)");
    }
  });

  test("the global sidebar is fixed and the details retain responsive width", () => {
    expect(read("styles.css")).toContain("--sidebar-width: 280px;");
    expect(block![2]).toContain("--pa-det: 320px;");
    expect(members).toContain(".page.page-agent { position: relative; max-width: none; height: 100%; padding: 0; display: grid; grid-template-columns: minmax(0, 1fr);");
    expect(members).toContain('.page.page-agent[data-det="open"]:not(.is-room) { grid-template-columns: minmax(0, 1fr) max(300px, min(var(--panel-live, var(--pa-det)), calc(100% - var(--pa-conv-min)))); }');
    expect(block![2]).toContain("--pa-conv-min: 424px;");
  });

  test("the header, composer and bubbles keep one size at every width", () => {
    const wanted: Record<string, string> = {
      "pa-tool": "36px", "pa-pill-av": "24px", "pa-cmp-btn": "28px", "pa-cmp-r": "22px", "pa-cmp-p": "8px", "pa-cmp-py": "4px",
      "pa-cmp-fs": "var(--fs-sm)", "pa-cmp-lh": "20px", "pa-dock-x": "16px", "pa-dock-bottom": "16px", "pa-chat-pad": "16px",
      "pa-lh-a": "22px", "pa-lh-b": "22px", "pa-bpy": "7px", "pa-bw": "640px", "pa-det-av": "64px",
    };
    for (const [name, size] of Object.entries(wanted)) expect(value(name), name).toBe(size);
    expect(agent).toContain(".bubble { max-width: min(var(--pa-bw), 88%, 100% - 82px);");
  });

  test("the composer's hint is the words' own colour at 38 percent", () => {
    expect(strip(read("composer-rich.css"))).toMatch(/\.cmp-input \.cmp-empty::before \{[^}]*color: color-mix\(in srgb, var\(--text\) 38%, transparent\);/);
  });

  test("the conversation's thread measure stops growing with the window", () => {
    expect(block![2]).toContain("--pa-colw: var(--layout-thread-max);");
    expect(read("styles.css")).toContain("--layout-thread-max: calc(24 * var(--sp-6));");
    expect(agent).toMatch(/\.ra-col \{ max-width: var\(--pa-colw\)/);
    expect(agent).toMatch(/\.composer \{[^}]*max-width: var\(--layout-thread-max\)/);
  });

  test("a reply card aligns with prose and only a visible table can grow beyond it", () => {
    const rich = strip(read("message-rich.css"));
    expect(rich).toContain(".chat-message:has(> .rich-block) > .rich-block { width: var(--reply-width, 100%); max-width: 100%; }");
    expect(rich).toContain(".chat-message > .rich-block.message-table:has(> .rich-scroll:not([hidden])) { width: fit-content; min-width: var(--reply-width, 0px); }");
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
    expect(css).toMatch(/\.thread > \.day \{[^}]*align-self: stretch; text-align: center;/);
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
    for (const selector of [".nav.mb-row > .av", ".conversation-trigger .mb-pill .av", ".page-agent .btn.mb-avbtn .av", ".ra-face .av", ".ask-face .av"]) {
      expect(both, selector).toContain(`${selector} { --av: var(--pa-`);
    }
  });

  test("the panel overlays compact chat and the sidebar becomes an 88 px rail of faces under 768 px", () => {
    expect(members).toMatch(/@media \(max-width: 1119px\) \{[^@]*\.mb-det \{ position: absolute;[^}]*width: var\(--panel-live, var\(--pa-det\)\)/);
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
  expect(agent).toMatch(/\.cmp-input \{[^}]*max-height: calc\(5 \* var\(--pa-cmp-lh\) \+ 2 \* var\(--pa-cmp-py\)\);/);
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

test("only the owner's messages in a row stand close together, never one beside a step's line", () => {
  expect(agent).toContain(".thread > .tn.is-owner-only:has(> .me) + .tn.is-owner-only:has(> .me) { margin-top: calc(var(--sp-1) - var(--pa-gap)); }");
});

test("in a group chat a slime stands beside its last bubble, and what it is doing is written beside it", () => {
  const room = strip(read("automations.css"));
  expect(agent).toMatch(/\.ra-body \{\s*container-type: inline-size;/);
  expect(room).toContain(".au-room-thread .au-room-thinking > .ra-body { flex: 1; }");
  expect(room).toContain(".au-room-thread .tn > .ra:has(> .ra-body > .chat-message:last-child > :is(.ans-line, .rich-block)) > .ra-face { bottom: calc(var(--h-message-action, 28px) + 2 * var(--sp-1)); }");
  expect(room).toContain(".room-side-thread .tn > .ra:has(> .ra-body > .chat-message:last-child > :is(.ans-line, .rich-block)) > .ra-face { margin-bottom: calc(var(--h-message-action, 28px) + 2 * var(--sp-1)); }");
});

test("a member's conversation wears its colour on selected words in the owner's bubble, send, stop and its computer", () => {
  const css = read("agent.css");
  expect(css).toContain(".mb-chat[data-member-bubble] .owner-message :is(.bubble, .bubble *)::selection { background: var(--on-bubble); color: var(--member-bubble); }");
  expect(css).toContain('.mb-chat[data-member-bubble] .composer .cmp-pair { --accent-icon: var(--member-accent); --accent-text: var(--member-accent); }');
  expect(read("pages/agent.ts")).toContain('memberChat.style.setProperty("--member-accent", memberAccent(color));');
});
