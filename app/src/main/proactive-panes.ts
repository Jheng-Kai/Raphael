import { relativeTime } from "./conversation-list";
import { t } from "./i18n";
import type { LibraryItem, PanelWork } from "./member-panel-work";
import { RAPHAEL_ID } from "./members";
import { ringHTML, taskCountText } from "./proactive-cards";
import { raphaelName } from "./raphael";
import type { ProactiveOverview, ProactiveProposal, ProactiveTask } from "./types";
import { esc, ico, iconButton, type IconName } from "./ui";

export type ProactiveView = "feed" | "ideas" | "tasks" | "library";
export type ProactivePane = Exclude<ProactiveView, "feed">;
export const VIEWS: readonly ProactiveView[] = ["feed", "ideas", "tasks", "library"];
export const PANES: readonly ProactivePane[] = ["ideas", "tasks", "library"];
const VIEW_WORDS = { feed: "proactive.feed", ideas: "proactive.ideas", tasks: "proactive.tasks", library: "proactive.library" } as const;
const GROUPS = [["needs", "proactive.needs"], ["running", "proactive.busy"], ["planned", "proactive.planned"], ["ended", "proactive.done"]] as const;
const FILE_ICONS: Record<string, IconName> = { document: "fileText", page: "report", image: "image", video: "play", audio: "voice", archive: "fileArchive", file: "file", link: "link" };

export interface PaneData {
  overview: ProactiveOverview | null;
  work: PanelWork | null;
  workFailed: boolean;
  busy(key: string): boolean;
  leaving(taskId: number): boolean;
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
  return `<div class="rz-row" role="button" tabindex="0" data-rz="idea" data-idea="${item.id}"${data.busy(`idea:${item.id}`) ? ' aria-busy="true"' : ""}>` +
    `<span class="rz-row-main"><b>${esc(item.title)}</b><span>${esc(item.reason)}</span></span>` +
    `<span class="rz-row-who">${who}<span class="rz-row-by">${esc(label)}</span></span>` +
    iconButton("x", t("proactive.dismiss"), ` data-rz="dismiss" data-idea="${item.id}"`, "row rz-x") + `</div>`;
}

function taskRowHTML(task: ProactiveTask, data: PaneData): string {
  const ended = task.state === "done" || task.state === "stopped";
  const by = ended ? (task.finished_at_ms ? relativeTime(task.finished_at_ms, data.now) : "") : taskCountText(task);
  const line = task.state === "stopped" ? t("proactive.stopped") : task.goal;
  return `<div class="rz-row${data.leaving(task.id) ? " is-leaving" : ""}" role="button" tabindex="0" data-rz="task" data-task="${task.id}">${ringHTML(task)}` +
    `<span class="rz-row-main"><b>${esc(task.title)}</b><span>${esc(line)}</span></span>` +
    `<span class="rz-row-by"${task.state === "needs" ? ' data-tone="wait"' : ""}>${esc(by)}</span>${facesHTML(task.members.map(member => member.id), data)}</div>`;
}

function fileRowHTML(item: LibraryItem, data: PaneData): string {
  return `<div class="rz-row" role="button" tabindex="0" data-rz="file" data-file="${esc(item.id)}"><span class="rz-file">${ico(FILE_ICONS[item.kind] ?? "file")}</span>` +
    `<span class="rz-row-main"><b class="owner-data">${esc(item.title)}</b><span class="owner-data">${esc(item.name ?? "")}</span></span><span class="rz-row-by">${esc(relativeTime(item.at_ms, data.now))}</span></div>`;
}

const cap = (text: string): string => `<p class="rz-cap">${esc(text)}</p>`;
const empty = (text: string): string => `<div class="rz-card"><p class="rz-empty">${esc(text)}</p></div>`;

export function paneHTML(id: ProactivePane, data: PaneData): string {
  const name = raphaelName(), overview = data.overview;
  if (id === "ideas") {
    const items = overview?.proposals ?? [];
    return cap(t("proactive.ideasCap", { p0: name })) +
      (items.length ? `<div class="rz-card">${items.map(item => ideaHTML(item, data)).join("")}</div>` : empty(t(overview ? "proactive.ideasEmpty" : "common.loading")));
  }
  if (id === "tasks") {
    const all = [...(overview?.active ?? []), ...(overview?.ended ?? [])];
    if (!all.length) return cap(t("proactive.tasksCap", { p0: name })) + empty(t(overview ? "proactive.tasksEmpty" : "common.loading"));
    const groupOf = (task: ProactiveTask): string => data.leaving(task.id) ? "running" : task.state === "done" || task.state === "stopped" ? "ended" : task.state;
    return cap(t("proactive.tasksCap", { p0: name })) + GROUPS.map(([kind, title]) => {
      const rows = all.filter(task => groupOf(task) === kind);
      return rows.length ? `<div class="rz-h">${esc(t(title))}</div><div class="rz-card" data-group="${kind}">${rows.map(task => taskRowHTML(task, data)).join("")}</div>` : "";
    }).join("");
  }
  const files = (data.work?.files ?? []).filter(item => item.kind !== "link").sort((a, b) => b.at_ms - a.at_ms);
  return cap(t("proactive.libraryCap", { p0: name })) +
    (files.length ? `<div class="rz-card">${files.map(item => fileRowHTML(item, data)).join("")}</div>`
      : empty(t(data.workFailed ? "members.panelReadFailed" : data.work ? "proactive.libraryEmpty" : "common.loading")));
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
  return `${ringHTML(task)}<span class="rz-task-t">${esc(task.title)}</span><small${task.state === "needs" ? ' data-tone="wait"' : ""}>${esc(taskCountText(task))}</small>`;
}

export function entryState(overview: ProactiveOverview | null, inRaphael: boolean, feedUnread: boolean): { light: "" | "wait" | "unread"; words: string } {
  const waiting = overview?.counts.waiting ?? 0, ideas = overview?.counts.proposals ?? 0;
  const light = waiting ? "wait" : !inRaphael && (ideas > 0 || feedUnread) ? "unread" : "";
  const name = raphaelName();
  return { light, words: waiting ? t("proactive.entryNeeds", { p0: name, p1: waiting }) : light && ideas ? t("proactive.entryIdeas", { p0: name, p1: ideas }) : name };
}
