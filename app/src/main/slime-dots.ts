import { calm } from "./slime-eyes";
import { sample } from "./slime-motion";

export const DOTS = { wait: 400, shrink: 360, eyes: 90, marks: 150, lit: 630, round: 1300, grow: 320 } as const;
const GROWTH = [[0, 0.16], [65, 0.55], [130, 0.72], [165, 0.85], [260, 1], [290, 1.02], [DOTS.grow, 1]] as const;
const SOLID_MS = 65;
const BACK_MS = 130;
const COVERED_MS = 165;
const EYES_BACK_MS = 270;
const LIT_WIDTH = 0.19;
const WIDEST_DOT = 2.2;
const RISE = 2.7;
const TURNS = [2, 0, 1] as const;
const STEPS = 16;
const RESTING = sample("slime-pulse", 0);

const share = (value: number, from = 0, to = 1): number => Math.min(1, Math.max(0, (value - from) / (to - from)));
const mix = (from: number, to: number, amount: number): number => from + (to - from) * amount;
const reached = (name: string, amount: number): ReturnType<typeof sample> => sample(name, Math.min(amount, 0.99999));
const tall = (wide: number): number => wide * (1 + 0.683 * (1 - wide) ** 2);

function growthAt(ms: number): number {
  const next = Math.max(1, GROWTH.findIndex(([at]) => at >= ms));
  const [from, small] = GROWTH[next - 1]!, [to, large] = GROWTH[next]!;
  return mix(small, large, share(ms, from, to));
}

function litAt(age: number, turn: number): number {
  const { alpha } = sample("slime-pulse", Math.max(0, age - DOTS.lit - turn * DOTS.round / TURNS.length) / DOTS.round, "ease-in-out");
  return share(alpha[0]!, RESTING.alpha[0]!);
}

const dotSize = (lit: number): number => mix(RESTING.scale[0]!, 1, lit);
const dotShade = (lit: number): number => mix(RESTING.alpha[0]!, 1, lit);
const dotHeight = (lit: number): string => `0 calc(var(--rise) * ${-lit})`;

export type Shade = "dark" | "pale" | "";
export const dotsHTML = (shade: Shade): string => `<span class="slime-dots"${shade && ` data-shade="${shade}"`}><i></i><i></i><i></i></span>`;

const dotsOf = (svg: Element): HTMLElement | null => svg.parentElement!.querySelector(":scope > .slime-dots");

export function startDots(svg: Element, shade: Shade): void {
  dotsOf(svg)?.remove();
  svg.insertAdjacentHTML("beforebegin", dotsHTML(shade));
}

export function leaveDots(svg: SVGElement, age: number): void {
  const dots = dotsOf(svg), into = age - DOTS.wait;
  if (!dots) return;
  if (into <= 0 || calm() || typeof svg.animate !== "function") { dots.remove(); return; }
  const settled = into >= DOTS.shrink, lit = TURNS.map(turn => litAt(age, turn)), body = reached("slime-shrink", into / DOTS.shrink);
  const wide = settled ? LIT_WIDTH * dotSize(lit[1]!) : body.scale[0]!;
  const raised = settled ? lit[1]! : -body.translate[1]! / RISE;
  let from = 0;
  while (growthAt(from) < wide) from++;
  const play = (part: Element, look: (ms: number) => Keyframe, until: number = DOTS.grow): Animation => part.animate(
    Array.from({ length: STEPS + 1 }, (_, step) => look(mix(from, until, step / STEPS))), until - from);
  const solid = (ms: number): number => share(ms, from, from + SOLID_MS), lowered = (ms: number): number => raised * (1 - share(ms, from, from + BACK_MS));
  play(svg, ms => ({ translate: `0 ${-RISE * lowered(ms)}%`, scale: `${growthAt(ms)} ${tall(growthAt(ms))}`, opacity: mix(body.alpha[0]!, 1, solid(ms)) }));
  for (const shape of svg.querySelectorAll(".slime-shape")) play(shape, ms => {
    const { translate, scale, alpha } = reached("slime-eyes-away", Math.min(into / DOTS.eyes, (1 - share(ms, BACK_MS, EYES_BACK_MS)) ** 2));
    return { translate: `${translate[0]}px 0`, scale: scale.join(" "), opacity: alpha[0] };
  });
  for (const part of svg.querySelectorAll(".slime-back, .slime-marks"))
    play(part, ms => ({ opacity: Math.max(1 - share(into / DOTS.marks), share(ms, BACK_MS, DOTS.grow)) }));
  if (from >= COVERED_MS) { dots.remove(); return; }
  dots.style.setProperty("--slime-since", svg.parentElement!.style.getPropertyValue("--slime-since") || "0ms");
  for (const side of [0, 2]) play(dots.children[side]!, ms => {
    const left = lit[side]! * (1 - solid(ms));
    return { translate: dotHeight(left), scale: String(dotSize(left)), opacity: dotShade(left) };
  }, COVERED_MS);
  const middle = settled ? dotShade(lit[1]!) : 1;
  play(dots.children[1]!, ms => ({ translate: dotHeight(lowered(ms)), scale: String(Math.min(WIDEST_DOT, growthAt(ms) / LIT_WIDTH)), opacity: mix(middle, 1, solid(ms)) }), COVERED_MS)
    .onfinish = () => dots.remove();
}
