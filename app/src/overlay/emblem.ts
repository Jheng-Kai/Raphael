const TAU = Math.PI * 2;
const clamp = (x: number, a = 0, b = 1): number => Math.max(a, Math.min(b, x));

export type Mode = "listening" | "thinking" | "operating" | "steady";
export type Phase = "hidden" | "appear" | "vanish" | Mode;

export type Keyframes = ReadonlyArray<readonly [number, number]>;

export function kf(table: Keyframes, t: number): number {
  if (t <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    if (t <= table[i][0]) {
      const [t0, v0] = table[i - 1];
      const [t1, v1] = table[i];
      return v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
    }
  }
  return table[table.length - 1][1];
}

export const tick = (t: number): number => Math.floor(t * 24 + 1e-6) / 24;

export const RATE = (3.55 * Math.PI) / 180;
export const OPERATING_SPEEDUP = 2.5;
const TEX_HALF = 104 / 97;
const RING_R = 0.6;

export const AP = {
  dur: 0.833,
  point: [[0, 0.012], [0.033, 0.02], [0.067, 0.034], [0.133, 0.045], [0.167, 0.05]],
  pointA: [[0, 0.55], [0.033, 0.85], [0.067, 1]],
  ringR: [[0.167, 0.34], [0.2, 0.42], [0.233, 0.5], [0.3, 0.55], [0.333, 0.57], [0.367, 0.585], [0.433, 0.6]],
  glyphR: [[0.133, 0.08], [0.167, 0.12], [0.2, 0.16], [0.233, 0.21], [0.3, 0.26], [0.333, 0.31], [0.367, 0.37], [0.4, 0.43], [0.467, 0.48], [0.5, 0.53], [0.533, 0.62], [0.567, 0.68], [0.6, 0.71], [0.667, 0.75], [0.7, 0.79], [0.733, 0.82], [0.767, 0.84], [0.833, 0.86]],
  glyphMix: [[0.133, 0], [0.233, 0.14], [0.333, 0.23], [0.467, 0.32], [0.5, 0.41], [0.533, 0.5], [0.567, 0.77], [0.6, 0.86], [0.667, 0.95], [0.7, 1]],
  glyphGlow: [[0.133, 1], [0.267, 0.8], [0.4, 0.35], [0.533, 0.1], [0.633, 0]],
  haloA: [[0.2, 0], [0.267, 0.8], [0.367, 0.6], [0.433, 0]],
  rays: [[0.15, 0.05], [0.2, 0.15], [0.267, 0.3], [0.333, 0.5], [0.4, 0.75], [0.5, 1]],
} as const satisfies Record<string, number | Keyframes>;

export const VA = {
  dur: 0.467,
  ringR: [[0, 0.59], [0.033, 0.55], [0.067, 0.52], [0.1, 0.46], [0.167, 0.41], [0.2, 0.35], [0.233, 0.3], [0.267, 0.24], [0.333, 0.18], [0.367, 0.13], [0.4, 0.08], [0.433, 0.04], [0.467, 0]],
  ringW: [[0, 0.06], [0.2, 0.05], [0.267, 0.04], [0.333, 0.03], [0.4, 0.022], [0.467, 0.015]],
  glyphA: [[0, 1], [0.033, 0.95], [0.067, 0.85], [0.1, 0.7], [0.167, 0.45], [0.2, 0.32], [0.233, 0.2], [0.267, 0.12], [0.333, 0.04], [0.367, 0]],
  rays: [[0, 1], [0.167, 0.6], [0.267, 0.2], [0.333, 0]],
  coreA: [[0, 1], [0.3, 0.7], [0.333, 0.6], [0.367, 0.9], [0.4, 0.9], [0.433, 0.3], [0.467, 0]],
} as const satisfies Record<string, number | Keyframes>;

export interface Params {
  coreR: number;
  coreA: number;
  ringR: number;
  ringW: number;
  ringA: number;
  glyphR: number;
  glyphA: number;
  glyphMix: number;
  glyphGlow: number;
  glyphBlur: number;
  rays: number;
  raysScale: number;
  haloA: number;
  sparkT: number;
}

export function params(phase: Phase, pt: number, lvl: number): Params | null {
  if (phase === "hidden") return null;
  const p: Params = {
    coreR: 0.08 + 0.03 * lvl,
    coreA: 1,
    ringR: RING_R,
    ringW: 0.06 + lvl * 0.05,
    ringA: 1,
    glyphR: 0.86,
    glyphA: 1,
    glyphMix: 1,
    glyphGlow: 0,
    glyphBlur: 0,
    rays: 1,
    raysScale: 1,
    haloA: 0,
    sparkT: -1,
  };
  if (phase === "appear") {
    if (pt < 0.15) {
      p.coreR = kf(AP.point, pt);
      p.coreA = kf(AP.pointA, pt);
      p.ringA = 0;
      p.rays = 0;
    } else {
      p.ringR = kf(AP.ringR, pt);
      p.ringW = pt < 0.4 ? 0.03 : p.ringW;
      p.rays = kf(AP.rays, pt);
    }
    if (pt >= 0.133) {
      p.glyphR = kf(AP.glyphR, pt);
      p.glyphMix = kf(AP.glyphMix, pt);
      p.glyphGlow = kf(AP.glyphGlow, pt);
    } else {
      p.glyphA = 0;
    }
    p.haloA = kf(AP.haloA, pt);
    p.sparkT = pt;
  } else if (phase === "vanish") {
    p.ringR = kf(VA.ringR, pt);
    p.ringW = kf(VA.ringW, pt);
    p.ringA = p.ringR > 0.01 ? 1 : 0;
    p.glyphA = kf(VA.glyphA, pt);
    p.glyphBlur = Math.max(0, 0.5 - p.glyphA) * 0.06;
    p.rays = kf(VA.rays, pt);
    p.raysScale = Math.max(0.15, p.ringR / RING_R);
    p.coreA = kf(VA.coreA, pt);
    p.coreR = 0.08 * Math.max(0.25, p.ringR / RING_R);
  }
  return p;
}

function mulberry32(seed: number): () => number {
  let a = seed;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Mood = "calm" | "angry";

let glyph: HTMLImageElement | null = null;
let tintCanvas: HTMLCanvasElement | null = null;
let completedGlyph: { source: HTMLImageElement; canvas: HTMLCanvasElement } | null = null;
const inkedGlyphs = new Map<Mood, { source: HTMLImageElement; canvas: HTMLCanvasElement }>();

export const glyphTextureReady = (): boolean => !!glyph?.naturalWidth;
let onTextureLoaded: () => void = () => {};

export function loadGlyphTexture(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (typeof Image === "undefined") {
      resolve(null);
      return;
    }
    const image = new Image();
    image.onload = () => {
      glyph = image;
      onTextureLoaded();
      resolve(image);
    };
    image.onerror = () => resolve(null);
    image.src = url;
  });
}

function completeGlyph(tex: HTMLImageElement): CanvasImageSource {
  if (completedGlyph?.source === tex) return completedGlyph.canvas;
  if (typeof document === "undefined") return tex;
  const canvas = document.createElement("canvas");
  canvas.width = tex.naturalWidth;
  canvas.height = tex.naturalHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return tex;
  ctx.drawImage(tex, 0, 0);
  ctx.save();
  ctx.translate(canvas.width / 2, canvas.height / 2);
  const from = 297.5 * Math.PI / 180;
  const to = 301.25 * Math.PI / 180;
  const half = canvas.width / 2;
  ctx.beginPath();
  ctx.arc(0, 0, half, from, to);
  ctx.arc(0, 0, half * 0.67, to, from, true);
  ctx.closePath();
  ctx.clip();
  ctx.rotate(-4 * Math.PI / 180);
  ctx.drawImage(tex, -canvas.width / 2, -canvas.height / 2);
  ctx.restore();
  completedGlyph = { source: tex, canvas };
  return canvas;
}

const INK = { calm: { middle: [236, 104, 26], edge: [247, 198, 28] }, angry: { middle: [170, 18, 32], edge: [255, 96, 72] } } as const;
function inkedGlyph(tex: HTMLImageElement, mood: Mood): CanvasImageSource {
  const kept = inkedGlyphs.get(mood);
  if (kept?.source === tex) return kept.canvas;
  if (typeof document === "undefined") return completeGlyph(tex);
  const canvas = document.createElement("canvas");
  canvas.width = tex.naturalWidth;
  canvas.height = tex.naturalHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return completeGlyph(tex);
  ctx.drawImage(completeGlyph(tex), 0, 0);
  try {
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height), d = image.data, { middle, edge } = INK[mood];
    for (let i = 0; i < d.length; i += 4) {
      if (!d[i + 3]) continue;
      const light = 0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!;
      if (light < 100) { d[i + 3] = 0; continue; }
      const t = clamp((light - 162) / 24);
      for (let c = 0; c < 3; c++) d[i + c] = middle[c]! + (edge[c]! - middle[c]!) * t;
    }
    ctx.putImageData(image, 0, 0);
  } catch {
  }
  inkedGlyphs.set(mood, { source: tex, canvas });
  return canvas;
}

function tinted(tex: HTMLImageElement, mix: number, mood: Mood): CanvasImageSource {
  const inked = inkedGlyph(tex, mood);
  if (mix >= 0.999) return inked;
  if (!tintCanvas) tintCanvas = document.createElement("canvas");
  if (tintCanvas.width !== tex.naturalWidth) {
    tintCanvas.width = tex.naturalWidth;
    tintCanvas.height = tex.naturalHeight;
  }
  const g = tintCanvas.getContext("2d");
  if (!g) return inked;
  g.globalCompositeOperation = "source-over";
  g.clearRect(0, 0, tintCanvas.width, tintCanvas.height);
  g.drawImage(inked, 0, 0);
  g.globalCompositeOperation = "source-atop";
  g.fillStyle = "rgba(255,240,90," + ((1 - mix) * 0.85).toFixed(3) + ")";
  g.fillRect(0, 0, tintCanvas.width, tintCanvas.height);
  return tintCanvas;
}

function glyphRing(ctx: CanvasRenderingContext2D, R: number, p: Params, base: number, dim: number, surface: EmblemSurface = "dark", mood: Mood = "calm"): void {
  ctx.globalAlpha = base * p.glyphA * dim;
  if (p.glyphBlur > 0) ctx.filter = "blur(" + (p.glyphBlur * R).toFixed(2) + "px)";
  const tex = glyph && glyph.naturalWidth ? glyph : null;
  if (tex) {
    const half = TEX_HALF * R * (p.glyphR / 0.86);
    const img = tinted(tex, p.glyphMix, mood);
    ctx.drawImage(img, -half, -half, half * 2, half * 2);
    ctx.filter = "none";
    if (p.glyphGlow > 0.01) {
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = base * p.glyphGlow * 0.9;
      ctx.filter = "blur(" + (1 + R * 0.025 * (p.glyphR / 0.86)).toFixed(2) + "px)";
      ctx.drawImage(img, -half, -half, half * 2, half * 2);
    }
  } else {
    plainGlyphs(ctx, R, p, surface === "transparent");
  }
}

export const BOOST_MAX = 0.3;

export function boostAmount(lvl: number): number {
  if (!Number.isFinite(lvl)) return 0;
  const speech = clamp((lvl - 0.08) / 0.42);
  const loud = clamp((lvl - 0.5) / 0.5);
  return 0.2 * speech * speech * (3 - 2 * speech) + (BOOST_MAX - 0.2) * loud;
}

function plainGlyphs(ctx: CanvasRenderingContext2D, R: number, p: Params, clean = false): void {
  const s = p.glyphR / 0.86;
  const mix = p.glyphMix;
  ctx.lineWidth = Math.max(0.6, R * 0.012);
  ctx.strokeStyle = clean ? "rgba(168,105,20,0.3)" : "rgba(38,16,2,0.6)";
  for (const r of [0.73, 1.0]) {
    ctx.beginPath();
    ctx.arc(0, 0, R * r * s, 0, TAU);
    ctx.stroke();
  }
  ctx.lineWidth = R * 0.12 * s;
  ctx.setLineDash([R * 0.05 * s, R * 0.025 * s, R * 0.11 * s, R * 0.03 * s]);
  ctx.strokeStyle = "rgb(255," + Math.round(176 + 64 * (1 - mix)) + "," + Math.round(38 + 52 * (1 - mix)) + ")";
  ctx.beginPath();
  ctx.arc(0, 0, R * 0.855 * s, 0, TAU);
  ctx.stroke();
  ctx.setLineDash([]);
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, style: string): void {
  ctx.fillStyle = style;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

export type EmblemSurface = "light" | "dark" | "transparent";

export const BACKDROP = { inner: "#222724", outer: "#2c312d", r: 1.035 } as const;

export interface DrawOptions {
  surface?: EmblemSurface;
  tq: number;
  rot: number;
  dim: number;
  calm: number;
  lvl: number;
  boost?: number;
  mood?: Mood;
  small?: boolean;
}

export function drawEmblem(
  ctx: CanvasRenderingContext2D,
  R: number,
  p: Params | null,
  o: DrawOptions,
): void {
  if (!p) return;
  const base = ctx.globalAlpha;
  const angry = o.mood === "angry";
  const unknown = o.surface === "transparent";
  const surface: EmblemSurface = o.surface === "light" ? "dark" : o.surface ?? "dark";
  if (o.surface === "light" && (p.glyphA > 0.003 || p.ringA > 0.01 || p.coreA > 0.01)) {
    ctx.save();
    ctx.globalAlpha = base * Math.max(p.glyphA, Math.min(1, p.ringA), clamp(p.coreA));
    const ground = ctx.createRadialGradient(0, 0, 0, 0, 0, R * BACKDROP.r);
    ground.addColorStop(0, BACKDROP.inner);
    ground.addColorStop(1, BACKDROP.outer);
    ctx.fillStyle = ground;
    ctx.beginPath();
    ctx.arc(0, 0, R * BACKDROP.r, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  if (p.glyphA > 0.003) {
    const boost = typeof o.boost === "number" && Number.isFinite(o.boost) ? clamp(o.boost, 0, BOOST_MAX) : 0;
    const s = p.glyphR / 0.86;
    ctx.save();
    ctx.rotate(o.rot);
    glyphRing(ctx, R, p, base, o.dim, surface, o.mood);
    if (boost > 0.003) {
      ctx.filter = "none";
      ctx.globalCompositeOperation = "lighter";
      glyphRing(ctx, R, p, base * boost, 1, surface, o.mood);
      if (glyph && glyph.naturalWidth) {
        ctx.globalCompositeOperation = "lighter";
        ctx.filter = "blur(" + (1 + R * 0.03 * s).toFixed(2) + "px)";
        glyphRing(ctx, R, p, base * boost * 0.8, 1, surface, o.mood);
        ctx.filter = "none";
      }
    }
    ctx.restore();
  }

  if (p.glyphA > 0.003 && !o.small) {
    ctx.save();
    ctx.globalAlpha = base * p.glyphA * o.dim;
    ctx.strokeStyle = angry ? "rgba(255,96,70,0.4)" : "rgba(242,200,40,0.4)";
    ctx.lineWidth = Math.max(0.5, R * 0.004);
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.745 * (p.glyphR / 0.86), 0, TAU);
    ctx.stroke();
    ctx.restore();
  }

  if (p.haloA > 0.01) {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.strokeStyle = (angry ? "rgba(255,120,90," : "rgba(255,225,90,") + (p.haloA * 0.9).toFixed(3) + ")";
    ctx.lineWidth = Math.max(1.5, R * 0.03);
    ctx.shadowColor = angry ? "rgba(255,90,60,0.9)" : "rgba(255,220,80,0.9)";
    ctx.shadowBlur = R * 0.04;
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.12, 0, TAU);
    ctx.stroke();
    ctx.restore();
  }

  if (p.rays > 0.01) {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    const rnd = mulberry32(5000 + Math.round(o.tq * 24));
    const n = Math.round(36 + 10 * o.lvl * o.calm);
    const rgb = angry ? (unknown ? "236,70,48" : "255,138,108") : unknown ? "222,196,24" : "228,242,96";
    for (let i = 0; i < n; i++) {
      const a = ((i + (rnd() - 0.5) * 0.9) / n) * TAU;
      const pick = rnd();
      const reach = pick < 0.55 ? 0.5 + rnd() * 0.1 : pick < 0.85 ? 0.62 + rnd() * 0.16 : 0.8 + rnd() * 0.35;
      const reaches = R * p.raysScale * reach * (0.94 + 0.12 * o.lvl * o.calm);
      const len = o.small ? Math.min(reaches, R * p.ringR) : reaches;
      const al = clamp((0.5 + 0.45 * rnd()) * p.rays * (0.55 + 0.45 * o.calm) * (unknown ? 1.4 : 1));
      const half = Math.max(0.45, R * 0.0045 * (0.6 + rnd()));
      const x = Math.cos(a), y = Math.sin(a);
      const g = ctx.createLinearGradient(0, 0, x * len, y * len);
      g.addColorStop(0, `rgba(${rgb},${al.toFixed(3)})`);
      g.addColorStop(0.6, `rgba(${rgb},${(al * 0.7).toFixed(3)})`);
      g.addColorStop(1, `rgba(${rgb},${(al * 0.12).toFixed(3)})`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(-y * half, x * half);
      ctx.lineTo(x * len, y * len);
      ctx.lineTo(y * half, -x * half);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  if (p.ringA > 0.01 && p.ringR > 0.005) {
    const rnd = mulberry32(1000 + Math.round(o.tq * 24));
    const N = 13;
    const jit = 0.03;
    const r0 = R * p.ringR;
    const rot0 = -Math.PI / 2 + (rnd() - 0.5) * 0.12;
    ctx.save();
    ctx.beginPath();
    for (let i = 0; i < N; i++) {
      const a = rot0 + ((i + (i ? (rnd() - 0.5) * 0.5 : 0)) / N) * TAU;
      const rr = r0 * (1 + (rnd() - 0.5) * 2 * jit);
      if (i) ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
      else ctx.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
    }
    ctx.closePath();
    ctx.lineJoin = "round";
    const w = o.small ? Math.max(1, Math.round(R * p.ringW)) : Math.max(1, R * p.ringW);
    ctx.lineWidth = w + (o.small ? 1 : unknown ? 3 : 1.5);
    ctx.strokeStyle = unknown ? "rgba(120,70,0,0.55)" : "rgba(8,14,18,0.3)";
    ctx.stroke();
    ctx.shadowColor = angry ? "rgba(255,110,90,0.8)" : "rgba(214,232,244,0.55)";
    ctx.shadowBlur = R * 0.02;
    ctx.lineWidth = w;
    ctx.strokeStyle = "#dde9f1";
    ctx.stroke();
    ctx.restore();
  }

  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  if (p.coreA > 0.01) {
    const a = clamp(p.coreA);
    const gr = R * p.coreR * 1.4 * Math.max(1, p.coreA);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, gr);
    g.addColorStop(0, (angry ? "rgba(255,240,234," : "rgba(236,248,255,") + a.toFixed(3) + ")");
    g.addColorStop(0.12, (angry ? "rgba(255,196,180," : "rgba(226,246,214,") + (0.9 * a).toFixed(3) + ")");
    g.addColorStop(0.4, (angry ? "rgba(255,96,70," : "rgba(210,232,92,") + (0.42 * a).toFixed(3) + ")");
    g.addColorStop(1, angry ? "rgba(255,80,60,0)" : "rgba(200,224,60,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, gr, 0, TAU);
    ctx.fill();
  }
  if (p.sparkT >= 0.2 && p.sparkT <= 0.6) {
    const rs = mulberry32(77);
    for (let k = 0; k < 6; k++) {
      const a = rs() * TAU;
      const rr = (0.62 + rs() * 0.22) * R;
      const life = clamp((p.sparkT - 0.2 - k * 0.03) / 0.2);
      if (life > 0 && life < 1) {
        dot(ctx, Math.cos(a) * rr, Math.sin(a) * rr, Math.max(0.8, R * 0.012), "rgba(255,255,240," + (1 - life).toFixed(3) + ")");
      }
    }
  }
  ctx.restore();
}

interface Syllable {
  t0: number;
  dur: number;
  amp: number;
}
interface SyllableStyle {
  dmin: number;
  dmax: number;
  amin: number;
  amax: number;
  gmin: number;
  gmax: number;
  pause: number;
  pmin: number;
  pmax: number;
}

function makeSyllables(seed: number, total: number, c: SyllableStyle): Syllable[] {
  const r = mulberry32(seed);
  const out: Syllable[] = [];
  let t = 0;
  while (t < total) {
    const dur = c.dmin + r() * (c.dmax - c.dmin);
    out.push({ t0: t, dur, amp: c.amin + r() * (c.amax - c.amin) });
    t += dur + c.gmin + r() * (c.gmax - c.gmin);
    if (r() < c.pause) t += c.pmin + r() * (c.pmax - c.pmin);
  }
  return out;
}

function envAt(syl: Syllable[], t: number): number {
  let v = 0;
  for (const s of syl) {
    if (s.t0 > t) break;
    if (t <= s.t0 + s.dur) v = Math.max(v, s.amp * Math.pow(Math.sin((Math.PI * (t - s.t0)) / s.dur), 0.7));
  }
  return v;
}

const SPEAK = makeSyllables(21, 40, { dmin: 0.1, dmax: 0.16, amin: 0.5, amax: 1.0, gmin: 0.015, gmax: 0.04, pause: 0.1, pmin: 0.25, pmax: 0.4 });
const SPEAK_CYCLE = 36;

export interface PictureCrop {
  x: number;
  y: number;
  zoom: number;
}

export function pictureRect(w: number, h: number, side: number, crop: PictureCrop): { x: number; y: number; w: number; h: number } {
  const cover = side / Math.min(w, h);
  const width = w * cover;
  const height = h * cover;
  const at = (fraction: number, over: number): number => (-fraction * over - fraction * side) * crop.zoom + fraction * side;
  return { x: at(crop.x, width - side), y: at(crop.y, height - side), w: width * crop.zoom, h: height * crop.zoom };
}

export function pictureStyle(crop: PictureCrop): string {
  const x = `${Math.round(crop.x * 1000) / 10}%`;
  const y = `${Math.round(crop.y * 1000) / 10}%`;
  return `object-position:${x} ${y};transform-origin:${x} ${y};transform:scale(${Math.round(crop.zoom * 1000) / 1000})`;
}

export const PICTURE_RING_REST = 0.35;

export const pictureRingAlpha = (lvl: number, listening: boolean): number =>
  listening ? PICTURE_RING_REST + (1 - PICTURE_RING_REST) * clamp((lvl - 0.05) / 0.6) : PICTURE_RING_REST;

export function pictureScale(phase: Phase, pt: number): number {
  if (phase === "hidden") return 0;
  if (phase === "appear") return 1 - (1 - clamp(pt / AP.dur)) ** 3;
  if (phase === "vanish") return 1 - clamp(pt / VA.dur) ** 2;
  return 1;
}

export const CANVAS_RATIO = 1.3;

export const canvasSize = (px: number): number => Math.round(px * CANVAS_RATIO);

export interface EmblemOptions {
  surface?: EmblemSurface;
  base?: number;
  visible?: boolean;
  rot0?: number;
}

const devicePixelRatioNow = (): number =>
  typeof window === "undefined" ? 1 : Math.max(1, Math.min(3, window.devicePixelRatio || 1));

const prefersReducedMotion = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export class Emblem {
  readonly canvas: HTMLCanvasElement;
  dirty = true;

  private _phase: Phase;
  private mode: Mode = "steady";
  private pt = 0;
  private clock = 0;
  private lastTick = -1;
  private _rot: number;
  private shownRot: number;
  private _lvl: number;
  private readonly base: number;
  private readonly surface: EmblemSurface | undefined;
  private external = 0;
  private talkUntil = 0;
  private talkOff = 0;
  private diameter = 0;
  private side = 0;
  private dpr = 1;
  private reduce = false;
  private ctx: CanvasRenderingContext2D | null = null;
  private steps = 0;
  private shownBoost = 0;
  private _mood: Mood = "calm";
  private picture: { image: HTMLImageElement; crop: PictureCrop; layer: HTMLElement | null } | null = null;

  constructor(canvas: HTMLCanvasElement, sizePx: number, opts: EmblemOptions = {}) {
    this.canvas = canvas;
    this._phase = opts.visible ? "steady" : "hidden";
    this._rot = opts.rot0 ?? 0.4;
    this.shownRot = this._rot;
    this.base = opts.base ?? 0.05;
    this.surface = opts.surface;
    this._lvl = this.base;
    this.reduce = prefersReducedMotion();
    this.size(sizePx);
    emblems.add(this);
    wake();
  }

  get phase(): Phase {
    return this._phase;
  }

  get mood(): Mood {
    return this._mood;
  }

  set mood(mood: Mood) {
    if (mood === this._mood) return;
    this._mood = mood;
    this.dirty = true;
    wake();
  }

  get rot(): number {
    return this._rot;
  }

  get frames(): number {
    return this.steps;
  }

  get boost(): number {
    return this.shownBoost;
  }

  get lvl(): number {
    return this._lvl;
  }

  get appearLeft(): number {
    return this._phase === "appear" ? Math.max(0, AP.dur - this.pt) : 0;
  }

  get level(): number {
    return this.external;
  }

  set level(value: number) {
    this.external = Number.isFinite(value) ? clamp(value) : 0;
  }

  setPicture(image: HTMLImageElement | null, crop: PictureCrop = { x: 0.5, y: 0.5, zoom: 1 }, layer: HTMLElement | null = null): void {
    const before = this.picture?.layer;
    if (before && before !== layer) before.hidden = true;
    this.picture = image ? { image, crop, layer } : null;
    if (!image && layer) layer.hidden = true;
    this.dirty = true;
    wake();
  }

  get hasPicture(): boolean {
    return this.picture !== null;
  }

  size(px: number): void {
    this.diameter = px;
    this.dpr = devicePixelRatioNow();
    this.side = canvasSize(px);
    this.canvas.width = Math.round(this.side * this.dpr);
    this.canvas.height = Math.round(this.side * this.dpr);
    this.canvas.style.width = this.canvas.width / this.dpr + "px";
    this.canvas.style.height = this.canvas.height / this.dpr + "px";
    this.dirty = true;
    wake();
  }

  appear(): void {
    this.reduce = prefersReducedMotion();
    this.shownBoost = 0;
    if (devicePixelRatioNow() !== this.dpr) this.size(this.diameter);
    this._phase = this.reduce ? this.mode : "appear";
    this.pt = 0;
    this.dirty = true;
    wake();
  }

  vanish(): void {
    if (this._phase === "hidden" || this._phase === "vanish") return;
    this.reduce = prefersReducedMotion();
    this._phase = this.reduce ? "hidden" : "vanish";
    this.pt = 0;
    this.dirty = true;
    wake();
  }

  set(mode: Mode): void {
    this.mode = mode;
    if (mode !== "listening") this.shownBoost = 0;
    if (this._phase !== "appear" && this._phase !== "vanish" && this._phase !== "hidden") {
      this._phase = mode;
      this.pt = 0;
      this.dirty = true;
      wake();
    }
  }

  speak(seconds: number): void {
    this.talkUntil = this.clock + seconds;
    this.talkOff = Math.random() * 6;
    wake();
  }

  step(dt: number): boolean {
    this.steps++;
    this.clock += dt;
    this.pt += dt;
    if (this._phase === "appear" && this.pt >= AP.dur) {
      this._phase = this.mode;
      this.pt = 0;
    } else if (this._phase === "vanish" && this.pt >= VA.dur) {
      this._phase = "hidden";
      this.pt = 0;
      this.dirty = true;
    }
    if (this._phase !== "hidden" && !this.reduce) {
      const turning = this._phase === "appear" ? this.mode : this._phase;
      this._rot += dt * RATE * (turning === "operating" ? OPERATING_SPEEDUP : 1);
    }
    const tk = Math.floor(this.clock * 24);
    if (tk === this.lastTick) return false;
    this.lastTick = tk;
    this.shownRot = this._rot;

    let raw = this.base;
    const shown = this._phase === "appear" ? this.mode : this._phase;
    if (shown === "listening") {
      raw = Math.max(raw, this.external);
    } else if (this.clock < this.talkUntil) {
      raw = Math.max(raw, envAt(SPEAK, (this.clock + this.talkOff) % SPEAK_CYCLE));
    }
    this._lvl = clamp(raw);
    this.shownBoost = this.mode === "listening" ? boostAmount(this._lvl) : 0;
    return true;
  }

  draw(): void {
    this.ctx ??= this.canvas.getContext("2d");
    const ctx = this.ctx;
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    const k = this.dpr;
    ctx.setTransform(k, 0, 0, k, this.canvas.width / 2, this.canvas.height / 2);
    const ph = this._phase;
    if (this.picture) {
      this.drawPicture(ctx, this.picture);
      return;
    }
    drawEmblem(ctx, this.diameter / 2, params(ph, tick(this.pt), this._lvl), {
      tq: tick(this.clock),
      rot: this.shownRot,
      dim: ph === "listening" ? 0.8 : 1,
      calm: ph === "listening" ? 0.6 : ph === "steady" ? 0.7 : 1,
      lvl: this._lvl,
      boost: this.shownBoost,
      surface: this.surface ?? (this.canvas.ownerDocument?.documentElement.dataset.theme === "light" ? "light" : "dark"),
      mood: this._mood,
    });
  }

  private drawPicture(ctx: CanvasRenderingContext2D, picture: { image: HTMLImageElement; crop: PictureCrop; layer: HTMLElement | null }): void {
    const scale = pictureScale(this._phase, this.pt);
    const { image, crop, layer } = picture;
    const alpha = Math.min(1, scale * 1.4);
    const live = layer !== null && !this.reduce;
    if (layer) {
      layer.hidden = !live || scale <= 0;
      if (live) {
        layer.style.transform = `scale(${Math.round(scale * 1000) / 1000})`;
        layer.style.opacity = String(Math.round(alpha * 1000) / 1000);
      }
    }
    if (scale <= 0) return;
    if (!live && (!image.complete || image.naturalWidth === 0)) return;
    const r = (this.diameter / 2) * scale;
    const listening = (this._phase === "appear" ? this.mode : this._phase) === "listening";
    if (!live) {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, TAU);
      ctx.clip();
      const box = pictureRect(image.naturalWidth, image.naturalHeight, 2 * r, crop);
      ctx.drawImage(image, box.x - r, box.y - r, box.w, box.h);
      ctx.restore();
    }
    ctx.save();
    ctx.globalAlpha = pictureRingAlpha(this._lvl, listening) * alpha;
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = Math.max(1.5, this.diameter / 80);
    ctx.beginPath();
    ctx.arc(0, 0, r + ctx.lineWidth * 1.5, 0, TAU);
    ctx.stroke();
    ctx.restore();
  }

  dispose(): void {
    emblems.delete(this);
  }
}

const emblems = new Set<Emblem>();
let frameId = 0;
let lastFrame = 0;
let nextFrameAt = 0;

function wake(): void {
  if (frameId !== 0 || typeof requestAnimationFrame !== "function") return;
  lastFrame = performance.now();
  nextFrameAt = 0;
  frameId = requestAnimationFrame(frame);
}

function frame(ms: number): void {
  frameId = 0;
  if (ms + 0.0001 < nextFrameAt) { frameId = requestAnimationFrame(frame); return; }
  nextFrameAt = ms + 1000 / 60;
  const dt = Math.min(0.05, Math.max(0, (ms - lastFrame) / 1000));
  lastFrame = ms;
  let busy = false;
  for (const e of emblems) {
    if (!e.canvas.isConnected) {
      emblems.delete(e);
      continue;
    }
    if (e.canvas.getClientRects().length === 0) {
      if (e.phase !== "hidden") busy = true;
      continue;
    }
    if (e.step(dt) || e.dirty) {
      e.draw();
      e.dirty = false;
    }
    if (e.phase !== "hidden" || e.dirty) busy = true;
  }
  if (busy) frameId = requestAnimationFrame(frame);
}

onTextureLoaded = () => {
  for (const e of emblems) e.dirty = true;
  wake();
};
