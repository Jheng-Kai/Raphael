import { relativeTime } from "./conversation-list";
import { t } from "./i18n";
import { loadingHTML } from "./loading";
import { plainLine, RAPHAEL_ID } from "./members";
import { taskCountText, taskStandsText } from "./proactive-cards";
import { newcomers, startLabel } from "./proactive-preview";
import { lightOf, type Light } from "./sidebar-light";
import type { Member, ProactiveOverview, ProactiveProposal, ProactiveTask } from "./types";
import { btn, esc, ico, iconButton } from "./ui";

export type ProactiveView = "feed" | "ideas" | "tasks";
export type ProactivePane = Exclude<ProactiveView, "feed">;
export const VIEWS: readonly ProactiveView[] = ["feed", "ideas", "tasks"];
export const PANES: readonly ProactivePane[] = ["ideas", "tasks"];
const VIEW_WORDS = { feed: "proactive.feed", ideas: "proactive.ideas", tasks: "proactive.tasks" } as const;
const GROUPS = [["needs", "proactive.needs"], ["review", "proactive.review"], ["running", "proactive.busy"]] as const;

export interface PaneData {
  overview: ProactiveOverview | null;
  endedOpen: boolean;
  leaving(taskId: number): boolean;
  away(proposalId: number): boolean;
  face(id: number, size: number): string;
  now?: number;
}

function teamHTML(ids: readonly number[], data: PaneData): string {
  const shown = ids.length ? ids.slice(0, 4) : [RAPHAEL_ID];
  return `<span class="room-avatar" data-faces="${shown.length}" style="--av:32px" aria-hidden="true">${shown.map(id => data.face(id, 32)).join("")}</span>`;
}

function ideaHTML(item: ProactiveProposal, data: PaneData): string {
  const steps = item.steps ?? [];
  const people = [...new Set(steps.filter(step => step.member_id !== null && step.kind === "work").map(step => step.member_id!))];
  const fresh = steps.some(step => step.kind === "create_member");
  const lead = item.kind === "routine" ? `<span class="rz-tag">${ico("repeat")}</span>` : fresh ? `<span class="rz-new">${ico("plus")}</span>` : teamHTML(people, data);
  const label = item.kind === "routine" ? t("proactive.routine") : fresh ? t("proactive.newMember") : people.length > 1 ? t("proactive.members", { p0: people.length }) : "";
  const away = data.away(item.id);
  const makes = fresh ? ` title="${esc(newcomers(item))}"` : "";
  return `<div class="rz-row${away ? " is-away" : ""}"${away ? " inert" : ""} data-k="idea:${item.id}" role="button" tabindex="0" data-rz="idea" data-idea="${item.id}">` + lead +
    `<span class="rz-row-main"><b>${esc(item.title)}</b><span>${esc(plainLine(item.reason))}</span></span>` +
    (label ? `<span class="rz-row-who"><span class="rz-row-by">${esc(label)}</span></span>` : "") +
    btn(esc(startLabel(item)), "sm", ` data-rz="idea-start" data-idea="${item.id}" data-k="idea-start:${item.id}"${makes}`) +
    iconButton("more", t("chat.more"), ` data-rz="idea-more" data-idea="${item.id}" aria-haspopup="menu" aria-expanded="false" data-k="idea-more:${item.id}"`, "rz-more") + `</div>`;
}

const isEnded = (task: ProactiveTask): boolean => task.state === "done";
const startedAt = (task: ProactiveTask): number => task.started_at_ms ?? task.created_at_ms;
const toneAttr = (task: ProactiveTask): string => task.state === "needs" ? ' data-tone="wait"' : task.state === "review" ? ' data-tone="look"' : "";

function taskRowHTML(task: ProactiveTask, data: PaneData): string {
  const by = isEnded(task) ? (task.finished_at_ms ? relativeTime(task.finished_at_ms, data.now) : "") : taskCountText(task);
  const end = data.leaving(task.id) ? '<span class="rz-row-by"><span class="rz-tick"></span></span>'
    : task.state === "review" ? btn(esc(t("proactive.finish")), "sm", ` data-rz="task-finish" data-task="${task.id}" data-k="task-finish:${task.id}"`)
    : `<span class="rz-row-by"${toneAttr(task)}>${esc(by)}</span>`;
  return `<div class="rz-row${data.leaving(task.id) ? " is-leaving" : ""}" role="button" tabindex="0" data-rz="task" data-task="${task.id}">` +
    teamHTML(task.members.map(member => member.id), data) +
    `<span class="rz-row-main"><b>${esc(task.title)}</b><span>${esc(plainLine(task.status ?? task.goal))}</span></span>` + end +
    iconButton("trash", t("members.delete"), ` data-rz="task-delete" data-task="${task.id}" data-k="task-delete:${task.id}"`, "rz-del", { danger: true }) + `</div>`;
}

const empty = (text: string): string => `<div class="rz-card"><p class="rz-empty">${esc(text)}</p></div>`;

export function paneHTML(id: ProactivePane, data: PaneData): string {
  const overview = data.overview;
  if (!overview) return loadingHTML();
  if (id === "ideas") return overview.proposals.length
    ? `<div class="rz-card">${overview.proposals.map(item => ideaHTML(item, data)).join("")}</div>` : empty(t("proactive.ideasEmpty"));
  const all = [...overview.active, ...overview.ended];
  if (!all.length) return empty(t("proactive.tasksEmpty"));
  const groupOf = (task: ProactiveTask): string => data.leaving(task.id) ? "review" : isEnded(task) ? "ended" : task.state;
  const groupHTML = (kind: string): string => {
    const rows = all.filter(task => groupOf(task) === kind);
    if (kind === "review") rows.sort((a, b) => startedAt(b) - startedAt(a) || b.id - a.id);
    return rows.length ? `<div class="rz-card" data-group="${kind}">${rows.map(task => taskRowHTML(task, data)).join("")}</div>` : "";
  };
  const ended = all.filter(task => groupOf(task) === "ended").length;
  return GROUPS.map(([kind, title]) => {
    const rows = groupHTML(kind);
    return rows ? `<div class="rz-h">${esc(t(title))}</div>${rows}` : "";
  }).join("") + (ended ? btn(`${esc(t("proactive.done"))}<small>${ended}</small>${ico("down")}`, "rz-h rz-fold", ` data-rz="fold" aria-expanded="${data.endedOpen}"`) +
    (data.endedOpen ? groupHTML("ended") : "") : "");
}

export function tabsHTML(view: ProactiveView, overview: ProactiveOverview | null, feedUnread: boolean, unseenResult = false): string {
  const counts = overview?.counts;
  return VIEWS.map(id => {
    const count = id === "ideas" ? counts?.proposals ?? 0 : id === "tasks" ? counts?.active ?? 0 : 0;
    const dot = id === "tasks" ? counts?.waiting ? "wait" : unseenResult ? "new" : ""
      : id === "feed" && view !== "feed" && feedUnread ? "new" : "";
    return `<button type="button" class="rz-tab" role="tab" aria-selected="${id === view}" data-rz="view" data-view="${id}"${dot ? ` data-dot="${dot}"` : ""}>${esc(t(VIEW_WORDS[id]))}<small>${count || ""}</small></button>`;
  }).join("");
}

export function taskPillHTML(task: ProactiveTask): string {
  return `<span class="rz-task-t">${esc(task.title)}</span><small${toneAttr(task)}>${esc(taskStandsText(task))}</small>${ico("down")}`;
}

export const newestIdea = (overview: ProactiveOverview | null): number => Math.max(0, ...(overview?.proposals ?? []).map(item => item.created_at_ms));

export const entryLight = (overview: ProactiveOverview | null, raphael: Member | undefined, open: boolean, feedUnread: boolean, seenAt = 0, unseenResult = false): Light | null =>
  lightOf({
    waiting: raphael?.waiting || !!overview?.counts.waiting, activity: raphael?.activity,
    unread: feedUnread || unseenResult || newestIdea(overview) > seenAt,
    unread_kind: feedUnread && raphael?.unread_kind === "failed" ? "failed" : unseenResult ? "done" : feedUnread ? raphael?.unread_kind : "message",
  }, open);
