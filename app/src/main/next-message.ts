import * as api from "./api";
import { bindComposerPrediction } from "./chat-composer";
import { newestMatch } from "./conversation";
import type { AgentTurn } from "./types";

export interface NextMessageHost {
  scope(): string;
  conversation(): number | string | undefined;
  turns(): AgentTurn[];
  typed(turn: AgentTurn): boolean;
  own(turn: AgentTurn): boolean;
  allowed(): boolean;
  photos?(shown: boolean): void;
}

export function createNextMessage(prediction: ReturnType<typeof bindComposerPrediction>, host: NextMessageHost) {
  const notices = new Map<number, { revision: number }>();
  const predicted = new Map<number | string, number>();
  let settingsRead = 0, enabled = false, turn = 0, baseline = 0;

  const allowed = (): boolean => enabled && host.allowed();

  function readSetting(): void {
    const read = ++settingsRead;
    enabled = false;
    prediction.clear();
    void api.core<{ settings: { next_message_prediction?: boolean; web_read_enabled?: boolean } }>("settings.get").then(result => {
      if (read !== settingsRead) return;
      host.photos?.(!!result?.settings && result.settings.web_read_enabled !== false);
      enabled = !!result?.settings && result.settings.next_message_prediction !== false;
    }, () => {});
  }

  function after(read: ReadonlyMap<number, { revision: number }>): void {
    for (const [id, notice] of read) if (notices.get(id) === notice) notices.delete(id);
    if (!read.size && !turn) return;
    const conversation = host.conversation(), turns = host.turns();
    const latest = newestMatch(turns, host.typed);
    const observed = latest && read.get(latest.id)?.revision === prediction.revision;
    if (turn && (latest?.id !== turn || latest.status !== "done")) {
      prediction.clear();
      turn = 0;
    }
    if (!latest || conversation === undefined || latest.status !== "done" || !latest.text.trim()
        || ["compact", "owner_input", "draft"].includes(latest.route) || !observed
        || latest.id <= Math.max(baseline, predicted.get(conversation) ?? 0) || !allowed() || !prediction.empty()
        || turns.some(item => ["queued", "running", "confirm"].includes(item.status) && host.own(item))) return;
    predicted.set(conversation, latest.id);
    turn = latest.id;
    const requested = prediction.revision;
    const scope = host.scope();
    void api.core<{ text: string }>("agent.predict_next", { turn_id: latest.id }).then(result => {
      if (result?.text && requested === prediction.revision && scope === host.scope() && conversation === host.conversation()
          && allowed()) prediction.show(result.text);
    }, () => {});
  }

  return {
    readSetting, after,
    snapshot: (): ReadonlyMap<number, { revision: number }> => new Map(notices),
    opened(turns: readonly AgentTurn[], read: ReadonlyMap<number, unknown>): void { baseline = newestMatch(turns, item => item.status === "done" && !read.has(item.id))?.id ?? 0; },
    changed(turnId?: number): void {
      if (!turnId) notices.clear();
      if (!turnId || turn && turnId > turn) { prediction.clear(); turn = 0; }
      if (turnId) notices.set(turnId, { revision: prediction.revision });
    },
    reset(): void { prediction.clear(); notices.clear(); turn = 0; },
    clear: (): void => prediction.clear(),
  };
}
