import { conversationHTML, openConversation, type ConversationPage, type ConversationView } from "./conversation-view";
import { startsAnew, threadOrder } from "./conversation";
import { listText, momentLabel } from "./format";
import { timeMark } from "./message-times";
import { t } from "./i18n";
import { messageHTML } from "./message-content";
import { dayHTML } from "./timeline";
import type { HandoffView } from "./types";
import { esc, ico } from "./ui";

export interface PeerPerson { name: string; face: string; moving?: string; accent: string; member?: number }
export type PeerPeople = (id: number, fallback: string) => PeerPerson;
export interface PeopleLook { nameOf(id: number): string; faceOf(id: number, size: number): string; accentOf(id: number): string; personOf: PeerPeople }

export interface PeerLine { key: string; from: number; at: number; text: string; files: string[]; state?: string }

const STATES = { queued: "handoff.queued", running: "handoff.running", waiting: "handoff.waiting",
  cancelled: "handoff.cancelled", withheld: "handoff.withheld" } as const;
const REASONS = { missing_artifact: "handoff.missingArtifact", artifact_changed: "handoff.changedArtifact", work_without_action: "handoff.noAction",
  artifact_unreadable: "handoff.unreadableArtifact", missing_terminal: "handoff.invalidFinal", child_work_incomplete: "handoff.childWorkOpen",
  cancelled: "handoff.cancelled" } as const;

export const peerKey = (task: HandoffView): string => String(task.task_id ?? `x${task.work_turn_id}`);
const peerOrder = (tasks: readonly HandoffView[]): HandoffView[] =>
  threadOrder(tasks.map(task => ({ id: Math.abs(task.work_turn_id), task }))).map(({ task }) => task);

export const ownWork = (task: HandoffView): boolean => (task as HandoffView & { own_work?: boolean }).own_work === true;

export function peerStateWords(task: HandoffView): string {
  if (task.waiting_owner) return t("ownerQuestion.waiting", { p0: task.waiting_owner });
  return t(STATES[task.state as keyof typeof STATES] ?? "handoff.failed");
}

export function peerLines(tasks: readonly HandoffView[]): PeerLine[] {
  const lines: PeerLine[] = [];
  const ordered = peerOrder([...new Map(tasks.filter(task => !ownWork(task)).map(task => [peerKey(task), task])).values()]);
  for (const task of ordered) {
    const key = peerKey(task);
    const asked = task.request?.trim() ?? "";
    if (asked) lines.push({ key, from: task.from_member_id, at: task.created_at_ms, text: asked, files: [] });
    if (task.inform_only) continue;
    const files = task.evidence.filter(item => item.kind === "artifact" && item.uri).map(item => item.uri!.split("/").pop()!);
    const at = task.finished_at_ms ?? task.started_at_ms ?? task.created_at_ms;
    const answer = task.result.trim();
    if (task.state === "done" && (answer || files.length)) lines.push({ key, from: task.member_id, at, text: answer, files });
    else {
      const reason = task.reason === task.state ? undefined : REASONS[task.reason as keyof typeof REASONS];
      lines.push({ key, from: task.member_id, at, text: "", files: [], state: reason && task.state !== "done" ? `${peerStateWords(task)} · ${t(reason)}` : peerStateWords(task) });
    }
  }
  return lines;
}

export const peerCount = (tasks: readonly HandoffView[]): number => Math.max(1, peerLines(tasks).filter(line => !line.state).length);

const personHTML = (person: PeerPerson): string => `<span class="peer-person">${person.face}<b>${esc(person.name)}</b></span>`;

export function peerLineHTML(person: PeerPerson, body: string, attrs: string): string {
  return `<li class="tn peer-line"${attrs}><div class="ra" style="--member-accent:${esc(person.accent)}">` +
      `<span class="ra-face">${person.face}</span><div class="ra-body">` +
      `<b class="peer-who" style="--peer-accent:${esc(person.accent)}">${esc(person.name)}</b>${body}</div></div></li>`;
}

function peerPage(host: number, tasks: readonly HandoffView[], people: PeerPeople, now = Date.now()): ConversationPage {
  const named = new Map<number, string>();
  for (const task of tasks) { named.set(task.from_member_id, named.get(task.from_member_id) ?? ""); named.set(task.member_id, task.member_name); }
  const who = (id: number): PeerPerson => people(id, named.get(id) ?? "");
  const others = [...named.keys()].filter(id => id !== host);
  const title = `${who(host).name} ⇄ ${listText(others.map(id => who(id).name))}`;
  let before = 0;
  const rows = peerLines(tasks).map(line => {
    const person = who(line.from), divider = startsAnew(line.at, before) ? dayHTML(momentLabel(line.at, now)) : "";
    before = Math.max(before, line.at);
    const body = line.state
      ? `<p class="peer-state" role="status">${esc(line.state)}</p>`
      : (line.text ? `<div class="chat-message" data-path-member="${person.member ?? line.from}"${timeMark(line.at)}><div class="ans"><div class="message-text">${messageHTML(line.text, "", true)}</div></div></div>` : "") +
        (line.files.length ? `<ul class="handoff-files">${line.files.map(name => `<li>${ico("file")}<span>${esc(name)}</span></li>`).join("")}</ul>` : "");
    return divider + peerLineHTML(person, body, ` data-peer-key="${esc(line.key)}" data-peer-from="${line.from}"`);
  }).join("");
  const head = `<span class="peer-pill" role="heading" aria-level="2" aria-label="${esc(title)}">${personHTML(who(host))}` +
    `<span class="peer-swap">${ico("swap")}</span>${others.map(id => personHTML(who(id))).join("")}</span>`;
  return { key: "peer", title, rows, head };
}

export function peerChatHTML(host: number, tasks: readonly HandoffView[], people: PeerPeople, now = Date.now()): string {
  return conversationHTML(peerPage(host, tasks, people, now));
}

export const PEER_SESSION_GAP_MS = 30 * 60_000;

const lastMoved = (task: HandoffView): number =>
  task.finished_at_ms ?? (["queued", "running", "waiting"].includes(task.state) ? Number.POSITIVE_INFINITY : task.started_at_ms ?? task.created_at_ms);

export function peerTasks(keys: string, all: readonly HandoffView[]): { tasks: HandoffView[]; host: number } | null {
  const wanted = new Set(keys.split(" ").filter(Boolean));
  const exchanges = all.filter(task => !ownWork(task));
  const picked = exchanges.filter(task => wanted.has(peerKey(task)));
  if (!picked.length) return null;
  const pairs = new Set(picked.map(task => `${task.from_member_id}:${task.member_id}`));
  const between = peerOrder(exchanges.filter(task => pairs.has(`${task.from_member_id}:${task.member_id}`)));
  const sessions: HandoffView[][] = [];
  let moved = Number.NEGATIVE_INFINITY;
  for (const task of between) {
    if (!sessions.length || task.created_at_ms - moved > PEER_SESSION_GAP_MS) sessions.push([]);
    sessions[sessions.length - 1]!.push(task);
    moved = Math.max(moved, lastMoved(task));
  }
  const tasks = sessions.filter(session => session.some(task => wanted.has(peerKey(task)))).flat();
  return { tasks, host: peerOrder(picked)[0]!.from_member_id };
}

export type PeerChatView = ConversationView;

export function openPeerChat(container: HTMLElement, trigger: HTMLElement, all: () => readonly HandoffView[], people: PeerPeople, closed: () => void = () => {}): PeerChatView | null {
  const keys = trigger.dataset.peerKeys ?? "";
  const focus = keys.split(" ")[0] ?? "";
  return openConversation(container, trigger, {
    opener: `[data-peer-keys="${CSS.escape(keys)}"]`,
    first: `[data-peer-key="${CSS.escape(focus)}"]`,
    closed,
    draw() {
      const found = peerTasks(keys, all());
      return found ? peerPage(found.host, found.tasks, people) : null;
    },
  });
}
