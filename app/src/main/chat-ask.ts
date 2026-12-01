import * as api from "./api";
import { describeError } from "./format";
import { t } from "./i18n";
import type { MessageKey } from "./i18n/zh-TW";
import type { WireAttachment } from "./types";
import { toaster } from "./ui";

type FixedIntent = Exclude<api.AskIntent, `connect-app:${string}` | "import-skill">;
const WORDS: Record<FixedIntent, MessageKey> = {
  "setup-telegram": "chat.ask.setupTelegram",
  "setup-slack": "chat.ask.setupSlack",
  "setup-discord": "chat.ask.setupDiscord",
  "setup-docker": "memberComputer.setup",
  "share-template": "chat.ask.share",
  settings: "chat.ask.settings",
};

export const PENDING_MAX_MS = 3 * 60_000;
const STOPPED = new Set(["idle", "done", "error"]);

const pending = new Map<string, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();
const keyOf = (memberId: number, intent: api.AskIntent): string => `${memberId}:${intent}`;
const changed = (): void => { for (const listener of listeners) listener(); };
function clear(key: string): void {
  const timer = pending.get(key);
  if (timer === undefined) return;
  clearTimeout(timer);
  pending.delete(key);
  changed();
}

export function askWords(intent: api.AskIntent, name = ""): string {
  if (intent === "import-skill") return name;
  if (intent.startsWith("connect-app:")) return intent === "connect-app:google" ? t("store.googleSetUp") : t("store.setUpInChat", { p0: name });
  return (t as unknown as (key: MessageKey) => string)(WORDS[intent as FixedIntent]);
}

export const askPending = (memberId: number, intent: api.AskIntent): boolean => pending.has(keyOf(memberId, intent));

export function onAskPending(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function settleAsks(memberId: number, state: string): void {
  if (!STOPPED.has(state)) return;
  for (const key of [...pending.keys()]) if (key.startsWith(`${memberId}:`)) clear(key);
}

export function askInChat(memberId: number, intent: api.AskIntent, name = "", own: { words?: string; attachments?: WireAttachment[] } = {}): void {
  const key = keyOf(memberId, intent);
  if (pending.has(key)) return;
  pending.set(key, setTimeout(() => clear(key), PENDING_MAX_MS));
  changed();
  void Promise.resolve()
    .then(() => api.agentAskText(own.words ?? askWords(intent, name), own.attachments ?? [], memberId, { intent }))
    .catch((error) => { clear(key); toaster.info(describeError(error)); });
}

export function resetAsks(): void {
  for (const timer of pending.values()) clearTimeout(timer);
  pending.clear();
}
