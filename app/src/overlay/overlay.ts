import { Channel, invoke } from "@tauri-apps/api/core";
import { isUiLocale, type UiLocale } from "../main/i18n";
import { replyLine } from "../shared/anime";
import { captionLines } from "./caption";
import { Emblem, canvasSize, loadGlyphTexture, pictureStyle, type Mode, type Mood, type Phase, type PictureCrop } from "./emblem";
import { noticeDurationMs } from "./notice";
import type { ProgressReport, Stage } from "./progress";
import { ProgressArc } from "./progress";
import { COMPLETION_MS, formatProgress, progressPercent } from "./progress-caption";
import { EntranceTimer, FrameAcknowledgements, FrameWatch, describeError, guardHandler, subscribeWithRetry, type LogLevel } from "./diagnostics";

export type UiLanguage = UiLocale;

const isLanguage = isUiLocale;

const words = (value: unknown): string => (typeof value === "string" ? value : "");

type SubtitleMode = "on" | "off";

export type OverlayEvent =
  | { type: "frameprobe"; id: number; hidden: boolean; watch_end: boolean; again?: boolean }
  | { type: "show"; mode: Mode; line?: string }
  | { type: "mode"; mode: Mode }
  | { type: "level"; value: number }
  | { type: "progress"; stage: Stage; done: number; total: number; audio_seconds: number }
  | { type: "notice"; text: string }
  | { type: "learned"; text: string }
  | { type: "say"; prefix: string; text: string }
  | { type: "complete" }
  | { type: "hide" }
  | { type: "settings"; px: number; subtitles: string; language: string }
  | { type: "avatar" };

export interface EmblemControl {
  readonly phase: Phase;
  readonly appearLeft: number;
  level: number;
  appear(): void;
  vanish(): void;
  set(mode: Mode): void;
  speak(seconds: number): void;
  size(px: number): void;
  mood?: Mood;
}

export const isRefusal = (text: string): boolean => /^\s*《?\s*(?:否|Negative|No|거절|Non|Nein|Não|Нет|Không|ไม่|Tidak|Hayır)[。.]/u.test(text);

export interface OverlayView {
  layout(px: number): void;
  showLine(text: string, language: UiLanguage): void;
  clearLine(): void;
  showProgress(percent: number | null): void;
}

interface Notice {
  text: string;
  kind: "notice" | "learned" | "say";
  angry?: boolean;
}

export class OverlayController {
  private subtitles: SubtitleMode = "on";
  private language: UiLanguage = "zh-TW";
  private readonly queue: Notice[] = [];
  private busy = false;
  private activeShow = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private greeting = false;
  private greetTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly progress = new ProgressArc();
  private progressTimer: ReturnType<typeof setInterval> | undefined;
  private progressClock = 0;
  private lastProgress: number | null = null;

  constructor(
    private readonly emblem: EmblemControl,
    private readonly view: OverlayView,
  ) {}

  get expectsPaint(): boolean {
    return this.activeShow || this.busy;
  }

  handle(event: OverlayEvent): void {
    switch (event.type) {
      case "show":
        this.cancelNotices();
        this.activeShow = true;
        this.appearIfHidden();
        this.setMode(event.mode);
        if (!words(event.line)) this.dropGreeting();
        this.greet(words(event.line));
        break;
      case "mode":
        this.setMode(event.mode);
        break;
      case "level":
        this.emblem.level = event.value;
        break;
      case "progress":
        this.updateProgress({
          stage: event.stage,
          done: event.done,
          total: event.total,
          audioSeconds: event.audio_seconds,
        });
        break;
      case "complete":
        if (!this.activeShow) break;
        this.activeShow = false;
        this.cancelNotices();
        this.busy = true;
        this.appearIfHidden();
        this.emblem.set("steady");
        this.view.showProgress(100);
        this.lastProgress = 100;
        this.timer = setTimeout(() => {
          this.view.showProgress(null);
          this.lastProgress = null;
          this.next();
        }, COMPLETION_MS);
        break;
      case "learned":
        if (words(event.text) === "") break;
        this.queue.push({ text: words(event.text), kind: "learned" });
        if (!this.activeShow && !this.busy) this.next();
        break;
      case "notice":
        if (words(event.text) !== "") this.speak({ text: words(event.text), kind: "notice" });
        break;
      case "say":
        if (words(event.prefix) !== "" || words(event.text) !== "") {
          this.speak({ text: replyLine(words(event.prefix), words(event.text)), kind: "say" }, true);
        }
        break;
      case "hide":
        this.activeShow = false;
        this.cancelNotices();
        if (this.queue.length > 0) this.next();
        else this.emblem.vanish();
        break;
      case "settings":
        this.subtitles = event.subtitles === "off" ? "off" : "on";
        if (isLanguage(event.language)) this.language = event.language;
        if (Number.isFinite(event.px) && event.px > 0) {
          this.emblem.size(event.px);
          this.view.layout(event.px);
        }
        break;
    }
  }

  private appearIfHidden(): void {
    if (this.emblem.phase === "hidden" || this.emblem.phase === "vanish") this.emblem.appear();
  }

  private greet(line: string): void {
    if (line === "") return;
    this.greeting = true;
    this.greetTimer = setTimeout(() => {
      this.greetTimer = undefined;
      this.view.showLine(line, this.language);
    }, this.emblem.appearLeft * 1000);
  }

  private dropGreeting(): void {
    clearTimeout(this.greetTimer);
    this.greetTimer = undefined;
    if (!this.greeting) return;
    this.greeting = false;
    this.view.clearLine();
  }

  private setMode(mode: Mode): void {
    if (mode !== "listening") this.dropGreeting();
    this.emblem.set(mode);
    if (this.activeShow && mode === "thinking" && !this.progress.active) {
      this.progress.report({ stage: "transcribing", done: 0, total: 1, audioSeconds: 0 });
      this.renderProgress();
      this.startProgressTimer();
    }
  }

  private updateProgress(report: ProgressReport): void {
    if (!this.activeShow) return;
    this.progress.report(report);
    this.renderProgress();
    this.startProgressTimer();
  }

  private startProgressTimer(): void {
    if (this.progressTimer !== undefined) return;
    this.progressClock = Date.now();
    this.progressTimer = setInterval(() => {
      const now = Date.now();
      this.progress.advance(Math.max(0, now - this.progressClock) / 1000);
      this.progressClock = now;
      this.renderProgress();
    }, 100);
  }

  private renderProgress(): void {
    const stage = this.progress.currentStage;
    if (!stage || !this.activeShow) return;
    const percent = progressPercent(stage, this.progress.fraction);
    if (percent === this.lastProgress) return;
    this.lastProgress = percent;
    this.view.showProgress(percent);
  }

  private stopProgress(): void {
    clearInterval(this.progressTimer);
    this.progressTimer = undefined;
    this.progress.reset();
    this.lastProgress = null;
    this.view.showProgress(null);
  }

  private speak(notice: Notice, first = false): void {
    this.activeShow = false;
    this.dropGreeting();
    if (this.progress.active) this.stopProgress();
    const lines = captionLines(notice.text, this.language);
    const angry = isRefusal(notice.text);
    const pages = lines.map((text) => ({ ...notice, text, angry }));
    const at = first ? this.queue.findIndex((queued) => queued.kind === "learned") : -1;
    if (at >= 0) this.queue.splice(at, 0, ...pages);
    else this.queue.push(...pages);
    if (!this.busy) this.next();
  }

  private next(): void {
    const notice = this.queue.shift();
    if (!notice) {
      this.busy = false;
      this.emblem.vanish();
      return;
    }
    this.busy = true;
    this.emblem.mood = notice.angry ? "angry" : "calm";
    this.appearIfHidden();
    this.emblem.set("steady");
    const lead = this.emblem.appearLeft * 1000;
    const duration = noticeDurationMs(notice.text);
    this.timer = setTimeout(() => {
      this.showLine(notice);
      this.emblem.speak(duration / 1000);
      this.timer = setTimeout(() => {
        this.view.clearLine();
        this.next();
      }, duration);
    }, lead);
  }

  private showLine({ text, kind }: Notice): void {
    if (kind !== "say" && this.subtitles === "off") return;
    if (text !== "") this.view.showLine(text, this.language);
  }

  private cancelNotices(): void {
    this.dropGreeting();
    this.stopProgress();
    clearTimeout(this.timer);
    this.timer = undefined;
    for (let i = this.queue.length - 1; i >= 0; i--) {
      if (this.queue[i].kind !== "learned") this.queue.splice(i, 1);
    }
    this.busy = false;
    this.view.clearLine();
    this.emblem.mood = "calm";
  }
}

class DomView implements OverlayView {
  constructor(
    private readonly root: HTMLElement,
    private readonly box: HTMLElement,
    private readonly line: HTMLElement,
    private readonly progress: HTMLElement,
  ) {}

  layout(px: number): void {
    this.root.style.setProperty("--e", `${px}px`);
    this.root.style.setProperty("--c", `${canvasSize(px)}px`);
  }

  showLine(text: string, language: UiLanguage): void {
    this.line.textContent = text;
    this.line.lang = language;
    void this.box.offsetWidth;
    this.box.classList.add("on");
  }

  clearLine(): void {
    this.box.classList.remove("on");
    this.line.textContent = "";
  }

  showProgress(percent: number | null): void {
    this.progress.hidden = percent === null;
    this.progress.textContent = percent === null ? "" : formatProgress(percent);
    this.progress.removeAttribute("lang");
  }
}

const GLYPH_URL = "/brand/glyph-ring.png";
const DEFAULT_PX = 150;
const TEXTURE_WAIT_MS = 2000;

function pageLog(level: LogLevel, message: string): void {
  invoke("overlay_log", { level, message }).catch(() => {});
}

function reportUncaught(): void {
  window.addEventListener("error", (event) => {
    const where = event.filename ? ` at ${event.filename}:${event.lineno}:${event.colno}` : "";
    pageLog("error", `uncaught error${where}: ${describeError(event.error ?? event.message)}`);
  });
  window.addEventListener("unhandledrejection", (event) => {
    pageLog("error", `unhandled rejection: ${describeError(event.reason)}`);
  });
  document.addEventListener("visibilitychange", () => {
    pageLog("info", `document ${document.visibilityState}`);
  });
}

async function start(): Promise<void> {
  reportUncaught();
  pageLog("info", `loaded (document ${document.visibilityState}, ${window.innerWidth}x${window.innerHeight} at ${window.devicePixelRatio})`);

  const canvas = document.getElementById("emblem");
  const box = document.getElementById("subtitles");
  const line = box?.querySelector<HTMLElement>(".sub-line");
  const progress = document.getElementById("progress");
  if (!(canvas instanceof HTMLCanvasElement) || !box || !line || !progress) {
    throw new Error("overlay.html is missing the emblem canvas, subtitles, or progress");
  }

  document.addEventListener("contextmenu", (event) => event.preventDefault());

  const view = new DomView(document.documentElement, box, line, progress);
  view.layout(DEFAULT_PX);
  const emblem = new Emblem(canvas, DEFAULT_PX, { surface: "transparent" });
  const controller = new OverlayController(emblem, view);
  const frames = new FrameWatch(() => emblem.frames, () => document.visibilityState, pageLog, {
    canvas,
    expected: () => controller.expectsPaint,
  });
  const entrance = new EntranceTimer(pageLog, () => document.visibilityState);
  const frameAcks = new FrameAcknowledgements(
    () => !controller.expectsPaint && phase() === "hidden",
    (id, hidden) => { void invoke("overlay_frame", { id, hidden }).catch(() => {}); },
  );

  await Promise.race([
    loadGlyphTexture(GLYPH_URL),
    new Promise((resolve) => setTimeout(resolve, TEXTURE_WAIT_MS)),
  ]);

  const picture = (): Promise<void> => showPicture(emblem);
  await picture();

  const phase = (): string => emblem.phase;
  const handle = guardHandler((event) => {
    if (event.type === "frameprobe") {
      frameAcks.probe(event.id, event.hidden, event.watch_end, event.again === true);
      return;
    }
    if (event.type === "settings" && isLanguage(event.language)) document.documentElement.lang = event.language;
    if (event.type === "avatar") {
      void picture();
      return;
    }
    const away = phase() === "hidden" || phase() === "vanish";
    controller.handle(event);
    if (away && phase() === "appear") entrance.start();
    if (
      event.type === "show" || event.type === "notice" || event.type === "learned" || event.type === "complete" ||
      event.type === "say"
    ) {
      frames.expectFrames(event.type);
    }
  }, pageLog);
  await subscribeWithRetry(() => {
    const channel = new Channel<OverlayEvent>(handle);
    return invoke("overlay_subscribe", { channel });
  }, pageLog);
}

const PICTURE_URL = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/;

export function pictureOf(value: unknown): { url: string; crop: PictureCrop } | null {
  if (!value || typeof value !== "object") return null;
  const { url, crop } = value as { url?: unknown; crop?: Partial<PictureCrop> };
  if (typeof url !== "string" || !PICTURE_URL.test(url)) return null;
  const num = (v: unknown, fallback: number, low: number, high: number): number =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(high, Math.max(low, v)) : fallback;
  return { url, crop: { x: num(crop?.x, 0.5, 0, 1), y: num(crop?.y, 0.5, 0, 1), zoom: num(crop?.zoom, 1, 1, 4) } };
}

async function showPicture(emblem: Emblem): Promise<void> {
  let chosen: { url: string; crop: PictureCrop } | null = null;
  try {
    chosen = pictureOf(await invoke("avatar_get"));
  } catch (err) {
    pageLog("warn", `the picture could not be read: ${describeError(err)}`);
  }
  const layer = document.getElementById("picture");
  const layerImage = layer?.querySelector("img") ?? null;
  if (!chosen) {
    emblem.setPicture(null);
    layerImage?.removeAttribute("src");
    return;
  }
  const image = new Image();
  image.decoding = "async";
  image.src = chosen.url;
  try {
    await image.decode();
  } catch {
    pageLog("warn", "the picture could not be decoded; the emblem stays");
    emblem.setPicture(null);
    layerImage?.removeAttribute("src");
    return;
  }
  if (layer && layerImage) {
    layerImage.src = chosen.url;
    layerImage.setAttribute("style", pictureStyle(chosen.crop));
  }
  emblem.setPicture(image, chosen.crop, layer && layerImage ? layer : null);
}

if (typeof document !== "undefined" && document.getElementById("emblem")) {
  start().catch((err) => {
    console.error("overlay: could not start", err);
    pageLog("error", `could not start: ${describeError(err)}`);
  });
}
