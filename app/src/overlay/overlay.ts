import { plainMemberLinks } from "../shared/member-links";
import { reportMouseRegions } from "./mouse-regions";
export { reportMouseRegions } from "./mouse-regions";
import { Channel, invoke } from "@tauri-apps/api/core";
import { cancelGesture } from "../shared/cancel-gesture";
import "../shared/cancel-gesture.css";
import "../shared/task-action.css";
import { ico } from "../main/ui";
import { catalogs, isUiLocale, type UiLocale } from "../main/i18n";
import { replyLine } from "../shared/anime";
import { captionLines } from "./caption";
import { Emblem, canvasSize, loadGlyphTexture, pictureStyle, type Mode, type Mood, type Phase, type PictureCrop } from "./emblem";
import { noticeDurationMs } from "./notice";
import type { ProgressReport, Stage } from "./progress";
import { ProgressArc } from "./progress";
import { COMPLETION_MS, formatProgress, progressPercent } from "./progress-caption";
import { WAITING_LINE_MS, nextWaitingLine } from "./waiting-lines";
import { EntranceTimer, FrameAcknowledgements, FrameWatch, describeError, guardHandler, subscribeWithRetry, type LogLevel, type PageLog } from "./diagnostics";

export type UiLanguage = UiLocale;

const isLanguage = isUiLocale;

const words = (value: unknown): string => (typeof value === "string" ? value : "");

const wordList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((line): line is string => typeof line === "string" && line !== "") : [];

type SubtitleMode = "on" | "off";

export type AskTier = "T2" | "T3";

export type OverlayEvent =
  | { type: "mouse"; revision: number }
  | { type: "cancelkey"; reset: boolean }
  | { type: "frameprobe"; id: number; hidden: boolean; watch_end: boolean; again?: boolean }
  | { type: "show"; mode: Mode; line?: string }
  | { type: "mode"; mode: Mode; quiet?: boolean; lines?: string[] }
  | { type: "level"; value: number }
  | { type: "progress"; stage: Stage; done: number; total: number; audio_seconds: number }
  | { type: "step"; text: string; language: string }
  | { type: "notice"; text: string }
  | { type: "learned"; text: string }
  | { type: "say"; prefix: string; text: string }
  | { type: "ask"; id: string; tier: AskTier; prefix: string; text: string; yes: string; no: string; always?: string; timeout_ms: number }
  | { type: "operate"; line: string }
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

export interface AskButtons {
  yes: string;
  no: string;
  always?: string;
  tier: AskTier;
  language: UiLanguage;
}

export interface OverlayView {
  showQuestion?(text: string, language: UiLanguage): void;
  layout(px: number): void;
  showLine(text: string, language: UiLanguage): void;
  clearLine(): void;
  showProgress(percent: number | null): void;
  showWaiting(text: string | null, language: UiLanguage): void;
  showAsk(buttons: AskButtons): void;
  setChoice(choice: "yes" | "no" | "always" | null): void;
  hideAsk(): void;
}

const ASK_GRACE_MS = 1500;
const DEFAULT_ASK_TIMEOUT_MS = 600_000;

interface Notice {
  text: string;
  kind: "notice" | "learned" | "say";
  angry?: boolean;
}

interface Ask {
  id: string;
  tier: AskTier;
  line: string;
  yes: string;
  no: string;
  always: string | null;
  timeoutMs: number;
  shown: boolean;
  text: string;
  chosen: "yes" | "no" | "always" | null;
}

export interface ControllerOptions {
  confirm?: (id: string, approved: boolean, always?: boolean) => Promise<unknown>;
  log?: PageLog;
  random?: () => number;
}

export class OverlayController {
  private subtitles: SubtitleMode = "on";
  private language: UiLanguage = "zh-TW";
  private mode: Mode = "steady";
  private readonly queue: Notice[] = [];
  private busy = false;
  private activeShow = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private ask: Ask | null = null;
  private askTimer: ReturnType<typeof setTimeout> | undefined;
  private greeting = false;
  private greetTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly progress = new ProgressArc();
  private progressTimer: ReturnType<typeof setInterval> | undefined;
  private progressClock = 0;
  private lastProgress: number | null = null;
  private waitingTimer: ReturnType<typeof setInterval> | undefined;
  private waitingLines: string[] = [];
  private waitingLine: string | null = null;
  private operating = false;

  constructor(
    private readonly emblem: EmblemControl,
    private readonly view: OverlayView,
    private readonly options: ControllerOptions = {},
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
        this.setMode(event.mode, event.quiet === true, wordList(event.lines));
        break;
      case "level":
        this.emblem.level = event.value;
        break;
      case "step":
        if (!this.activeShow || this.mode !== "thinking" || !words(event.text).trim()) break;
        this.dropGreeting();
        this.stopProgress();
        this.stopWaiting();
        this.operating = true;
        this.view.showWaiting(plainMemberLinks(event.text), isLanguage(event.language) ? event.language : this.language);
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
      case "ask":
        this.startAsk(event);
        break;
      case "operate":
        this.operate(words(event.line));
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

  private open(): Ask | null {
    const ask = this.ask;
    return ask && ask.shown && ask.chosen === null ? ask : null;
  }

  clickAsk(button: "yes" | "no" | "always"): void {
    const ask = this.open();
    if (!ask) return;
    if (button === "always" && ask.always === null) return;
    this.choose(ask, button !== "no", button === "always");
  }

  private choose(ask: Ask, approved: boolean, always = false): void {
    ask.chosen = always ? "always" : approved ? "yes" : "no";
    this.view.setChoice(ask.chosen);
    this.view.hideAsk();
    this.view.clearLine();
    let sent: Promise<unknown>;
    try {
      sent = Promise.resolve(always ? this.options.confirm?.(ask.id, true, true) : this.options.confirm?.(ask.id, approved));
    } catch (err) {
      sent = Promise.reject(err);
    }
    sent.catch((err) => {
      this.options.log?.("warn", `could not send the answer to a question: ${describeError(err)}`);
      if (this.ask === ask) {
        ask.chosen = null;
        this.view.showLine(ask.line, this.language);
        this.view.showQuestion?.(ask.text, this.language);
        this.view.showAsk({ yes: ask.yes, no: ask.no, ...(ask.always !== null ? { always: ask.always } : {}), tier: ask.tier, language: this.language });
      }
    });
  }

  private startAsk(event: Extract<OverlayEvent, { type: "ask" }>): void {
    if (typeof event.id !== "string" || event.id === "") {
      this.options.log?.("warn", "a question without an id was ignored");
      return;
    }
    this.activeShow = false;
    this.cancelNotices();
    const always = words(event.always) || null;
    const ask: Ask = {
      id: event.id,
      tier: event.tier === "T2" || always !== null ? "T2" : "T3",
      line: replyLine(words(event.prefix), words(event.text)),
      text: words(event.text),
      yes: words(event.yes) || "✓",
      no: words(event.no) || "✕",
      always,
      timeoutMs: Number.isFinite(event.timeout_ms) && event.timeout_ms > 0 ? event.timeout_ms : DEFAULT_ASK_TIMEOUT_MS,
      shown: false,
      chosen: null,
    };
    this.ask = ask;
    this.busy = true;
    this.appearIfHidden();
    this.emblem.set("steady");
    this.timer = setTimeout(() => {
      ask.shown = true;
      this.view.showLine(ask.line, this.language);
      this.view.showQuestion?.(words(event.text), this.language);
      this.view.showAsk({
        yes: ask.yes,
        no: ask.no,
        ...(ask.always !== null ? { always: ask.always } : {}),
        tier: ask.tier,
        language: this.language,
      });
      this.emblem.speak(noticeDurationMs(ask.line) / 1000);
    }, this.emblem.appearLeft * 1000);
    this.askTimer = setTimeout(() => this.expire(ask), ask.timeoutMs + ASK_GRACE_MS);
  }

  private expire(ask: Ask): void {
    if (this.ask !== ask) return;
    this.cancelNotices();
    if (this.queue.length > 0) this.next();
    else this.emblem.vanish();
  }

  private dropAsk(): void {
    clearTimeout(this.askTimer);
    this.askTimer = undefined;
    if (this.ask) {
      this.ask = null;
      this.view.hideAsk();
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

  private setMode(mode: Mode, quiet = false, lines: string[] = []): void {
    this.mode = mode;
    if (mode !== "listening") this.dropGreeting();
    this.emblem.set(mode);
    if (this.activeShow && mode === "thinking" && quiet) this.startWaiting(lines);
    else this.stopWaiting();
    if (this.activeShow && mode === "thinking" && !quiet && !this.progress.active) {
      this.progress.report({ stage: "transcribing", done: 0, total: 1, audioSeconds: 0 });
      this.renderProgress();
      this.startProgressTimer();
    }
  }

  private updateProgress(report: ProgressReport): void {
    if (!this.activeShow) return;
    this.stopWaiting();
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

  private startWaiting(lines: string[]): void {
    if (this.waitingTimer !== undefined || lines.length === 0) return;
    this.waitingLines = lines;
    this.changeWaitingLine();
    this.waitingTimer = setInterval(() => this.changeWaitingLine(), WAITING_LINE_MS);
  }

  private changeWaitingLine(): void {
    this.waitingLine = nextWaitingLine(this.waitingLines, this.waitingLine, this.options.random);
    this.view.showWaiting(this.waitingLine, this.language);
  }

  private operate(line: string): void {
    if (line === "") return;
    this.cancelNotices();
    this.activeShow = true;
    this.appearIfHidden();
    this.setMode("operating");
    this.operating = true;
    this.view.showWaiting(line, this.language);
  }

  private stopWaiting(): void {
    if (this.waitingTimer === undefined && !this.operating) return;
    clearInterval(this.waitingTimer);
    this.waitingTimer = undefined;
    this.operating = false;
    this.waitingLine = null;
    this.waitingLines = [];
    this.view.showWaiting(null, this.language);
  }

  private speak(notice: Notice, first = false): void {
    this.activeShow = false;
    this.dropGreeting();
    this.stopWaiting();
    if (this.progress.active) this.stopProgress();
    if (this.ask) this.cancelNotices();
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
    this.dropAsk();
    this.stopWaiting();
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
    private readonly question: HTMLElement,
    private readonly yes: HTMLButtonElement,
    private readonly no: HTMLButtonElement,
    private readonly always: HTMLButtonElement,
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

  showWaiting(text: string | null, language: UiLanguage): void {
    this.progress.hidden = text === null;
    this.progress.textContent = text ?? "";
    this.progress.lang = language;
  }

  showAsk({ yes, no, always, tier, language }: AskButtons): void {
    this.yes.querySelector(".ask-label")!.textContent = yes;
    this.no.textContent = no;
    this.always.textContent = always ?? "";
    this.always.hidden = always === undefined;
    this.question.lang = language;
    this.question.dataset.tier = tier;
    this.setChoice(null);
    this.question.hidden = false;
    this.box.classList.add("asking");
    void this.question.offsetWidth;
    this.question.classList.add("on");
  }

  showQuestion(text: string, language: UiLanguage): void {
    const title = this.question.querySelector<HTMLElement>("#ask-title")!;
    const details = this.question.querySelector<HTMLElement>("#ask-details")!;
    const expand = this.question.querySelector<HTMLButtonElement>("#ask-expand")!;
    const parts = confirmationParts(text);
    title.textContent = parts.title;
    details.textContent = parts.details;
    details.hidden = !parts.details;
    delete this.question.dataset.expanded;
    expand.setAttribute("aria-expanded", "false");
    const labels = questionLabels(language);
    expand.textContent = labels.more;
    expand.onclick = () => {
      const expanded = expand.getAttribute("aria-expanded") !== "true";
      this.question.dataset.expanded = String(expanded);
      expand.setAttribute("aria-expanded", String(expanded));
      expand.textContent = expanded ? labels.less : labels.more;
    };
    requestAnimationFrame(() => { expand.hidden = details.scrollHeight <= details.clientHeight + 1; });
  }

  setChoice(choice: "yes" | "no" | "always" | null): void {
    this.question.dataset.choice = choice ?? "";
    this.yes.disabled = this.no.disabled = this.always.disabled = choice !== null;
  }

  hideAsk(): void {
    this.question.classList.remove("on");
    this.question.hidden = true;
    this.box.classList.remove("asking");
    this.setChoice(null);
  }
}

export function confirmationParts(text: string): { title: string; details: string } {
  const body = text.trim();
  const boundary = body.search(/[\n。！？!?]/u);
  if (boundary >= 0 && boundary < 80) return { title: body.slice(0, boundary + 1).trim(), details: body.slice(boundary + 1).trim() };
  if (body.length <= 60) return { title: body, details: "" };
  const word = body.lastIndexOf(" ", 48);
  const end = word > 0 ? word : 48;
  return { title: body.slice(0, end).trimEnd() + "…", details: body.slice(end).trimStart() };
}

const questionLabels = (language: UiLanguage) => {
  const messages = catalogs[language];
  return {more:messages["common.showAll"],less:messages["common.showLess"],stop:messages["rooms.stop"],hint:messages["common.cancelAgain"]};
};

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

function wireQuestion(
  controller: OverlayController,
  yes: HTMLButtonElement,
  no: HTMLButtonElement,
  always: HTMLButtonElement,
): void {
  yes.addEventListener("click", () => controller.clickAsk("yes"));
  no.addEventListener("click", () => controller.clickAsk("no"));
  always.addEventListener("click", () => controller.clickAsk("always"));
}

async function start(): Promise<void> {
  reportUncaught();
  pageLog("info", `loaded (document ${document.visibilityState}, ${window.innerWidth}x${window.innerHeight} at ${window.devicePixelRatio})`);

  const canvas = document.getElementById("emblem");
  const box = document.getElementById("subtitles");
  const line = box?.querySelector<HTMLElement>(".sub-line");
  const progress = document.getElementById("progress");
  const question = document.getElementById("ask");
  const yes = document.getElementById("ask-yes");
  const no = document.getElementById("ask-no");
  const always = document.getElementById("ask-always");
  if (
    !(canvas instanceof HTMLCanvasElement) || !box || !line || !progress || !question ||
    !(yes instanceof HTMLButtonElement) || !(no instanceof HTMLButtonElement) || !(always instanceof HTMLButtonElement)
  ) {
    throw new Error("overlay.html is missing the emblem canvas, subtitles, progress, or question");
  }

  document.addEventListener("contextmenu", (event) => event.preventDefault());

  const view = new DomView(document.documentElement, box, line, progress, question, yes, no, always);
  view.layout(DEFAULT_PX);
  const emblem = new Emblem(canvas, DEFAULT_PX, { surface: "transparent" });
  const controller = new OverlayController(emblem, view, {
    confirm: (id, approved, always) =>
      invoke("overlay_confirm", always ? { id, approved, always: true } : { id, approved }),
    log: pageLog,
  });
  wireQuestion(controller, yes, no, always);
  const mouse = reportMouseRegions(document.body, report => invoke("floating_controls", { ...report }));
  const stop = document.getElementById("overlay-stop") as HTMLButtonElement;
  stop.innerHTML = ico("stop") + '<span class="task-action-label overlay-stop-label"></span>';
  const stopLabel = stop.querySelector<HTMLElement>(".overlay-stop-label")!;
  const labelStop = (language: UiLanguage) => {
    stopLabel.textContent = questionLabels(language).stop;
    stop.setAttribute("aria-label", stopLabel.textContent);
  };
  labelStop("zh-TW");
  let taskRun = 0, taskActive = false, language: UiLanguage = "zh-TW";
  const gesture = cancelGesture();
  gesture.register(() => taskActive ? {key:`overlay:${taskRun}`,button:stop.hidden ? canvas : stop,hint:questionLabels(language).hint,cancel:()=>stop.click()} : null);
  stop.onclick = () => { void invoke("overlay_cancel").catch(error => pageLog("warn", describeError(error))); };
  const scheme = matchMedia("(prefers-color-scheme: dark)");
  const theme = () => { document.documentElement.dataset.theme = scheme.matches ? "dark" : "light"; };
  theme(); scheme.addEventListener("change", theme);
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
    if (event.type === "mouse") { mouse.reset(event.revision); return; }
    if (event.type === "cancelkey") { if(event.reset)gesture.clear();else gesture.press();return; }
    if (event.type === "settings" && isLanguage(event.language)) { language=event.language; document.documentElement.lang=language; labelStop(language); }
    if (event.type === "show" || event.type === "mode") { taskRun++;taskActive=true;stop.hidden=true; }
    if (["hide","complete","notice","operate"].includes(event.type) || event.type === "say") { taskActive=false;stop.hidden=true; }
    if (event.type === "ask") { taskRun++;taskActive=true;stop.hidden=true; }
    gesture.sync();
    if (event.type === "avatar") {
      void picture();
      return;
    }
    const away = phase() === "hidden" || phase() === "vanish";
    controller.handle(event);
    if (away && phase() === "appear") entrance.start();
    if (
      event.type === "show" || event.type === "notice" || event.type === "learned" || event.type === "complete" ||
      event.type === "say" || event.type === "ask" || event.type === "operate"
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
