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
import { messageHTML, type KnownFiles } from "./message-content";
import { effortText, modelDisplayName } from "./model-picker";
import { openPeerChat, type PeerPeople, type PeerPerson } from "./peer-chat";
import { bookkeeping, dayHTML, emptyTimelineState, livePresenceHTML, reasonText, turnHTML } from "./timeline";
import type { AgentTurn, SubagentConversation } from "./types";
import { esc, iconButton, toaster } from "./ui";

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

function header(who: PeerPerson, task: Subagent, number: number, total: number) {
  const [ref, effort] = task.model.split("?effort=");
  const model = ref ? modelDisplayName(knownCatalog(), ref) : "";
  const level = model && effort ? effortText(effort) : "";
  const title = [who.name, `${number} / ${total}`, model, level, stateWords(task)].filter(Boolean).join(" · ");
  const prev = iconButton("left", t("delegate.previous"), ' data-peer="previous"' + (number === 1 ? " disabled" : ""), "subagent-nav");
  const next = iconButton("right", t("delegate.next"), ' data-peer="next"' + (number === total ? " disabled" : ""), "subagent-nav");
  const pill = `<span class="peer-pill subagent-pill" role="heading" aria-level="2" aria-label="${esc(title)}"><span class="peer-person">${who.face}<b>${esc(who.name)}</b></span></span>`;
  const line = model ? `<span class="subagent-model">${esc(model)}${level ? ` <span${effort === "persistent" ? " data-persistent" : ""}>${esc(level)}</span>` : ""}</span>` : "";
  const count = total > 1 ? `<span class="subagent-index num">${number} / ${total}</span>` : "";
  const facts = line || count ? `<span class="subagent-facts" aria-hidden="true">${line}${count}</span>` : "";
  return { title, head: (total > 1 ? prev + pill + next : pill) + facts };
}

function askedHTML(who: PeerPerson, files: KnownFiles, detail?: SubagentConversation): string {
  const asked = [detail?.goal, detail?.context].filter(Boolean).join("\n\n");
  if (!asked) return "";
  const line = `<b class="peer-who subagent-asked" style="--peer-accent:${esc(who.accent)}">${who.face}${esc(who.name)} <span class="peer-note">${esc(t("delegate.asked"))}</span></b>`;
  const body = `<div class="chat-message" data-path-member="${detail!.member_id}"><div class="ans"><div class="message-text">${messageHTML(asked, "", true, [], files)}</div></div></div>`;
  return `<li class="tn" data-subagent-asked><div class="ra" style="--member-accent:${esc(who.accent)}"><div class="ra-body">${line}${body}</div></div></li>`;
}

function threadRows(task: Subagent, who: PeerPerson, open: boolean, detail?: SubagentConversation, known?: KnownFiles): string {
  const files = new Map(known);
  for (const file of detail?.files ?? []) files.set(file.id, file);
  const state = emptyTimelineState();
  state.readOnly = true;
  state.files = files;
  const id = -(detail?.task_id ?? detail?.source_turn_id ?? 1);
  state.thinkingOpen.set(id, open);
  const running = task.state === "running";
  const words: string[] = [];
  const steps: NonNullable<AgentTurn["steps"]> = [];
  let tail = "", present = "";
  for (const step of detail?.steps ?? []) {
    if ("text" in step) words.push(step.text);
    else if (step.outcome === "in_progress") present = step.present ?? "";
    else if (!bookkeeping(step)) steps.push({ ...step, detail: undefined });
  }
  if (task.waiting_owner) {
    tail = `<div class="peer-state subagent-wait">${esc(t("handoff.groupWaiting"))}` +
      `<button type="button" class="btn sm" data-subagent-request>${esc(t("delegate.request"))}</button></div>`;
  } else if (running && detail) {
    tail = livePresenceHTML({ face: () => who.moving ?? who.face }, present || t("agent.working"));
  } else if (task.state === "done" && detail?.report) {
    words.push(detail.report);
  } else {
    tail = `<p class="peer-state" role="status">${esc(endWords(task))}</p>`;
  }
  const turn: AgentTurn = {
    id, member_id: detail?.member_id, question: "",
    created_at_ms: task.created_at_ms, status: running ? "running" : "done", route: "answer", prefix: "", text: "", detail: null, steps,
    messages: words.map((text, i) => ({ seq: i + 1, kind: "reply", text, at_ms: task.created_at_ms })),
  };
  return dayHTML(dayLabel(task.created_at_ms, Date.now())) + askedHTML(who, files, detail) +
    turnHTML(turn, state, false, { face: () => who.face, deferPresence: true, readOnlyTail: tail });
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
  const cache = new Map<number | string, SubagentConversation>();
  const loading = new Set<number | string>(), dirty = new Set<number | string>(), failed = new Set<number | string>();
  let view: ConversationView | null;
  const expanded = new Set<string>();
  const read = async (task: number | string): Promise<void> => {
    if (loading.has(task)) return;
    loading.add(task);
    dirty.delete(task);
    failed.delete(task);
    try {
      const detail = await subagentConversation(conversation, id, task);
      if ((detail.task_id ?? detail.key) !== task || detail.source_turn_id !== id) throw new Error("Unexpected subagent");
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
    const number = index + 1;
    let detail: SubagentConversation | undefined;
    let rows = "";
    if ("task_id" in task || task.tracked) {
      const key = "task_id" in task ? task.task_id : task.key;
      if (dirty.has(key) || !cache.has(key) && !failed.has(key)) void read(key);
      detail = cache.get(key);
      if (failed.has(key)) rows = `<li class="peer-state" role="alert">${esc(t("members.panelReadFailed"))}</li>`;
      else if (!detail) rows = `<li class="peer-state">${loadingHTML()}</li>`;
    }
    const item = detail && "task_id" in task ? { ...detail, task_id: task.task_id } : task;
    const who = people("member_id" in item ? item.member_id : turn.member_id ?? 0, "");
    return { key: selected, ...header(who, item, number, tasks.length),
      rows: rows || threadRows(item, who, expanded.has(selected), detail, files()) };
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
    if (task === -id || task === source()?.task?.id) {
      for (const item of tasks) if ("key" in item && item.tracked) {
        dirty.add(item.key);
        if (selected === item.key) void read(item.key);
      }
    }
    if (!tasks.some(item => "task_id" in item && item.task_id === task)) return;
    dirty.add(task);
    if (selected === String(task)) void read(task);
  };
  view.el.addEventListener("click", event => {
    if ((event.target as Element).closest("[data-subagent-steps]")) {
      if (!expanded.delete(selected)) expanded.add(selected);
      view?.update();
      return;
    }
    if (!(event.target as Element).closest("[data-subagent-request]")) return;
    event.stopPropagation();
    view?.close();
    void showRequest(questions, Number(selected));
  });
  return view;
}
