// @vitest-environment happy-dom
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { messagePlainText, ownerMessageHTML, replyContentHTML } from "./message-content";
import { mentionRanges, type MentionTarget } from "./mention-text";

const html = (text: string, mentions: readonly MentionTarget[] = [], skills?: ReadonlyMap<string, number>): string => ownerMessageHTML(text, "", mentions, skills);
const dom = (text: string): HTMLElement => { const el = document.createElement("div"); el.innerHTML = html(text); return el; };

describe("the owner's own message is drawn as the message box showed it", () => {
  test("a heading and a numbered list of five (what the composer showed)", () => {
    const el = dom("# 拉斐爾分開了\n\n1. 第一\n2. 第二\n3. 第三\n4. 第四\n5. 第五");
    expect(el.querySelector("h1")?.textContent).toBe("拉斐爾分開了");
    expect([...el.querySelectorAll("ol > li")].map(li => li.textContent)).toEqual(["第一", "第二", "第三", "第四", "第五"]);
  });
  test("lists nest, tasks tick, quotes and rules stand, a line carries on its item", () => {
    const el = dom("- a\n  - b\n- [x] done\n- [ ] todo\n\n> quoted\n\n---\n\n1. one\n   still one\n2. two");
    expect(el.querySelector("ul ul li")?.textContent).toBe("b");
    expect([...el.querySelectorAll("input[type=checkbox]")].map(box => (box as HTMLInputElement).checked)).toEqual([true, false]);
    expect(el.querySelector("blockquote")?.textContent).toBe("quoted");
    expect(el.querySelector("hr")).not.toBeNull();
    expect(el.querySelector("ol li")?.innerHTML).toBe("one<br>still one");
  });
  test("plain lines are lines, and a blank line sets paragraphs apart", () => {
    expect(html("one\ntwo\n\nthree")).toBe("<p>one<br>two</p><p>three</p>");
  });
  test("what the box draws is drawn in the bubble", () => {
    const el = dom([
      "# Title", "", "a <u>d</u> ==mark== `code`", "", "- [x] done", "- item", "", "> quoted", "",
      "```sh", "npm test", "```", "",
      "| a | b |", "| --- | ---: |", "| 1 | 2 |", "",
      "<details open>", "<summary>More</summary>", "", "hidden **words**", "", "</details>", "",
      "Energy $E=mc^2$",
    ].join("\n"));
    const line = el.querySelector("h1 + p")!;
    expect(["u", "mark.message-mark", "code"].map(tag => line.querySelector(tag)?.textContent)).toEqual(["d", "mark", "code"]);
    expect(el.querySelector('section.message-code[data-language="sh"] [data-rich-act="copy-source"]')).not.toBeNull();
    expect(el.querySelector(".message-table td.align-right")?.textContent).toBe("2");
    expect(el.querySelector("details.message-details:not([open]) > summary")?.textContent).toBe("More");
    expect(el.querySelector("details.message-details .details-body strong")?.textContent).toBe("words");
    expect(el.querySelector(".math-inline[data-math='E=mc^2'] .katex")).not.toBeNull();
  });
  test("a link's words are drawn as a reply draws them: bold, emphasis and code, in a line and in a list", () => {
    const text = "write [**the Git guide**](https://example.com/p) first\n\n- [*one* `two`](https://example.com/q)\n- `three` and **four**";
    const reply = document.createElement("div");
    reply.innerHTML = replyContentHTML(text);
    for (const el of [dom(text), reply]) {
      expect(el.querySelector("p a.message-link strong")?.textContent).toBe("the Git guide");
      expect(el.querySelector("li a.message-link em")?.textContent).toBe("one");
      expect(el.querySelector("li a.message-link code")?.textContent).toBe("two");
      expect(el.querySelector("li:last-child code")?.textContent).toBe("three");
      expect(el.querySelector("li:last-child strong")?.textContent).toBe("four");
      expect(el.textContent).not.toMatch(/[*`]/);
    }
  });
  test("a link's words hold no second link", () => {
    const el = document.createElement("div");
    el.innerHTML = html("[see https://example.com/a and /outline](https://example.com/b)", [], new Map([["outline", 7]]));
    expect(el.querySelectorAll("a")).toHaveLength(1);
    expect(el.querySelector("a")?.textContent).toBe("see https://example.com/a and /outline");
  });
  test("a price is words, and a star between spaces is no emphasis", () => {
    expect(html("it costs $5 and $10, 2 * 3 * 4")).toBe("<p>it costs $5 and $10, 2 * 3 * 4</p>");
  });
});

describe("what the box showed as characters stays those characters", () => {
  const links = (el: HTMLElement): (string | null)[][] => [...el.querySelectorAll("a")].map(a => [a.textContent, a.getAttribute("data-url"), a.getAttribute("data-act"), a.className]);
  test("a pasted address followed by words in Traditional Chinese is a plain link of exactly that address", () => {
    const address = "https://www.github.com/sample-team/sample-project/blob/main/a_b_c.md";
    const el = dom(`${address}這個幫我看一下`);
    expect(el.textContent).toBe(`${address}這個幫我看一下`);
    expect(links(el)).toEqual([[address, address, "open-url", "message-link typed-address"]]);
    expect(el.querySelector(".link-mark, .link-name, .link-chip, [data-link-title], em")).toBeNull();
  });
  test("a link's words and a mail address are plain links with their words", () => {
    const el = dom("see [the page](https://example.com/p) and [write](mailto:sample@example.com) <https://example.com>");
    expect(el.textContent).toBe("see the page and write <https://example.com>");
    expect(links(el)).toEqual([
      ["the page", "https://example.com/p", "open-url", "message-link"],
      ["write", "mailto:sample@example.com", "open-url", "message-link"],
      ["https://example.com", "https://example.com", "open-url", "message-link typed-address"],
    ]);
    expect(el.querySelector(".link-mark")).toBeNull();
  });
  test("a path stays as typed, and in backticks it is inline code with no path action", () => {
    const words = "/sample/project/a.ts and C:\\sample\\b.ts and /home/cua/team/plan.md";
    expect(dom(words).textContent).toBe(words);
    const el = dom("`/sample/project/a.ts` `/home/cua/team/plan.md` [notes](/sample/notes.md) [log](file:///sample/a.log)");
    expect([...el.querySelectorAll("code")].map(code => code.outerHTML)).toEqual(["<code>/sample/project/a.ts</code>", "<code>/home/cua/team/plan.md</code>"]);
    expect(el.textContent).toBe("/sample/project/a.ts /home/cua/team/plan.md [notes](/sample/notes.md) [log](file:///sample/a.log)");
    expect(el.querySelector("button, a, [data-message-path]")).toBeNull();
  });
  test("HTML tags and entities stay as typed, but for the underline and the toggle the box writes", () => {
    for (const words of ["a<br>b <b>c</b> &amp; &copy;", "<p>one</p>", "<pre>two</pre>", "<table><tr><td>3</td></tr></table>", "<hr>", "<ul><li>x</li></ul>", "say <details> is a tag", "<u class=\"x\">y</u>", "<b>\nbold\n</b>"]) {
      const el = dom(words);
      expect([...el.querySelectorAll("p")].map(p => p.innerHTML.replace(/<br>/g, "\n")).join("\n"), words).toBe(Object.assign(document.createElement("i"), { textContent: words }).innerHTML);
    }
    const el = dom("<u>under</u>\n\n<details>\n<summary><b>Why</b></summary>\n\n<div>\n\n</details>");
    expect(el.querySelector("u")?.textContent).toBe("under");
    expect(el.querySelector("details > summary")?.textContent).toBe("<b>Why</b>");
    expect(el.querySelector("details .details-body")?.textContent).toBe("<div>");
  });
  test("a picture's Markdown and an image tag stay characters, and nothing is offered to load", () => {
    const words = "![a picture](https://example.com/p.png) <img src=\"https://example.com/q.png\">";
    const el = dom(words);
    expect(el.textContent).toBe(words);
    expect(el.querySelector("img, section, button")).toBeNull();
  });
  test("a fenced diagram, chart, map or other answer form is its code with its language", () => {
    for (const language of ["mermaid", "chart", "map", "places", "forecast", "board"]) {
      const el = dom(`- item\n\n  \`\`\`${language}\n  graph TD; A-->B\n  \`\`\``);
      const code = el.querySelector("li section.message-code")!;
      expect(code.getAttribute("data-language"), language).toBe(language);
      expect(code.querySelector(".rich-language")?.textContent).toBe(language);
      expect(code.querySelector("pre code")?.textContent).toBe("graph TD; A-->B");
      expect(el.querySelector(".message-diagram")).toBeNull();
    }
  });
  test("a /skill is the owner's skill and an @ is a mention chip", () => {
    const people: MentionTarget[] = [{ name: "Notion", kind: "app", mark: () => "<i></i>" }];
    const out = html("run /outline on /usr/bin and ask @Notion [x](member:3)", people, new Map([["outline", 7]]));
    expect(out).toContain('data-act="open-owner-skill" data-skill="7"');
    expect(out).toContain('<span class="mention-chip" data-mention="app">');
    expect(out).toContain("[x](member:3)");
    expect(out).not.toContain("data-message-path");
    expect(mentionRanges("ask @Notion", people)).toHaveLength(1);
  });
  test("an open bracket, a half link and a trailing backslash stay", () => {
    const words = "a [ b [half](https://example.com\nc:\\\nd";
    expect(dom(words).textContent).toBe(words.replace(/\n/g, ""));
  });
  test("a second blank line and the spaces of a line stay", () => {
    expect(html("one\n\n\ntwo")).toBe("<p>one</p><p><br>two</p>");
    expect(html("one\n\n\n\ntwo   words\n    indented")).toBe("<p>one</p><p><br><br>two   words<br>    indented</p>");
    expect(html("- item\n\n    indented")).toContain("indented");
    expect(html("```\nx\n```\n\n  indented")).toContain("<p>  indented</p>");
  });
  test("what is searched for is marked", () => {
    expect(ownerMessageHTML("# Find me here", "find", [])).toContain("<mark");
  });
});

describe("a reply draws the same Markdown, and copies back as it was written", () => {
  test("a toggle is a card that opens, a display equation stands in the words", () => {
    const el = document.createElement("div");
    el.innerHTML = replyContentHTML("<details>\n<summary>Why</summary>\n\nBecause $a^2+b^2=c^2$.\n\n</details>\n\n$$\nx = 1\n$$");
    const toggle = el.querySelector<HTMLDetailsElement>("details.message-details")!;
    expect(toggle.open).toBe(false);
    expect(toggle.querySelector("summary")?.textContent).toBe("Why");
    expect(toggle.querySelector(".math-inline")?.getAttribute("data-math")).toBe("a^2+b^2=c^2");
    expect(el.querySelector(".message-text .math-display")?.getAttribute("data-math")).toBe("x = 1");
  });
  test("copying a reply keeps its equations as written", () => {
    expect(messagePlainText("Is $x^2$ big?\n\n$$\ny = 2\n$$", true)).toBe("Is $x^2$ big?\n$$\ny = 2\n$$");
  });
  test("emphasis needs words against its marks", () => {
    const el = document.createElement("div");
    el.innerHTML = replyContentHTML("2 * 3 * 4 and *real* and ** not ** and __also real__");
    expect([...el.querySelectorAll("em, strong")].map(node => node.textContent)).toEqual(["real", "also real"]);
  });
});

describe("a sent message's words in its bubble (R-COMPOSER-RICH-06; look: composer-rich-bubble-*)", () => {
  const css = (name: string): string => readFileSync(join(__dirname, name), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rich = css("message-rich.css"), agent = css("agent.css");
  test("a list, a quote or code that starts or ends the words adds no space on the bubble's padding", () => {
    const first = rich.indexOf(".message-text > :first-child, :is(.ans, .owner-message, .message-details) .message-text > :first-child { margin-top: 0; }");
    const last = rich.indexOf(".message-text > :last-child, :is(.ans, .owner-message, .message-details) .message-text > :last-child { margin-bottom: 0; }");
    expect(first).toBeGreaterThan(rich.indexOf(".owner-message .message-text .rich-block { margin-block: var(--sp-3); }"));
    expect(rich).not.toMatch(/owner-(code|table|details)/);
    expect(last).toBeGreaterThan(first);
    expect(agent).toContain(".message-text li > :is(ul, ol) { margin-block: 0; }");
    expect(agent).toContain(".message-text :is(ul, ol) ul { list-style-type: circle; }");
  });
  test("every bubble is round at half a line's height, and only the corners between two bubbles of one speaker are small", () => {
    const rules = [...agent.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) => ({ selectors: selectors!.trim(), body: body! }));
    const radius = (selector: string): string | undefined => rules
      .filter(rule => rule.selectors.split(",").map(item => item.trim()).includes(selector))
      .map(rule => rule.body.match(/border-radius: ([^;]+);/)?.[1]).filter(Boolean).pop();
    for (const bubble of [".bubble", ".chat-message > .ans", ".ans-line > .ans", ".ra-body > .ans"]) expect(radius(bubble), bubble).toBe("var(--pa-br)");
    expect(agent).toContain("--pa-br: calc(var(--pa-lh-b) / 2 + var(--pa-bpy));");
    expect(agent).toContain("--pa-bj: 6px;");
    const joined = rules.filter(rule => rule.body.includes("var(--pa-bj)"));
    expect(joined.map(rule => rule.body.trim()).sort()).toEqual([
      "border-end-end-radius: var(--pa-bj);", "border-end-start-radius: var(--pa-bj);", "border-end-start-radius: var(--pa-bj);",
      "border-start-end-radius: var(--pa-bj);", "border-start-start-radius: var(--pa-bj);", "border-start-start-radius: var(--pa-bj);",
    ]);
    document.body.innerHTML = '<ol class="thread">' +
      '<li class="tn is-owner-only bubble-first bubble-last"><div class="me"><div class="owner-message"><div class="bubble" id="o1"></div></div></div></li>' +
      '<li class="tn bubble-first"><div class="me"><div class="owner-message"><div class="bubble" id="o2"></div></div></div><div class="ra"><div class="ra-body">' +
      '<div data-seq="1"><div class="chat-message"><div class="ans-line"><div class="ans" id="r1"></div></div></div></div>' +
      '<div data-seq="2"><div class="chat-message"><div class="ans-line"><div class="ans" id="r2"></div></div><div class="rich-block"></div><div class="ans-line"><div class="ans" id="r3"></div></div></div></div>' +
      '</div></div></li></ol>';
    const corners = (id: string): string[] => joined.filter(rule => !rule.selectors.includes("> .ra > .ra-body >") && document.getElementById(id)!.matches(rule.selectors)).map(rule => rule.body.trim().split("-radius")[0]!.replace("border-", "")).sort();
    expect(corners("o1")).toEqual(["end-end"]);
    expect(corners("o2")).toEqual(["start-end"]);
    expect(corners("r1")).toEqual(["end-start"]);
    expect(corners("r2")).toEqual(["start-start"]);
    expect(corners("r3")).toEqual([]);
    document.body.replaceChildren();
  });
  test("a task's box is drawn in the bubble's colours, and the divider takes them too", () => {
    expect(rich).toMatch(/\.message-task input \{ appearance: none;/);
    expect(rich).toContain(".owner-message .message-task:not(.rich-block *) input:checked::after { border-color: var(--bubble); }");
    expect(rich).toContain(".owner-message .message-text hr:not(.rich-block *) { color: inherit;");
  });
});

test("neutral message surfaces have a visible lightness step and readable text in both themes", () => {
  type Surfaces = Record<"owner" | "reply", { deltaL: number; words: number }>;
  const palette = JSON.parse(execFileSync(process.execPath, ["scripts/check-palette.mjs"], { encoding: "utf8" })) as
    Record<"light" | "dark", { contrast: { chatSurfaces: Surfaces } }>;
  for (const kind of ["owner", "reply"] as const) {
    expect(palette.dark.contrast.chatSurfaces[kind].deltaL).toBeGreaterThanOrEqual(8);
    expect(palette.light.contrast.chatSurfaces[kind].deltaL).toBeLessThan(0);
    for (const theme of ["light", "dark"] as const) {
      expect(palette[theme].contrast.chatSurfaces[kind].words).toBeGreaterThanOrEqual(4.5);
    }
  }
});
