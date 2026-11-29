// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { attachmentSource, speechSay } from "./api";
import { setLocale } from "./i18n";
import { messagePlainText } from "./message-content";
import { playReplySpeech, setReplySpeechEnabled, stopReplySpeech } from "./reply-speech";
import { readAloudActionHTML } from "./timeline";

vi.mock("./api", async original => ({
  ...await original<typeof import("./api")>(),
  speechSay: vi.fn(),
  attachmentSource: vi.fn(),
}));

afterEach(() => {
  stopReplySpeech();
  setReplySpeechEnabled(true);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  document.body.replaceChildren();
});

test("read aloud plays visible text, stops on a second press and keeps one reply playing", async () => {
  setLocale("en");
  const pause = vi.fn();
  const play = vi.fn(async () => {});
  class AudioStub extends EventTarget {
    constructor(readonly src: string) { super(); }
    play = play;
    pause = pause;
  }
  vi.stubGlobal("Audio", AudioStub);
  vi.mocked(speechSay).mockResolvedValue({ id: "example.mp3" });
  vi.mocked(attachmentSource).mockResolvedValue("http://raphael-media.localhost/example.mp3");
  document.body.innerHTML = `<div class="chat-message">${readAloudActionHTML()}</div><div class="chat-message">${readAloudActionHTML()}</div>`;
  const [first, second] = document.querySelectorAll("button");
  const text = messagePlainText("# Hello\n\n- **Read** [this](https://example.com).", true, undefined, true);
  const start = playReplySpeech(first, text);
  expect(first.getAttribute("aria-busy")).toBe("true");
  await start;
  expect(speechSay).toHaveBeenCalledWith("Hello\nRead this.", "en");
  expect(first.getAttribute("aria-label")).toBe("Stop reading");
  await playReplySpeech(second, "Next response");
  expect(pause).toHaveBeenCalledTimes(1);
  expect(first.getAttribute("aria-label")).toBe("Read aloud");
  expect(second.getAttribute("aria-label")).toBe("Stop reading");
  await playReplySpeech(second, "Next response");
  expect(pause).toHaveBeenCalledTimes(2);
  expect(play).toHaveBeenCalledTimes(2);
  expect(second.getAttribute("aria-label")).toBe("Read aloud");

  const wav = "http://raphael-media.localhost/example.wav";
  vi.mocked(speechSay).mockResolvedValue({ id: "example.wav" });
  vi.mocked(attachmentSource).mockResolvedValue(wav);
  await playReplySpeech(first, "Wave file");
  expect(attachmentSource).toHaveBeenLastCalledWith("example.wav");
  expect(play).toHaveBeenCalledTimes(3);
  setReplySpeechEnabled(false);
  expect(pause).toHaveBeenCalledTimes(3);
  expect(readAloudActionHTML()).toBe("");
  await playReplySpeech(first, "While disabled");
  expect(speechSay).toHaveBeenCalledTimes(3);
});

test("read aloud names a failure beside the reply", async () => {
  setLocale("zh-TW");
  vi.mocked(speechSay).mockResolvedValue({ error: "network" });
  document.body.innerHTML = `<div class="chat-message">${readAloudActionHTML()}</div>`;
  await playReplySpeech(document.querySelector("button")!, "你好");
  expect(document.querySelector(".chat-message [role=alert]")?.textContent).toBe("無法連上語音服務。");
});
