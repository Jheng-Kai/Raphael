// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { attachmentSource, speechSay } from "./api";
import { setLocale } from "./i18n";
import { messagePlainText } from "./message-content";
import { playReplySpeech, setReplySpeechEnabled, speechParts, stopReplySpeech } from "./reply-speech";
import { readAloudActionHTML } from "./timeline";

vi.mock("./api", async original => ({
  ...await original<typeof import("./api")>(),
  speechSay: vi.fn(),
  attachmentSource: vi.fn(),
}));

/** A player that plays until the test says it has ended, as a real one ends when its sound is over. */
class AudioStub extends EventTarget {
  static all: AudioStub[] = [];
  static pause = vi.fn();
  static play = vi.fn(async () => {});
  constructor(readonly src: string) { super(); AudioStub.all.push(this); }
  play = AudioStub.play;
  pause = AudioStub.pause;
  end(): void { this.dispatchEvent(new Event("ended")); }
  fail(): void { this.dispatchEvent(new Event("error")); }
}

const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
/** The player the reply is on once the part before it is made. */
const audioAt = async (index: number): Promise<AudioStub> => {
  await vi.waitFor(() => expect(AudioStub.all.length).toBeGreaterThan(index));
  return AudioStub.all[index]!;
};

beforeEach(() => {
  AudioStub.all = [];
  AudioStub.pause = vi.fn();
  AudioStub.play = vi.fn(async () => {});
  vi.stubGlobal("Audio", AudioStub);
  vi.mocked(speechSay).mockImplementation(async text => ({ id: `${text}.mp3` }));
  vi.mocked(attachmentSource).mockImplementation(async id => `http://raphael-media.localhost/${id}`);
});

afterEach(() => {
  stopReplySpeech();
  setReplySpeechEnabled(true);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  document.body.replaceChildren();
});

describe("read aloud", () => {
  const twoReplies = (): [HTMLButtonElement, HTMLButtonElement] => {
    document.body.innerHTML = `<div class="chat-message">${readAloudActionHTML()}</div><div class="chat-message">${readAloudActionHTML()}</div>`;
    const [first, second] = document.querySelectorAll("button");
    return [first!, second!];
  };

  test("plays the visible text sentence by sentence, makes the next part while one plays, and goes back to its speaker when done", async () => {
    setLocale("en");
    const [first] = twoReplies();
    const text = messagePlainText("# Hello\n\n- **Read** [this](https://example.com).", true, undefined, true);
    const start = playReplySpeech(first, text);
    expect(first.getAttribute("aria-busy")).toBe("true");
    const one = await audioAt(0);
    expect(speechSay).toHaveBeenNthCalledWith(1, "Hello", "en");
    expect(one.src).toBe("http://raphael-media.localhost/Hello.mp3");
    expect(first.getAttribute("aria-label")).toBe("Stop reading");
    expect(first.hasAttribute("aria-busy")).toBe(false);
    // the second part is already being made while the first one is heard
    await settle();
    expect(speechSay).toHaveBeenNthCalledWith(2, "Read this.", "en");
    expect(AudioStub.all).toHaveLength(1);
    // and it plays only when the first one has ended
    one.end();
    const two = await audioAt(1);
    expect(two.src).toBe("http://raphael-media.localhost/Read this..mp3");
    expect(first.getAttribute("aria-label")).toBe("Stop reading");
    two.end();
    await start;
    expect(first.getAttribute("aria-label")).toBe("Read aloud");
    expect(speechSay).toHaveBeenCalledTimes(2);
  });

  test("stops on a second press and keeps one reply playing", async () => {
    setLocale("en");
    const [first, second] = twoReplies();
    void playReplySpeech(first, "First reply.");
    const one = await audioAt(0);
    expect(first.getAttribute("aria-label")).toBe("Stop reading");
    void playReplySpeech(second, "Next response");
    const two = await audioAt(1);
    expect(AudioStub.pause).toHaveBeenCalledTimes(1);
    expect(first.getAttribute("aria-label")).toBe("Read aloud");
    expect(second.getAttribute("aria-label")).toBe("Stop reading");
    // a sound that ends after its reply was left does nothing to the button
    one.end();
    await settle();
    expect(first.getAttribute("aria-label")).toBe("Read aloud");
    await playReplySpeech(second, "Next response");
    expect(AudioStub.pause).toHaveBeenCalledTimes(2);
    expect(second.getAttribute("aria-label")).toBe("Read aloud");
    expect(AudioStub.play).toHaveBeenCalledTimes(2);
    expect(two.src).toContain("Next response");
  });

  test("asks for the file of each part by the id the core gave", async () => {
    const [first] = twoReplies();
    vi.mocked(speechSay).mockResolvedValue({ id: "example.wav" });
    void playReplySpeech(first, "Wave file");
    await audioAt(0);
    expect(attachmentSource).toHaveBeenLastCalledWith("example.wav");
  });

  test("is stopped when the reading is turned off, and then does nothing", async () => {
    const [first] = twoReplies();
    void playReplySpeech(first, "Some reply.");
    await audioAt(0);
    setReplySpeechEnabled(false);
    expect(AudioStub.pause).toHaveBeenCalledTimes(1);
    expect(first.getAttribute("aria-label")).toBe("Read aloud");
    expect(readAloudActionHTML()).toBe("");
    vi.mocked(speechSay).mockClear();
    await playReplySpeech(first, "While disabled");
    expect(speechSay).not.toHaveBeenCalled();
  });

  test("stops when its reply leaves the page", async () => {
    const [first] = twoReplies();
    void playReplySpeech(first, "Some reply.");
    await audioAt(0);
    first.closest(".chat-message")!.remove();
    await vi.waitFor(() => expect(AudioStub.pause).toHaveBeenCalledTimes(1));
  });
});

describe("a failure to read aloud is quiet", () => {
  const oneReply = (): HTMLButtonElement => {
    document.body.innerHTML = `<div class="chat-message"><p>Reply words</p>${readAloudActionHTML()}</div>`;
    return document.querySelector("button")!;
  };
  const untouched = (): void => {
    // nothing is written into the conversation: no failure text, no alert, only the reply as it was
    expect(document.querySelector("[role=alert], .alert, .error")).toBeNull();
    expect(document.querySelector(".chat-message")!.textContent).toBe("Reply words");
  };

  test.each(["network", "auth", "credits"])("the core refusing with %s gives the speaker back and writes nothing", async cause => {
    setLocale("en");
    vi.mocked(speechSay).mockResolvedValue({ error: cause });
    const button = oneReply();
    await playReplySpeech(button, "Hello there.");
    expect(button.getAttribute("aria-label")).toBe("Read aloud");
    expect(button.hasAttribute("aria-busy")).toBe(false);
    expect(button.querySelector("svg")).not.toBeNull();
    expect(AudioStub.all).toHaveLength(0);
    untouched();
  });

  test("a request that cannot be made gives the speaker back and writes nothing", async () => {
    setLocale("zh-TW");
    vi.mocked(speechSay).mockRejectedValue(new Error("offline"));
    const button = oneReply();
    await playReplySpeech(button, "你好。");
    expect(button.getAttribute("aria-label")).toBe("朗讀");
    untouched();
  });

  test("a sound that cannot be played stops the reply and writes nothing", async () => {
    setLocale("en");
    const button = oneReply();
    const start = playReplySpeech(button, "Hello there.");
    (await audioAt(0)).fail();
    await start;
    expect(button.getAttribute("aria-label")).toBe("Read aloud");
    untouched();
  });

  test("a part that fails after the first was heard ends the reading there, quietly", async () => {
    setLocale("en");
    vi.mocked(speechSay).mockImplementation(async text => text === "Second one." ? { error: "network" } : { id: "ok.mp3" });
    const button = oneReply();
    const start = playReplySpeech(button, "First one. Second one.");
    (await audioAt(0)).end();
    await start;
    expect(AudioStub.all).toHaveLength(1);
    expect(button.getAttribute("aria-label")).toBe("Read aloud");
    untouched();
  });
});

describe("speechParts", () => {
  const squash = (text: string): string => text.replace(/\s+/g, "");

  test("the first sentence stands alone, so the voice starts at once", () => {
    expect(speechParts("First one. Second one. Third one.")).toEqual(["First one.", "Second one. Third one."]);
    expect(speechParts("你好。今天天氣很好！我們出去玩？")).toEqual(["你好。", "今天天氣很好！我們出去玩？"]);
    expect(speechParts("Only one sentence")).toEqual(["Only one sentence"]);
  });

  test("a dot ends a sentence only before a space or the end, and a line break ends one too", () => {
    expect(speechParts("Version 3.5 is fine. Next.")).toEqual(["Version 3.5 is fine.", "Next."]);
    expect(speechParts("Title\nBody line.")).toEqual(["Title", "Body line."]);
  });

  test("a first sentence that is very long is cut at its first comma past the start", () => {
    const head = `${"a".repeat(20)},`;
    const rest = `${"b".repeat(30)}.`;
    expect(speechParts(`${head} ${rest}`, 20)).toEqual([head, rest]);
    // with no comma to cut at, it is kept whole
    const whole = `${"c".repeat(60)}.`;
    expect(speechParts(whole, 20)).toEqual([whole]);
  });

  test("later sentences are grouped up to the size, and a group is closed before it would go over", () => {
    const sentences = Array.from({ length: 7 }, (_, i) => `Sentence number ${i} here.`);
    const parts = speechParts(sentences.join(" "), 80, 60);
    expect(parts[0]).toBe(sentences[0]);
    for (const part of parts.slice(1)) expect(part.length).toBeLessThanOrEqual(60);
    expect(parts.slice(1).length).toBeGreaterThan(1);
    // a single sentence longer than the size is its own part, never cut
    const long = `${"word ".repeat(70).trim()}.`;
    expect(speechParts(`Short one. ${long} Tail.`, 80, 60).includes(long)).toBe(true);
  });

  test("nothing is lost and nothing is reordered", () => {
    const samples = [
      "One. Two! Three? Four… Five\nSix.",
      "你好。我是拉斐爾！今天想聽什麼？好的，馬上開始。",
      `${"Long, clause, after, clause, ".repeat(12)}end. Then more words. And a last one`,
      "  spaced   out   text.  ",
    ];
    for (const sample of samples) for (const [first, size] of [[80, 240], [20, 50], [5, 10]] as const) {
      expect(squash(speechParts(sample, first, size).join("")), `${first}/${size}: ${sample}`).toBe(squash(sample));
    }
  });

  test("empty text has no parts", () => {
    expect(speechParts("")).toEqual([]);
    expect(speechParts("  \n ")).toEqual([]);
  });
});
