// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
const api = vi.hoisted(() => ({ core: vi.fn() }));
vi.mock("./api", () => api);
import { ComposerLearning, PASTE_WAIT_MS, WATCH_LIMIT_MS, bindComposerLearning, composerCorrections, learnComposerCorrections } from "./composer-learning";
const before = "Please use Sample Tool Ex", after = "Please use SampleToolX";
const correction = [{ before, after }];
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); document.body.innerHTML = ""; });

test("bounded dictation evidence goes unchanged to the shared native tracker", () => {
  expect(composerCorrections(before, after)).toEqual(correction);
  expect(composerCorrections(before, before)).toEqual([]);
  expect(composerCorrections("", after)).toEqual([]);
  expect(composerCorrections("x".repeat(20_001), after)).toEqual([]);
});
test("only a known dictation seeds a draft; it is consumed once, cleared on navigation and expires", () => {
  vi.useFakeTimers();
  const input = document.createElement("textarea"), learning = bindComposerLearning(input);
  input.value = after;
  expect(learning.take(after)).toEqual([]);
  input.dispatchEvent(new CustomEvent("dictation-pasted", { detail: "another field" }));
  expect(learning.take(after)).toEqual([]);
  input.value = before;
  input.dispatchEvent(new CustomEvent("dictation-pasted", { detail: before }));
  expect(learning.take(after)).toEqual(correction);
  expect(learning.take(after)).toEqual([]);
  learning.seed(before); learning.clear(); expect(learning.take(after)).toEqual([]);
  learning.seed(before); vi.advanceTimersByTime(WATCH_LIMIT_MS); expect(learning.take(after)).toEqual([]);
  learning.seed(before + " ".repeat(20_000)); expect(learning.snapshot()).toBeUndefined();
});
test("a dictation the shell names before the paste reaches the field still seeds the draft", () => {
  vi.useFakeTimers();
  const input = document.createElement("textarea"), learning = bindComposerLearning(input);
  input.dispatchEvent(new CustomEvent("dictation-pasted", { detail: before }));
  expect(learning.snapshot()).toBeUndefined();
  input.value = before;
  input.dispatchEvent(new Event("input"));
  expect(learning.take(after)).toEqual(correction);
  input.value = "";
  input.dispatchEvent(new CustomEvent("dictation-pasted", { detail: before }));
  vi.advanceTimersByTime(PASTE_WAIT_MS + 1);
  input.value = before;
  input.dispatchEvent(new Event("input"));
  expect(learning.take(after)).toEqual([]);
});
test("changes to text typed outside the dictated span never become corrections", () => {
  const learning = new ComposerLearning();
  learning.seed("Typed Allice. " + before, before);
  expect(learning.take("Typed Alice. " + after)).toEqual([]);
  learning.seed("Typed Allice. " + before, before);
  expect(learning.take("Typed Allice. " + after)).toEqual(correction);
});
test("a correction sent after 120 seconds is learned and one sent at 180 seconds is not", () => {
  vi.useFakeTimers();
  const learning = new ComposerLearning();
  learning.seed(before);
  vi.advanceTimersByTime(120_000);
  expect(learning.take(after)).toEqual(correction);
  learning.seed(before);
  vi.advanceTimersByTime(180_000);
  expect(learning.take(after)).toEqual([]);
});
test("two dictations in one composer send separate revisions when both stretches are corrected", async () => {
  const learning = new ComposerLearning();
  const second = "Please ask Allice about the release.", fixed = second.replace("Allice", "Alice");
  learning.seed(before);
  learning.seed(before + " " + second, second);
  learning.observe(after + " " + second);
  learning.observe(after + " " + fixed);
  expect(api.core).not.toHaveBeenCalled();
  await learnComposerCorrections(learning.take(after + " " + fixed));
  expect(api.core.mock.calls).toEqual([
    ["dictionary.correct", { edits: correction }],
    ["dictionary.correct", { edits: [{ before: second, after: fixed }] }],
  ]);
});
test("a second composer dictation keeps the first deadline and switching fields ends the watch", () => {
  vi.useFakeTimers();
  const learning = new ComposerLearning(), other = new ComposerLearning();
  const second = "Ask Allice tomorrow.", fixed = second.replace("Allice", "Alice");
  learning.seed(before);
  vi.advanceTimersByTime(120_000);
  learning.seed(before + " " + second, second);
  vi.advanceTimersByTime(60_000);
  expect(learning.take(before + " " + fixed)).toEqual([{ before: second, after: fixed }]);
  learning.seed(before);
  other.seed(second);
  expect(learning.take(after)).toEqual([]);
  expect(other.take(fixed)).toEqual([{ before: second, after: fixed }]);
});
test("changes outside two dictated stretches still invalidate the composer evidence", () => {
  const learning = new ComposerLearning();
  const second = "Ask Allice tomorrow.";
  learning.seed("Typed. " + before, before);
  learning.seed("Typed. " + before + " " + second, second);
  learning.observe("Typed. " + after + " " + second);
  expect(learning.take("Changed. " + after + " " + second)).toEqual([]);
});
test("pending-send retry evidence is erased at the original deadline", () => {
  vi.useFakeTimers();
  const learning = new ComposerLearning(); learning.seed(before);
  const retry = learning.snapshot();
  expect(learning.take(after)).toEqual(correction);
  vi.advanceTimersByTime(WATCH_LIMIT_MS - 30_000); learning.restore(retry);
  expect(learning.take(after)).toEqual(correction);
  vi.advanceTimersByTime(30_000);
  expect(retry?.text).toBe("");
  learning.restore(retry); expect(learning.take(after)).toEqual([]);
});
test("learning uses native IPC and leaves notice ownership to the passive pill", async () => {
  api.core.mockResolvedValue({ learned: ["SampleToolX"] });
  await learnComposerCorrections(correction);
  expect(api.core).toHaveBeenCalledWith("dictionary.correct", { edits: correction });
  expect(document.querySelectorAll(".toast")).toHaveLength(0);
  api.core.mockRejectedValue(new Error("offline"));
  await expect(learnComposerCorrections(correction)).resolves.toBeUndefined();
});

test("capture uses only the native correction route and never requests a model judgment", async () => {
  await learnComposerCorrections([]);
  expect(api.core).not.toHaveBeenCalled();
  api.core.mockResolvedValue({ learned: [], undo: undefined });
  await learnComposerCorrections([{ before: "不錯", after: "真的很好" }]);
  expect(api.core.mock.calls).toEqual([["dictionary.correct", {
    edits: [{ before: "不錯", after: "真的很好" }],
  }]]);
  expect(document.querySelectorAll(".toast")).toHaveLength(0);
});

test("several edits before the send become one pair, the dictated text against the text as sent", () => {
  const input = document.createElement("textarea"), learning = bindComposerLearning(input);
  const before = "Please ask Allice and Cloude to review the next release notes carefully.";
  const middle = before.replace("Allice", "Alice"), after = middle.replace("Cloude", "Claude");
  input.value = before; learning.seed(before);
  input.value = middle; input.dispatchEvent(new Event("input"));
  input.value = after; input.dispatchEvent(new Event("input"));
  expect(learning.take(after)).toEqual([{ before, after }]);
});

test("typing through an input method sends one pair and no intermediate state reaches the dictionary", () => {
  const heard = "請問珠菜今天有空嗎", final = "請問朱菜今天有空嗎";
  const input = document.createElement("textarea"), learning = bindComposerLearning(input);
  input.value = heard; learning.seed(heard);
  const step = (value: string, isComposing: boolean) => {
    input.value = value;
    input.dispatchEvent(Object.assign(new Event("input"), { isComposing }));
  };
  step("請問今天有空嗎", false);
  step("請問ㄓ今天有空嗎", true); step("請問珠今天有空嗎", true);
  step("請問珠蔡今天有空嗎", false);
  step("請問珠蔡今天有空嗎", true);
  step("請問朱菜今天有空嗎", false);
  input.dispatchEvent(new Event("compositionend"));
  const corrections = learning.take(input.value);
  expect(corrections).toEqual([{ before: heard, after: final }]);
  expect(JSON.stringify(corrections)).not.toContain("珠蔡");
});

test("text that is not sent learns nothing, and a message sent without the dictation too", () => {
  vi.useFakeTimers();
  const input = document.createElement("textarea"), learning = bindComposerLearning(input);
  input.value = before; learning.seed(before);
  input.value = after; input.dispatchEvent(new Event("input"));
  vi.advanceTimersByTime(WATCH_LIMIT_MS);
  expect(learning.take(after)).toEqual([]);
  learning.seed(before); input.value = "";
  input.dispatchEvent(new Event("input"));
  expect(learning.take("")).toEqual([]);
  learning.seed("Typed. " + before, before);
  expect(learning.take("Typed. ")).toEqual([]);
});

test("input events during composition neither seed nor end the evidence", () => {
  const input = document.createElement("textarea"), learning = bindComposerLearning(input);
  const composing = (value: string) => {
    input.value = value;
    input.dispatchEvent(Object.assign(new Event("input"), { isComposing: true }));
  };
  input.dispatchEvent(new CustomEvent("dictation-pasted", { detail: before }));
  composing(before + " ㄅ");
  expect(learning.snapshot()).toBeUndefined();
  input.dispatchEvent(new Event("compositionend"));
  expect(learning.snapshot()?.text).toBe(before);
  learning.seed("Hi. " + before, before);
  composing("ㄏ" + before);
  expect(learning.snapshot()).toBeDefined();
  input.value = "Hi. " + after;
  input.dispatchEvent(new Event("compositionend"));
  expect(learning.take(input.value)).toEqual(correction);
});

test("evidence is erased at the dictation deadline and an oversized text is never kept", () => {
  vi.useFakeTimers();
  const learning = new ComposerLearning(); learning.seed(before);
  const baseline = learning.snapshot()!;
  learning.observe(after);
  expect(baseline.text).toBe(before);
  vi.advanceTimersByTime(WATCH_LIMIT_MS);
  expect(baseline.text).toBe("");
  learning.seed(before);
  learning.observe(after + "x".repeat(20_001));
  expect(learning.snapshot()).toBeUndefined();
});
