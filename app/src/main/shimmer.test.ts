// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { SWEEP_MS, mountShimmers } from "./shimmer";
import { livePresenceHTML } from "./timeline";

const css = readFileSync(join(__dirname, "agent.css"), "utf8");
const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const rule = (selector: string): string => new RegExp(`\\n${escape(selector)} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";
const px = (text: string): number => Number(/^(-?[\d.]+)(?:px)?$/.exec(text.trim())![1]);
const travel = (name: string): [number, number] => {
  const [, from, to] = new RegExp(`@keyframes ${name} \\{ from \\{ transform: translateX\\(([^)]+)\\); \\} to \\{ transform: translateX\\(([^)]+)\\); \\} \\}`).exec(css)!;
  return [px(from!), px(to!)];
};
const timing = (declarations: string): { name: string; ms: number; easing: string; delay: string; count: string } => {
  const [, name, seconds, easing, delay, count] = /animation: ([\w-]+) ([\d.]+)s (\w+) (var\(--shimmer-at, 0ms\)) (\w+);/.exec(declarations)!;
  return { name: name!, ms: Number(seconds) * 1000, easing: easing!, delay: delay!, count: count! };
};
const insetRight = (declarations: string): number => px(/inset: 0 (-?[\d.]+px) 0 0;/.exec(declarations)![1]!);

function drawn(words: string): HTMLElement {
  document.body.innerHTML = livePresenceHTML({ face: () => `<i class="face"></i>` }, words);
  const label = document.querySelector<HTMLElement>(".live-action")!;
  mountShimmers(document.body);
  return label;
}

afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = ""; });

test("a moving light passes over the live line's words as over a running step's words, and the words stay the words (R-UI-200)", () => {
  const label = drawn("Reading the files");
  expect(label.matches(".live-action.shimmer")).toBe(true);
  const mask = label.querySelector<HTMLElement>(":scope > .shimmer-mask")!;
  expect(mask.getAttribute("aria-hidden")).toBe("true");
  const copy = mask.querySelector<HTMLElement>(":scope > .shimmer-band > .shimmer-copy")!;
  expect([copy.dataset.words, copy.textContent, label.textContent]).toEqual(["Reading the files", "", "Reading the files"]);
  expect(rule(".shimmer-copy::before")).toContain("content: attr(data-words);");
});

test("the light stands where the clock says, so a line drawn again or a line drawn later shows it in the same place", () => {
  for (const now of [0, 1, 999.5, SWEEP_MS, SWEEP_MS * 7 + 1234.25, 86_400_000 + 17]) {
    vi.spyOn(performance, "now").mockReturnValue(now);
    const delay = parseFloat(drawn("Writing").querySelector<HTMLElement>(".shimmer-mask")!.style.getPropertyValue("--shimmer-at"));
    expect(delay).toBeLessThanOrEqual(0);
    expect(-delay).toBeLessThan(SWEEP_MS);
    expect((now + delay) % SWEEP_MS).toBeCloseTo(0, 6);
  }
});

test("a light is set to the clock when it is drawn and again whenever the browser starts it, so drawing a line again or showing it later never moves the light", () => {
  const started: { startTime: number | null; effect: { getTiming: () => { delay: number } } }[] = [];
  const animate = () => started.splice(0, started.length, ...[-700, -700].map(delay => ({ startTime: null as number | null, effect: { getTiming: () => ({ delay }) } })));
  animate();
  Object.defineProperty(HTMLElement.prototype, "getAnimations", { configurable: true, value: () => started });
  try {
    const mask = drawn("Reading").querySelector<HTMLElement>(".shimmer-mask")!;
    expect(started.map(animation => animation.startTime)).toEqual([700, 700]);
    animate();
    mask.querySelector(".shimmer-band")!.dispatchEvent(new Event("animationstart", { bubbles: true }));
    expect(started.map(animation => animation.startTime)).toEqual([700, 700]);
  } finally { delete (HTMLElement.prototype as { getAnimations?: unknown }).getAnimations; }
});

test("words that change keep the same light, and the light's copy of the words follows at once", () => {
  const label = drawn("Reading a.py");
  const mask = label.querySelector(".shimmer-mask"), copy = label.querySelector<HTMLElement>(".shimmer-copy")!;
  (label.firstChild as Text).textContent = "找共用主題函式 buildAppTheme 定義在哪個檔案";
  mountShimmers(label);
  expect(label.querySelector(".shimmer-mask")).toBe(mask);
  expect(copy.dataset.words).toBe("找共用主題函式 buildAppTheme 定義在哪個檔案");
  label.textContent = "";
  mountShimmers(label);
  expect(label.querySelectorAll(".shimmer-mask")).toHaveLength(1);
  expect(label.querySelector<HTMLElement>(".shimmer-copy")!.dataset.words).toBe("");
});

test("the light's place never depends on how long the words are: it moves in pixels, at one slow pace, and lights every letter once a sweep", () => {
  const band = rule(".shimmer-band"), copy = rule(".shimmer-copy");
  const [bandFrom, bandTo] = travel(timing(band).name), [copyFrom, copyTo] = travel(timing(copy).name);
  const tile = px(/\/ ([\d.]+px) 100% repeat-x;/.exec(band)![1]!);
  expect(band + copy).not.toMatch(/translate[^;]*%/);
  for (const declarations of [band, copy]) expect({ ...timing(declarations), name: "" }).toEqual({ name: "", ms: SWEEP_MS, easing: "linear", delay: "var(--shimmer-at, 0ms)", count: "infinite" });
  expect(bandTo - bandFrom).toBe(tile);
  expect([insetRight(band), insetRight(copy)]).toEqual([-tile, tile]);
  const pace = tile / (SWEEP_MS / 1000);
  expect(pace).toBeGreaterThanOrEqual(120);
  expect(pace).toBeLessThanOrEqual(200);
  for (let step = 0; step <= 100; step++) {
    const p = step / 100, shift = bandFrom + (bandTo - bandFrom) * p;
    expect(shift + copyFrom + (copyTo - copyFrom) * p).toBeCloseTo(0, 9);
  }
  for (const width of [0, 1, 13, 52, 128, 304, 305, 640, 1000, 4000]) {
    const lit = new Set<number>();
    for (let step = 0; step < 4000; step++) {
      const shift = bandFrom + (bandTo - bandFrom) * (step / 4000);
      for (let k = -1; k * tile + shift <= width + tile; k++) {
        const centre = shift + tile / 2 + k * tile;
        if (centre >= 0 && centre < width) lit.add(Math.floor(centre));
      }
    }
    expect(lit.size).toBe(Math.ceil(width));
  }
});

test("short words are not left without a light: the same light comes back twice as often, in step with the clock of every other light", () => {
  const short = /\n@container light \(width <= (\d+)px\) \{\n([\s\S]*?)\n\}/.exec(css)!, widest = Number(short[1]);
  const inside = (selector: string): string => new RegExp(`${escape(selector)} \\{([^}]*)\\}`).exec(short[2]!)![1]!;
  expect(rule(".shimmer-mask")).toContain("container: light / inline-size;");
  const band = inside(".shimmer-band"), copy = inside(".shimmer-copy");
  const tile = px(/mask-size: ([\d.]+px) 100%;/.exec(band)![1]!), shift = px(/mask-position: ([\d.]+px) 0;/.exec(band)![1]!);
  const long = px(/\/ ([\d.]+px) 100% repeat-x;/.exec(rule(".shimmer-band"))![1]!);
  expect([insetRight(band), insetRight(copy)]).toEqual([-tile, tile]);
  expect([travel("ra-shimmer-short"), travel("ra-shimmer-copy-short")]).toEqual([[-tile, 0], [tile, 0]]);
  for (const declarations of [band, copy]) expect(declarations).toContain(`animation-duration: ${SWEEP_MS * tile / long / 1000}s;`);
  expect([/animation-name: ([\w-]+);/.exec(band)![1], /animation-name: ([\w-]+);/.exec(copy)![1]]).toEqual(["ra-shimmer-short", "ra-shimmer-copy-short"]);
  const wrap = (value: number, by: number): number => ((value % by) + by) % by;
  for (let now = 0; now < SWEEP_MS; now += 50) {
    const far = long * (now / SWEEP_MS) - long / 2, near = tile * wrap(now * long / (SWEEP_MS * tile), 1) - tile + shift + tile / 2;
    expect(wrap(far - near + 1e-6, tile)).toBeCloseTo(0, 4);
  }
  expect(widest).toBeGreaterThanOrEqual(tile);
  expect(tile - 112).toBeLessThan(100);
});

test("the light's copy is laid out as the words are: the same box, cut short or wrapped the same way, at the words' full colour over dimmed words, and in the strongest text colour on the live line and a step", () => {
  const copy = rule(".shimmer-copy");
  expect(rule(".shimmer-mask")).toContain("inset: 0;");
  expect(copy).toContain("overflow: hidden; text-overflow: ellipsis;");
  expect(copy).toContain("-webkit-text-fill-color: currentColor;");
  expect(rule(":is(.live-action, .step-t) .shimmer-copy")).toBe(" -webkit-text-fill-color: var(--text); ");
  expect(copy).not.toMatch(/font|white-space|line-height|letter-spacing|padding/);
  expect(rule(".shimmer")).toContain("-webkit-text-fill-color: var(--shimmer-dim);");
});

test("dimmed words under a light stay readable on every surface of both themes (R-UI-52)", () => {
  const tokens = readFileSync(join(__dirname, "styles.css"), "utf8");
  const shareIn = (selector: string): number => Number(/--shimmer-dim: color-mix\(in srgb, currentColor (\d+)%, transparent\);/.exec(rule(selector))![1]) / 100;
  const block = (selector: string): string => new RegExp(`\\n${escape(selector)} \\{([\\s\\S]*?)\\r?\\n\\}`).exec(tokens)![1]!;
  const hex = (declarations: string, name: string): number[] => {
    const [, value, alias] = new RegExp(`--${name}: (?:#([0-9a-f]{6})|var\\(--([a-z-]+)\\));`).exec(declarations)!;
    if (!value) return hex(declarations, alias!);
    return [0, 2, 4].map(at => parseInt(value.slice(at, at + 2), 16));
  };
  const lightness = (rgb: number[]): number => rgb.map(c => c / 255).map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i]!, 0);
  for (const theme of [":root", ':root[data-theme="dark"]']) {
    const declarations = block(theme), share = shareIn(theme === ":root" ? ':root:not([data-theme="dark"]) .shimmer' : ".shimmer");
    for (const surface of ["content", "panel", "side", "surface-2", "hover"]) for (const [words, mix] of [["text-2", share], ["text-3", share], ["text", 1]] as const) {
      const under = hex(declarations, surface), painted = hex(declarations, words).map((c, i) => mix * c + (1 - mix) * under[i]!);
      const [high, low] = [lightness(painted), lightness(under)].sort((a, b) => b - a);
      expect((high! + 0.05) / (low! + 0.05), `${theme} --${words} at ${mix} on --${surface}`).toBeGreaterThanOrEqual(3);
    }
  }
});

test("reduced motion shows no light, and the live line's words plain", () => {
  const reduced = [...css.matchAll(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/g)].map(match => match[1]).join("\n");
  expect(reduced).toContain(".shimmer-mask { display: none; }");
  expect(reduced).toContain(".live-action.shimmer { -webkit-text-fill-color: currentColor; }");
});
