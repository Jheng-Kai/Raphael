import { drawEmblem, glyphTextureReady, params, pictureStyle } from "../overlay/emblem";
import { esc } from "./ui";
import "./avatar.css";

const stills = new Map<string, string | null>();
let texture: "waiting" | "ready" | "missing" = "waiting";
let drawable: boolean | undefined;
const canDraw = (): boolean => drawable ??= typeof document !== "undefined" && !!document.createElement("canvas").getContext?.("2d");

let ratioSeen = 0;
function pixelRatioMoved(): void {
  const ratio = window.devicePixelRatio || 1;
  if (ratio === ratioSeen) return;
  ratioSeen = ratio;
  notify();
}
function watchPixelRatio(): void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
  ratioSeen ||= window.devicePixelRatio || 1;
  window.matchMedia(`(resolution: ${ratioSeen}dppx)`)?.addEventListener?.("change", () => { pixelRatioMoved(); watchPixelRatio(); }, { once: true });
}

export function emblemTextureArrived(ok = true): void {
  texture = ok ? "ready" : "missing";
  stills.clear();
  notify();
}

export const stillSide = (px: number, ratio: number): number => Math.min(512, Math.max(1, Math.round(px * ratio)));

function emblemStill(px: number): string | null {
  if (!glyphTextureReady()) return null;
  const ratio = typeof window === "undefined" ? 1 : Math.max(1, Math.min(3, window.devicePixelRatio || 1));
  const side = stillSide(px, ratio);
  const key = String(side);
  if (stills.has(key)) return stills.get(key)!;
  let url: string | null = null;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = side;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.translate(side / 2, side / 2);
      drawEmblem(ctx, side / 2 / 1.04, params("steady", 0, px < 48 ? 0.3 : 0.15), { tq: 0, rot: 0, dim: 1, calm: 0.7, lvl: 0.15, surface: "transparent", small: px < 48 });
      url = canvas.toDataURL("image/png");
    }
  } catch {
    url = null;
  }
  stills.set(key, url);
  return url;
}

export interface AvatarCrop {
  x: number;
  y: number;
  zoom: number;
}

export interface CustomAvatar {
  url: string;
  crop: AvatarCrop;
}

export const ZOOM_MAX = 4;

const DATA_URL = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/;

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

export function cleanCrop(crop: Partial<AvatarCrop> | null | undefined): AvatarCrop {
  const num = (value: unknown, fallback: number): number => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
  return { x: clamp(num(crop?.x, 0.5), 0, 1), y: clamp(num(crop?.y, 0.5), 0, 1), zoom: clamp(num(crop?.zoom, 1), 1, ZOOM_MAX) };
}

export function readAvatar(value: unknown): CustomAvatar | null {
  if (!value || typeof value !== "object") return null;
  const { url, crop } = value as { url?: unknown; crop?: Partial<AvatarCrop> };
  if (typeof url !== "string" || !DATA_URL.test(url)) return null;
  return { url, crop: cleanCrop(crop) };
}

let custom: CustomAvatar | null = null;
const listeners = new Set<() => void>();
const notify = (): void => {
  for (const listener of listeners) listener();
};

const motionQuery = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
let reduced = motionQuery?.matches ?? false;
motionQuery?.addEventListener?.("change", (e) => {
  if (e.matches === reduced) return;
  reduced = e.matches;
  notify();
});
watchPixelRatio();
if (typeof window !== "undefined") window.addEventListener?.("resize", pixelRatioMoved);

const MAY_MOVE = /^data:image\/(gif|webp);/;
const STILL_MAX_PX = 512;

let still: { url: string; frame: string | null } | null = null;

async function makeStill(url: string): Promise<string> {
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const w = image.naturalWidth;
    const h = image.naturalHeight;
    if (!w || !h) return url;
    const k = Math.min(1, STILL_MAX_PX / Math.min(w, h));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w * k));
    canvas.height = Math.max(1, Math.round(h * k));
    const ctx = canvas.getContext("2d");
    if (!ctx) return url;
    ctx.drawImage(image as CanvasImageSource, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } catch {
    return url;
  }
}

function shownUrl(url: string, picture = false): string | null {
  if (!(reduced || picture) || !MAY_MOVE.test(url)) return url;
  if (still?.url === url) return still.frame;
  const mine = { url, frame: null as string | null };
  still = mine;
  void makeStill(url).then((frame) => {
    if (still !== mine) return;
    mine.frame = frame;
    notify();
  });
  return null;
}

export const currentAvatar = (): CustomAvatar | null => custom;

export function setAvatar(next: CustomAvatar | null): void {
  custom = next;
  notify();
}

export function onAvatarChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export async function loadAvatar(get: () => Promise<unknown>): Promise<void> {
  try {
    setAvatar(readAvatar(await get()));
  } catch {
    setAvatar(null);
  }
}

export const cropStyle = (crop: AvatarCrop): string => pictureStyle(crop);

export interface AvatarOptions {
  size: number;
  loop?: boolean;
  cls?: string;
  avatar?: CustomAvatar | null;
  still?: boolean;
}

export function avatarHTML(o: AvatarOptions): string {
  const chosen = o.avatar === undefined ? custom : o.avatar;
  const cls = `av${chosen ? " av-custom" : ""}${o.cls ? " " + o.cls : ""}`;
  const box = `style="--av:${Math.round(o.size)}px"`;
  if (chosen) {
    const url = shownUrl(chosen.url, o.still);
    const img = url === null ? "" : `<img src="${esc(url)}" alt="" draggable="false" style="${cropStyle(chosen.crop)}">`;
    return `<span class="${cls}" ${box} aria-hidden="true">${img}</span>`;
  }
  const drawn = emblemStill(o.size);
  if (drawn) {
    const turn = o.loop && !reduced ? " em-turn" : "";
    return `<span class="${cls}" ${box} aria-hidden="true"><img class="em${turn}" src="${drawn}" alt="" draggable="false"></span>`;
  }
  if (texture === "waiting" && canDraw()) return `<span class="${cls}" ${box} aria-hidden="true"></span>`;
  const kind = o.loop && !reduced ? "loop" : o.size > 40 ? "128" : "64";
  return (
    `<span class="${cls}" ${box} aria-hidden="true">` +
    `<img class="em-l" src="/brand/app-emblem-light-${kind}.webp" alt="" draggable="false" loading="lazy">` +
    `<img class="em-d" src="/brand/app-emblem-dark-${kind}.webp" alt="" draggable="false" loading="lazy">` +
    `</span>`
  );
}
