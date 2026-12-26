import { pageIcon } from "./attachments";
import { backgroundQuestionHTML } from "./background-questions";
import { cardHTML, waitingCloseHTML } from "./card";
import { t } from "./i18n";
import type { MessageKey } from "./i18n/zh-TW";
import { plainLine } from "./members";
import type { AgentTurn, ProactiveStep, ProactiveTask, ProactiveTaskState, ProactiveWaiting } from "./types";
import { btn, esc, ico } from "./ui";
import { listText } from "./format";

export interface PlanLook {
  face(id: number, size: number): string;
  answering?(key: string): boolean;
}

const STATE_WORDS: Record<ProactiveTaskState, MessageKey> = {
  running: "proactive.busy", needs: "proactive.needs", review: "proactive.review", done: "proactive.done",
};
const FIELD_WORDS: Record<string, MessageKey> = {
  name: "proactive.field.name", role: "proactive.field.role", instructions: "proactive.field.instructions", group: "proactive.field.group",
  tools: "proactive.field.tools", routine: "proactive.field.routine", limits: "proactive.field.limits",
};

const plain = (key: MessageKey): string => (t as (key: MessageKey) => string)(key);

export const taskStateText = (state: ProactiveTaskState): string => plain(STATE_WORDS[state] ?? "proactive.busy");

export const taskCountText = (task: Pick<ProactiveTask, "state" | "done" | "total">): string =>
  task.state !== "running" ? taskStateText(task.state) : task.total > 1 ? t("proactive.count", { p0: task.done, p1: task.total }) : "";

export const taskStandsText = (task: Pick<ProactiveTask, "state" | "done" | "total">): string =>
  task.state === "running" && task.total > 1 ? `${taskStateText(task.state)} ${taskCountText(task)}` : taskStateText(task.state);

function whoHTML(step: Pick<ProactiveStep, "kind" | "member_id" | "member_name">, look: PlanLook): string {
  const mark = step.member_id === null ? `<span class="rz-new">${ico("plus")}</span>` : look.face(step.member_id, 20);
  return `<span class="rz-step-who">${mark}${step.member_name ? `<span>${esc(step.member_name)}</span>` : ""}</span>`;
}

function stepNote(step: ProactiveStep): string {
  if (step.state === "todo") return step.note;
  if (step.state === "running") return t("proactive.stepRunning");
  if (step.state === "wait") return t("proactive.stepWaiting");
  return plainLine(step.result) || step.note;
}

export const livePlan = (plan: ProactiveTask): boolean => plan.state === "running" || plan.state === "needs";

export function stepsHTML(plan: ProactiveTask, look: PlanLook): string {
  const steps = plan.steps ?? [];
  if (!steps.length) return "";
  const rows = steps.map(step =>
    `<li class="message-task" data-state="${step.state}" data-step="${step.id}">` +
    `<input type="checkbox" disabled${step.state === "done" ? " checked" : ""} aria-label="${esc(step.goal)}">` +
    `<span class="rz-step"><b title="${esc(step.goal)}">${esc(step.goal)}</b><small>${esc(stepNote(step))}</small></span>${whoHTML(step, look)}</li>`).join("");
  return `<div class="chat-message rz-steps-host"><section class="rich-block message-tasks rz-steps" data-rz-steps="${plan.id}" data-rz-state="${esc(plan.state)}" aria-label="${esc(plan.title)}"><ul>${rows}</ul></section></div>`;
}

const fieldHTML = (label: string, value: string): string =>
  `<div class="card-field"><span>${esc(label)}</span><span>${esc(value)}</span></div>`;

function createCardHTML(task: ProactiveTask, waiting: Extract<ProactiveWaiting, { kind: "create_member" }>, busy: boolean): string {
  const ids = ` data-task="${task.id}" data-step="${waiting.step_id}"${busy ? " disabled" : ""}`;
  const rows = Object.entries(FIELD_WORDS).map(([field, key]) => {
    const raw = waiting.fields[field];
    const value = Array.isArray(raw) ? listText(raw) : raw ?? "";
    return value ? fieldHTML(plain(key), value) : "";
  }).join("");
  return cardHTML({
    title: waiting.text, status: "waiting", statusText: t("cards.needsYou"), statusInHeading: true,
    content: `<div class="card-well">${rows}</div>`,
    actions: btn(esc(t("proactive.create")), "sm pri", ` data-rz="approve"${ids}`),
    close: waitingCloseHTML(` data-rz="decline"${ids}`, t("proactive.decline")),
    cls: "permission-card rz-ask", attrs: ` data-rz-waiting="create_member" data-rz-key="${task.id}:${waiting.step_id}"`,
  });
}

function stuckCardHTML(task: ProactiveTask, waiting: Extract<ProactiveWaiting, { kind: "stuck" }>, busy: boolean): string {
  const off = busy ? " disabled" : "";
  const ids = ` data-task="${task.id}" data-step="${waiting.step_id}"`;
  const people = waiting.candidates.map(person =>
    btn(esc(t("proactive.assign", { p0: person.name })) + (person.tried ? `<small>${esc(t("proactive.tried"))}</small>` : ""), "sm",
      ` data-rz="assign" data-member="${person.id}"${ids}${off}`)).join("");
  return cardHTML({
    title: t("proactive.stuckTitle"), status: "waiting", statusText: t("cards.needsYou"), hideStatus: !waiting.candidates.length, body: waiting.text,
    actions: people,
    cls: "permission-card rz-ask rz-stuck", attrs: ` data-rz-waiting="stuck" data-rz-key="${task.id}:${waiting.step_id}"`,
  });
}

function elsewhereCardHTML(task: ProactiveTask, waiting: Extract<ProactiveWaiting, { kind: "elsewhere" }>): string {
  return cardHTML({
    title: t("proactive.elsewhere", { p0: waiting.member_name }), status: "waiting", statusText: t("cards.needsYou"),
    actions: btn(esc(t("proactive.openChat")), "sm pri", ` data-rz="open-member" data-member="${waiting.member_id}"`),
    cls: "permission-card rz-ask", attrs: ` data-rz-waiting="elsewhere" data-rz-key="${task.id}:${waiting.step_id}"`,
  });
}

export function waitingHTML(plan: ProactiveTask, look: PlanLook): string {
  const waiting = plan.waiting;
  if (!waiting || waiting.kind === "card") return "";
  const busy = !!look.answering?.(`${plan.id}:${waiting.step_id}`) || !!look.answering?.(`task:${plan.id}`);
  if (waiting.kind === "create_member") return createCardHTML(plan, waiting, busy);
  if (waiting.kind === "stuck") return stuckCardHTML(plan, waiting, busy);
  if (waiting.kind === "elsewhere") return elsewhereCardHTML(plan, waiting);
  return `<div class="rz-question" data-rz-waiting="question" data-rz-key="${plan.id}:${waiting.step_id}">${backgroundQuestionHTML(waiting.question, busy, waiting.member_name)}</div>`;
}

export const planHTML = (plan: ProactiveTask, look: PlanLook): string => (plan.total > 1 ? stepsHTML(plan, look) : "") + waitingHTML(plan, look);

export interface FeedEvent { type?: string; task_id?: number; conversation_id?: number; proposal_id?: number; title?: string; state?: string; reason?: string }

export function feedEvent(text: string): FeedEvent | null {
  try {
    const event = JSON.parse(text) as FeedEvent;
    if (event?.type === "task_card" && Number.isSafeInteger(event.task_id) && Number.isSafeInteger(event.conversation_id) && typeof event.title === "string") return event;
    if (event?.type === "proposal_card" && Number.isSafeInteger(event.proposal_id) && typeof event.title === "string") return event;
  } catch { }
  return null;
}

export type TaskById = (taskId: number) => ProactiveTask | undefined;

export type ProposalAway = "asked" | "leaving" | "gone";
export interface ProposalStands { away?: ProposalAway; start?: string; makes?: string; task?: ProactiveTask }
export type ProposalOf = (proposalId: number) => ProposalStands;

const feedLinkHTML = (attrs: string, tile: string, title: string, kind: string, reason = ""): string =>
  `<button type="button" class="btn attachment-file rz-link"${attrs}>${tile}` +
  `<span class="attachment-name"><span class="me-file-t">${esc(title)}</span><small class="rz-link-kind">${esc(kind)}</small>${reason ? `<small>${esc(plainLine(reason))}</small>` : ""}</span></button>`;

const proposalStands = (event: FeedEvent, proposalOf?: ProposalOf): ProposalStands | undefined =>
  event.proposal_id === undefined ? undefined : proposalOf?.(event.proposal_id);
const taskIdOf = (event: FeedEvent, proposalOf?: ProposalOf): number | undefined => event.task_id ?? proposalStands(event, proposalOf)?.task?.id;

export function feedCardHTML(event: FeedEvent, taskById?: TaskById, proposalOf?: ProposalOf): string {
  const stands = proposalStands(event, proposalOf), taskId = event.task_id ?? stands?.task?.id;
  if (taskId !== undefined) {
    const task = taskById?.(taskId) ?? stands?.task;
    const told = event.state ?? "";
    const state = task?.state ?? (Object.prototype.hasOwnProperty.call(STATE_WORDS, told) ? told as ProactiveTaskState : "running");
    const mark = state === "running" || state === "needs" ? '<span class="think"><i></i><i></i><i></i></span>' : '<span class="rz-tick"></span>';
    const reason = task ? (state === "running" ? task.goal : task.status) : event.reason;
    return '<div class="rz-offer">' + feedLinkHTML(
      ` data-rz="open-task" data-task="${taskId}" data-conversation="${task?.conversation_id ?? event.conversation_id}" data-rz-state="${state}"`,
      `<span class="attachment-icon" aria-hidden="true">${mark}</span>`, task?.title ?? event.title!,
      task ? taskStandsText(task) : taskStateText(state), reason) + '</div>';
  }
  if (stands?.away === "gone") return "";
  const id = ` data-proposal="${event.proposal_id}"`;
  return `<div class="rz-offer${stands?.away === "leaving" ? " is-away" : ""}">` +
    feedLinkHTML(` data-rz="open-ideas"${id}`, pageIcon("sparkle"), event.title!, [t("proactive.idea"), stands?.makes].filter(Boolean).join(" · "), event.reason) +
    (stands?.start && !stands.away ? btn(esc(stands.start), "pri", ` data-rz="start-idea"${id}`) : "") + `</div>`;
}

export const feedEvents = (turn: AgentTurn): FeedEvent[] => (turn.messages ?? []).filter(message => message.kind === "event")
  .map(message => feedEvent(message.text)).filter((event): event is FeedEvent => event !== null);

export const cardTurns = (turns: readonly AgentTurn[], proposalOf?: ProposalOf): ReadonlyMap<number, number> => {
  const latest = new Map<number, number>();
  for (const turn of turns) for (const event of feedEvents(turn)) {
    const task = taskIdOf(event, proposalOf);
    if (task !== undefined) latest.set(task, Math.max(latest.get(task) ?? 0, turn.id));
  }
  return latest;
};

export function feedCardsHTML(turn: AgentTurn, taskById?: TaskById, proposalOf?: ProposalOf, cardTurn?: ReadonlyMap<number, number>): string {
  const shown = new Set<number>();
  return feedEvents(turn).filter(event => {
    const id = taskIdOf(event, proposalOf);
    if (id === undefined) return true;
    if (shown.has(id) || (cardTurn?.get(id) ?? turn.id) !== turn.id) return false;
    shown.add(id);
    return true;
  }).map(event => feedCardHTML(event, taskById, proposalOf)).join("");
}
