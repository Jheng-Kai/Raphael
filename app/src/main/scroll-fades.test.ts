import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const css = readdirSync(__dirname).filter(file => file.endsWith(".css")).map(file =>
  readFileSync(join(__dirname, file), "utf8").replace(/\r\n/g, "\n")).join("\n");
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({selector: selector.trim(), body}));
const property = (body: string, key: string) => body.match(new RegExp('(?:^|;)\\s*' + key + ':\\s*([^;]+)'))?.[1];
const bodyOf = (selector: string) => rules.filter(rule => rule.selector === selector).map(rule => rule.body).join(" ");
const spacing = new Map([...css.matchAll(/(--sp-\d+): (\d+)px/g)].map(([, name, size]) => [`var(${name})`, Number(size)]));
const reserves = (fade: string) => (room?: string) => room === fade || (spacing.get(room ?? "") ?? 0) >= (spacing.get(fade) ?? Infinity);

test("each scrolling mask reserves its full fade in the direction of focus travel", () => {
  const checked = new Set<string>();
  for (const {selector, body} of rules) {
    const mask = property(body, "mask-image");
    if (!mask || mask === "none" || selector === "[data-expandable].is-clipped .message-text") continue;
    if (property(body, "overflow") === "hidden" && property(body, "pointer-events") === "none") continue;
    checked.add(selector);
    const base = selector.replace(/\[data-under\]$/, "").replace(/^.*\[data-scrolled\] > /, "");
    const padding = bodyOf(base);
    if (mask === "var(--ends)") {
      expect(property(padding, "scroll-padding-block"), selector).toBe("var(--fade)");
      expect(property(bodyOf(".mb-dialog.model-chooser [data-under]"), "--ends")).toContain("var(--text) var(--fade), var(--text) calc(100% - var(--fade))");
      continue;
    }
    const inline = mask.startsWith("linear-gradient(to right");
    const axis = inline ? "inline" : "block";
    const values = property(padding, "scroll-padding-" + axis)?.match(/var\([^)]+\)|[\d.]+px/g) ?? [];
    const start = property(padding, "scroll-padding-" + (inline ? "inline-start" : "top")) ?? values[0];
    const end = property(padding, "scroll-padding-" + (inline ? "inline-end" : "bottom")) ?? values[values.length - 1];
    if (selector === ".ra-scroll") {
      expect(property(bodyOf(".mb-chat .ra-scroll"), "scroll-padding-top")).toContain("var(--ra-lead-fade)");
      expect(end).toBe("calc(var(--ra-dock, 0px) + var(--sp-2))");
      expect(mask).toBe("linear-gradient(to bottom, transparent var(--ra-lead-from, 0px), var(--text) var(--ra-lead-fade))");
      continue;
    }
    const first = mask.match(/var\(--text\) (var\([^)]+\)|[\d.]+px)/)?.[1];
    const last = mask.match(/var\(--text\) calc\(100% - (var\([^)]+\)|[\d.]+px)\)/)?.[1];
    expect(first || last, selector).toBeTruthy();
    if (first) expect(mask.includes("to top,") ? end : start, selector).toSatisfy(reserves(first));
    if (last) expect(end, selector).toSatisfy(reserves(last));
  }
  for (const selector of [".ms-pane[data-scrolled] > .ms-scroll", ".mb-det[data-scrolled] > .mb-det-scroll",
    ".peer-scroll", ".rv-dialog .mb-dlg-body", ".bgq-list", ".mc-pane", ".room-side-scroll"]) expect(checked.has(selector), selector).toBe(true);
  expect([...checked].some(selector => selector.includes(".template-preview"))).toBe(true);
});
