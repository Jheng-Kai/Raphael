import { attachmentSource, speechSay } from "./api";
import { getLocale, t } from "./i18n";
import { ico } from "./ui";

interface Playback {
  button: HTMLElement;
  audio?: HTMLAudioElement;
  observer?: MutationObserver;
}

let current: Playback | undefined;
let enabled = true;
const listeners = new Set<() => void>();

export const replySpeechEnabled = (): boolean => enabled;

export function setReplySpeechEnabled(value: boolean): void {
  if (enabled === value) return;
  enabled = value;
  if (!enabled) stopReplySpeech();
  for (const listener of listeners) listener();
}

export function onReplySpeechChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function speechFailure(cause: string): string {
  switch (cause) {
    case "network":
    case "timeout": return t("speech.network");
    case "missing_secret": return t("speech.noKey");
    case "auth": return t("providers.auth");
    case "credits": return t("agent.reason.credits");
    case "rate_limit": return t("card.cause.rate_limit");
    case "provider_refused":
    case "not_found":
    case "http_error":
    case "content_policy": return t("speech.refused");
    default: return t("speech.failed");
  }
}

function show(button: HTMLElement, state: "idle" | "loading" | "playing"): void {
  const label = state === "playing" ? t("speech.stop") : t("speech.read");
  button.setAttribute("aria-label", label);
  button.setAttribute("data-tooltip", label);
  if (state === "loading") button.setAttribute("aria-busy", "true");
  else button.removeAttribute("aria-busy");
  button.innerHTML = state === "loading" ? '<span class="spin" aria-hidden="true"></span>' : ico(state === "playing" ? "stop" : "volume2");
}

export function stopReplySpeech(root?: Element): void {
  const playing = current;
  if (!playing || (root && !root.contains(playing.button))) return;
  current = undefined;
  playing.observer?.disconnect();
  playing.audio?.pause();
  show(playing.button, "idle");
}

const SENTENCE_END = "。！？!?…\n";
const CJK_END = /[　-鿿＀-￯]$/;

/** A sentence too long to start with is cut at its first pause (a comma) past a few words, so the voice starts soon. */
function firstPart(sentence: string, limit: number): [string, string] {
  if (sentence.length <= limit) return [sentence, ""];
  const at = sentence.slice(16, limit * 2).search(/[，,、；;]/);
  return at < 0 ? [sentence, ""] : [sentence.slice(0, at + 17).trim(), sentence.slice(at + 17).trim()];
}

/**
 * The reply cut where it can be spoken in turns: its first sentence alone, so the voice starts at once, then parts of a
 * few sentences each. Each part is made while the one before it plays.
 */
export function speechParts(text: string, first = 80, size = 240): string[] {
  const flat = text.trim();
  const sentences: string[] = [];
  let start = 0;
  for (let index = 0; index < flat.length; index++) {
    const char = flat[index]!;
    const end = SENTENCE_END.includes(char) || (char === "." && (index + 1 === flat.length || /\s/.test(flat[index + 1]!)));
    if (!end) continue;
    const sentence = flat.slice(start, index + 1).trim();
    if (sentence) sentences.push(sentence);
    start = index + 1;
  }
  const tail = flat.slice(start).trim();
  if (tail) sentences.push(tail);
  const parts: string[] = [];
  let buffer = "";
  for (const sentence of sentences) {
    if (!parts.length && !buffer) {
      const [head, rest] = firstPart(sentence, first);
      parts.push(head);
      buffer = rest;
      continue;
    }
    if (buffer && buffer.length + sentence.length > size) { parts.push(buffer); buffer = ""; }
    buffer = buffer ? buffer + (CJK_END.test(buffer) ? "" : " ") + sentence : sentence;
  }
  if (buffer) parts.push(buffer);
  return parts;
}

/** One part made into speech: the address the player reads it from. A refusal rejects. */
async function partSource(text: string): Promise<string> {
  const reply = await speechSay(text, getLocale());
  if (!reply.id) throw new Error(reply.error ?? "failed");
  return attachmentSource(reply.id);
}

export async function playReplySpeech(button: HTMLElement, text: string): Promise<void> {
  if (!enabled) return;
  if (current?.button === button) {
    stopReplySpeech();
    return;
  }
  stopReplySpeech();
  if (!text.trim()) return;
  const attempt: Playback = { button };
  current = attempt;
  attempt.observer = new MutationObserver(() => {
    if (current === attempt && !button.isConnected) stopReplySpeech();
  });
  attempt.observer.observe(document.body, { childList: true, subtree: true });
  show(button, "loading");
  const parts = speechParts(text);
  const made: Promise<string>[] = [];
  const make = (index: number): Promise<string> | undefined => {
    if (index >= parts.length) return undefined;
    if (!made[index]) {
      made[index] = partSource(parts[index]!);
      made[index]!.catch(() => {});
    }
    return made[index];
  };
  try {
    for (let index = 0; index < parts.length; index++) {
      const source = await make(index)!;
      make(index + 1);
      if (current !== attempt) return;
      if (!button.isConnected) { stopReplySpeech(); return; }
      const audio = new Audio(source);
      attempt.audio = audio;
      const ended = new Promise<void>((resolve, reject) => {
        audio.addEventListener("ended", () => resolve(), { once: true });
        audio.addEventListener("error", () => reject(new Error("audio")), { once: true });
      });
      await audio.play();
      if (current !== attempt) return;
      show(button, "playing");
      await ended;
      if (current !== attempt) return;
    }
    stopReplySpeech();
  } catch {
    // Quiet: the button goes back to its speaker and nothing is written into the conversation, which never changes.
    if (current === attempt) stopReplySpeech();
  }
}
