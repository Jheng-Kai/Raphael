import type { OverlayEvent } from "./overlay";

export type LogLevel = "error" | "warn" | "info" | "debug";
export type PageLog = (level: LogLevel, message: string) => void;

export function describeError(err: unknown): string {
  if (err instanceof Error) {
    const head = `${err.name}: ${err.message}`;
    const stack = (err.stack ?? "")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("at "))
      .slice(0, 4)
      .join(" | ");
    return stack ? `${head} (${stack})` : head;
  }
  if (typeof err === "string") return err;
  if (err === undefined) return "undefined";
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

function eventMetadata(event: OverlayEvent): object {
  switch (event.type) {
    case "show":
      return { type: event.type, mode: event.mode, ...(event.line ? { greeting: true } : {}) };
    case "mode":
      return { type: event.type, mode: event.mode, ...(event.quiet === true ? { quiet: true } : {}) };
    case "progress":
      return { type: event.type, stage: event.stage, done: event.done, total: event.total, audio_seconds: event.audio_seconds };
    case "settings":
      return { type: event.type, px: event.px };
    case "ask":
      return { type: event.type, tier: event.tier };
    default:
      return { type: event.type };
  }
}

export function guardHandler(
  handle: (event: OverlayEvent) => void,
  log: PageLog,
): (event: OverlayEvent) => void {
  return (event) => {
    if (event.type !== "level") log("debug", `event ${JSON.stringify(eventMetadata(event))}`);
    try {
      handle(event);
    } catch (err) {
      const details = event.type === "notice" || event.type === "learned" || event.type === "say" || event.type === "ask"
        ? "details omitted for text-bearing events"
        : describeError(err);
      log("error", `the "${event.type}" event failed: ${details}`);
    }
  };
}

export const SUBSCRIBE_RETRY_MS: readonly number[] = [250, 500, 1000, 2000, 2000, 3000, 5000, 5000, 5000, 5000];

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function subscribeWithRetry(
  open: () => Promise<unknown>,
  log: PageLog,
  wait: (ms: number) => Promise<void> = sleep,
): Promise<boolean> {
  for (let attempt = 1; ; attempt++) {
    try {
      await open();
      log(
        "info",
        attempt === 1 ? "subscribed to the overlay events" : `subscribed to the overlay events after ${attempt} attempts`,
      );
      return true;
    } catch (err) {
      const delay = SUBSCRIBE_RETRY_MS[attempt - 1];
      if (delay === undefined) {
        log("error", `gave up subscribing to the overlay events after ${attempt} attempts: ${describeError(err)}`);
        return false;
      }
      log("warn", `could not subscribe to the overlay events (attempt ${attempt}): ${describeError(err)}`);
      await wait(delay);
    }
  }
}

export const SLOW_FRAME_MS = 40;
export const ENTRANCE_WATCH_MS = 1000;
const ENTRANCE_GIVE_UP_MS = 3000;

export class EntranceTimer {
  private startedAt: number | undefined;

  constructor(
    private readonly log: PageLog,
    private readonly visibility: () => string,
    private readonly now: () => number = () => performance.now(),
    private readonly nextFrame: (callback: (ms: number) => void) => void = (callback) => {
      requestAnimationFrame(callback);
    },
  ) {}

  start(): void {
    const askedAt = this.now();
    if (this.startedAt !== undefined && askedAt - this.startedAt < ENTRANCE_GIVE_UP_MS) return;
    this.startedAt = askedAt;
    let previous: number | undefined;
    let firstAfter = 0;
    const slow: number[] = [];
    const tick = (ms: number): void => {
      if (previous === undefined) firstAfter = Math.max(0, ms - askedAt);
      else if (ms - previous > SLOW_FRAME_MS) slow.push(Math.round(ms - previous));
      previous = ms;
      if (ms - askedAt < ENTRANCE_WATCH_MS) {
        this.nextFrame(tick);
        return;
      }
      this.startedAt = undefined;
      if (firstAfter > SLOW_FRAME_MS || slow.length > 0) {
        this.log(
          "info",
          `emblem entrance: first frame after ${Math.round(firstAfter)} ms, ${slow.length} slow frame(s)` +
            (slow.length > 0 ? ` [${slow.join(", ")}] ms` : "") +
            ` (document ${this.visibility()})`,
        );
      }
    };
    this.nextFrame(tick);
  }
}

const FRAME_WAIT_MS = 1500;
const PAINT_CHECK_MS = 500;

export class FrameAcknowledgements {
  private generation = 0;

  constructor(
    private readonly hidden: () => boolean,
    private readonly acknowledge: (id: number, hidden: boolean) => void,
    private readonly nextFrame: (callback: FrameRequestCallback) => unknown = (callback) => requestAnimationFrame(callback),
  ) {}

  probe(id: number, waitForHidden: boolean, watchEnd: boolean, again = false): void {
    const generation = ++this.generation;
    let painted = false;
    let previousHidden: boolean | undefined;
    const tick = () => {
      if (generation !== this.generation) return;
      const hidden = this.hidden();
      const ready = hidden ? waitForHidden || (watchEnd && (painted || again)) : !waitForHidden && !painted;
      if (hidden === previousHidden && ready) {
        this.acknowledge(id, hidden);
        if (hidden || !watchEnd) return;
        painted = true;
      }
      previousHidden = hidden;
      this.nextFrame(tick);
    };
    this.nextFrame(tick);
  }
}

interface PaintSource {
  canvas: HTMLCanvasElement;
  expected: () => boolean;
}

export class FrameWatch {
  private stalled = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private paintTimer: ReturnType<typeof setTimeout> | undefined;
  private blankSince: number | undefined;
  private blankWarned = false;

  constructor(
    private readonly frames: () => number,
    private readonly visibility: () => string,
    private readonly log: PageLog,
    private readonly paint?: PaintSource,
  ) {}

  expectFrames(why: string): void {
    if (this.paint && this.paintTimer === undefined) {
      this.blankSince = performance.now();
      this.paintTimer = setTimeout(() => this.checkPaint(), PAINT_CHECK_MS);
    }
    clearTimeout(this.timer);
    const before = this.frames();
    this.timer = setTimeout(() => {
      const ran = this.frames() > before;
      if (!ran && !this.stalled) {
        this.stalled = true;
        this.log(
          "warn",
          `no animation frame in ${FRAME_WAIT_MS} ms after "${why}" (document ${this.visibility()}): ` +
            "the webview is not drawing the emblem",
        );
      } else if (ran && this.stalled) {
        this.stalled = false;
        this.log("info", `animation frames run again (document ${this.visibility()})`);
      }
    }, FRAME_WAIT_MS);
  }

  private checkPaint(): void {
    this.paintTimer = undefined;
    if (!this.paint || !this.paint.expected()) {
      this.blankSince = undefined;
      this.blankWarned = false;
      return;
    }
    const { canvas } = this.paint;
    let ink = false;
    try {
      const ctx = canvas.getContext("2d");
      if (ctx && canvas.width > 0 && canvas.height > 0) {
        const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
        for (let i = 3; i < data.length; i += 4) {
          if (data[i] !== 0) {
            ink = true;
            break;
          }
        }
      }
    } catch (err) {
      this.log("warn", `could not check emblem pixels: ${describeError(err)}`);
      return;
    }
    if (ink) {
      if (this.blankWarned) this.log("info", "the emblem has visible pixels again");
      this.blankSince = undefined;
      this.blankWarned = false;
    } else {
      this.blankSince ??= performance.now();
      if (!this.blankWarned && performance.now() - this.blankSince >= FRAME_WAIT_MS) {
        this.blankWarned = true;
        this.log("warn", `the emblem canvas is all-transparent for at least ${FRAME_WAIT_MS} ms while it should be visible (document ${this.visibility()})`);
      }
    }
    this.paintTimer = setTimeout(() => this.checkPaint(), PAINT_CHECK_MS);
  }
}
