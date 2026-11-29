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

function failure(button: HTMLElement, cause: string): void {
  const message = button.closest(".chat-message") ?? button.parentElement;
  if (!message) return;
  const line = document.createElement("div");
  line.className = "note";
  line.dataset.speechError = "";
  line.setAttribute("role", "alert");
  line.textContent = speechFailure(cause);
  message.append(line);
}

export async function playReplySpeech(button: HTMLElement, text: string): Promise<void> {
  if (!enabled) return;
  if (current?.button === button) {
    stopReplySpeech();
    return;
  }
  stopReplySpeech();
  button.closest(".chat-message")?.querySelector("[data-speech-error]")?.remove();
  if (!text.trim()) return;
  const attempt: Playback = { button };
  current = attempt;
  attempt.observer = new MutationObserver(() => {
    if (current === attempt && !button.isConnected) stopReplySpeech();
  });
  attempt.observer.observe(document.body, { childList: true, subtree: true });
  show(button, "loading");
  const failed = (cause: string): void => {
    if (current !== attempt) return;
    stopReplySpeech();
    failure(button, cause);
  };
  try {
    const reply = await speechSay(text, getLocale());
    if (current !== attempt) return;
    if (!reply.id) { failed(reply.error ?? ""); return; }
    const source = await attachmentSource(reply.id);
    if (current !== attempt) return;
    if (!button.isConnected) { stopReplySpeech(); return; }
    const audio = new Audio(source);
    attempt.audio = audio;
    audio.addEventListener("ended", () => { if (current === attempt) stopReplySpeech(); }, { once: true });
    audio.addEventListener("error", () => failed(""), { once: true });
    await audio.play();
    if (current === attempt) show(button, "playing");
  } catch {
    failed("");
  }
}
