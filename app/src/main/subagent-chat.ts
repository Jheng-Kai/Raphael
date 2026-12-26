import { subagentConversation } from "./api";
import type { BackgroundQuestions } from "./background-questions";
import { knownCatalog } from "./brain-lists";
import { exchangeTurn } from "./conversation";
import { openConversation, type ConversationPage, type ConversationView } from "./conversation-view";
import { subagentsOf, type Subagent } from "./delegate-line";
import { exchangeView } from "./exchange-line";
import { dayLabel } from "./format";
import { t } from "./i18n";
import { loadingHTML } from "./loading";
import { replyContentHTML, type KnownFiles } from "./message-content";
import { modelDisplayName } from "./model-picker";
import { openPeerChat, peerLineHTML, type PeerPeople, type PeerPerson } from "./peer-chat";
import { bookkeeping, dayHTML, livePresenceHTML, reasonText } from "./timeline";
import type { AgentTurn, SubagentConversation } from "./types";
import { esc, iconButton, toaster } from "./ui";
import { pastStep } from "./work-actions";

type Requests = Pick<BackgroundQuestions, "element" | "load">;

const states = {
  queued: "handoff.queued", running: "handoff.groupActive", waiting: "handoff.waiting", done: "handoff.done",
  failed: "agent.taskFailed", limit: "agent.taskLimit", cancelled: "handoff.cancelled", interrupted: "agent.taskInterrupted",
} as const;

const keyOf = (task: Subagent) => "task_id" in task ? String(task.task_id) : task.key;
const timedOut = (task: Subagent) => "reason" in task && (task.reason === "limit_time" || task.reason === "timeout");

function stateWords(task: Subagent): string {
  if (task.waiting_owner) return t("handoff.groupWaiting");
  return timedOut(task) ? t("conn.audit.timeout") : t(states[task.state]);
}

function endWords(task: Subagent): string {
  const state = stateWords(task);
  if (!("reason" in task) || !task.reason) return state;
  if (timedOut(task)) return `${t("handoff.cancelled")} · ${state}`;
  if (task.reason === "cancelled") return t("agent.reason.interrupted");
  if (task.reason === "restart" || task.reason === "shutdown") return `${state} · ${t("agent.unfinished.closed")}`;
  if (task.reason === "missing_terminal") return `${state} · ${t("handoff.invalidFinal")}`;
  if (task.state !== "failed") return state;
  return `${state} · ${reasonText({ kind: "model", tool: null, server: null, outcome: "error", reason: task.reason, ms: 0, at_ms: 0 })}`;
}

const headWords = (task: Subagent, number: number, total: number): string =>
  [t("delegate.name", { p0: number }), stateWords(task), total > 1 ? `${number} / ${total}` : ""].filter(Boolean).join("  ");

function header(name: string, state: string, number: number, tasks: readonly Subagent[]): string {
  const total = tasks.length;
  const widest = tasks.map((task, i) => headWords(task, i + 1, total)).reduce((a, b) => b.length > a.length ? b : a);
  const prev = iconButton("left", t("delegate.previous"), ' data-peer="previous"' + (number === 1 ? " disabled" : ""), "subagent-nav");
  const next = iconButton("right", t("delegate.next"), ' data-peer="next"' + (number === total ? " disabled" : ""), "subagent-nav");
  const count = total > 1 ? `<span class="subagent-index num">${number} / ${total}</span>` : "";
  const pill = `<span class="peer-pill subagent-pill" role="heading" aria-level="2" data-widest="${esc(widest)}"><span class="subagent-words"><b>${esc(name)}</b>` +
    `<span class="subagent-state">${esc(state)}</span>${count}</span></span>`;
  return total > 1 ? prev + pill + next : pill;
}

function bubble(text: string, member: number, files: KnownFiles, report = false): string {
  return `<div class="chat-message" data-path-member="${member}"${report ? ' data-reply="true"' : ""}>` +
    replyContentHTML(text, "", undefined, files) + `</div>`;
}

function threadRows(task: Subagent, who: PeerPerson, name: string, number: number, detail?: SubagentConversation, known?: KnownFiles): string {
  const files = new Map(known);
  for (const file of detail?.files ?? []) files.set(file.id, file);
  let rows = dayHTML(dayLabel(task.created_at_ms, Date.now()));
  if (detail) {
    const sent = [detail.goal, detail.context].filter(Boolean).join("\n\n");
    rows += peerLineHTML(who, bubble(sent, detail.member_id, files), ' data-key="request"');
  }
  const badge = `<span class="subagent-badge num" aria-hidden="true">${number}</span>`;
  const person = { name, face: badge, accent: who.accent };
  let body = "", present = "";
  if (detail) for (const step of detail.steps) {
    if ("text" in step) {
      body += bubble(step.text, detail.member_id, files);
    } else if (step.outcome === "in_progress") {
      present = step.present ?? "";
    } else if (!bookkeeping(step)) {
      const why = reasonText(step);
      body += `<p class="peer-state subagent-step">${esc(pastStep(step))}${why ? " · " + esc(why) : ""}</p>`;
    }
  }
  if (task.waiting_owner) {
    body += `<div class="peer-state subagent-wait">${esc(t("handoff.groupWaiting"))}` +
      `<button type="button" class="btn sm" data-subagent-request>${esc(t("delegate.request"))}</button></div>`;
  } else if (task.state === "running") {
    body += livePresenceHTML({ face: () => '<span class="think" aria-hidden="true"><i></i><i></i><i></i></span>' }, present || t("agent.working"));
  } else if (task.state === "done" && detail) {
    body += bubble(detail.report, detail.member_id, files, true);
  } else {
    body += `<p class="peer-state" role="status">${esc(endWords(task))}</p>`;
  }
  if (task.model && (task.state === "done" || !detail)) {
    body += `<p class="peer-state work-meta">${esc(modelDisplayName(knownCatalog(), task.model))}</p>`;
  }
  return rows + peerLineHTML(person, body, ` data-key="agent" data-id="subagent-${esc(keyOf(task))}"`);
}

async function showRequest(questions: Requests | null, task: number): Promise<void> {
  if (!questions) { toaster.info(t("bgq.gone")); return; }
  const find = () => questions.element.querySelector<HTMLElement>(`[data-bgq-card][data-task="${task}"], [data-bgq-card] [data-task="${task}"]`)?.closest<HTMLElement>("[data-bgq-card]");
  if (!find()) await questions.load();
  const card = find();
  if (!card) { toaster.info(t("bgq.gone")); return; }
  card.scrollIntoView({ block: "nearest" });
  card.tabIndex = -1;
  card.focus({ preventScroll: true });
}

export function openMemberConversation(container: HTMLElement, trigger: HTMLElement, turns: () => readonly AgentTurn[], people: PeerPeople,
    questions: Requests | null, files: () => KnownFiles | undefined, closed: () => void): ConversationView | null {
  if (trigger.dataset.act === "peer-chat") {
    return openPeerChat(container, trigger, () => turns().flatMap(turn => [...(turn.handoffs ?? []), ...(exchangeTurn(turn) ? [exchangeView(turn)] : [])]), people, closed);
  }
  const id = Number(trigger.dataset.subagentTurn);
  const source = () => turns().find(turn => turn.id === id);
  const initial = source();
  if (!initial?.conversation_id) return null;
  const conversation = initial.conversation_id;
  let tasks = subagentsOf(initial);
  const first = tasks.find(task => task.waiting_owner) ?? tasks.find(task => task.state === "running") ?? tasks[0];
  if (!first) return null;
  let selected = keyOf(first);
  const cache = new Map<number, SubagentConversation>();
  const loading = new Set<number>(), dirty = new Set<number>(), failed = new Set<number>();
  let view: ConversationView | null;
  const read = async (task: number): Promise<void> => {
    if (loading.has(task)) return;
    loading.add(task);
    dirty.delete(task);
    failed.delete(task);
    try {
      const detail = await subagentConversation(conversation, id, task);
      if (detail.task_id !== task || detail.source_turn_id !== id) throw new Error("Unexpected subagent");
      cache.set(task, detail);
    } catch {
      failed.add(task);
    } finally {
      loading.delete(task);
      if (selected === String(task)) view?.update();
    }
  };
  const draw = (): ConversationPage | null => {
    const turn = source();
    if (turn?.conversation_id !== conversation) return null;
    tasks = subagentsOf(turn);
    const index = tasks.findIndex(task => keyOf(task) === selected);
    const task = tasks[index];
    if (!task) return null;
    const number = index + 1, name = t("delegate.name", { p0: number });
    let detail: SubagentConversation | undefined;
    let rows = "";
    if ("task_id" in task) {
      const key = task.task_id;
      if (dirty.has(key) || !cache.has(key) && !failed.has(key)) void read(key);
      detail = cache.get(key);
      if (failed.has(key)) rows = `<li class="peer-state" role="alert">${esc(t("members.panelReadFailed"))}</li>`;
      else if (!detail) rows = `<li class="peer-state">${loadingHTML()}</li>`;
    }
    const item = detail ?? task;
    const state = stateWords(item), head = header(name, state, number, tasks);
    const who = people("member_id" in item ? item.member_id : turn.member_id ?? 0, "");
    return { key: selected, title: `${name} · ${state}`, head,
      rows: rows || threadRows(item, who, "name" in item ? item.name : name, number, detail, files()) };
  };
  view = openConversation(container, trigger, {
    opener: `[data-subagent-turn="${id}"]`, draw, closed,
    move(by) {
      const next = tasks[tasks.findIndex(task => keyOf(task) === selected) + by];
      if (next) { selected = keyOf(next); view?.update(); }
    },
  });
  if (!view) return null;
  view.changed = task => {
    if (!tasks.some(item => "task_id" in item && item.task_id === task)) return;
    dirty.add(task);
    if (selected === String(task)) void read(task);
  };
  view.el.addEventListener("click", event => {
    if (!(event.target as Element).closest("[data-subagent-request]")) return;
    event.stopPropagation();
    view?.close();
    void showRequest(questions, Number(selected));
  });
  return view;
}
