// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { faceHTML } from "./members";
import { CEL_COLUMNS, LOOPS, celCount, celPlace, eyeLaps, loopState } from "./slime-motion";
import { DOTS } from "./slime-dots";
import { EYES, changeEyes, eyesHTML, gazeToward, lookAgain } from "./slime-eyes";
import { litRows } from "./lit-row";
import { crownedId, crownPrimary } from "./crown";
import { catalogs, getLocale, setLocale } from "./i18n";
import { defaultSlimeAvatar, followSlimeRoster, isDark, handOver, isSlimeAvatar, newMemberSlime, parseSlime, pickSlime, seasonalHat, setSlimeState, showSlime, SLIME_GROUPS, slimeCharactersHTML, slimeFaceHTML, slimeGroupName, slimeGroupOf, slimeGroupSwatch, slimePickerHTML, slimeSVG, type SlimeState } from "./slime";
import type { Slime, SlimeCharacter, SlimeGroup } from "./slime";

const css = readFileSync(resolve(__dirname, "slime.css"), "utf8").replace(/\r\n/g, "\n");
const keyframes = css.split("@keyframes ").slice(1).map(chunk => {
  let depth = 0, end = 0;
  for (; end < chunk.length; end++) {
    if (chunk[end] === "{") depth++;
    else if (chunk[end] === "}" && --depth === 0) break;
  }
  return { name: chunk.slice(0, chunk.indexOf(" ")), body: chunk.slice(0, end) };
});

const stateIn = (el: Element): string | undefined => el.querySelector<SVGElement>("svg.slime")?.dataset.state;
const plain = { now: new Date(2026, 5, 1), moving: true }, witch = { now: new Date(2026, 9, 31) };
const same = (text: string): string => text;

const catalogPicker = document.createElement("div");
catalogPicker.className = "menu";
catalogPicker.innerHTML = slimePickerHTML(null, same);
const catalogButtons = [...catalogPicker.querySelectorAll<HTMLElement>("[data-slime-character]")];
const catalogIds = catalogButtons.map(button => button.dataset.slimeCharacter as SlimeCharacter);
const originalIds = ["blue-plain", "horn-lavender", "streaks-charcoal", "horns-red", "small-horns-pink", "horn-sash-blue", "mustache-gray", "goggles-green", "cap-green", "bowtie-green", "tuft-pink", "horns-blue", "wolf-star", "frill-periwinkle", "tusks-tan", "sprout-mint", "headband-brown", "mask-cornflower", "collar-indigo", "sash-crimson", "bowtie-pearl", "bowtie-purple", "necktie-amber", "wings-yellow"];
const archetypeIds = ["oni-red", "oni-indigo", "kijin-ivory", "demon-wings", "demon-tail", "dragon-storm", "dragon-ember", "dragon-ice", "fairy-wings", "fairy-flower", "beast-fangs", "beast-mane", "knight-helm", "knight-plume", "paladin", "ranger-hood", "archer-feather", "mage-star", "sage-scroll", "alchemist-flask", "maid-apron", "butler-silver", "witch-moon", "wizard-cap", "golem-stone", "phoenix-feather", "cat-ears", "dog-ears", "rabbit-ears", "fox-ears", "bear-ears", "panda", "frog", "axolotl", "bee", "penguin", "turtle", "octopus", "fire", "water", "earth", "wind", "snow", "thunder", "rainbow", "cloud", "cherry-blossom", "autumn-leaf", "pumpkin", "strawberry", "lemon", "mushroom", "chef-hat", "gardener", "artist", "medic", "sailor", "astronaut", "detective", "mechanic", "ribbon-bell", "parcel", "candle", "music-note"];
const catalogStates: SlimeState[] = ["idle", "thinking", "working", "searching", "computer", "waiting", "blocked", "done", "error", "sleeping", "arriving"];
const groupIds = ["black", "brown", "red", "orange", "yellow", "green", "teal", "blue", "purple", "pink", "gray"] as const;
const inGroup = (group: string): string[] => [...catalogPicker.querySelectorAll<HTMLElement>(`[data-slime-group="${group}"] [data-slime-character]`)].map(button => button.dataset.slimeCharacter!);

test("the picker is eleven colours, each with characters of its own, and no plain colour (R-SLIME-PICK-01)", () => {
  const groups = [...catalogPicker.querySelectorAll<HTMLElement>("[data-slime-group]")];
  expect(groups.map(group => group.dataset.slimeGroup)).toEqual(groupIds);
  expect(SLIME_GROUPS).toEqual(groupIds);
  for (const group of groups) expect(group.querySelectorAll('[role="menuitem"]').length, group.dataset.slimeGroup).toBeGreaterThan(0);
  expect(catalogPicker.querySelector("[data-slime-color]")).toBeNull();
  for (const group of groupIds) for (const id of inGroup(group)) expect(slimeGroupOf(`slime:${id}`), id).toBe(group);
  const ungrouped = document.createElement("div");
  ungrouped.innerHTML = slimeCharactersHTML(null, same);
  expect([...catalogIds].sort()).toEqual([...ungrouped.querySelectorAll<HTMLElement>("[data-slime-character]")].map(button => button.dataset.slimeCharacter!).sort());
  for (const [index, group] of groups.entries()) {
    expect(group.getAttribute("role")).toBe("tabpanel");
    expect(group.getAttribute("aria-labelledby")).toBe(`slime-tab-${groupIds[index]!}`);
    expect(group.querySelector("h1, h2, h3, h4")).toBeNull();
    expect(slimeGroupSwatch(groupIds[index]!)).toMatch(/^#[0-9A-F]{6}$/);
    for (const [locale, messages] of Object.entries(catalogs)) {
      const label = (messages as Record<string, string>)[`slime.family.${groupIds[index]!}`]!;
      expect(label.trim(), `${locale}:${groupIds[index]}`).not.toBe("");
      expect(label).not.toMatch(/�|\?{2,}|^slime\./);
    }
  }
  expect(pickSlime(groups[0]!)).toBeNull();
});

test("the picker still offers every face earlier builds offered, each once, the first set at the head of each colour in its own order", () => {
  expect(new Set(catalogIds).size).toBe(catalogIds.length);
  for (const id of [...originalIds, ...archetypeIds]) expect(catalogIds, id).toContain(id);
  for (const group of groupIds) {
    const ids = inGroup(group), firsts = originalIds.filter(id => ids.includes(id));
    expect(ids.slice(0, firsts.length), group).toEqual(firsts);
  }
});

test("a member without a face of its own still wears a plain colour, and the picker opens on the colour nearest it with nothing marked", () => {
  const plainFaces = [...new Set(Array.from({ length: 40 }, (_, id) => defaultSlimeAvatar(id)))];
  expect(plainFaces.length).toBeGreaterThanOrEqual(19);
  for (const avatar of plainFaces) {
    expect(parseSlime(avatar)).toEqual({ color: avatar.slice("slime:color:".length) });
    const host = document.createElement("div");
    host.innerHTML = slimePickerHTML(avatar, same);
    expect(host.querySelector('[aria-pressed="true"]'), avatar).toBeNull();
    expect(host.querySelector<HTMLElement>("[data-slime-group][data-active]")!.dataset.slimeGroup, avatar).toBe(slimeGroupOf(avatar));
  }
  expect(slimeGroupOf("slime:color:sky")).toBe("blue");
  expect(slimeGroupOf("slime:color:charcoal")).toBe("gray");
  expect(slimeGroupOf("preset:old")).toBe("black");
});

test.each(Object.entries({ azure: "sky", mint: "teal", sunny: "ochre", coral: "coral", rose: "orchid", lilac: "lavender", slate: "charcoal", fox: "tangerine", sprout: "leaf", crown: "ochre" }))("legacy colour alias %s keeps its original meaning", (alias, color) => {
  expect(parseSlime(`slime:${alias}`)).toEqual({ color });
});

test("a new member in the maker starts from a character, one colour further on for each member already there", () => {
  const starts = Array.from({ length: 22 }, (_, count) => newMemberSlime(count));
  expect(starts.slice(0, 11).map(avatar => slimeGroupOf(avatar))).toEqual(groupIds);
  expect(starts.every(avatar => catalogIds.includes(avatar.slice("slime:".length) as SlimeCharacter))).toBe(true);
  expect(new Set(starts).size).toBe(22);
});

test("a slime has no name: no tooltip, and a screen reader hears its colour and its place", () => {
  const previous = getLocale();
  const host = document.createElement("div");
  try {
    for (const locale of Object.keys(catalogs)) {
      setLocale(locale);
      host.innerHTML = slimePickerHTML(null, same);
      for (const group of host.querySelectorAll("[data-slime-group]")) {
        const names = [...group.querySelectorAll("[data-slime-character]")].map(button => {
          const name = button.getAttribute("aria-label") ?? "";
          expect(button.hasAttribute("title")).toBe(false);
          expect(name).toContain(slimeGroupName(group.getAttribute("data-slime-group") as SlimeGroup));
          expect(name.trim()).not.toBe("");
          expect(name).not.toMatch(/\uFFFD|\?{2,}|^slime\./);
          return name;
        });
        expect(new Set(names).size, `${locale}:${group.id}`).toBe(names.length);
      }
    }
  } finally {
    setLocale(previous);
  }
});

test.each(catalogIds)("every picker choice has a persistent round trip: %s", id => {
  const button = catalogButtons.find(button => button.dataset.slimeCharacter === id)!;
  const saved = pickSlime(button);
  expect(saved).toBe(`slime:${id}`);
  expect(parseSlime(saved)).toEqual({ character: id });
  expect(isSlimeAvatar(saved)).toBe(true);
  expect(button.getAttribute("aria-pressed")).toBe("true");
  expect(catalogPicker.querySelectorAll('[aria-pressed="true"]')).toHaveLength(1);
  for (const size of [20, 96]) expect(slimeFaceHTML({ id: 20000, avatar: saved }, size)).toContain(`--av:${size}px`);
});

test.each(catalogIds)("%s retains valid shared geometry in every state, with a crown and seasonal dates", id => {
  for (const state of catalogStates) {
    const markup = slimeSVG({ character: id }, { ...plain, state });
    expect(markup, `${id}:${state}`).not.toMatch(/NaN|Infinity|undefined|\bd="\s*"/);
    expect(markup, `${id}:${state}`).toContain('class="slime-body"');
    expect(markup, `${id}:${state}`).toContain('class="slime-eyes"');
    expect(markup, `${id}:${state}`).toContain('d="M 8 70 C 8 51 24 28 48 28');
  }
  const host = document.createElement("div");
  host.innerHTML = slimeSVG({ character: id }, plain);
  const marks = host.querySelector("svg.slime .slime-marks")!.innerHTML;
  for (const now of [witch.now, new Date(2026, 11, 24)]) {
    host.innerHTML = slimeSVG({ character: id }, { now });
    expect(host.querySelector("svg.slime .slime-marks")!.innerHTML).toBe(marks);
    const crowned = slimeSVG({ character: id }, { now, crown: true, state: "working" });
    expect(crowned).toContain('fill="#F6C141"');
    expect(crowned).not.toMatch(/NaN|Infinity|\bd="\s*"/);
  }
}, 30000);

test("no two characters share both their colour and their complete costume", () => {
  const signatures = new Map<string, string>();
  for (const id of catalogIds) {
    const host = document.createElement("div");
    host.innerHTML = slimeSVG({ character: id }, plain);
    const svg = host.querySelector<SVGElement>("svg.slime")!;
    const signature = [svg.style.getPropertyValue("--slime-color"), svg.querySelector(".slime-back")?.innerHTML ?? "", svg.querySelector(".slime-marks")!.innerHTML].join("|");
    expect(signatures.get(signature), id).toBeUndefined();
    signatures.set(signature, id);
    for (const mark of svg.querySelectorAll(".slime-marks, .slime-back")) {
      expect(mark.querySelector("text, image, linearGradient, radialGradient")).toBeNull();
    }
    const shapes = svg.querySelectorAll(":is(.slime-marks, .slime-back) :is(path, circle, rect)");
    if (id !== "blue-plain") expect(shapes.length, id).toBeGreaterThan(0);
  }
});

function crownPoints(html: string): [number, number][] {
  const host = document.createElement("div");
  host.innerHTML = html;
  const shape = host.querySelector(".slime-crown path")!;
  const numbers = shape.getAttribute("d")!.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
  return Array.from({ length: 7 }, (_, index) => [numbers[index * 2]!, numbers[index * 2 + 1]!]);
}
function bodyOutline(html: string): [number, number][] {
  const host = document.createElement("div");
  host.innerHTML = html;
  const n = host.querySelector(".slime-body")!.getAttribute("d")!.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
  const points: [number, number][] = [];
  for (let at = 2; at + 5 < n.length; at += 6) {
    const [x0, y0] = at === 2 ? [n[0]!, n[1]!] : [n[at - 2]!, n[at - 1]!];
    const [x1, y1, x2, y2, x3, y3] = n.slice(at, at + 6) as [number, number, number, number, number, number];
    for (let step = 0; step <= 60; step++) {
      const u = step / 60, v = 1 - u;
      points.push([v ** 3 * x0 + 3 * v * v * u * x1 + 3 * v * u * u * x2 + u ** 3 * x3, v ** 3 * y0 + 3 * v * v * u * y1 + 3 * v * u * u * y2 + u ** 3 * y3]);
    }
  }
  return points;
}
const crownSample = { ...plain, crown: true };

test("the primary member's slime wears the gold crown on its edge, in place of a season's hat; nobody else's does", () => {
  crownPrimary({ members: [{ id: 3 }, { id: 4 }], team_context: { primary_id: 3 } });
  const crowned = slimeFaceHTML({ id: 3, avatar: "slime:color:teal" }, 40), other = slimeFaceHTML({ id: 4, avatar: "slime:color:teal" }, 40);
  expect(crowned).toContain('fill="#F6C141"');
  expect(other).not.toContain("#F6C141");
  const tilt = (html: string): number => { const [left, , , , , , right] = crownPoints(html); return Math.round(Math.atan2(right![1] - left![1], right![0] - left![0]) * 180 / Math.PI); };
  expect(tilt(crowned)).toBe(30);
  expect(tilt(slimeSVG({ character: "horns-red" }, { ...plain, crown: true }))).toBe(0);
  expect(slimeSVG({ color: "teal" }, { ...witch, crown: true })).not.toContain("#554177");
  crownPrimary({ members: [{ id: 4 }], team_context: { primary_id: 9 } });
  expect(crownedId()).toBeNull();
  expect(faceHTML({ id: 0, name: "Raphael" }, 40)).not.toContain("#F6C141");
  expect(faceHTML({ id: 4, name: "x", avatar: "slime:color:teal" }, 40)).not.toContain("#F6C141");
});

test("the crown is one set of plain coordinates on every character, drawn once and never again in the dark rim", () => {
  for (const id of catalogIds) {
    for (const now of [plain.now, witch.now]) {
      const crowned = slimeSVG({ character: id }, { ...crownSample, now });
      const host = document.createElement("div");
      host.innerHTML = crowned;
      const svg = host.querySelector("svg.slime")!;
      expect(svg.querySelectorAll(".slime-crown"), id).toHaveLength(1);
      expect(svg.querySelectorAll('[fill="#F6C141"]'), id).toHaveLength(4);
      expect(svg.querySelector(".slime-rim .slime-crown, .slime-back .slime-crown"), id).toBeNull();
      expect(svg.querySelector(".slime-crown")!.matches("[transform]") || svg.querySelector(".slime-crown [transform]") !== null, id).toBe(false);
      expect(svg.querySelectorAll('.slime-rim [fill="#F6C141"]'), id).toHaveLength(0);
      expect(slimeSVG({ character: id }, { ...plain, now })).not.toContain("slime-crown");
    }
  }
  for (const slime of [{ character: "panda" as const }, { character: "headband-brown" as const }]) {
    const host = document.createElement("div");
    host.innerHTML = slimeSVG(slime, crownSample);
    expect(host.querySelector(".slime-rim"), JSON.stringify(slime)).not.toBeNull();
    expect(host.querySelectorAll(".slime-crown")).toHaveLength(1);
  }
});

test("the crown stands on the head of every character: its base on the outline of the dome, its points up and away from it", () => {
  const kinds: Slime[] = [...catalogIds.map(character => ({ character })), { color: "sky" }, { color: "charcoal" }];
  for (const slime of kinds) {
    const html = slimeSVG(slime, crownSample), label = JSON.stringify(slime);
    const points = crownPoints(html), outline = bodyOutline(html);
    const [left, , , , , , right] = points as [number, number][];
    const middle: [number, number] = [(left![0] + right![0]) / 2, (left![1] + right![1]) / 2];
    const gap = Math.min(...outline.map(([x, y]) => Math.hypot(x - middle[0], y - middle[1])));
    expect(gap, `${label} base ${middle.map(Math.round)} is ${gap.toFixed(1)} from the outline`).toBeLessThanOrEqual(3.5);
    expect(middle[1], label).toBeLessThan(50);
    for (const [x, y] of points) {
      expect(x, label).toBeGreaterThan(4);
      expect(x, label).toBeLessThan(96);
      expect(y, label).toBeGreaterThan(11);
    }
  }
});

test('sampled eyes share pixel fitting instead of fitting every hidden pose separately', () => {
  const host = document.createElement('div');
  host.innerHTML = slimeSVG({character:'horn-lavender'}, {...plain, state:'searching'});
  const eyes = host.querySelector('.slime-loop-eyes')!;
  expect(eyes.querySelectorAll('.slime-cel-eye')).toHaveLength(celCount('searching') * 4);
  expect(eyes.querySelectorAll('.slime-face')).toHaveLength(0);
});

test.each(['working','searching','computer','waiting','blocked','error'] as const)('R-PERF-01: %s carries only its current cels and keeps character marks in every body cel', state => {
  const host = document.createElement('div');
  host.innerHTML = slimeSVG({ character: 'horn-lavender' }, { ...plain, state });
  expect(host.querySelector('.slime-idle')).toBeNull();
  const bodies = host.querySelectorAll('.slime-loop-body .slime-cel-body');
  expect(bodies).toHaveLength(celCount(state));
  for (const body of bodies) expect(body.parentElement!.innerHTML).toContain('#363140');
  expect(host.querySelector('.slime-loop-eyes .slime-cel-eye')).not.toBeNull();
});

test('a moving slime carries one body for each pose, without a Cartesian DOM expansion', () => {
  const host=document.createElement('div');
  for (const state of ['working', 'searching', 'computer'] as const) {
    host.innerHTML=slimeSVG({character:'horn-lavender'},{...plain,state});
    expect(host.querySelectorAll('*').length, state).toBeLessThan(800);
  }
});

test('searching does not repeat a plain body for nonexistent independent marks', () => {
  const host = document.createElement('div');
  host.innerHTML = slimeSVG({color:'lavender'},{...plain,state:'searching'});
  expect(host.querySelectorAll('.slime-cel-body')).toHaveLength(celCount('searching'));
  expect(host.querySelectorAll('.slime-cel-eye')).toHaveLength(celCount('searching') * 4);
});

test('R-PERF-01: thinking adds only its three dots to the resting vector, with no strips', () => {
  const host = document.createElement('div');
  const drawn = (state: SlimeState): number => { host.innerHTML = slimeSVG({ character: 'horn-lavender' }, { ...plain, state }); return host.querySelectorAll('*').length; };
  const idle = drawn('idle'), thinking = drawn('thinking');
  expect(thinking - idle).toBe(4);
  expect(thinking).toBeLessThan(60);
  expect(host.querySelector('.slime-loop, .slime-cel-body, .slime-cel-eye')).toBeNull();
  document.body.innerHTML = slimeFaceHTML({ id: 61, avatar: 'slime:horn-lavender' }, 40, '', true);
  const face = document.querySelector('.slime-surface')!, before = face.querySelectorAll('*').length;
  setSlimeState(61, 'thinking');
  expect(face.querySelectorAll('*').length).toBe(before + 4);
  expect(face.querySelector('.slime-loop')).toBeNull();
  setSlimeState(61, 'idle');
});

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); document.body.innerHTML = ""; });

test.each(["offscreen", "hidden", "collapsed", "unchanged"])("%s slimes receive state without transform reads", mode => {
  const panel = document.createElement(mode === "collapsed" ? "details" : "div");
  panel.innerHTML = slimeSVG({ character: "horn-lavender" }, { ...plain, state: "idle" });
  if (mode === "offscreen") panel.setAttribute("data-offscreen", "");
  if (mode === "hidden") panel.hidden = true;
  document.body.append(panel);
  const styled = vi.spyOn(globalThis, "getComputedStyle");
  try {
    handOver(panel.querySelector<SVGElement>("svg.slime")!, mode === "unchanged" ? "idle" : "working");
    expect(styled).not.toHaveBeenCalled();
    expect(stateIn(panel)).toBe(mode === "unchanged" ? "idle" : "working");
  } finally { styled.mockRestore(); }
});

test("a member without a picture is a slime, its chosen one or a colour from its id; Raphael is the first blue one", () => {
  const face = (member: Parameters<typeof faceHTML>[0]): HTMLElement => {
    const el = document.createElement("div"); el.innerHTML = faceHTML(member, 40); return el;
  };
  expect(face({ id: 3, name: "Ada" }).querySelector(".mb-av-slime svg.slime")).not.toBeNull();
  expect(slimeFaceHTML({ id: 3 }, 40)).toContain('style="--av:40px"');
  expect(face({ id: 3, name: "Ada", avatar: "slime:streaks-charcoal" }).innerHTML).toContain("#FF4158");
  expect(face({ id: 3, name: "Ada", avatar: "slime:unknown" }).querySelector(".mb-av-slime")).not.toBeNull();
  expect(face({ id: 3, name: "Ada", avatar: "preset:old", avatar_url: "data:image/png;base64,AAAA" }).querySelector(".mb-av-slime svg.slime")).not.toBeNull();
  expect(face({ id: 0, name: "Raphael" }).querySelector(".mb-av-slime svg.slime")?.outerHTML).toContain("#3DB5FF");
});

test("every character is the one slime: the same body, and only its marks differ", () => {
  const picker = document.createElement("div");
  picker.innerHTML = slimePickerHTML(null, same);
  const drawn = [...picker.querySelectorAll("svg.slime")];
  expect(drawn.length).toBeGreaterThanOrEqual(20);
  const bodies = new Set(drawn.map(svg => /<path d="(M 8 70 [^"]+)" fill="var\(--slime-color\)"/.exec(svg.outerHTML)?.[1]));
  expect(bodies.size).toBe(1);
  expect([...bodies][0]).toBeTruthy();
});

test("the lavender slime keeps its one horn on the shared body", () => {
  const lavender = slimeSVG({ character: "horn-lavender" }, plain);
  expect(lavender).toContain("--slime-color:#905AFB");
  expect(lavender).toContain("#363140");
  const bare = slimeSVG({ color: "sky" }, plain);
  const host = document.createElement("div");
  host.innerHTML = lavender;
  expect(host.querySelector('.slime-marks path[fill="#363140"]')?.getAttribute("d")).toContain("M 44 34 C 45 25");
  const own = (html: string): number => { const box = document.createElement("div"); box.innerHTML = html; return [...box.querySelectorAll("path")].filter(path => !path.closest(".slime-rim")).length; };
  expect(own(lavender)).toBe(own(bare) + 1);
  expect(host.querySelector(".slime-rim path[fill=\"#363140\"]")).not.toBeNull();
});

test.each(["turtle", "butler-silver"] as const)("an opaque mask covers the resting and moving face of %s", character => {
  const host = document.createElement("div");
  for (const moving of [false, true]) {
    host.innerHTML = slimeSVG({ character }, { ...plain, moving, state: "working" });
    expect(host.querySelector(".slime-surface[data-slime-mask] .slime-marks path")).not.toBeNull();
    expect(host.querySelectorAll(".slime-marks .slime-own-eyes")).toHaveLength(1);
    if (moving) expect(host.querySelector("[data-slime-mask] .slime-cel-eye")).not.toBeNull();
  }
  expect(css).toContain(".slime-surface[data-slime-mask] :is(.slime-eyes, .slime-cel-eye) { stroke: none; }");
  expect(css).toContain(".slime-surface[data-slime-gazing] .slime-own-eyes { translate: calc(var(--slime-gaze-x, 0px) * 0.35) calc(var(--slime-gaze-y, 0px) * 0.35); }");
});

test("what earlier builds stored still draws", () => {
  expect(parseSlime("slime:azure")).toEqual({ color: "sky" });
  expect(parseSlime("slime:oni")).toEqual({ character: "horn-lavender" });
  expect(parseSlime("slime:demon")).toEqual({ character: "streaks-charcoal" });
  expect(parseSlime("slime:fox")).toEqual({ color: "tangerine" });
  expect(parseSlime("slime:oni:coral")).toEqual({ character: "horn-lavender" });
  expect(parseSlime("slime:jelly:teal")).toEqual({ color: "teal" });
  expect(parseSlime("slime:color:leaf")).toEqual({ color: "leaf" });
  expect(parseSlime("slime:goggles-green")).toEqual({ character: "goggles-green" });
  expect(parseSlime("slime:jelly:nope")).toBeNull();
  expect(isSlimeAvatar("preset:azure")).toBe(false);
});

test("the season puts a hat on a plain slime in its week; a character keeps its head", () => {
  expect(seasonalHat(new Date(2026, 9, 23))).toBeNull();
  expect(seasonalHat(new Date(2026, 9, 31))).toBe("witch");
  expect(seasonalHat(new Date(2026, 10, 1))).toBe("witch");
  expect(seasonalHat(new Date(2026, 11, 24))).toBe("santa");
  expect(seasonalHat(new Date(2026, 5, 1))).toBeNull();
  expect(slimeSVG({ color: "sky" }, witch)).toContain("#554177");
  expect(slimeSVG({ color: "sky" }, plain)).not.toContain("#554177");
  expect(slimeSVG({ character: "horn-lavender" }, witch)).not.toContain("#554177");
});

test("one press chooses one slime, in a menu that shows it", () => {
  document.body.innerHTML = `<div class="menu">${slimePickerHTML("slime:horn-lavender", same)}</div>`;
  const pressed = (): (string | undefined)[] => [...document.querySelectorAll<HTMLElement>('[aria-pressed="true"]')].map(el => el.dataset.slimeCharacter ?? el.dataset.slimeColor);
  expect(pressed()).toEqual(["horn-lavender"]);
  expect(pickSlime(document.querySelector<HTMLElement>('[data-slime-character="small-horns-pink"]')!)).toBe("slime:small-horns-pink");
  expect(pressed()).toEqual(["small-horns-pink"]);
  expect(pickSlime(document.querySelector<HTMLElement>('[data-slime-character="dragon-ice"]')!)).toBe("slime:dragon-ice");
  expect(pressed()).toEqual(["dragon-ice"]);
  expect(pickSlime(document.createElement("button"))).toBeNull();
});

test("a row shows what it knows: an answer it waits for, or sleep after a long silence", () => {
  const now = Date.now();
  const drawn = (member: Parameters<typeof slimeFaceHTML>[0]): string | undefined => {
    const el = document.createElement("div"); el.innerHTML = slimeFaceHTML(member, 40, "", true); return stateIn(el);
  };
  expect(drawn({ id: 11, last_at: now - 1000 })).toBe("idle");
  expect(drawn({ id: 11 })).toBe("idle");
  expect(drawn({ id: 11, last_at: now - 3 * 24 * 60 * 60 * 1000 })).toBe("sleeping");
  expect(drawn({ id: 11, waiting: true, last_at: now - 3 * 24 * 60 * 60 * 1000 })).toBe("blocked");
});

test("a window that opens late learns from the list what a member is doing, and a later word wins", () => {
  const drawn = (): string | undefined => {
    const el = document.createElement("div"); el.innerHTML = slimeFaceHTML({ id: 12 }, 40, "", true); return stateIn(el);
  };
  followSlimeRoster([{ id: 12, activity: "searching" }]);
  expect(drawn()).toBe("searching");
  setSlimeState(12, "idle");
  expect(drawn()).toBe("idle");
  followSlimeRoster([{ id: 12, activity: "nonsense" }]);
  expect(drawn()).toBe("idle");
});

test("the core's idle right after done does not cut the moment short", () => {
  vi.useFakeTimers();
  document.body.innerHTML = slimeFaceHTML({ id: 13 }, 40, "", true);
  setSlimeState(13, "done");
  setSlimeState(13, "idle");
  followSlimeRoster([{ id: 13, activity: "idle" }]);
  expect(stateIn(document.body)).toBe("done");
  vi.advanceTimersByTime(2000);
  expect(stateIn(document.body)).toBe("idle");
});

test("what the core says moves every face of that member and no other, and a redraw keeps it", () => {
  document.body.innerHTML = slimeFaceHTML({ id: 21 }, 40, "", true) + slimeFaceHTML({ id: 21 }, 96, "", true) + slimeFaceHTML({ id: 22 }, 40, "", true);
  setSlimeState(21, "working");
  const states = (): (string | undefined)[] => [...document.querySelectorAll<SVGElement>("svg.slime")].map(svg => svg.dataset.state);
  expect(states()).toEqual(["working", "working", "idle"]);
  document.body.innerHTML = slimeFaceHTML({ id: 21 }, 40, "", true);
  expect(states()).toEqual(["working"]);
  setSlimeState(21, "idle");
  expect(states()).toEqual(["idle"]);
});

test("a finish is a moment, then the member goes back to what its row says", () => {
  vi.useFakeTimers();
  document.body.innerHTML = slimeFaceHTML({ id: 31, waiting: true }, 40, "", true);
  setSlimeState(31, "done");
  expect(stateIn(document.body)).toBe("done");
  vi.advanceTimersByTime(1999);
  expect(stateIn(document.body)).toBe("done");
  vi.advanceTimersByTime(1);
  expect(stateIn(document.body)).toBe("blocked");
});

test("a new turn cuts a finish short and is not undone by its timer", () => {
  vi.useFakeTimers();
  document.body.innerHTML = slimeFaceHTML({ id: 41 }, 40, "", true);
  setSlimeState(41, "done");
  vi.advanceTimersByTime(500);
  setSlimeState(41, "thinking");
  vi.advanceTimersByTime(5000);
  expect(stateIn(document.body)).toBe("thinking");
  setSlimeState(41, "idle");
});

test("a long list does not move in step, and a redraw keeps its place in the motion", () => {
  const delay = (id: number): number => Number(/--slime-delay:(-?\d+)ms/.exec(slimeFaceHTML({ id }, 40, "", true))![1]);
  vi.spyOn(performance, "now").mockReturnValue(1000);
  const first = delay(1), second = delay(2);
  expect(first).not.toBe(second);
  vi.spyOn(performance, "now").mockReturnValue(5000);
  expect(delay(1)).toBe(first - 4000);
  vi.restoreAllMocks();
});

test("an idle slime retains its costume in one resting vector with no animation tracks", () => {
  const host = document.createElement("div");
  host.innerHTML = slimeSVG({ character: "streaks-charcoal" });
  expect(host.querySelector('.slime-marks path[fill="#FFF6E9"]')).not.toBeNull();
  expect(host.querySelector(".slime-idle, .slime-loop")).toBeNull();
  host.innerHTML = slimeSVG({ character: "bowtie-green" });
  expect(host.querySelector('.slime-marks circle[fill="#E19C00"]')).not.toBeNull();
  expect(css).not.toMatch(/slime-idle-(?:body|eyes|large)/);
});

interface Hold { from: number; to: number; value: string }
function holds(name: string, property: string): Hold[] {
  const frames: { at: number; value: string }[] = [];
  for (const [, at, value] of keyframes.find(frame => frame.name === name)!.body.matchAll(new RegExp(`([\\d.%,\\s]+)\\{\\s*${property}:\\s*([^;}]+);?\\s*\\}`, "g"))) {
    for (const one of at!.split(",")) frames.push({ at: parseFloat(one), value: value! });
  }
  frames.sort((one, other) => one.at - other.at);
  expect([frames[0]!.at, frames[frames.length - 1]!.at, frames.length % 2], name).toEqual([0, 100, 0]);
  return Array.from({ length: frames.length / 2 }, (_, index) => {
    const start = frames[index * 2]!, end = frames[index * 2 + 1]!;
    expect(end.value, `${name} stands still from ${start.at}%`).toBe(start.value);
    if (index) expect(start.at - frames[index * 2 - 1]!.at, `${name} steps at once at ${start.at}%`).toBeLessThan(0.0002);
    return { from: start.at, to: end.at, value: start.value };
  });
}
const heldAt = (list: Hold[], at: number): string => list.find(hold => at >= hold.from && at <= hold.to)!.value;

test("only whole-frame cel strips use composited transforms (R-UI-63, R-PERF-01)", () => {
  expect(keyframes.length).toBeGreaterThan(20);
  const composited = keyframes.filter(({ body }) => /(^|[{;\s])transform:/.test(body)).map(({ name }) => name);
  expect(composited.sort()).toEqual(["slime-loop-rows-4", "slime-loop-rows-8", "slime-loop-turn"]);
  for (const { value } of holds("slime-loop-turn", "transform")) expect(value).toMatch(/^translateX\((?:0|-[1-5]00)%\)$/);
  for (const rows of [4, 8]) holds(`slime-loop-rows-${rows}`, "transform").forEach(({ value }, row) => expect(value).toBe(`translateY(${row ? -100 / rows * row : 0}%)`));
  expect(css).not.toMatch(/will-change|filter:/);
  expect(css).not.toMatch(/\.slime-in-between[^{]*\{[^}]*\btransform:/);
});

test("a strip steps through its poses on the page itself, over keyframes that stand still (R-PERF-01)", () => {
  const played = (selector: string): string => /animation: ([^;]+);/.exec(rule(selector))![1]!;
  const every = "var(--slime-delay) infinite both";
  expect(played(".slime-turn")).toBe(`slime-loop-turn calc(var(--loop-body) * var(--slime-tempo) * 2 / var(--loop-rows)) steps(1, end) ${every}`);
  expect(played(".slime-cels")).toBe(`slime-loop-rows-8 calc(var(--loop-body) * var(--slime-tempo)) steps(1, end) ${every}`);
  expect(played(".slime-sheet")).toBe(`slime-loop-eyes-open calc(5.3s * var(--slime-tempo)) steps(1, end) ${every}`);
  expect(rule('.slime-cels[data-rows="4"]')).toContain("animation-name: slime-loop-rows-4;");
  const turn = holds("slime-loop-turn", "transform");
  for (const state of Object.keys(LOOPS) as (keyof typeof LOOPS)[]) {
    const cels = celCount(state), rows = cels / CEL_COLUMNS, down = holds(`slime-loop-rows-${rows}`, "transform");
    for (let index = 0; index < cels; index++) {
      const at = (index + 0.5) / cels * 100, [column, row] = celPlace(index);
      expect([heldAt(turn, at * rows / 2 % 100), heldAt(down, at)], `${state} cel ${index}`)
        .toEqual([`translateX(${column ? -column * 100 : 0}%)`, `translateY(${row ? -100 / rows * row : 0}%)`]);
    }
  }
});

test("a searching slime shows one of its four eyes at every moment of a blink, and a slime at the computer one of its two looks", () => {
  for (const names of [["open", "half", "shut", "wide"], ["first", "second"]]) {
    const looks = names.map(name => holds(`slime-loop-eyes-${name}`, "opacity"));
    for (let at = 0.05; at < 100; at += 0.1) expect(looks.filter(look => heldAt(look, at) === "1"), `${names} at ${at.toFixed(2)}%`).toHaveLength(1);
  }
  const shown = (name: string, at: number): boolean => heldAt(holds(`slime-loop-eyes-${name}`, "opacity"), at) === "1";
  expect([shown("open", 30), shown("half", 8.75), shown("shut", 10), shown("wide", 13), shown("shut", 71)]).toEqual([true, true, true, true, true]);
  const host = document.createElement("div");
  for (const [state, looks] of [["searching", ["open", "half", "shut", "wide"]], ["computer", ["first", "second"]], ["working", []]] as const) {
    host.innerHTML = slimeSVG({ color: "sky" }, { ...plain, state });
    expect([...host.querySelectorAll<HTMLElement>(".slime-sheet")].map(look => look.dataset.look), state).toEqual(looks);
  }
  for (const name of ["half", "shut", "wide", "first", "second"]) expect(rule(`.slime-sheet[data-look="${name}"]`)).toContain(`animation-name: slime-loop-eyes-${name};`);
});

test("the thinking dots and the slime that shrinks into them keep their pace, drawn by the page (R-PERF-01)", () => {
  const [, pulse, once] = /animation-timing-function: linear\(([^)]+)\), (linear\(0, 1\));/.exec(rule(".slime-dots > :nth-child(n)"))!;
  const points = pulse!.split(",").map(Number), eased = (x: number): number => {
    let low = 0, high = 1;
    for (let round = 0; round < 40; round++) { const t = (low + high) / 2; if (1.26 * (1 - t) ** 2 * t + 1.74 * (1 - t) * t * t + t ** 3 < x) low = t; else high = t; }
    return 3 * (1 - low) * low * low + low ** 3;
  };
  expect([points[0], points[points.length - 1], once]).toEqual([0, 1, "linear(0, 1)"]);
  for (let step = 0; step <= 100; step++) {
    const place = step / 100 * (points.length - 1), at = Math.min(points.length - 2, Math.floor(place));
    expect(Math.abs(points[at]! + (points[at + 1]! - points[at]!) * (place - at) - eased(step / 100)), `${step}%`).toBeLessThan(0.01);
  }
  expect(rule('.slime-dots + .slime[data-state="thinking"]')).toMatch(/animation-timing-function: linear\(0, 1\); \}$/);
});

test("a slime's box is a whole number of pixels, whatever the window works out", () => {
  expect(css).toMatch(/\.av\.mb-av\.mb-av-slime \{[^}]*width: round\(var\(--av\), 1px\);[^}]*height: round\(var\(--av\), 1px\);/);
});

test("tan(atan2()) in slime.css divides pixels: WebKit loses the unit of an atan2() whose length is relative", () => {
  expect(css).toContain('@property --slime-size { syntax: "<length>";');
  const calls = [...css.matchAll(/atan2\(/g)].map(match => {
    let depth = 0, end = match.index! + "atan2".length;
    do { const c = css[end++]; if (c === "(") depth++; else if (c === ")") depth--; } while (depth > 0 && end < css.length);
    return css.slice(match.index!, end);
  });
  expect(calls.length).toBeGreaterThan(0);
  for (const call of calls) {
    expect(call).not.toMatch(/\d(?:cq[a-z]*|r?em|ex|ch|[sld]?v[whib]|vmin|vmax)\b|\d%/);
    for (const name of call.match(/--[\w-]+/g) ?? []) expect(["--slime-size", "--slime-drawn", "--slime-unit"]).toContain(name);
  }
  expect(css).toContain('@property --slime-drawn { syntax: "<length>";');
  expect(css).toContain("--slime-drawn: 92px; --slime-unit: tan(atan2(var(--slime-size), var(--slime-drawn)));");
  for (const name of ["--slime-face-scale", "--slime-face-dx", "--slime-face-dy", "--slime-eye-stroke"]) expect(css, name).toContain(`@property ${name} { syntax: "<number>";`);
  expect(css).not.toMatch(/@property --slime-(?:face|eye)[\w-]* \{ syntax: "<length>"/);
});

test("each state's eyes are the drawing's own paths, in the vector and in every cel, and slime.css holds none (WebKit has no CSS d)", () => {
  expect(css).not.toMatch(/--eyes|\bd: |path\(/);
  expect(Object.keys(EYES).sort()).toEqual([...catalogStates].sort());
  expect(new Set(catalogStates.map(state => EYES[state].path)).size).toBe(8);
  const host = document.createElement("div");
  const drawn = (selector: string): string[] => [...new Set([...host.querySelectorAll(selector)].map(path => path.getAttribute("d")!))];
  for (const state of catalogStates) {
    host.innerHTML = slimeSVG({ color: "sky" }, { ...plain, state });
    expect(host.querySelector<SVGElement>(".slime-gaze > .slime-shape")!.dataset.eyes, state).toBe(state);
    expect(drawn(".slime-eyes"), state).toEqual([EYES[state].path]);
    expect(drawn(".slime-loop-eyes path"), state).toEqual(loopState(state) ? [EYES[state].path] : []);
  }
  for (const [asked, shown] of [["sleeping", "sleeping"], ["working", "idle"]] as const) {
    host.innerHTML = slimeSVG({ color: "sky" }, { state: asked });
    expect(drawn(".slime-eyes"), asked).toEqual([EYES[shown].path]);
  }
  document.body.innerHTML = slimeFaceHTML({ id: 91 }, 96, "", true);
  const svg = document.querySelector<SVGElement>("svg.slime")!;
  const styled = vi.spyOn(window, "getComputedStyle");
  try {
    for (const state of ["working", "computer", "waiting", "blocked", "error", "thinking", "searching", "done", "sleeping", "arriving", "idle"] as SlimeState[]) {
      handOver(svg, state);
      expect([svg.dataset.state, svg.querySelector<SVGElement>(".slime-shape:last-child")!.dataset.eyes], state).toEqual([state, state]);
    }
    expect(styled).not.toHaveBeenCalled();
  } finally { styled.mockRestore(); }
});

test("no state shows a sign: every one has two eyes, white strokes in one path, and nothing else on its face", () => {
  const host = document.createElement("div");
  for (const state of catalogStates) {
    host.innerHTML = slimeSVG({ character: "horn-lavender" }, { ...plain, state });
    expect(EYES[state].path.match(/M/g), state).toHaveLength(2);
    expect(EYES[state].path, state).toMatch(/^M [\d.]+ [\d.]+ Q [\d. ]+ M [\d.]+ [\d.]+ Q [\d. ]+$/);
    const gaze = host.querySelector(".slime-gaze")!;
    expect(gaze.getAttribute("stroke"), state).toBe("#fff");
    expect([...gaze.querySelectorAll("*")].map(node => `${node.tagName.toLowerCase()}.${node.getAttribute("class")}`), state).toEqual(["g.slime-shape", "path.slime-eyes"]);
    expect(host.querySelector(".slime-face :is(text, circle), .slime-loop-eyes :is(text, circle, g.slime-cel-eye)"), state).toBeNull();
  }
});

const rule = (selector: string): string => css.split(/\r?\n/).find(line => line.startsWith(`${selector} {`))!;

test("the three dots light one after another, a third of a round apart, and nothing shows before 400 ms", () => {
  const host = document.createElement("div");
  host.innerHTML = slimeSVG({ color: "sky" }, { ...plain, state: "thinking" });
  expect(host.querySelectorAll(".slime-surface > .slime-dots + svg.slime")).toHaveLength(1);
  expect(host.querySelectorAll(".slime-dots > i")).toHaveLength(3);
  for (const node of host.querySelectorAll(".slime-dots, .slime-dots > i")) expect(node.namespaceURI).toBe("http://www.w3.org/1999/xhtml");
  expect(rule(".slime-dots")).toContain("animation: slime-loop-show 1ms steps(1, end) calc(var(--slime-since, 0ms) + 400ms) both;");
  expect(rule(".slime-dots > :first-child")).toContain("--turn: 2;");
  expect(rule(".slime-dots > :last-child")).toContain("--turn: 1;");
  expect(rule(".slime-dots > :not(:nth-child(2))")).toContain("slime-pulse 1.3s ease-in-out calc(var(--slime-since, 0ms) + 240ms + var(--turn) * 1.3s / 3) infinite both");
  expect(rule(".slime-dots > :nth-child(2)")).toContain("slime-pulse 1.3s ease-in-out calc(var(--slime-since, 0ms) + 240ms) infinite both");
  expect(rule('.slime-dots + .slime[data-state="thinking"]')).toContain("animation: slime-shrink 360ms linear calc(var(--slime-since, 0ms) + 400ms) both;");
  expect(DOTS).toMatchObject({ wait: 400, shrink: 360, lit: 240, round: 1300, grow: 320 });
  expect(DOTS.lit + DOTS.round * 0.4).toBe(DOTS.wait + DOTS.shrink);
  expect(keyframes.find(frame => frame.name === "slime-pulse")!.body).toMatch(/0%, 80%, 100% \{ translate: 0 0;[\s\S]*40% \{ translate: 0 calc\(var\(--rise\) \* -1\); scale: 1; opacity: 1; \}/);
  for (const name of ["slime-shrink", "slime-eyes-away"]) expect(keyframes.find(frame => frame.name === name)!.body, name).toMatch(/0% \{ translate: 0 0; scale: 1 1; opacity: 1; \}/);
});

test.each([18, 22, 24, 28, 36, 40, 96])("at %ipx three dots stand apart and inside the slime's box", size => {
  const share = (name: string): number => Number(new RegExp(`${name}: round\\((?:up, )?([\\d.]+)cqw, 1px\\);`).exec(rule(".slime-dots"))![1]) / 100;
  const dot = Math.round(share("--dot") * size), gap = Math.round(share("--gap") * size), rise = Math.ceil(share("--rise") * size);
  expect(dot).toBeGreaterThanOrEqual(3);
  expect(gap).toBeGreaterThan(dot);
  expect(gap + dot / 2).toBeLessThanOrEqual(size / 2);
  expect(dot / 2 + rise).toBeLessThanOrEqual(size / 2);
});

interface Played { target: Element; frames: Keyframe[]; animation: { onfinish: (() => void) | null } }
function playing(): Played[] {
  const played: Played[] = [];
  vi.spyOn(Element.prototype, "animate").mockImplementation(function (this: Element, frames) {
    const animation = { onfinish: null, cancel: () => {}, finished: Promise.resolve() };
    played.push({ target: this, frames: frames as Keyframe[], animation });
    return animation as unknown as Animation;
  });
  return played;
}
function thought(id: number, age: number): { face: Element; played: Played[]; end: () => void } {
  let time = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => time);
  document.body.innerHTML = slimeFaceHTML({ id, avatar: "slime:horn-lavender" }, 40, "", true);
  setSlimeState(id, "thinking");
  const played = playing();
  time += age;
  return { face: document.querySelector(".slime-surface")!, played, end: () => setSlimeState(id, "idle") };
}
const grown = (played: Played[]): Played[] => played.filter(({ target }) => target.matches("svg.slime, .slime-back, .slime-marks, svg.slime > * .slime-shape"));

test.each([0, 200, 399])("a thought that ends after %ims never showed dots, and its body is not moved", age => {
  const { face, played, end } = thought(62, age);
  end();
  expect(face.querySelector(".slime-dots")).toBeNull();
  expect(played.filter(({ target }) => !target.matches("path.slime-eyes"))).toEqual([]);
});

test.each([401, 420, 450, 500, 560, 600, 700, 759, 760, 900, 1400, 2500])("leaving a thought %ims old ends in the plain body, with no dot left", age => {
  const { face, played, end } = thought(63, age);
  end();
  const body = grown(played).find(({ target }) => target.matches("svg.slime"))!;
  const last = (one: Played): Keyframe => one.frames[one.frames.length - 1]!;
  expect(last(body).scale).toBe("1 1");
  expect(last(body).opacity).toBe(1);
  expect(String(last(body).translate)).toMatch(/^0 -?0%$/);
  for (const part of grown(played).filter(({ target }) => target.matches(".slime-shape"))) expect(last(part)).toMatchObject({ translate: "0px 0", scale: "1 1", opacity: 1 });
  const skin = grown(played).filter(({ target }) => target.matches(".slime-back, .slime-marks"));
  expect(skin.length).toBeGreaterThan(0);
  for (const part of skin) expect(last(part).opacity).toBe(1);
  for (const one of played) one.animation.onfinish?.();
  expect(face.querySelector(".slime-dots")).toBeNull();
});

const HELD_ID = 66;
const dotted = (): { state: () => string | undefined; dots: () => number; pass: (ms: number) => void } => {
  let time = 1000;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(performance, "now").mockImplementation(() => time);
  playing();
  document.body.innerHTML = slimeFaceHTML({ id: HELD_ID }, 40, "", true);
  setSlimeState(HELD_ID, "thinking");
  time += 2000;
  return {
    state: () => document.querySelector<SVGElement>("svg.slime")!.dataset.state,
    dots: () => document.querySelectorAll(".slime-dots").length,
    pass: ms => { time += ms; vi.advanceTimersByTime(ms); },
  };
};

test.each(["working", "searching", "computer", "waiting"] as const)("a short %s step leaves the dots as they are, and a longer one takes them over after 700 ms", step => {
  const face = dotted();
  setSlimeState(HELD_ID, step);
  face.pass(400);
  setSlimeState(HELD_ID, step);
  expect([face.state(), face.dots()]).toEqual(["thinking", 1]);
  document.body.innerHTML = slimeFaceHTML({ id: HELD_ID }, 40, "", true);
  expect([face.state(), face.dots()]).toEqual(["thinking", 1]);
  setSlimeState(HELD_ID, "thinking");
  face.pass(1000);
  expect([face.state(), face.dots()]).toEqual(["thinking", 1]);
  setSlimeState(HELD_ID, step);
  face.pass(699);
  expect(face.state()).toBe("thinking");
  face.pass(1);
  expect(face.state()).toBe(step);
  setSlimeState(HELD_ID, "idle");
});

test.each(["blocked", "error", "done", "idle"] as const)("a held step is ended at once by %s", end => {
  const face = dotted();
  setSlimeState(HELD_ID, "working");
  setSlimeState(HELD_ID, end);
  expect(face.state()).toBe(end);
  face.pass(1000);
  expect(face.state()).toBe(end);
  setSlimeState(HELD_ID, "idle");
  face.pass(5000);
});

test("a thought whose dots have not shown yet hands over at once", () => {
  document.body.innerHTML = slimeFaceHTML({ id: 67 }, 40, "", true);
  setSlimeState(67, "thinking");
  setSlimeState(67, "working");
  expect(document.querySelector<SVGElement>("svg.slime")!.dataset.state).toBe("working");
  setSlimeState(67, "idle");
});

test("a redraw or a return to sight in the middle of a thought carries on from where it was", () => {
  let time = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => time);
  document.body.innerHTML = slimeFaceHTML({ id: 64 }, 40, "", true);
  setSlimeState(64, "thinking");
  const since = (): string => document.querySelector<HTMLElement>(".slime-surface")!.style.getPropertyValue("--slime-since");
  expect(since()).toBe("0ms");
  time += 1000;
  document.body.innerHTML = slimeFaceHTML({ id: 64 }, 40, "", true);
  expect(since()).toBe("-1000ms");
  expect(document.querySelectorAll(".slime-dots > i")).toHaveLength(3);
  showSlime(document.querySelector(".slime-surface")!);
  expect(since()).toBe("-1000ms");
  time += 500;
  showSlime(document.querySelector(".slime-surface")!);
  expect(since()).toBe("-1500ms");
  expect(document.querySelectorAll(".slime-dots")).toHaveLength(1);
  setSlimeState(64, "idle");
});

test("with reduced motion the dots stand still, and a thought ends without a way back", () => {
  const calm = /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\r?\n\}/.exec(css)![1]!;
  expect(calm).toContain(".slime-surface > .slime-dots { animation: slime-loop-show 1ms steps(1, end) calc(var(--slime-since, 0ms) + 400ms) both !important; }");
  expect(calm).toContain('.slime-surface > .slime-dots + .slime[data-state="thinking"] { animation: slime-marks-away 1ms steps(1, end) calc(var(--slime-since, 0ms) + 400ms) both !important; }');
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  try {
    const { face, played, end } = thought(65, 2000);
    expect(face.querySelectorAll(".slime-dots > i")).toHaveLength(3);
    end();
    expect(face.querySelector(".slime-dots")).toBeNull();
    expect(played).toEqual([]);
  } finally { vi.unstubAllGlobals(); }
});

test("the dots of every slime stand off the ground in both themes, deep and pale ones mixed with the text's colour", () => {
  const sheet = readFileSync(resolve(__dirname, "styles.css"), "utf8").replace(/\r\n/g, "\n");
  const token = (selector: string, name: string): string => new RegExp(`${name}: (#[0-9a-f]{6});`, "i").exec(sheet.slice(sheet.indexOf(`\n${selector} {`)))![1]!;
  const channels = (hex: string): number[] => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255);
  const light = (rgb: number[]): number => rgb.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index]!, 0);
  const slimes = [...catalogIds.map(character => ({ character })), ...Array.from({ length: 40 }, (_, id) => parseSlime(defaultSlimeAvatar(id))!)];
  const host = document.createElement("div");
  for (const [theme, selector, shade, part, floor] of [["dark", ':root[data-theme="dark"]', "dark", 50, 2.4], ["light", ":root", "pale", 70, 1.4]] as const) {
    const mixed = `.slime-dots[data-shade="${shade}"] > i { background: color-mix(in srgb, var(--slime-color) ${part}%, var(--text-2)); }`;
    expect(css, theme).toContain(mixed);
    const ground = light(channels(token(selector, "--content"))), ink = channels(token(selector, "--text-2"));
    for (const slime of slimes) {
      host.innerHTML = slimeSVG(slime, { ...plain, state: "thinking" });
      const own = channels(host.querySelector<HTMLElement>(".slime-surface")!.style.getPropertyValue("--slime-color"));
      const dot = host.querySelector<HTMLElement>(".slime-dots")!.dataset.shade === shade ? own.map((value, index) => value * part / 100 + ink[index]! * (1 - part / 100)) : own;
      const [low, high] = [light(dot), ground].sort((a, b) => a - b) as [number, number];
      expect((high + 0.05) / (low + 0.05), `${theme} ${JSON.stringify(slime)}`).toBeGreaterThanOrEqual(floor);
    }
  }
});

test("eyes change their shape through a short blink, and at once when nobody sees it or motion is reduced", () => {
  let time = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => time);
  const holder = document.createElement("div");
  holder.innerHTML = eyesHTML("idle");
  document.body.append(holder);
  const animated = vi.spyOn(Element.prototype, "animate");
  const shapes = (): (string | undefined)[] => [...holder.querySelectorAll<SVGElement>(".slime-shape")].map(shape => shape.dataset.eyes);
  const played = (): unknown[] => animated.mock.calls.splice(0).map(([, options]) => (options as KeyframeAnimationOptions).duration);
  changeEyes(holder, "arriving");
  expect([shapes(), played()]).toEqual([["arriving"], []]);
  changeEyes(holder, "error");
  expect([shapes(), played()]).toEqual([["arriving", "error"], [90, 220]]);
  time += 40;
  changeEyes(holder, "waiting");
  expect([shapes(), played()]).toEqual([["arriving", "waiting"], [220]]);
  time += 300;
  changeEyes(holder, "thinking");
  expect([shapes(), played()]).toEqual([["waiting", "thinking"], [90, 220]]);
  changeEyes(holder, "blocked", false);
  expect([shapes(), played()]).toEqual([["blocked"], []]);
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  try { changeEyes(holder, "idle"); } finally { vi.unstubAllGlobals(); }
  expect([shapes(), played()]).toEqual([["idle"], []]);
});

type Affine = [number, number, number, number, number, number];
const times = (m: Affine, n: Affine): Affine => [m[0]*n[0] + m[2]*n[1], m[1]*n[0] + m[3]*n[1], m[0]*n[2] + m[2]*n[3], m[1]*n[2] + m[3]*n[3], m[0]*n[4] + m[2]*n[5] + m[4], m[1]*n[4] + m[3]*n[5] + m[5]];
const move = (x: number, y: number): Affine => [1, 0, 0, 1, x, y];
function affine(text: string): Affine {
  let matrix: Affine = [1, 0, 0, 1, 0, 0];
  for (const [, kind, args] of text.matchAll(/(translate|rotate|scale)\(([^)]*)\)/g)) {
    const [a = 0, b] = args!.trim().split(/[\s,]+/).map(Number);
    const turn = a * Math.PI / 180;
    matrix = times(matrix, kind === "translate" ? move(a, b ?? 0) : kind === "scale" ? [a, 0, 0, b ?? a, 0, 0] : [Math.cos(turn), Math.sin(turn), -Math.sin(turn), Math.cos(turn), 0, 0]);
  }
  return matrix;
}
const near = (a: Affine, b: Affine): boolean => a.every((value, index) => Math.abs(value - b[index]!) < 0.01);

test("a strip's eyes are placed by transform attributes and the separate translate and scale, which WebKit does not multiply by the page zoom", () => {
  for (const state of ["working", "searching", "computer", "waiting", "blocked", "error"] as const) {
    const host = document.createElement("div");
    host.innerHTML = slimeSVG({ character: "horn-lavender" }, { ...plain, state });
    expect(host.innerHTML, state).not.toMatch(/style="[^"]*transform:/);
    const sheets = [...host.querySelectorAll(".slime-loop-eyes svg")], body = host.querySelector(".slime-loop-body svg")!;
    expect(sheets, state).toHaveLength(state === "searching" ? 4 : eyeLaps(state));
    for (const sheet of sheets) {
      const [, , wide, high] = sheet.getAttribute("viewBox")!.split(" ").map(Number), frame = wide! / CEL_COLUMNS;
      expect(high, state).toBe(frame * celCount(state) / CEL_COLUMNS);
      expect(sheet.getAttribute("viewBox"), state).toBe(body.getAttribute("viewBox"));
      expect(sheet.children, state).toHaveLength(celCount(state));
      [...sheet.children].forEach((cel, index) => {
        const [column, row] = celPlace(index), pose = cel.getAttribute("transform")!;
        expect(cel.matches("g.slime-cel"), state).toBe(true);
        expect(pose.startsWith(`translate(${column * frame} ${row * frame}) `), `${state} cel ${index}`).toBe(true);
        expect(body.children[index]!.getAttribute("transform"), `${state} cel ${index}`).toBe(pose);
        expect([...cel.children].map(path => path.matches("path.slime-cel-eye[transform]")), state).toEqual([true]);
      });
    }
  }
});

test("a strip's eyes wear the vector's face, as a move and a scale, and no face or eye cel takes a CSS transform", () => {
  const host = document.createElement("div");
  host.innerHTML = slimeSVG({ color: "sky" }, { ...plain, state: "working" });
  const face = host.querySelector(".slime-face")!.getAttribute("transform")!;
  const [, scale, dx, dy] = /\.slime-loop-eyes \{ --slime-face-scale: ([\d.]+); --slime-face-dx: (-?[\d.]+); --slime-face-dy: (-?[\d.]+); \}/.exec(css)!.map(Number);
  expect(near(affine(face), [scale!, 0, 0, scale!, dx!, dy!])).toBe(true);
  const [middleX, middleY] = /^translate\(([\d.]+) ([\d.]+)\)/.exec(face)!.slice(1).map(Number);
  expect(css).toMatch(new RegExp(`--slime-face-dx: calc\\(4 \\+ round\\(calc\\(${middleX! - 4} \\* var\\(--slime-unit\\)\\), 1\\) / var\\(--slime-unit\\) - ${middleX} \\* var\\(--slime-face-scale\\)\\);`));
  expect(css).toMatch(new RegExp(`--slime-face-dy: calc\\(11 \\+ round\\(calc\\(${middleY! - 11} \\* var\\(--slime-unit\\)\\), 1\\) / var\\(--slime-unit\\) - ${middleY} \\* var\\(--slime-face-scale\\)\\);`));
  expect(css).toContain(".slime-cel-eye { translate: calc(var(--slime-face-dx) * 1px) calc(var(--slime-face-dy) * 1px); scale: var(--slime-face-scale); }");
  expect(css).toContain(".slime-face { transform: none; translate: calc(var(--slime-face-dx) * 1px) calc(var(--slime-face-dy) * 1px); scale: var(--slime-face-scale); }");
  for (const [, selector, body] of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    if (/\.slime-(?:face|cel-eye)\b/.test(selector!)) expect(body, selector).not.toMatch(/(?:^|[;\s])transform:(?!\s*none\s*;)/);
  }
});

test("each moving state retains its body performance while idle and sleeping have no loop", () => {
  for (const state of ["working", "searching", "computer", "waiting", "done", "error", "arriving"]) {
    expect(css, state).toContain(`.slime[data-state="${state}"] .slime-motion { animation: slime-${state}-`);
  }
  expect(css).not.toMatch(/\.slime\[data-state="thinking"\] \.slime-motion \{[^}]*animation:/);
  expect(loopState("thinking")).toBe(false);
  expect(css).not.toMatch(/(?:\.slime|\.slime-surface)\[data-state="(?:idle|sleeping)"\][^{]*\{[^}]*animation:/);
});

test.each([18, 22, 28, 40, 72, 96, 120])("sleeping at %ipx retains one still vector with closed eyes and no bubble", size => {
  const host = document.createElement("div");
  host.innerHTML = slimeFaceHTML({ id: 71, avatar: "slime:horn-lavender", last_at: Date.now() - 3 * 24 * 60 * 60 * 1000 }, size);
  expect(stateIn(host)).toBe("sleeping");
  expect(host.querySelectorAll(".slime-body")).toHaveLength(1);
  expect(host.querySelector(".slime-marks .slime-mark")).not.toBeNull();
  expect(host.querySelector(".slime-loop, .slime-idle, .slime-bubble, .slime-drop")).toBeNull();
  expect(host.querySelector(".slime-eyes")!.getAttribute("d")).toBe(EYES.sleeping.path);
  expect(css).not.toContain("slime-sleeping-body");
});

test("under reduced motion nothing moves and each liquid state retains its pose", () => {
  const calm = /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/.exec(css)![1]!;
  expect(calm).toMatch(/\.slime-surface \* \{[^}]*animation: none !important;[^}]*transition: none !important;/);
  for (const state of ["working", "thinking", "blocked", "error", "sleeping"]) {
    expect(calm, state).toContain(`[data-state="${state}"]`);
  }
  expect(calm).toContain("scale: 0.92 1.10");
  expect(calm).toContain("scale: 1.08 0.62");
});

test("what hangs off a body swings about its own pivot, and what is printed on the skin does not", () => {
  const lavender = document.createElement("div"), sashed = document.createElement("div"), bare = document.createElement("div");
  lavender.innerHTML = slimeSVG({ character: "horn-lavender" }, plain);
  sashed.innerHTML = slimeSVG({ character: "horn-sash-blue" }, plain);
  bare.innerHTML = slimeSVG({ color: "sky" }, plain);
  const horn = lavender.querySelector<SVGElement>(".slime-mark")!;
  expect(horn.getAttribute("style")).toContain("--mark-x:49px;--mark-y:34px");
  expect(horn.innerHTML).toContain("#363140");
  expect(sashed.querySelector(".slime-mark")!.innerHTML).not.toContain("#F2F2F5");
  expect(sashed.innerHTML).toContain("#F2F2F5");
  expect(bare.querySelector(".slime-mark")).toBeNull();
  const hatted = document.createElement("div");
  hatted.innerHTML = slimeSVG({ color: "sky" }, witch);
  expect(hatted.querySelector(".slime-mark")!.innerHTML).toContain("#554177");
});

test("a change of state is marked, and a moment that is drawn again carries on from where it was", () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  document.body.innerHTML = slimeFaceHTML({ id: 51 }, 40, "", true);
  const svg = document.querySelector<SVGElement>("svg.slime")!;
  expect(svg.dataset.moved).toBeUndefined();
  setSlimeState(51, "done");
  expect(svg.dataset.state).toBe("done");
  expect(svg.dataset.moved).toBe("done");
  expect(svg.parentElement!.style.getPropertyValue("--slime-since")).toBe("0ms");
  vi.advanceTimersByTime(700);
  document.body.innerHTML = slimeFaceHTML({ id: 51 }, 40, "", true);
  expect(/--slime-since:(-?\d+)ms/.exec(document.body.innerHTML)![1]).toBe("-700");
  expect(document.querySelector<SVGElement>("svg.slime")!.dataset.moved).toBeUndefined();
  vi.advanceTimersByTime(1300);
});

test("telling a slime what it is already doing changes nothing", () => {
  document.body.innerHTML = slimeFaceHTML({ id: 52 }, 40, "", true);
  const svg = document.querySelector<SVGElement>("svg.slime")!;
  setSlimeState(52, "idle");
  expect(svg.dataset.moved).toBeUndefined();
  setSlimeState(52, "working");
  setSlimeState(52, "working");
  expect(svg.dataset.moved).toBe("working");
  setSlimeState(52, "idle");
});

test("a list keeps different paces, and each member keeps its own", () => {
  const tempo = (id: number): number => Number(/--slime-tempo:([\d.]+)/.exec(slimeFaceHTML({ id }, 40, "", true))![1]);
  const tempos = Array.from({ length: 12 }, (_, id) => tempo(id));
  expect(new Set(tempos).size).toBeGreaterThanOrEqual(8);
  for (const value of tempos) { expect(value).toBeGreaterThanOrEqual(0.94); expect(value).toBeLessThanOrEqual(1.06); }
  expect(tempo(5)).toBe(tempo(5));
});

test("hover never wiggles a slime: a resting one glances to its own side, and only its eyes answer the pointer", () => {
  document.body.innerHTML = `<button class="mb-row">${slimeFaceHTML({ id: 62 }, 40, "", true)}${slimeFaceHTML({ id: 63 }, 40, "", true)}</button>`;
  const row = document.querySelector(".mb-row")!, [even, odd] = [...row.querySelectorAll<SVGElement>("svg.slime")];
  expect(even!.style.getPropertyValue("--slime-aside")).toBe("-3px");
  expect(odd!.style.getPropertyValue("--slime-aside")).toBe("3px");
  row.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  expect(even!.classList.contains("is-delighted")).toBe(false);
  expect(css).not.toContain("slime-delight");
  expect(css).toContain('.slime[data-state="idle"] .slime-follow { translate: var(--slime-aside, -3px) -0.5px;');
  expect(css).not.toMatch(/:hover[^{]*\.slime-(?:follow|eyes|motion)/);
});

test("idle press uses a finite squash and release on its resting vector", () => {
  const host = document.createElement("div");
  host.innerHTML = slimeSVG({ character: "horn-lavender" }, plain);
  expect(host.querySelector("svg.slime")?.getAttribute("data-state")).toBe("idle");
  expect(host.querySelector(".slime-loop, .slime-idle")).toBeNull();
  expect(css).toContain(':is(.mb-row, .mb-avbtn, .mb-preset, .mb-av-slime):active .slime-surface:not([data-slime-still], [data-state="thinking"]) { scale: 1.12 0.84; transition: scale 90ms cubic-bezier(0.2, 0.8, 0.3, 1); }');
  expect(css).not.toMatch(/--slime-(?:touch|squish)/);
  expect(css).toContain("transition: scale 480ms");
});

test("every state keeps the body and the costume, and only its eyes change: nothing is drawn on the slime or around it", () => {
  for (const state of catalogStates) {
    const drawing = document.createElement("div");
    drawing.innerHTML = slimeSVG({ character: "horn-lavender" }, { ...plain, state });
    expect(drawing.querySelector(".slime-body")).not.toBeNull();
    expect(drawing.querySelector(".slime-mark")).not.toBeNull();
    expect(drawing.querySelector(".slime-drop")).toBeNull();
    expect(drawing.querySelector(".slime-bubble, .slime-cel-prop")).toBeNull();
    expect(drawing.querySelector("svg .slime-dots, .slime-blocked, .slime-ribbons, .slime-z")).toBeNull();
    expect(drawing.querySelectorAll(".slime-dots"), state).toHaveLength(state === "thinking" ? 1 : 0);
  }
  expect(css).not.toMatch(/slime-dot-pulse|slime-attention|slime-ribbon-orbit|slime-z|visibility: hidden;[^}]*slime-press/);
});

test("no state has detached droplet or bubble styles, keyframes or cel props", () => {
  expect(css).not.toMatch(/slime-(?:drop|bubble|sweat|drip)\b|--slime-liquid-alpha/);
  expect(keyframes.map(({ name }) => name)).not.toContain("slime-sleeping-body");
  for (const state of ["idle", "thinking", "working", "searching", "computer", "waiting", "blocked", "done", "error", "sleeping", "arriving"] as SlimeState[]) {
    const host = document.createElement("div");
    host.innerHTML = slimeSVG({ character: "horn-lavender" }, { ...plain, state });
    expect(host.querySelector(".slime-drop, .slime-bubble, .slime-cel-prop"), state).toBeNull();
  }
});

test("a slime far out of sight takes its new state without reading its pose", () => {
  document.body.innerHTML = `<div class="slime-surface" data-offscreen>${slimeFaceHTML({ id: 21 }, 40, "", true)}</div><div>${slimeFaceHTML({ id: 21 }, 40, "", true)}</div>`;
  const [far, near] = document.querySelectorAll<SVGElement>('svg.slime[data-slime-member="21"]');
  const styled = vi.spyOn(window, "getComputedStyle");
  try {
    setSlimeState(21, "thinking");
    const readFar = styled.mock.calls.filter(([element]) => far!.contains(element as Node) || element === far).length;
    const readNear = styled.mock.calls.filter(([element]) => near!.contains(element as Node) || element === near).length;
    expect([far!.dataset.state, near!.dataset.state]).toEqual(["thinking", "thinking"]);
    expect(readFar).toBe(0);
    expect(readNear).toBe(0);
    expect(far!.dataset.transitioning).toBeUndefined();
  } finally { styled.mockRestore(); setSlimeState(21, "idle"); }
});


test("visible changes and interrupted handovers never read computed styles", async () => {
  const animated = vi.spyOn(Element.prototype, "animate");
  document.body.innerHTML = slimeFaceHTML({ id: 81 }, 40, "", true) + slimeFaceHTML({ id: 81, avatar: "slime:horn-lavender" }, 40, "", true);
  const svgs = [...document.querySelectorAll<SVGElement>('svg.slime[data-slime-member="81"]')];
  const read = window.getComputedStyle.bind(window), states: string[][] = [];
  const styled = vi.spyOn(window, "getComputedStyle").mockImplementation((...args) => {
    states.push(svgs.map(svg => svg.dataset.state!));
    return read(...args);
  });
  try {
    setSlimeState(81, "working");
    setSlimeState(81, "searching");
    setSlimeState(81, "done");
    const transforms = animated.mock.calls.flatMap(([frames]) => Array.isArray(frames) ? frames : []).filter(frame => 'translate' in frame);
    expect(transforms.length).toBeGreaterThan(0);
    expect(transforms.every(frame => !Object.keys(frame).some(key => key.startsWith('--')))).toBe(true);
    expect(states).toEqual([]);
    expect(svgs.every(svg => svg.dataset.state === "done")).toBe(true);
    setSlimeState(81, "working");
    await vi.waitFor(() => expect(svgs.every(svg => svg.parentElement!.querySelector(".slime-loop-body"))).toBe(true));
  } finally { styled.mockRestore(); setSlimeState(81, "idle"); }
});

test("a simultaneous presence burst mounts at most one visible strip per frame", () => {
  const frames: FrameRequestCallback[] = [];
  const created = vi.spyOn(document, 'createElement');
  let time = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => time);
  const animated = vi.spyOn(Element.prototype, 'animate');
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => { frames.push(callback); return frames.length; });
  document.body.innerHTML = [91,92,93].map(id => slimeFaceHTML({id},40,"",true)).join('');
  for (const id of [91,92,93]) setSlimeState(id,'working');
  expect(document.querySelectorAll('.slime-loop-body')).toHaveLength(0);
  const observer = new MutationObserver(() => {});
  observer.observe(document.body, {subtree:true, attributes:true, attributeFilter:['data-state','data-moved']});
  for (let count = 1; count <= 3; count++) {
    time += 16; frames.shift()!(time);
    expect(document.querySelectorAll('.slime-loop-body')).toHaveLength(count);
    const svg = document.querySelector<SVGElement>(`svg.slime[data-slime-member="${90+count}"]`)!;
    const strip = svg.parentElement!.querySelector<HTMLElement>('.slime-loop-body')!;
    expect(Number.parseFloat(strip.querySelector<HTMLElement>('.slime-cels')!.style.animationDelay)).toBe(Number.parseFloat(svg.style.getPropertyValue('--slime-delay')) - count*16);
    expect(animated.mock.calls.filter(([frames]) => Array.isArray(frames) && frames[0]?.visibility === 'visible')).toHaveLength(3);
    expect(observer.takeRecords()).toHaveLength(0);
  }
  expect(created.mock.calls.filter(([tag]) => tag === 'template').length).toBeLessThanOrEqual(1);
  const bodies = [...document.querySelectorAll('.slime-loop-body')];
  expect(new Set(bodies).size).toBe(3);
  bodies[0]!.remove();
  expect(bodies[1]!.isConnected && bodies[2]!.isConnected).toBe(true);
  observer.disconnect();
  for (const id of [91,92,93]) setSlimeState(id,'idle');
});

test("a heavy state's strips go in a slice a frame, out of sight, and show together, and a newer state drops the rest", () => {
  const frames: FrameRequestCallback[] = [];
  let time = 5000;
  vi.spyOn(performance, 'now').mockImplementation(() => time);
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => { frames.push(callback); return frames.length; });
  document.body.innerHTML = slimeFaceHTML({ id: 95, avatar: "slime:horn-lavender" }, 40, "", true);
  const svg = document.querySelector<SVGElement>('svg.slime[data-slime-member="95"]')!;
  const surface = svg.parentElement!;
  const frame = (): void => { time += 16; frames.shift()!(time); };
  const nodes = (): number => surface.querySelectorAll('.slime-loop *').length;
  setSlimeState(95, 'searching');
  frame();
  const loops = [...surface.querySelectorAll('.slime-loop')];
  expect(loops).toHaveLength(2);
  expect(loops.every(loop => loop.hasAttribute('data-slime-loading'))).toBe(true);
  let last = nodes();
  expect(last).toBeGreaterThan(0);
  let slices = 1;
  while (surface.querySelector('.slime-loop[data-slime-loading]')) {
    frame(); slices++;
    expect(nodes()).toBeGreaterThan(last);
    expect(nodes() - last).toBeLessThan(700);
    last = nodes();
    expect(slices).toBeLessThan(100);
  }
  expect(slices).toBeGreaterThan(2);
  expect(last).toBeGreaterThan(500);
  expect(surface.querySelectorAll('.slime-loop[data-slime-loading]')).toHaveLength(0);
  expect([...surface.querySelectorAll('.slime-loop')]).toEqual(loops);
  setSlimeState(95, 'waiting');
  frame();
  setSlimeState(95, 'searching');
  frame();
  const half = [...surface.querySelectorAll('.slime-loop')];
  expect(half.every(loop => loop.hasAttribute('data-slime-loading'))).toBe(true);
  setSlimeState(95, 'working');
  expect(surface.querySelectorAll('.slime-loop')).toHaveLength(0);
  frame();
  expect(half.every(loop => !loop.isConnected)).toBe(true);
  expect(half.some(loop => loop.querySelector('.slime-cel-body, .slime-cel-eye'))).toBe(true);
  expect(surface.querySelectorAll('.slime-loop-body')).toHaveLength(1);
  expect(surface.querySelector('.slime-loop[data-slime-loading]')).toBeNull();
  setSlimeState(95, 'idle');
});


test("a slime is a picture unless it moves: whatever its member does, it keeps its resting pose and no clock", () => {
  followSlimeRoster([{ id: 301, activity: "working" }]);
  const picture = slimeFaceHTML({ id: 301, avatar: "slime:horn-lavender" }, 40), moving = slimeFaceHTML({ id: 301, avatar: "slime:horn-lavender" }, 40, "", true);
  expect(picture).toContain('data-state="idle"');
  expect(moving).toContain('data-state="working"');
  for (const marker of ["slime-loop", "data-slime-member", "data-slime-mounted", "--slime-delay", "--slime-tempo", "--slime-since"]) expect(picture, marker).not.toContain(marker);
  expect(picture).toContain("data-slime-still");
  expect(picture).toContain("slime-marks");
  setSlimeState(301, "searching");
  const host = document.createElement("div");
  host.innerHTML = picture + moving;
  expect([...host.querySelectorAll<SVGElement>("svg.slime")].map(svg => svg.dataset.state)).toEqual(["idle", "working"]);
  setSlimeState(301, "thinking");
  expect([...host.querySelectorAll<SVGElement>("svg.slime")].map(svg => svg.dataset.state)).toEqual(["idle", "working"]);
});

test("a picture keeps the states that are poses without motion, asleep and at rest, and a wait for the owner is only a slime at rest", () => {
  const state = (member: Parameters<typeof slimeFaceHTML>[0]): string | undefined => {
    const el = document.createElement("div"); el.innerHTML = slimeFaceHTML(member, 40); return stateIn(el);
  };
  expect(state({ id: 302 })).toBe("idle");
  expect(state({ id: 302, waiting: true })).toBe("idle");
  expect(state({ id: 302, last_at: Date.now() - 3 * 24 * 60 * 60 * 1000 })).toBe("sleeping");
  for (const wanted of ["thinking", "working", "blocked", "done", "error", "arriving"] as const)
    expect(slimeSVG({ color: "sky" }, { state: wanted })).toContain('data-state="idle"');
});

test("faceHTML moves only when asked, for Raphael and for a member alike", () => {
  for (const member of [{ id: 0, name: "Raphael" }, { id: 303, name: "Ada", avatar: "slime:horn-sash-blue" }]) {
    expect(faceHTML(member, 40), String(member.id)).toContain("data-slime-still");
    expect(faceHTML(member, 40, { moving: true }), String(member.id)).not.toContain("data-slime-still");
    expect(faceHTML(member, 40, { moving: true }), String(member.id)).toContain(`data-slime-member="${member.id}"`);
  }
});

test("the header's picture keeps its body still while its eyes show what the member does", () => {
  document.body.innerHTML = slimeFaceHTML({ id: 321, avatar: "slime:horn-lavender" }, 22, "mb-pill-face", "eyes");
  const face = document.querySelector<HTMLElement>(".slime-surface")!;
  const shown = (root: ParentNode): (string | undefined)[] => [root.querySelector<HTMLElement>(".slime-surface")!.dataset.state, stateIn(root as Element), root.querySelector<SVGElement>(".slime-shape:last-child")!.dataset.eyes];
  expect(face.dataset.slimeStill).toBe("321");
  for (const state of ["thinking", "working", "blocked", "error", "sleeping", "idle"] as SlimeState[]) {
    setSlimeState(321, state);
    expect(shown(document.body), state).toEqual([state, state, state]);
    const again = document.createElement("div"); again.innerHTML = slimeFaceHTML({ id: 321, avatar: "slime:horn-lavender" }, 22, "mb-pill-face", "eyes");
    expect(shown(again), state).toEqual([state, state, state]);
    expect(document.querySelector(".slime-dots"), state).toBeNull();
    expect(again.querySelector(".slime-dots"), state).toBeNull();
  }
  expect(document.querySelector(".slime-loop, [data-slime-member]")).toBeNull();
  expect(EYES.thinking.path).toBe(EYES.idle.path);
  expect(css).toContain('.slime[data-state="thinking"] .slime-follow { translate: -3px -5px; }');
  expect(css).toContain('.slime-surface[data-slime-still] .slime:not([data-state="sleeping"]) .slime-motion { translate: none; rotate: none; scale: none; }');
});

test("the pictures of the picker, the maker and the stores never move", () => {
  const picker = document.createElement("div");
  picker.innerHTML = slimePickerHTML(null, same);
  const surfaces = [...picker.querySelectorAll(".slime-surface")];
  expect(surfaces.length).toBeGreaterThan(50);
  expect(surfaces.every(surface => surface.hasAttribute("data-slime-still"))).toBe(true);
});

test("slime.css holds a picture still against every rule that could move it", () => {
  expect(css).toContain(".slime-surface[data-slime-still], .slime-surface[data-slime-still] * { animation: none !important; transition: none !important; }");
  expect(css).toContain(':active .slime-surface:not([data-slime-still], [data-state="thinking"]) {');
});

test("every slime of the first-run guide gives the sidebar's own squish, which a picture's rule would otherwise stop", () => {
  const springBack = css.match(/^\.slime-surface \{[^}]*?transition: (scale 480ms linear\([^)]*\));/m)?.[1];
  const pushDown = css.match(/^:is\(\.mb-row[^{]*\):active \.slime-surface:not\(\[data-slime-still\], \[data-state="thinking"\]\) \{ scale: ([^;]*); transition: ([^;]*); \}/m);
  expect(springBack).toBeTruthy();
  expect(pushDown).toBeTruthy();
  const block = css.match(/@media \(prefers-reduced-motion: no-preference\) \{\r?\n([^]*?)\r?\n\}/)?.[1] ?? "";
  expect(block).toContain(`.ob .slime-surface[data-slime-still] { transition: ${springBack} !important; }`);
  expect(block).toContain(`.ob :is(.mb-preset, .mb-av-slime):active .slime-surface[data-slime-still] { scale: ${pushDown![1]}; transition: ${pushDown![2]} !important; }`);
  expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[^]*?\.slime-surface \{ transform: none !important; translate: none !important; rotate: none !important; scale: none !important; \}/);
});

test("a roster read hands a face on screen over before the redraw, so the redraw keeps it", () => {
  document.body.innerHTML = slimeFaceHTML({ id: 311 }, 40, "", true);
  expect(stateIn(document.body)).toBe("idle");
  followSlimeRoster([{ id: 311, activity: "working" }]);
  expect(stateIn(document.body)).toBe("working");
  const drawn = document.createElement("div"); drawn.innerHTML = slimeFaceHTML({ id: 311 }, 40, "", true);
  expect(stateIn(drawn)).toBe(stateIn(document.body));
  followSlimeRoster([{ id: 311, activity: "idle" }]);
  expect(stateIn(document.body)).toBe("idle");
  followSlimeRoster([{ id: 311, activity: "thinking", waiting: true }]);
  expect(stateIn(document.body)).toBe("blocked");
  const svg = document.body.querySelector("svg.slime")!;
  const seen: string[] = [];
  new MutationObserver(records => records.forEach(record => seen.push(record.attributeName ?? ""))).observe(svg, { attributes: true, subtree: true, childList: true });
  followSlimeRoster([{ id: 311, activity: "thinking", waiting: true }]);
  return Promise.resolve().then(() => expect(seen).toEqual([]));
});

test("the core takes every slime the picker offers: its rule for a slime's name fits each character and each colour", () => {
  const store = readFileSync(resolve(__dirname, "../../../core/src/raphael_core/members/store.py"), "utf8");
  const name = /^_SLIME_NAME = r"([^"]+)"$/m.exec(store)?.[1];
  const avatar = /^_AVATAR = re\.compile\(rf"([^"]+)"\)$/m.exec(store)?.[1];
  expect(name, "the core's rule for a slime's name").toBeTruthy();
  expect(avatar, "the core's rule for an avatar").toBeTruthy();
  const rule = new RegExp(`^(?:${avatar!.replace(/\{\{/g, "{").replace(/\}\}/g, "}").split("{_SLIME_NAME}").join(name!)})$`);
  const offered = [...catalogButtons.map(button => pickSlime(button)!), ...Array.from({ length: 40 }, (_, id) => defaultSlimeAvatar(id))];
  expect(offered).toHaveLength(catalogIds.length + 40);
  expect(offered.filter(saved => !rule.test(saved))).toEqual([]);
  expect(offered).toContain("slime:oni-red");
  expect(offered.filter(saved => saved.includes("-")).length).toBeGreaterThan(30);
  for (const bad of ["slime:", "slime:-red", "slime:oni-", "slime:oni--red", "slime:Oni-Red", "slime:oni red", "slime:../x", "slime:a:b:c"]) expect(rule.test(bad), bad).toBe(false);
});

test("eyes turn all the way at half a face's width from it, plainly at every size, and always by whole pixels", () => {
  expect(gazeToward(0, 0, 40)).toEqual({ x: 0, y: 0 });
  for (const [size, side, up, down] of [[22, 3, 1, 2], [24, 3, 1, 2], [28, 3, 1, 2], [36, 4, 1, 2], [40, 5, 1, 3]] as const) {
    const pixel = Math.round(16.25 * size / 92) / 13, moved = (dx: number, dy: number): number[] => Object.values(gazeToward(dx, dy, size)).map(units => Math.round(units * pixel * 100) / 100 || 0);
    expect(moved(-1000, 0), `${size}`).toEqual([-side, 0]);
    expect(moved(size / 2, 0), `${size}`).toEqual([side, 0]);
    expect(moved(0, -1000), `${size}`).toEqual([0, -up]);
    expect(moved(0, 1000), `${size}`).toEqual([0, down]);
    for (const part of moved(size / 5, size / 7)) expect(Number.isInteger(part), `${size}`).toBe(true);
  }
  expect(gazeToward(1000, 0, 96)).toEqual({ x: 9.2, y: 0 });
  for (const state of catalogStates) {
    const { side } = EYES[state].reach;
    expect(side, state).toBeGreaterThanOrEqual(5);
  }
});

function pointAt(target: Element, x: number, y: number, pointerType = "mouse"): void {
  target.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y, pointerType, bubbles: true }));
  vi.advanceTimersToNextFrame();
}

function watching(html: string, look: (faces: HTMLElement[]) => void): void {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame"] });
  try {
    document.body.innerHTML = `${html}<p id="away">外面</p>`;
    const faces = [...document.querySelectorAll<HTMLElement>(".slime-surface")];
    for (const face of faces) face.getBoundingClientRect = () => ({ left: 100, top: 100, width: 40, height: 40, right: 140, bottom: 140, x: 100, y: 100, toJSON: () => ({}) }) as DOMRect;
    look(faces);
    document.dispatchEvent(new PointerEvent("pointerout", { relatedTarget: null }));
    vi.advanceTimersToNextFrame();
    expect(document.querySelectorAll("[data-slime-gazing]")).toHaveLength(0);
  } finally {
    vi.useRealTimers();
    document.body.innerHTML = "";
  }
}

const picture = slimeSVG({ character: "horns-red" }, { now: plain.now });
test.each([
  ["the header's name", `<button class="mb-title">${picture}<span id="on">紅</span></button>`],
  ["a group chat's heading", `<div class="au-room-heading"><b id="on">小組</b><div class="au-room-faces"><span class="au-room-participant">${picture}</span></div></div>`],
  ["a turn of the conversation", `<li class="tn"><div class="live-presence">${picture}</div><p id="on">一句話</p></li>`],
  ["a card", `<article>${picture}<p id="on">一張卡</p></article>`],
  ["a dialog", `<div role="dialog"><header>${picture}</header><p id="on">一段話</p></div>`],
  ["a slime on its own", `<div>${picture.replace('class="slime-surface"', 'class="slime-surface" id="on"')}</div>`],
])("a face looks at the pointer anywhere on %s, and is as before once the pointer leaves", (_, html) => {
  watching(html, ([face]) => {
    pointAt(document.querySelector("#on")!, 300, 120);
    expect(face!.hasAttribute("data-slime-gazing")).toBe(true);
    expect(parseFloat(face!.style.getPropertyValue("--slime-gaze-x"))).toBeGreaterThan(8);
    pointAt(document.querySelector("#on")!, 104, 120);
    expect(parseFloat(face!.style.getPropertyValue("--slime-gaze-x"))).toBeLessThan(0);
    pointAt(document.querySelector("#away")!, 300, 120);
    expect(face!.hasAttribute("data-slime-gazing")).toBe(false);
    expect(face!.style.getPropertyValue("--slime-gaze-x")).toBe("");
    pointAt(document.querySelector("#on")!, 300, 120, "touch");
    expect(face!.hasAttribute("data-slime-gazing")).toBe(false);
  });
  expect(css).toContain(".slime-surface[data-slime-gazing] .slime[data-state] .slime-follow { translate: var(--slime-gaze-x, 0px) var(--slime-gaze-y, 0px); }");
  expect(css).toMatch(/\.slime-surface\[data-slime-gazing\] > \.slime-loop-eyes \{ translate: calc\(var\(--slime-gaze-x, 0px\)/);
});

test("of several faces only those of the thing under the pointer look: one choice of a picker, every face of a group's row", () => {
  watching(`<div role="dialog" id="box">${picture}<div class="mb-slime-characters">${slimeCharactersHTML(null, same, "", "red")}</div></div>
    <div class="mb-item" id="room"><button>${picture}${picture}${picture}</button></div>`, faces => {
    const looking = (): number[] => faces.flatMap((face, index) => face.hasAttribute("data-slime-gazing") ? [index] : []);
    pointAt(document.querySelector("[data-slime-character] .slime-surface")!, 104, 120);
    expect(looking()).toEqual([0, 1]);
    pointAt(document.querySelector("#box")!, 300, 120);
    expect(looking()).toEqual([0]);
    pointAt(document.querySelector("#room")!, 300, 120);
    expect(looking()).toEqual([faces.length - 3, faces.length - 2, faces.length - 1]);
  });
});

const CHOICES = ":is(.mb-item, .au-room-row, .rz-entry, .mb-preset-slime, .template-starter, .side-search-row)";
const gazeOf = (face: HTMLElement): string[] => [face.style.getPropertyValue("--slime-gaze-x"), face.style.getPropertyValue("--slime-gaze-y")];
const eyesOf = (face: Element): string | undefined => face.querySelector<SVGElement>(".slime-shape:last-child")!.dataset.eyes;
const moving = slimeSVG({ character: "horns-red" }, { now: plain.now, moving: true, state: "working" });

test.each([
  ["a row of the member list", `<div class="mb-item"><button class="mb-row">${moving}<span>紅</span></button><button id="on">…</button></div>`],
  ["a group chat's row", `<div class="au-room-row"><button class="mb-row">${picture}<span id="on">組</span></button></div>`],
  ["the first member's button", `<button class="rz-entry">${picture}<span id="on">紅</span></button>`],
  ["a choice of the picker", `<button class="mb-preset mb-preset-slime" aria-pressed="true"><span id="on">紅</span>${picture}</button>`],
  ["a starter", `<button class="template-starter">${picture}<span id="on">紅</span></button>`],
  ["a search card's row", `<button class="nav side-search-row">${picture}<span id="on">紅</span></button>`],
])("a face of %s looks aside at rest and straight ahead while the pointer is anywhere on it", (_, html) => {
  watching(html, ([face]) => {
    expect(face!.hasAttribute("data-slime-gazing")).toBe(false);
    for (const x of [300, 104]) {
      pointAt(document.querySelector("#on")!, x, 20);
      expect(face!.hasAttribute("data-slime-gazing")).toBe(true);
      expect(gazeOf(face!)).toEqual(["0px", "0px"]);
    }
  });
  expect(css).toContain(`${CHOICES} .slime:is([data-state="idle"], [data-state="working"]) .slime-follow { translate: 8px -2.5px; }`);
  expect(css).toContain(`${CHOICES.replace(":is", ":where")} .slime-loop-eyes[data-state="working"] { translate: calc(8px * var(--slime-face-scale)`);
});

test("the one whose conversation is open looks straight ahead and stays awake until another becomes current", () => {
  const asleep = slimeSVG({ character: "horns-red" }, { now: plain.now, state: "sleeping" });
  watching(`<div class="mb-item"><button aria-current="true">${asleep}</button></div><div class="mb-item"><button aria-current="false">${asleep}</button></div>`, ([first, second]) => {
    const [a, b] = [...document.querySelectorAll("button")];
    lookAgain();
    expect([eyesOf(first!), eyesOf(second!)]).toEqual(["idle", "sleeping"]);
    pointAt(a!, 300, 120);
    pointAt(document.querySelector("#away")!, 300, 120);
    expect(eyesOf(first!)).toBe("idle");
    a!.setAttribute("aria-current", "false");
    b!.setAttribute("aria-current", "true");
    lookAgain();
    expect([eyesOf(first!), eyesOf(second!)]).toEqual(["sleeping", "idle"]);
  });
  expect(css).toContain(':is(.mb-item, .au-room-row) [aria-current="true"] .slime[data-state] .slime-follow, .rz-entry[aria-current="true"] .slime[data-state] .slime-follow, .side-search-row[data-lit] .slime[data-state] .slime-follow { translate: 0px 0px; }');
});

test("the lit row of a search card looks straight ahead and stays awake until the light moves on", () => {
  const asleep = slimeSVG({ character: "horns-red" }, { now: plain.now, state: "sleeping" });
  watching(`<div><button class="nav side-search-row">${asleep}</button><button class="nav side-search-row">${asleep}</button></div>`, ([first, second]) => {
    const rows = document.querySelector<HTMLButtonElement>(".side-search-row")!.parentElement!;
    const lit = litRows(rows);
    lit.drawn("");
    expect([eyesOf(first!), eyesOf(second!)]).toEqual(["idle", "sleeping"]);
    rows.querySelectorAll("button")[1]!.dispatchEvent(new Event("focusin", { bubbles: true }));
    expect([eyesOf(first!), eyesOf(second!)]).toEqual(["sleeping", "idle"]);
  });
  expect(css).toContain(".side-search-row[data-lit] .slime-surface > .slime-loop-eyes { translate: 0px 0px; }");
  expect(css).toContain(".side-search-row[data-lit] .slime[data-state] .slime-own-eyes { translate: 0px 0px; }");
});

test.each([
  ["the details panel", `<aside class="mb-det"><span class="mb-panel-identity"><button>${picture}</button></span><section><button id="on">分頁</button></section></aside>`],
  ["the settings page", `<div class="ms-pane"><div class="ms-id">${picture}</div><div class="ms-main"><label id="on">名稱</label></div></div>`],
])("the face heading %s follows the pointer from any place in it", (_, html) => {
  watching(html, ([face]) => {
    pointAt(document.querySelector("#on")!, 300, 120);
    expect(parseFloat(gazeOf(face!)[0]!)).toBeGreaterThan(8);
    pointAt(document.querySelector("#on")!, 104, 120);
    expect(parseFloat(gazeOf(face!)[0]!)).toBeLessThan(0);
    pointAt(document.querySelector("#away")!, 300, 120);
    expect(face!.hasAttribute("data-slime-gazing")).toBe(false);
  });
});

test("a sleeping slime opens its eyes while it is looked at, and with reduced motion eyes only look straight ahead", () => {
  const asleep = slimeSVG({ character: "horns-red" }, { now: plain.now, state: "sleeping" });
  watching(`<button>${asleep}</button>`, ([face]) => {
    const eyes = (): string | undefined => face!.querySelector<SVGElement>(".slime-shape:last-child")!.dataset.eyes;
    expect(eyes()).toBe("sleeping");
    pointAt(face!, 300, 120);
    expect([eyes(), face!.dataset.state]).toEqual(["idle", "sleeping"]);
    pointAt(document.querySelector("#away")!, 300, 120);
    expect(eyes()).toBe("sleeping");
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    try {
      pointAt(face!, 300, 120);
      expect([face!.style.getPropertyValue("--slime-gaze-x"), face!.style.getPropertyValue("--slime-gaze-y")]).toEqual(["0px", "0px"]);
      expect(face!.querySelectorAll(".slime-shape")).toHaveLength(1);
    } finally { vi.unstubAllGlobals(); }
  });
});

test("a dark slime carries the mark of the light rim the dark theme draws round it; a bright one does not", () => {
  expect(isDark("#272F4E")).toBe(true);
  expect(isDark("#3DB5FF")).toBe(false);
  const host = document.createElement("div");
  host.innerHTML = slimeSVG({ character: "penguin" }, { now: plain.now });
  const rim = host.querySelector('.slime-back .slime-rim[data-rim="dark"]')!;
  expect(rim.querySelector('path[d^="M 37 31 Q 30 17"]')).not.toBeNull();
  expect(rim.querySelector('path[d^="M 8 70"]')?.getAttribute("d")).toBe(host.querySelector(".slime-body")!.getAttribute("d"));
  expect(rim.querySelector('circle[fill="#E9EDF4"]')).not.toBeNull();
  expect(slimeSVG({ character: "blue-plain" }, { now: plain.now })).not.toContain("slime-rim");
});

test("a bright slime that wears something dark gets the rim round what it wears, not round its body", () => {
  const host = document.createElement("div");
  host.innerHTML = slimeSVG({ character: "horns-red" }, { now: plain.now });
  const rim = host.querySelector('.slime-back .slime-rim[data-rim="dark"]')!;
  expect(rim.querySelectorAll("path")).toHaveLength(1);
  expect(rim.querySelector('path[fill="#2B2430"]')?.getAttribute("d")).toBe(host.querySelector(".slime-marks path")!.getAttribute("d"));
  expect(slimeSVG({ character: "small-horns-pink" }, { now: plain.now })).not.toContain('data-rim="dark"');
});

test("a dark slime and the dark horns of a brighter slime keep their light rim in every motion cel", () => {
  const host = document.createElement("div");
  for (const character of ["penguin", "horns-red"] as const) {
    for (const state of catalogStates.filter(loopState)) {
      host.innerHTML = slimeSVG({ character }, { ...plain, state });
      const bodies = host.querySelectorAll(".slime-loop-body .slime-cel-body");
      expect(bodies, state).toHaveLength(celCount(state));
      for (const body of bodies) {
        const cel = body.parentElement!;
        const rim = cel.querySelector('.slime-rim[data-rim="dark"]')!;
        if (character === "penguin") {
          expect(rim.querySelector('path[d^="M 8 70"]')?.getAttribute("d"), state).toBe(body.getAttribute("d"));
        } else {
          const horns = body.nextElementSibling!;
          expect(rim.querySelectorAll("path"), state).toHaveLength(1);
          expect(rim.querySelector('path[fill="#2B2430"]')?.getAttribute("d"), state).toBe(horns.getAttribute("d"));
          const turn = horns.getAttribute("transform");
          if (state === "searching") expect(turn, state).toMatch(/^rotate\(/);
          expect(rim.querySelector(".slime-mark")?.getAttribute("transform"), state).toBe(turn);
        }
      }
    }
  }
});

test("only near-white parts of a slime get a dark rim in the light theme", () => {
  const host = document.createElement("div");
  const fills = (character: SlimeCharacter): (string | null)[] => {
    host.innerHTML = slimeSVG({ character }, { now: plain.now });
    const rim = host.querySelector('.slime-back .slime-rim[data-rim="light"]')!;
    return [...rim.querySelectorAll("path, circle, rect, ellipse")].map(shape => shape.getAttribute("fill"));
  };
  expect(fills("dragon-ice")).toEqual(["#EFFBFF", "#FFFFFF"]);
  expect(fills("penguin")).toEqual(["#FFFFFF", "#E9EDF4", "#E9EDF4"]);
  expect(fills("small-horns-pink")).toEqual(["#FBEFE3"]);
  expect(slimeSVG({ character: "horns-red" }, { now: plain.now })).not.toContain('data-rim="light"');
});

test("each theme shows only its own slime rim", () => {
  expect(css.split(/\r?\n/).filter(line => line.includes(".slime-rim") && line.includes("display:"))).toEqual([
    ".slime-rim { display: none; }",
    ':root[data-theme="dark"] .slime-rim[data-rim="dark"], :root:not([data-theme="dark"]) .slime-rim[data-rim="light"] { display: inline; }',
  ]);
  expect(css).toMatch(/\.slime-rim :is\(path, circle, rect, ellipse\) \{[^}]*stroke: var\(--text-2\); stroke-width: 1\.6px; vector-effect: non-scaling-stroke;/);
  expect(css).not.toMatch(/\.slime-cel-body\b[^{}]*\{[^}]*\bstroke:/);
});
