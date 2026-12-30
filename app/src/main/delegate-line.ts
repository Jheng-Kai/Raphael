import { turnMessageOrder } from "./conversation";
import { COUNT, eventPeopleHTML } from "./event-line";
import { t } from "./i18n";
import type { AgentTurn, DelegateView } from "./types";

export interface NativeSubagent {
  key: string;
  tracked: boolean;
  name: string;
  state: "running" | "done" | "failed" | "interrupted";
  model: string;
  created_at_ms: number;
  waiting_owner: 0;
}

export type Subagent = DelegateView | NativeSubagent;

export function subagentsOf(turn: AgentTurn): Subagent[] {
  const tasks = turn.delegates ?? [];
  if (!turn.messages?.some(message => message.kind === "event" && message.text.includes('"subagent"'))) return tasks;
  const native = new Map<string, NativeSubagent>();
  for (const message of turnMessageOrder(turn)) {
    if (message.kind !== "event") continue;
    let item;
    try { item = JSON.parse(message.text); } catch { continue; }
    if (item?.type !== "subagent" || typeof item.name !== "string" || !item.name.trim() || typeof item.key !== "string" ||
        !item.key || !["running", "done", "failed", "interrupted"].includes(item.state)) continue;
    const ended = !["confirm", "running"].includes(turn.status) && !["running", "waiting", "queued"].includes(turn.task?.state ?? "");
    native.set(item.key, { key: item.key, tracked: typeof item.member_id === "number", name: item.name, model: item.model ?? "", waiting_owner: 0,
      state: ended && item.state === "running" ? "interrupted" : item.state,
      created_at_ms: native.get(item.key)?.created_at_ms ?? message.at_ms });
  }
  if (!native.size) return tasks;
  return [...tasks, ...native.values()].sort((a, b) => a.created_at_ms - b.created_at_ms);
}

const active = (task: Subagent): boolean => ["queued", "running", "waiting"].includes(task.state);

function groupState(tasks: readonly Subagent[]): string {
  if (tasks.some(task => task.waiting_owner)) return t("handoff.groupWaiting");
  if (tasks.some(active)) return t("handoff.groupActive");
  return tasks.some(task => task.state !== "done") ? t("handoff.groupUnfinished") : "";
}

export function delegateGroupHTML(turn: AgentTurn, place?: "turn" | "bottom"): string {
  const tasks = subagentsOf(turn);
  if (!tasks.length || place && (place === "bottom") !== tasks.some(active)) return "";
  const words = t(tasks.length === 1 ? "delegate.countOne" : "delegate.count", { p0: tasks.length });
  const attrs = ` data-act="subagent-chat" data-subagent-turn="${turn.id}"`;
  return `<div class="handoff-event" data-delegate-group="${turn.id}">` +
    eventPeopleHTML(t("delegate.started", { p0: COUNT }), [], groupState(tasks), { words, attrs }) + `</div>`;
}
