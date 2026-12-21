import { relativeTime } from "./conversation-list";
import { t } from "./i18n";
import { RAPHAEL_ID } from "./members";
import { ringHTML, taskCountText } from "./proactive-cards";
import { raphaelName } from "./raphael";
import type { ProactiveOverview, ProactiveProposal, ProactiveTask, ProactiveTaskState, StartedIdea } from "./types";
import { btn, esc, ico, iconButton } from "./ui";

export type ProactiveView = "feed" | "ideas" | "tasks";
export type ProactivePane = Exclude<ProactiveView, "feed">;
export const VIEWS: readonly ProactiveView[] = ["feed", "ideas", "tasks"];
export const PANES: readonly ProactivePane[] = ["ideas", "tasks"];
const VIEW_WORDS = { feed: "proactive.feed", ideas: "proactive.ideas", tasks: "proactive.tasks" } as const;
const GROUPS = [["needs", "proactive.needs"], ["running", "proactive.busy"]] as const;
const ACTS: Record<ProactiveTaskState, readonly TaskAct[]> = {
  running: ["cancel"], needs: ["cancel"], review: ["cancel", "finish"], done: [], cancelled: ["continue"],
};
const ACT_WORDS = { cancel: "common.cancel", finish: "proactive.finish", continue: "proactive.continue" } as const;

export type TaskAct = "cancel" | "finish" | "continue";

export interface PaneData {
  overview: ProactiveOverview | null;
  endedOpen: boolean;
  leaving(taskId: number): boolean;
  away(proposalId: number): boolean;
  face(id: number, size: number): string;
  now?: number;
}

const facesHTML = (ids: readonly number[], data: PaneData): string =>
  `<span class="rz-faces">${ids.slice(0, 4).map(id => data.face(id, 20)).join("")}</span>`;

function ideaHTML(item: ProactiveProposal, data: PaneData): string {
  const steps = item.steps ?? [];
  const people = [...new Set(steps.filter(step => step.member_id !== null && step.kind === "work").map(step => step.member_id!))];
  const fresh = steps.some(step => step.kind === "create_member");
  const who = item.kind === "routine" ? `<span class="rz-tag">${ico("repeat")}</span>` : fresh ? `<span class="rz-new">${ico("plus")}</span>` : facesHTML(people, data);
  const slimes = people.filter(id => id !== RAPHAEL_ID).length;
  const label = item.kind === "routine" ? t("proactive.routine") : fresh ? t("proactive.newMember") : slimes ? t("proactive.members", { p0: slimes }) : "";
  return `<div class="rz-row${data.away(item.id) ? " is-away" : ""}" role="button" tabindex="0" data-rz="idea" data-idea="${item.id}">` +
    `<span class="rz-row-main"><b>${esc(item.title)}</b><span>${esc(item.reason)}</span></span>` +
    `<span class="rz-row-who">${who}<span class="rz-row-by">${esc(label)}</span></span>` +
    iconButton("more", t("chat.more"), ` data-rz="idea-more" data-idea="${item.id}" aria-haspopup="menu" aria-expanded="false" data-k="idea-more:${item.id}"`, "rz-more") + `</div>`;
}

function startedHTML(item: StartedIdea, data: PaneData): string {
  const task = [...(data.overview?.active ?? []), ...(data.overview?.ended ?? [])].find(known => known.id === item.task_id);
  return `<div class="rz-row" role="button" tabindex="0" data-rz="task" data-task="${item.task_id}">` +
    `<span class="rz-row-main"><b>${esc(item.title)}</b><span>${esc(item.reason)}</span></span>${task ? ringHTML(task) : ""}</div>`;
}

const isEnded = (task: ProactiveTask): boolean => task.state === "done" || task.state === "cancelled";
const toneAttr = (task: ProactiveTask): string => task.state === "needs" ? ' data-tone="wait"' : task.state === "review" ? ' data-tone="look"' : "";

function taskRowHTML(task: ProactiveTask, data: PaneData): string {
  const by = isEnded(task) ? (task.finished_at_ms ? relativeTime(task.finished_at_ms, data.now) : "") : taskCountText(task);
  const line = task.state === "cancelled" ? t("proactive.cancelled") : task.goal;
  return `<div class="rz-row${data.leaving(task.id) ? " is-leaving" : ""}" role="button" tabindex="0" data-rz="task" data-task="${task.id}">${ringHTML(task)}` +
    `<span class="rz-row-main"><b>${esc(task.title)}</b><span>${esc(line)}</span></span>` +
    `<span class="rz-row-by"${toneAttr(task)}>${esc(by)}</span>${facesHTML(task.members.map(member => member.id), data)}</div>`;
}

const empty = (text: string): string => `<div class="rz-card"><p class="rz-empty">${esc(text)}</p></div>`;

export function paneHTML(id: ProactivePane, data: PaneData): string {
  const overview = data.overview;
  if (id === "ideas") {
    const rows = [...(overview?.proposals ?? []).map(item => ({ at: item.created_at_ms, html: ideaHTML(item, data) })),
      ...(overview?.started ?? []).map(item => ({ at: item.created_at_ms, html: startedHTML(item, data) }))].sort((a, b) => b.at - a.at);
    return rows.length
      ? `<div class="rz-card">${rows.map(row => row.html).join("")}</div>`
      : empty(t(overview ? "proactive.ideasEmpty" : "common.loading"));
  }
  const all = [...(overview?.active ?? []), ...(overview?.ended ?? [])];
  if (!all.length) return empty(t(overview ? "proactive.tasksEmpty" : "common.loading"));
  const groupOf = (task: ProactiveTask): string => data.leaving(task.id) || task.state === "review" ? "needs" : isEnded(task) ? "ended" : task.state;
  const groupHTML = (kind: string): string => {
    const rows = all.filter(task => groupOf(task) === kind);
    return rows.length ? `<div class="rz-card" data-group="${kind}">${rows.map(task => taskRowHTML(task, data)).join("")}</div>` : "";
  };
  const ended = all.filter(task => groupOf(task) === "ended").length;
  return GROUPS.map(([kind, title]) => {
    const rows = groupHTML(kind);
    return rows ? `<div class="rz-h">${esc(t(title))}</div>${rows}` : "";
  }).join("") + (ended ? btn(`${esc(t("proactive.done"))}<small>${ended}</small>${ico("down")}`, "rz-h rz-fold", ` data-rz="fold" aria-expanded="${data.endedOpen}"`) +
    (data.endedOpen ? groupHTML("ended") : "") : "");
}

export function tabsHTML(view: ProactiveView, overview: ProactiveOverview | null, feedUnread: boolean): string {
  const counts = overview?.counts;
  return VIEWS.map(id => {
    const count = id === "ideas" ? counts?.proposals ?? 0 : id === "tasks" ? counts?.active ?? 0 : 0;
    const dot = id === "tasks" && counts?.waiting ? "wait" : id === "feed" && view !== "feed" && feedUnread ? "new" : "";
    return `<button type="button" class="rz-tab" role="tab" aria-selected="${id === view}" data-rz="view" data-view="${id}"${dot ? ` data-dot="${dot}"` : ""}>${esc(t(VIEW_WORDS[id]))}<small>${count || ""}</small></button>`;
  }).join("");
}

export function taskPillHTML(task: ProactiveTask): string {
  return `${ringHTML(task)}<span class="rz-task-t">${esc(task.title)}</span><small${toneAttr(task)}>${esc(taskCountText(task))}</small>`;
}

export function taskActsHTML(task: ProactiveTask, busy: boolean): string {
  return ACTS[task.state].map(act =>
    btn(esc(t(ACT_WORDS[act])), act === "finish" ? "sm pri" : "sm", ` data-rz="${act}" data-task="${task.id}"${busy ? " disabled" : ""}`)).join("");
}

export function entryLine(overview: ProactiveOverview | null): { text: string; wait: boolean } {
  const active = overview?.active ?? [], count = (state: ProactiveTaskState): number => active.filter(task => task.state === state).length;
  const waiting = overview?.counts.waiting ?? 0, review = count("review"), running = count("running");
  const text = waiting ? t("proactive.lineNeeds", { p0: waiting }) : review ? t("proactive.lineReview", { p0: review })
    : running ? t("proactive.lineWorking", { p0: running }) : "";
  return { text, wait: waiting > 0 };
}

export const newestIdea = (overview: ProactiveOverview | null): number => Math.max(0, ...(overview?.proposals ?? []).map(item => item.created_at_ms));

export function entryState(overview: ProactiveOverview | null, inRaphael: boolean, feedUnread: boolean, seenAt = 0): { light: "" | "wait" | "unread"; words: string } {
  const waiting = overview?.counts.waiting ?? 0, ideas = (overview?.proposals ?? []).filter(item => item.created_at_ms > seenAt).length;
  const light = waiting ? "wait" : !inRaphael && (ideas > 0 || feedUnread) ? "unread" : "";
  const name = raphaelName();
  return { light, words: waiting ? t("proactive.entryNeeds", { p0: name, p1: waiting }) : light && ideas ? t("proactive.entryIdeas", { p0: name, p1: ideas }) : name };
}
