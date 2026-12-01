import { Emblem } from "../overlay/emblem";
import { patchHTML } from "./ui";

export const FLYER_PX = 132;
export const FLYER_GAP_PX = 10;
const OUT = { duration: 520, easing: "cubic-bezier(.2,.8,.2,1)" } as const;
const BACK = { duration: 380, easing: "cubic-bezier(.4,0,.2,1)" } as const;

export interface FlyerSpot {
  x: number;
  y: number;
  s: number;
}

type Box = Pick<DOMRect, "left" | "top" | "width" | "height">;

export function flightPath(stage: Box, button: Box, composer: Box): { from: FlyerSpot; to: FlyerSpot } {
  const from = { x: button.left - stage.left + button.width / 2, y: button.top - stage.top + button.height / 2, s: button.width / FLYER_PX };
  const to = { x: stage.width / 2, y: composer.top - stage.top - FLYER_PX / 2 - FLYER_GAP_PX, s: 1 };
  return { from, to };
}

export const spotTransform = (spot: FlyerSpot): string =>
  `translate(${Math.round((spot.x - FLYER_PX / 2) * 1000) / 1000}px, ${Math.round((spot.y - FLYER_PX / 2) * 1000) / 1000}px) scale(${Math.round(spot.s * 1000) / 1000})`;

export function onWholePixels(spot: FlyerSpot, box: Pick<DOMRect, "left" | "top">, ratio: number): FlyerSpot {
  const nudge = (at: number): number => (Math.round(at * ratio) - at * ratio) / ratio;
  return { ...spot, x: spot.x + nudge(box.left), y: spot.y + nudge(box.top) };
}

export interface VoiceModeParts {
  stage: HTMLElement;
  button: () => HTMLElement | null;
  composer: () => HTMLElement | null;
  face: () => string;
  live?: () => boolean;
  onClick: () => void;
}

const AWAY = "vm-away";

const reduced = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

export class VoiceMode {
  private flyer: HTMLElement | null = null;
  private emblem: Emblem | null = null;
  private button: HTMLElement | null = null;

  constructor(private readonly parts: VoiceModeParts) {}

  get isUp(): boolean {
    return this.flyer !== null;
  }

  up(): void {
    const button = this.parts.button();
    const composer = this.parts.composer();
    if (this.flyer || !button || !composer || button.getClientRects().length === 0) return;
    const { from, to } = flightPath(this.parts.stage.getBoundingClientRect(), button.getBoundingClientRect(), composer.getBoundingClientRect());
    const flyer = document.createElement("div");
    flyer.className = "ra-flyer";
    this.emblem?.dispose();
    this.emblem = null;
    if (this.parts.live?.() && typeof document.createElement("canvas").getContext === "function") {
      const canvas = document.createElement("canvas");
      canvas.className = "ra-flyer-emblem";
      flyer.append(canvas);
      this.emblem = new Emblem(canvas, FLYER_PX, { surface: "transparent", visible: true });
      this.emblem.set("listening");
    } else flyer.innerHTML = this.parts.face();
    flyer.style.transform = spotTransform(to);
    flyer.addEventListener("click", () => this.parts.onClick());
    this.parts.stage.append(flyer);
    this.parts.stage.classList.add("is-voice");
    this.flyer = flyer;
    this.button = button;
    button.classList.add(AWAY);
    const land = (): void => {
      if (this.flyer !== flyer) return;
      const box = (flyer.firstElementChild ?? flyer).getBoundingClientRect();
      flyer.style.transform = spotTransform(onWholePixels(to, box, window.devicePixelRatio || 1));
    };
    if (reduced()) land();
    else flyer.animate([{ transform: spotTransform(from) }, { transform: spotTransform(to) }], { ...OUT, fill: "backwards" }).finished.then(land, () => undefined);
  }

  down(): void {
    const flyer = this.flyer;
    if (!flyer) return;
    this.flyer = null;
    const away = this.button;
    this.button = null;
    const emblem = this.emblem;
    this.emblem = null;
    const done = (): void => {
      emblem?.dispose();
      flyer.remove();
      if (!this.flyer) {
        away?.classList.remove(AWAY);
        this.parts.stage.classList.remove("is-voice");
      }
    };
    const button = this.parts.button();
    const composer = this.parts.composer();
    if (reduced() || !button || !composer || !button.isConnected) {
      done();
      return;
    }
    const { from } = flightPath(this.parts.stage.getBoundingClientRect(), button.getBoundingClientRect(), composer.getBoundingClientRect());
    const anim = flyer.animate([{ transform: flyer.style.transform }, { transform: spotTransform(from) }], { ...BACK, fill: "forwards" });
    anim.finished.then(done, done);
  }

  drop(): void {
    const flyer = this.flyer;
    this.flyer = null;
    this.emblem?.dispose();
    this.emblem = null;
    flyer?.remove();
    this.button?.classList.remove(AWAY);
    this.button = null;
    this.parts.stage.classList.remove("is-voice");
  }

  level(value: number): void {
    if (this.flyer) this.flyer.style.setProperty("--lvl", String(Math.max(0, Math.min(1, value)).toFixed(2)));
    if (this.emblem) this.emblem.level = value;
  }

  redraw(): void {
    if (this.flyer && !this.emblem) patchHTML(this.flyer, this.parts.face());
  }
}
