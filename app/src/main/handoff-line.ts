import { COUNT, eventLineHTML, eventPeopleHTML, NAME, type EventPerson } from "./event-line";
import { getLocale, t } from "./i18n";
import { ownWork, peerCount, peerKey, peerStateWords } from "./peer-chat";
import type { HandoffView } from "./types";
import { esc } from "./ui";

export interface HandoffLine { task: HandoffView; face: string; name?: string; accent?: string }

function linesState(tasks: readonly HandoffView[]): string {
  if (tasks.length === 1) return tasks[0]!.state === "done" && !tasks[0]!.waiting_owner ? "" : peerStateWords(tasks[0]!);
  if (tasks.some(task => task.waiting_owner)) return t("handoff.groupWaiting");
  if (tasks.some(task => !["queued", "running", "waiting", "done"].includes(task.state))) return t("handoff.groupUnfinished");
  return tasks.some(task => ["queued", "running", "waiting"].includes(task.state)) ? t("handoff.groupActive") : "";
}

function lineAttrs(tasks: readonly HandoffView[]): string {
  const key = peerKey(tasks[0]!);
  return ` data-handoff-group="${key}"` + (tasks.length === 1 ? ` data-handoff="${key}" data-state="${esc(tasks[0]!.state)}"` : "");
}

export const peerCountLink = (count: number, keys: string): { words: string; attrs: string } =>
  ({ words: t(count === 1 ? "handoff.countOne" : "handoff.count", { p0: count }), attrs: ` data-act="peer-chat" data-peer-keys="${esc(keys)}"` });

export function handoffGroupHTML(all: readonly HandoffLine[]): string {
  const lines = all.filter(line => !ownWork(line.task));
  if (!lines.length) return "";
  const unique = [...new Map(lines.map(line => [line.task.member_id, line])).values()];
  const people = unique.slice(0, 3).map(line => ({ name: line.name || line.task.member_name, face: line.face, accent: line.accent }));
  const slots = people.map((_, i) => `\u0000${i}\u0000`);
  if (unique.length > 3) slots.push(t(unique.length === 4 ? "handoff.groupOthersOne" : "handoff.groupOthers", { p0: unique.length - 3 }));
  const names = new Intl.ListFormat(getLocale(), { style: "long", type: "conjunction" }).format(slots);
  const tasks = lines.map(line => line.task);
  const count = peerCount(tasks);
  return `<div class="handoff-event"${lineAttrs(tasks)}>` +
    eventPeopleHTML(t("handoff.group", { p0: COUNT, p1: names }), people, linesState(tasks), peerCountLink(count, tasks.map(peerKey).join(" "))) + `</div>`;
}

export const handoffRun = (task: HandoffView): string => ownWork(task) ? `own:${peerKey(task)}` : `${task.from_member_id}:${task.member_id}`;

export function roomHandoffHTML(tasks: readonly HandoffView[], person: (id: number, fallback: string) => EventPerson): string {
  const first = tasks[0];
  if (!first) return "";
  if (ownWork(first)) {
    const worker = person(first.member_id, first.member_name);
    return `<button type="button" class="btn event-open handoff-event own-work-event" data-room-act="private-work" data-member="${first.member_id}"` +
      ` data-turn="${first.work_turn_id}" data-handoff="${peerKey(first)}" data-state="${esc(first.state)}">` +
      eventLineHTML(t("handoff.ownWork", { p0: NAME }), worker.face, worker.name, linesState([first])) + `</button>`;
  }
  const people = [person(first.from_member_id, ""), person(first.member_id, first.member_name)];
  const names = new Intl.ListFormat(getLocale(), { style: "long", type: "conjunction" }).format(people.map((_, i) => `\u0000${i}\u0000`));
  const count = peerCount(tasks);
  return `<div class="handoff-event"${lineAttrs(tasks)}>` +
    eventPeopleHTML(t("handoff.between", { p0: COUNT, p1: names }), people, linesState(tasks), peerCountLink(count, tasks.map(peerKey).join(" "))) + `</div>`;
}
