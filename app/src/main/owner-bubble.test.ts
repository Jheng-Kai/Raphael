// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { esc } from "./ui";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LIGHT_WORDS_RATIO, memberAccent, memberColor, memberSwitch, nameAccent, ownerBubble } from "./owner-bubble";
import { RAPHAEL_COLOR, slimeCharactersHTML, slimeColorOf } from "./slime";

const WORDS = { light: "#ffffff", dark: "#0a0a0a" };
const channel = (value: number): number => value / 255 <= 0.03928 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4;
const light = (hex: string): number => [1, 3, 5].reduce((sum, at, i) => sum + [0.2126, 0.7152, 0.0722][i]! * channel(parseInt(hex.slice(at, at + 2), 16)), 0);
const ratio = (a: string, b: string): number => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);

function everySlime(): string[] {
  const host = document.createElement("div");
  host.innerHTML = slimeCharactersHTML(null, esc);
  const characters = [...host.querySelectorAll<HTMLElement>("button")].map(button => slimeColorOf({ id: 1, avatar: `slime:${button.dataset.slimeCharacter}` }));
  return [...characters, ...new Set(Array.from({ length: 40 }, (_, id) => slimeColorOf({ id })))];
}

test("every character and colour makes a bubble whose words read", () => {
  const colours = everySlime();
  expect(colours.length).toBeGreaterThan(20);
  for (const colour of colours) {
    const { fill, words } = ownerBubble(colour);
    expect(ratio(fill, WORDS[words]), `${colour} as ${fill} with ${words} words`).toBeGreaterThanOrEqual(words === "light" ? LIGHT_WORDS_RATIO : 4.5);
  }
});

test("Raphael's colour is its first blue slime's everywhere: its bubble, its controls and its name", () => {
  expect(memberColor({ id: 0 })).toBe(RAPHAEL_COLOR);
  expect(ownerBubble(memberColor({ id: 0 }))).toEqual(ownerBubble(slimeColorOf({ id: 3, avatar: "slime:blue-plain" })));
  expect(ownerBubble(memberColor({ id: 0 })).words).toBe("light");
  expect(nameAccent({ id: 0 })).toBe(memberAccent(RAPHAEL_COLOR));
});

test("words are white on a shade darkened only to 3.4:1, a nearly white slime keeps dark words", () => {
  expect(ownerBubble("#2F4A80")).toEqual({ fill: "#2f4a80", words: "light" });
  for (const colour of ["#14C370", "#5AB4E8", "#F69412"]) {
    const bubble = ownerBubble(colour);
    expect(bubble.words, colour).toBe("light");
    expect(ratio(bubble.fill, WORDS.light), colour).toBeLessThan(3.8);
  }
  expect(ownerBubble("#D5D9D6")).toEqual({ fill: "#d5d9d6", words: "dark" });
});

test("two members of different colours never share a bubble", () => {
  const fills = ["#1884FC", "#FC2C3E", "#14C370", "#905AFB"].map(colour => ownerBubble(colour).fill);
  expect(new Set(fills).size).toBe(fills.length);
});

test("every character and colour marks send, stop and its computer at 3:1 on both themes' panels", () => {
  for (const colour of everySlime()) {
    const [, onLight, onDark] = memberAccent(colour).match(/^light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\)$/)!;
    expect(ratio(onLight!, "#ffffff"), `${colour} on white as ${onLight}`).toBeGreaterThanOrEqual(3);
    expect(ratio(onDark!, "#161616"), `${colour} on black as ${onDark}`).toBeGreaterThanOrEqual(3);
  }
  expect(memberAccent("#7c3aed")).toBe("light-dark(#7c3aed, #7c3aed)");
});

test("a switch that is on wears the bubble's pair, lifted on black only where that fill would sink into the panel", () => {
  const KNOB = { "var(--on-tint-light)": "#ffffff", "var(--on-tint-dark)": "#0a0a0a" } as Record<string, string>;
  const lifted = new Set<string>();
  for (const colour of everySlime()) {
    const { track, knob } = memberSwitch(colour), bubble = ownerBubble(colour);
    const [, onLight, onDark] = track.match(/^light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\)$/)!;
    expect(onLight, colour).toBe(bubble.fill);
    if (onDark !== bubble.fill) lifted.add(colour);
    expect(ratio(onDark!, "#161616"), `${colour} track on the black panel`).toBeGreaterThanOrEqual(3);
    expect(knob, colour).toBe(`var(--on-tint-${bubble.words})`);
    for (const on of [onLight!, onDark!]) expect(ratio(KNOB[knob]!, on), `${colour} knob on ${on}`).toBeGreaterThanOrEqual(3);
  }
  for (const colour of lifted) expect(ratio(ownerBubble(colour).fill, "#161616"), colour).toBeLessThan(3);
  expect(memberSwitch("#FFC83C")).toEqual({ track: "light-dark(#ffc83c, #ffc83c)", knob: "var(--on-tint-dark)" });
  expect(memberSwitch("#D5D9D6").knob).toBe("var(--on-tint-dark)");
  expect(memberSwitch("#905AFB").knob).toBe("var(--on-tint-light)");
  const raphael = ownerBubble(RAPHAEL_COLOR).fill;
  expect(memberSwitch(memberColor({ id: 0 }))).toEqual({ track: `light-dark(${raphael}, ${raphael})`, knob: "var(--on-tint-light)" });
});

test("only a member's panel and settings page wear the colour on switches, the rest of the app keeps its own", () => {
  const css = readFileSync(join(__dirname, "styles.css"), "utf8");
  expect(css).toContain('[data-member-switch] .tg[aria-checked="true"] { background: var(--member-switch); }');
  expect(css).toContain('[data-member-switch] .tg[aria-checked="true"]::after { background: var(--member-knob); }');
  const source = readFileSync(join(__dirname, "pages", "agent.ts"), "utf8");
  expect(source).toContain("for (const place of [members.details, members.settings.el]) {");
  expect(source).toContain('"--member-knob": knob');
  expect(source).toContain("if (place.style.getPropertyValue(name) !== value) place.style.setProperty(name, value);");
  for (const file of ["owner-settings.ts", "member-store.ts"]) expect(readFileSync(join(__dirname, file), "utf8"), file).not.toContain("memberSwitch");
});

test("under the pointer the round button in a member's colour is a step lighter in dark, darker in light, one more while pressed, and its sign still reads", () => {
  const css = readFileSync("src/main/agent.css", "utf8").replace(/\r\n/g, "\n");
  const mixed = (name: string): number => Number(css.match(new RegExp(`--${name}: color-mix\\(in srgb, var\\(--member-bubble\\) (\\d+)%, light-dark\\(var\\(--on-tint-dark\\), var\\(--on-tint-light\\)\\)\\);`))![1]);
  const hover = mixed("round-hover"), press = mixed("round-press");
  expect(press).toBeLessThan(hover);
  expect(css).toContain(".composer .cmp-bar .cmp-pair .btn.task-action:is(:hover, :active, [aria-expanded=\"true\"]):not(:disabled) { background: var(--round-hover, var(--accent-hover));");
  expect(css).toContain(".composer .cmp-bar .cmp-pair .btn.task-action:active:not(:disabled) { background: var(--round-press, var(--accent-hover)); filter: var(--round-dim, brightness(0.9)); }");
  const mix = (fill: string, other: string, share: number): string => `#${[1, 3, 5].map(at => Math.round(parseInt(fill.slice(at, at + 2), 16) * share / 100 + parseInt(other.slice(at, at + 2), 16) * (1 - share / 100)).toString(16).padStart(2, "0")).join("")}`;
  const named = ["sky", "lavender", "coral", "tangerine", "ochre", "leaf", "teal", "ocean", "orchid", "charcoal", "ruby", "peach", "gold", "lime", "emerald", "cyan", "cobalt", "violet", "raspberry", "rose"].map(name => slimeColorOf({ id: 1, avatar: `slime:${name}` }));
  for (const colour of [...everySlime(), ...named]) {
    const { fill, words } = ownerBubble(colour);
    for (const toward of [WORDS.dark, WORDS.light]) for (const share of [hover, press]) {
      const under = mix(fill, toward, share);
      expect(under).not.toBe(fill);
      expect(ratio(under, WORDS[words]), `${colour} at ${share}% as ${under}`).toBeGreaterThanOrEqual(3);
    }
  }
});
