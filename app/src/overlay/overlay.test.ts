import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { noticeDurationMs } from "./notice";
import { COMPLETION_MS, formatProgress } from "./progress-caption";
import {
  OverlayController,
  isRefusal,
  type EmblemControl,
  type OverlayEvent,
  type OverlayView,
  type UiLanguage,
} from "./overlay";
import type { Mode, Mood, Phase } from "./emblem";

test("a refusal is a 否 or Negative line, in any interface language; a report is not", () => {
  expect(isRefusal("《否。未偵測到麥克風。》")).toBe(true);
  expect(isRefusal("《Negative. No microphone was found.》")).toBe(true);
  expect(isRefusal("否。目前無法回答。")).toBe(true);
  expect(isRefusal("《告。一切正常。》")).toBe(false);
  expect(isRefusal("《Notice. All is well.》")).toBe(false);
  expect(isRefusal("我否認這件事")).toBe(false);
});

test("notice duration", () => {
  expect(noticeDurationMs("《了。》")).toBe(1500 + 150 * 4);
});

test("the duration counts characters, not UTF-16 units", () => {
  expect(noticeDurationMs("𠮷")).toBe(1500 + 150);
  expect(noticeDurationMs("")).toBe(1500);
});

test("a long line stays 12 s at most", () => {
  expect(noticeDurationMs("字".repeat(70))).toBe(12_000);
  expect(noticeDurationMs("字".repeat(71))).toBe(12_000);
  expect(noticeDurationMs("字".repeat(400))).toBe(12_000);
  expect(noticeDurationMs("字".repeat(69))).toBe(1500 + 150 * 69);
});

class FakeEmblem implements EmblemControl {
  level = 0;
  mood: Mood = "calm";
  readonly log: string[] = [];
  get last(): string | undefined {
    return this.log[this.log.length - 1];
  }
  private current: Phase = "hidden";
  private mode: Mode = "steady";
  private since = 0;

  get phase(): Phase {
    const elapsed = Date.now() - this.since;
    if (this.current === "appear" && elapsed >= 833) this.current = this.mode;
    if (this.current === "vanish" && elapsed >= 467) this.current = "hidden";
    return this.current;
  }
  set phase(phase: Phase) {
    this.current = phase;
    this.since = Date.now();
  }
  get appearLeft(): number {
    return this.phase === "appear" ? Math.max(0, 0.833 - (Date.now() - this.since) / 1000) : 0;
  }
  appear(): void {
    this.log.push("appear");
    this.phase = "appear";
  }
  vanish(): void {
    this.log.push("vanish");
    this.phase = "vanish";
  }
  set(mode: Mode): void {
    this.log.push(`set:${mode}`);
    this.mode = mode;
    const phase = this.phase;
    if (phase !== "hidden" && phase !== "vanish" && phase !== "appear") this.current = mode;
  }
  speak(seconds: number): void {
    this.log.push(`speak:${seconds.toFixed(3)}`);
  }
  size(px: number): void {
    this.log.push(`size:${px}`);
  }
}

class FakeView implements OverlayView {
  percent: number | null = null;
  readonly percentages: Array<number | null> = [];
  showProgress(percent: number | null): void {
    this.percent = percent;
    this.percentages.push(percent);
    this.checkOnePlace();
  }
  readonly log: string[] = [];
  readonly languages: UiLanguage[] = [];
  private line: string | null = null;
  readonly overlaps: string[] = [];
  private checkOnePlace(): void {
    const caption = this.percent === null ? null : String(this.percent);
    if (caption !== null && this.line !== null) this.overlaps.push(`${caption} / ${this.line}`);
  }
  get last(): string | undefined {
    return this.log[this.log.length - 1];
  }
  layout(px: number): void {
    this.log.push(`layout:${px}`);
  }
  showLine(text: string, language: UiLanguage): void {
    this.log.push(`line:${text}`);
    this.languages.push(language);
    this.line = text;
    this.checkOnePlace();
  }
  clearLine(): void {
    this.log.push("clear");
    this.line = null;
  }
}

let emblem: FakeEmblem;
let view: FakeView;
let controller: OverlayController;
const send = (event: OverlayEvent) => controller.handle(event);

beforeEach(() => {
  vi.useFakeTimers();
  emblem = new FakeEmblem();
  view = new FakeView();
  controller = new OverlayController(emblem, view);
});
afterEach(() => {
  vi.useRealTimers();
  expect(view.overlaps).toEqual([]);
});

const ZH = "《告。此視窗權限較高，無法貼上。文字已複製，請按 Ctrl+V。》";
const JA = "《告。権限の高いウィンドウには貼り付けできません。コピー済みです。Ctrl+V で貼り付けてください。》";
const EN = "《Notice. This window has higher privileges and refuses the paste. The text is copied. Press Ctrl+V.》";
const settings = (subtitles: string, language: string = "zh-TW", px = 150): OverlayEvent => ({ type: "settings", px, subtitles, language });

const lines = (): string[] => view.log.filter((line) => line.startsWith("line:"));

test("Raphael is red while it refuses (a 否 line) and its gold again for a report or a new dictation", () => {
  send({ type: "notice", text: "《否。未偵測到麥克風。請接上裝置。》" });
  expect(emblem.mood).toBe("angry");
  vi.advanceTimersByTime(30_000);
  send({ type: "notice", text: ZH });
  expect(emblem.mood).toBe("calm");
  send({ type: "say", prefix: "否", text: "目前無法回答。" });
  vi.advanceTimersByTime(30_000);
  expect(emblem.mood).toBe("angry");
  send({ type: "show", mode: "listening", line: "Hello" });
  expect(emblem.mood).toBe("calm");
});

test("the fake page notices a caption and a line that stand in their one place together", () => {
  view.showLine("《答。好的》", "zh-TW");
  view.showProgress(42);
  expect(view.overlaps).toEqual(["42 / 《答。好的》"]);
  view.overlaps.splice(0);
});

const GREETING = "《告。請下達指示。》";

test("a question is greeted beside the listening emblem until Raphael has heard it", () => {
  send({ type: "show", mode: "listening", line: GREETING });
  expect(lines()).toEqual([]);
  vi.advanceTimersByTime(833);
  expect(lines()).toEqual([`line:${GREETING}`]);
  expect(view.languages).toEqual(["zh-TW"]);
  expect(emblem.log).toEqual(["appear", "set:listening"]);
  vi.advanceTimersByTime(60_000);
  expect(view.last).toBe(`line:${GREETING}`);
  send({ type: "mode", mode: "thinking" });
  expect(view.last).toBe("clear");
  send({ type: "say", prefix: "答", text: "好。" });
  vi.advanceTimersByTime(10);
  expect(lines()).toEqual([`line:${GREETING}`, "line:《答。好。》"]);
});

test("a question that took a dictation over is greeted on its emblem, which does not appear again", () => {
  send({ type: "show", mode: "listening" });
  vi.advanceTimersByTime(300);
  send({ type: "show", mode: "listening", line: GREETING });
  expect(emblem.log.filter((entry) => entry === "appear")).toHaveLength(1);
  vi.advanceTimersByTime(500);
  expect(lines()).toEqual([]);
  vi.advanceTimersByTime(100);
  expect(lines()).toEqual([`line:${GREETING}`]);
});

test("a muted microphone's line stands beside the listening emblem and goes once sound arrives", () => {
  const QUIET = "《告。未收到聲音。麥克風可能已靜音。》";
  send({ type: "show", mode: "listening" });
  vi.advanceTimersByTime(1000);
  send({ type: "show", mode: "listening", line: QUIET });
  vi.advanceTimersByTime(10);
  expect(view.last).toBe(`line:${QUIET}`);
  send({ type: "level", value: 0.4 });
  send({ type: "show", mode: "listening" });
  expect(view.last).toBe("clear");
  expect(emblem.log.filter((entry) => entry === "appear")).toHaveLength(1);
});

test("the greeting is written even with the subtitles off, as answers are", () => {
  send(settings("off"));
  send({ type: "show", mode: "listening", line: GREETING });
  vi.advanceTimersByTime(833);
  expect(lines()).toEqual([`line:${GREETING}`]);
});

test("a cancelled question takes its greeting away, and the next dictation has none", () => {
  send({ type: "show", mode: "listening", line: GREETING });
  vi.advanceTimersByTime(833);
  send({ type: "hide" });
  expect(view.last).toBe("clear");
  vi.advanceTimersByTime(1000);
  send({ type: "show", mode: "listening" });
  vi.advanceTimersByTime(60_000);
  expect(lines()).toEqual([`line:${GREETING}`]);
});

test("a greeting whose question ends before the emblem has appeared is never written", () => {
  send({ type: "show", mode: "listening", line: GREETING });
  vi.advanceTimersByTime(400);
  send({ type: "mode", mode: "thinking" });
  vi.advanceTimersByTime(60_000);
  expect(lines()).toEqual([]);
});

test("a notice that ends the question replaces the greeting, which does not come back", () => {
  send({ type: "show", mode: "listening", line: GREETING });
  vi.advanceTimersByTime(833);
  send({ type: "notice", text: ZH });
  vi.advanceTimersByTime(1);
  expect(lines()).toEqual([`line:${GREETING}`, `line:${ZH}`]);
  vi.advanceTimersByTime(noticeDurationMs(ZH) - 2);
  expect(view.last).toBe(`line:${ZH}`);
});

test("a spoken question ends like a dictation: the percentage reaches 100 and the emblem goes without a word", () => {
  send({ type: "show", mode: "listening", line: GREETING });
  vi.advanceTimersByTime(833);
  send({ type: "mode", mode: "thinking" });
  vi.advanceTimersByTime(500);
  send({ type: "complete" });
  expect(view.percent).toBe(100);
  vi.advanceTimersByTime(1000);
  expect(view.percent).toBeNull();
  expect(emblem.last).toBe("vanish");
  expect(lines()).toEqual([`line:${GREETING}`]);
});

test("processing reports its percentage beside the emblem", () => {
  send({ type: "show", mode: "listening" });
  send({ type: "mode", mode: "thinking" });
  send({ type: "progress", stage: "transcribing", done: 1, total: 3, audio_seconds: 5 });
  vi.advanceTimersByTime(1500);
  expect(view.percent).toBe(20);
  expect(formatProgress(view.percent!)).toBe("《 20 % 》");
  send({ type: "progress", stage: "cleaning", done: 3, total: 3, audio_seconds: 5 });
  vi.advanceTimersByTime(1000);
  expect(view.percent).toBeGreaterThanOrEqual(60);
  expect(view.percent).toBeLessThan(100);
  expect(lines()).toEqual([]);
});

test("text readiness waits for delivery before announcing completion", () => {
  send({ type: "show", mode: "listening" });
  send({ type: "mode", mode: "thinking" });
  send({ type: "progress", stage: "done", done: 0, total: 0, audio_seconds: 0 });
  expect(view.percent).toBe(99);
  send({ type: "complete" });
  expect(view.percent).toBe(100);
  expect(formatProgress(view.percent!)).toBe("《 100 % 》");
  vi.advanceTimersByTime(COMPLETION_MS - 1);
  expect(emblem.last).not.toBe("vanish");
  vi.advanceTimersByTime(1);
  expect(emblem.last).toBe("vanish");
});

test("a completion timer cannot erase a new recording or its progress", () => {
  send({ type: "show", mode: "listening" });
  send({ type: "complete" });
  vi.advanceTimersByTime(100);
  send({ type: "show", mode: "listening" });
  send({ type: "mode", mode: "thinking" });
  send({ type: "progress", stage: "cleaning", done: 0, total: 0, audio_seconds: 8 });
  vi.advanceTimersByTime(3000);
  expect(view.percent).toBeGreaterThanOrEqual(60);
  expect(view.percent).toBeLessThan(100);
  expect(emblem.last).not.toBe("vanish");
});

test("cancel stops processing captions and ignores late reports and completion", () => {
  send({ type: "show", mode: "listening" });
  send({ type: "mode", mode: "thinking" });
  send({ type: "progress", stage: "cleaning", done: 0, total: 0, audio_seconds: 5 });
  send({ type: "hide" });
  const afterHide = view.log.length;
  send({ type: "progress", stage: "done", done: 0, total: 0, audio_seconds: 0 });
  send({ type: "complete" });
  vi.advanceTimersByTime(60_000);
  expect(view.log).toHaveLength(afterHide);
  expect(emblem.last).toBe("vanish");
  expect(controller.expectsPaint).toBe(false);
});

test("numeric progress stays visible with subtitles off and a notice takes over cleanly", () => {
  send(settings("off"));
  send({ type: "show", mode: "listening" });
  send({ type: "mode", mode: "thinking" });
  send({ type: "progress", stage: "cleaning", done: 0, total: 0, audio_seconds: 5 });
  vi.advanceTimersByTime(1000);
  expect(lines()).toEqual([]);
  expect(view.percent).toBeGreaterThanOrEqual(60);
  send(settings("on"));
  send({ type: "notice", text: ZH });
  vi.advanceTimersByTime(1);
  expect(view.last).toBe(`line:${ZH}`);
  expect(view.percent).toBeNull();
});

test("a notice on a hidden emblem: appear, the words after the animation, vanish after the duration", () => {
  send({ type: "notice", text: ZH });
  expect(emblem.log).toEqual(["appear", "set:steady"]);
  expect(view.log).toEqual([]);

  vi.advanceTimersByTime(832);
  expect(view.log).toEqual([]);

  vi.advanceTimersByTime(1);
  const duration = noticeDurationMs(ZH);
  expect(view.log).toEqual([`line:${ZH}`]);
  expect(emblem.last).toBe(`speak:${(duration / 1000).toFixed(3)}`);

  vi.advanceTimersByTime(duration - 1);
  expect(view.log).toEqual([`line:${ZH}`]);
  expect(emblem.log).not.toContain("vanish");
  vi.advanceTimersByTime(1);
  expect(view.last).toBe("clear");
  expect(emblem.last).toBe("vanish");
});

test("a notice on a visible emblem shows its words at once", () => {
  emblem.phase = "thinking";
  send({ type: "notice", text: ZH });
  expect(emblem.log).toEqual(["set:steady"]);
  vi.advanceTimersByTime(0);
  expect(view.log).toEqual([`line:${ZH}`]);
});

test("a notice that arrives while the emblem is appearing waits for the animation to end", () => {
  send({ type: "show", mode: "listening" });
  vi.advanceTimersByTime(333);
  view.log.length = 0;
  send({ type: "notice", text: ZH });
  expect(emblem.log).toEqual(["appear", "set:listening", "set:steady"]);
  vi.advanceTimersByTime(495);
  expect(view.log).toEqual([]);
  vi.advanceTimersByTime(10);
  expect(view.log).toEqual([`line:${ZH}`]);
});

test("a notice that arrives while another is showing waits its turn", () => {
  const first = { text: "《了。》" };
  const second = { text: "《否。》" };
  send({ type: "notice", ...first });
  vi.advanceTimersByTime(833);
  expect(view.log).toEqual(["line:《了。》"]);

  send({ type: "notice", ...second });
  vi.advanceTimersByTime(noticeDurationMs(first.text) - 1);
  expect(view.log).toEqual(["line:《了。》"]);
  expect(emblem.log.filter((l) => l === "vanish")).toEqual([]);

  vi.advanceTimersByTime(1);
  expect(view.last).toBe("clear");
  expect(emblem.log.filter((l) => l === "vanish")).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(view.last).toBe("line:《否。》");

  vi.advanceTimersByTime(noticeDurationMs(second.text));
  expect(emblem.last).toBe("vanish");
  expect(emblem.log.filter((l) => l === "appear")).toHaveLength(1);
});

test("three notices are shown one after the other, in order", () => {
  for (const n of ["一", "二", "三"]) send({ type: "notice", text: n });
  vi.advanceTimersByTime(60_000);
  expect(lines()).toEqual(["line:一", "line:二", "line:三"]);
  expect(emblem.log.filter((l) => l === "vanish")).toHaveLength(1);
});

const LONG = "1. 建立範例帳號並登入測試控制台。 2. 若範例設定需要金鑰，前往「Settings → Project Settings → API Keys」複製。" +
  "[範例指南](https://example.test/setup) 3. 將測試金鑰填入範例欄位，再回到連結卡查看測試結果。" +
  "此處僅使用虛構資料，請勿填入任何真實帳號或金鑰。";

test("a long answer is told page by page without its address, then the emblem vanishes", () => {
  send({ type: "say", prefix: "答", text: LONG });
  vi.advanceTimersByTime(120_000);
  const pages = lines().map((line) => line.slice("line:".length));
  expect(pages.length).toBeGreaterThan(2);
  expect(pages[0]!.startsWith("《答。1. ")).toBe(true);
  expect(pages[pages.length - 1]!.endsWith("》")).toBe(true);
  expect(pages.join("")).not.toMatch(/https?:|\]\(/);
  expect(view.last).toBe("clear");
  expect(emblem.last).toBe("vanish");
});

test("hide during a notice cancels it and the notices that wait", () => {
  send({ type: "notice", text: ZH });
  send({ type: "notice", text: "《了。》" });
  vi.advanceTimersByTime(1000);
  send({ type: "hide" });
  expect(view.last).toBe("clear");
  expect(emblem.last).toBe("vanish");

  const before = [...view.log];
  vi.advanceTimersByTime(60_000);
  expect(view.log).toEqual(before);
});

test("show during a notice cancels it: dictation wins", () => {
  send({ type: "notice", text: ZH });
  vi.advanceTimersByTime(1000);
  expect(view.log).toEqual([`line:${ZH}`]);
  emblem.log.length = 0;

  send({ type: "show", mode: "listening" });
  expect(view.last).toBe("clear");
  expect(emblem.log).toEqual(["set:listening"]);
  vi.advanceTimersByTime(60_000);
  expect(emblem.log).toEqual(["set:listening"]);
});

test("settings resize the emblem and move the subtitles with it", () => {
  send(settings("on", "zh-TW", 194));
  expect(emblem.log).toEqual(["size:194"]);
  expect(view.log).toEqual(["layout:194"]);
});

test("settings with a size that makes no sense are ignored", () => {
  send(settings("on", "zh-TW", 0));
  send(settings("on", "zh-TW", Number.NaN));
  expect(emblem.log).toEqual([]);
  expect(view.log).toEqual([]);
});

test.each(["on", "both", "zh", "ja", "klingon"])("subtitles %s: reports are written", (subtitles) => {
  send(settings(subtitles));
  view.log.length = 0;
  send({ type: "notice", text: ZH });
  vi.advanceTimersByTime(833);
  expect(view.log).toEqual([`line:${ZH}`]);
});

test("subtitles off: no words from reports, but the emblem still appears and vanishes", () => {
  send(settings("off"));
  view.log.length = 0;
  send({ type: "notice", text: ZH });
  send({ type: "learned", text: "learned" });
  vi.advanceTimersByTime(60_000);
  expect(view.log.filter((l) => l.startsWith("line"))).toEqual([]);
  expect(emblem.log).toContain("appear");
  expect(emblem.last).toBe("vanish");
});

test("the line is written in the language of the settings, and an unknown language changes nothing", () => {
  send(settings("on", "ja"));
  send({ type: "notice", text: JA });
  vi.advanceTimersByTime(60_000);
  send(settings("on", "klingon"));
  send({ type: "notice", text: JA });
  vi.advanceTimersByTime(60_000);
  send(settings("on", "en"));
  send({ type: "notice", text: EN });
  vi.advanceTimersByTime(60_000);
  expect(view.languages).toEqual(["ja", "ja", "en"]);
});

test("say writes 《prefix。text》 after the appear animation, for as long as a notice of that length", () => {
  send({ type: "say", prefix: "答", text: "台北現在 24 度，多雲。" });
  const line = "《答。台北現在 24 度，多雲。》";
  expect(emblem.log).toEqual(["appear", "set:steady"]);
  vi.advanceTimersByTime(832);
  expect(view.log).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(view.log).toEqual([`line:${line}`]);
  const duration = noticeDurationMs(line);
  expect(duration).toBe(1500 + 150 * [...line].length);
  expect(emblem.last).toBe(`speak:${(duration / 1000).toFixed(3)}`);
  vi.advanceTimersByTime(duration - 1);
  expect(emblem.log).not.toContain("vanish");
  vi.advanceTimersByTime(1);
  expect(view.last).toBe("clear");
  expect(emblem.last).toBe("vanish");
});

test("a long answer is told in pages of about two lines, each on screen for its own time", () => {
  const first = `《答。${"字".repeat(51)}`, second = `${"字".repeat(29)}》`;
  send({ type: "say", prefix: "答", text: "字".repeat(80) });
  vi.advanceTimersByTime(833);
  expect(lines()).toEqual([`line:${first}`]);
  vi.advanceTimersByTime(noticeDurationMs(first));
  expect(view.last).toBe("clear");
  vi.advanceTimersByTime(1);
  expect(lines()).toEqual([`line:${first}`, `line:${second}`]);
  vi.advanceTimersByTime(noticeDurationMs(second) - 1);
  expect(emblem.log).not.toContain("vanish");
  vi.advanceTimersByTime(1);
  expect(emblem.last).toBe("vanish");
});

test("an English answer reads 《Answer. …》 and is set in English", () => {
  send(settings("on", "en"));
  send({ type: "say", prefix: "Answer", text: "It is 24 degrees." });
  vi.advanceTimersByTime(833);
  expect(lines()).toEqual(["line:《Answer. It is 24 degrees.》"]);
  expect(view.languages).toEqual(["en"]);
});

test("an answer is written whatever the subtitles say; the reports are what that setting silences", () => {
  send(settings("off"));
  send({ type: "say", prefix: "答", text: "好的" });
  vi.advanceTimersByTime(60_000);
  expect(lines()).toEqual(["line:《答。好的》"]);
});

test("an answer ends the thinking that was shown, with its progress", () => {
  send({ type: "show", mode: "listening" });
  send({ type: "mode", mode: "thinking" });
  vi.advanceTimersByTime(1000);
  expect(view.percent).not.toBeNull();
  send({ type: "say", prefix: "答", text: "好的" });
  expect(view.percent).toBeNull();
  vi.advanceTimersByTime(1);
  expect(lines()).toEqual(["line:《答。好的》"]);
  vi.advanceTimersByTime(60_000);
  expect(emblem.last).toBe("vanish");
  expect(controller.expectsPaint).toBe(false);
});

test("an answer comes before the learned words that wait, behind the lines that came earlier", () => {
  send({ type: "show", mode: "listening" });
  send({ type: "learned", text: "learned" });
  send({ type: "say", prefix: "答", text: "一" });
  send({ type: "say", prefix: "答", text: "二" });
  vi.advanceTimersByTime(60_000);
  expect(lines()).toEqual(["line:《答。一》", "line:《答。二》", "line:learned"]);
});

test("a dictation takes the emblem from an answer", () => {
  send({ type: "say", prefix: "答", text: "好的" });
  vi.advanceTimersByTime(1000);
  send({ type: "show", mode: "listening" });
  expect(view.last).toBe("clear");
  vi.advanceTimersByTime(60_000);
  expect(emblem.log).not.toContain("vanish");
});

test("events without words show nothing, and do not wedge the page", () => {
  send({ type: "notice" } as unknown as OverlayEvent);
  send({ type: "notice", zh: ZH, ja: JA } as unknown as OverlayEvent);
  send({ type: "learned", text: "" });
  send({ type: "say", prefix: "", text: "" });
  send({ type: "say" } as unknown as OverlayEvent);
  vi.advanceTimersByTime(60_000);
  expect(view.log).toEqual([]);
  expect(emblem.log).toEqual([]);
  expect(controller.expectsPaint).toBe(false);
  send({ type: "notice", text: ZH });
  vi.advanceTimersByTime(833);
  expect(lines()).toEqual([`line:${ZH}`]);
});

test("an answer with a prefix and no text is still told: 《了。》 is a whole reply", () => {
  send({ type: "say", prefix: "了", text: "" });
  vi.advanceTimersByTime(833);
  expect(lines()).toEqual(["line:《了。》"]);
});
