import { RAPHAEL_SLIME } from "./raphael";
import { slimeColorOf } from "./slime";
const channels = (hex: string): number[] => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));
const hexOf = (rgb: number[]): string => `#${rgb.map(value => value.toString(16).padStart(2, "0")).join("")}`;
const linear = (value: number): number => value / 255 <= 0.03928 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4;
const luminance = (rgb: number[]): number => 0.2126 * linear(rgb[0]!) + 0.7152 * linear(rgb[1]!) + 0.0722 * linear(rgb[2]!);
const contrast = (a: number[], b: number[]): number => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high! + 0.05) / (low! + 0.05);
};
const WHITE = [255, 255, 255];
const DARK_PANEL = [0x16, 0x16, 0x16];
const onWhite = (rgb: number[]): number => contrast(rgb, WHITE);

export const LIGHT_WORDS_RATIO = 3.4;

export function ownerBubble(color: string): { fill: string; words: "light" | "dark" } {
  let rgb = channels(color);
  if (onWhite(rgb) < 1.6) return { fill: hexOf(rgb), words: "dark" };
  while (onWhite(rgb) < LIGHT_WORDS_RATIO) rgb = rgb.map(value => Math.round(value * 0.97));
  return { fill: hexOf(rgb), words: "light" };
}

export const memberColor = (member: { id: number; avatar?: string | null }): string =>
  slimeColorOf(member.id === 0 ? { id: 0, avatar: RAPHAEL_SLIME } : member);

export function cardFloatInk(fill: string): { ink: string; maxMix: number } {
  const light = luminance(channels(fill));
  const darkInk = (light + 0.05) / 0.05 >= 1.05 / (light + 0.05);
  const limit = darkInk ? (light - (4.5 * 0.05 - 0.05)) / light : (1.05 / 4.5 - 0.05 - light) / (1 - light);
  return { ink: hexOf(darkInk ? [0, 0, 0] : WHITE), maxMix: limit * 0.9 };
}

export function memberAccent(color: string): string {
  const { light, dark } = accentPair(color);
  return `light-dark(${hexOf(light)}, ${hexOf(dark)})`;
}

function accentPair(color: string): { light: number[]; dark: number[] } {
  let light = channels(color), dark = channels(color);
  while (contrast(light, WHITE) < 3) light = light.map(value => Math.round(value * 0.97));
  while (contrast(dark, DARK_PANEL) < 3) dark = dark.map(value => Math.round(value + (255 - value) * 0.06));
  return { light, dark };
}

export function memberSwitch(color: string): { track: string; knob: string } {
  const bubble = ownerBubble(color), { dark } = accentPair(color);
  const knobLight = bubble.words === "light" ? "var(--on-tint-light)" : "var(--on-tint-dark)";
  const knobDark = contrast(dark, WHITE) >= 3 ? "var(--on-tint-light)" : "var(--on-tint-dark)";
  return { track: `light-dark(${bubble.fill}, ${hexOf(dark)})`, knob: `light-dark(${knobLight}, ${knobDark})` };
}

export const nameAccent = (member: { id: number; avatar?: string | null }): string => memberAccent(memberColor(member));
