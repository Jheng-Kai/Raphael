import { plainReplies } from "../shared/anime";
import { turnLineArrival, turnMessageOrder } from "./conversation";
import { NAME } from "./event-line";
import { listText } from "./format";
import { getLocale, t } from "./i18n";
import type { AgentTurn } from "./types";
import { btn, esc } from "./ui";

const labels = {
  "routine.created": "event.routine.created", "routine.updated": "event.routine.updated", "routine.deleted": "event.routine.deleted",
  "calendar.created": "event.calendar.created", "calendar.updated": "event.calendar.updated", "calendar.deleted": "event.calendar.deleted",
  job_set: "members.jobSetNotice", renamed: "members.renamedNotice", meeting: "rooms.meetingOpened",
} as const;

type Receipt = { kind: keyof typeof labels | "updated" | "learned" | "notice"; name: string; seq: number; attrs?: string; id?: number };
type Event = { type?: string; action?: string; id?: number; name?: string; room_id?: number; member_id?: number; nothing?: boolean; text?: string };

const isSkill = ({ kind }: Receipt): boolean => kind === "updated" || kind === "learned";
const positive = (id?: number): id is number => Number.isSafeInteger(id) && id! > 0;

function named(words: string, entries: Receipt[]): string {
  const names = entries.map(entry => entry.name);
  const draw = (name: string, index: number): string => {
    const attrs = entries[index].attrs;
    return attrs ? btn(esc(name), "event-open", attrs) : esc(name);
  };
  const list = ["zh-TW", "zh-CN"].includes(getLocale()) ? names.map(draw).join("、") : listText(names, draw);
  return esc(words).replace(NAME, () => `<b>${list}</b>`);
}

function line(key: string, words: string): string {
  return `<div class="conversation-event-line timeline-event" data-timeline-event="${key}"><span class="sys event-line"><span class="event-words">${words}</span></span></div>`;
}

function skills(key: string, entries: Receipt[]): string {
  const updated = entries.filter(item => item.kind === "updated"), learned = entries.filter(item => item.kind === "learned");
  if (entries.length <= 3 && (!updated.length || !learned.length)) {
    const label = updated.length ? (entries.length === 1 ? "skills.updatedNotice" : "skills.updatedMany") : (entries.length === 1 ? "skills.learnedNotice" : "skills.learnedMany");
    return line(key, named(t(label, { p0: NAME }), entries));
  }
  const count = t(updated.length === 1 ? "skills.updatedCountOne" : "skills.updatedCount", { p0: updated.length });
  const summary = !updated.length ? t("skills.learnedCount", { p0: learned.length }) : !learned.length ? count : t("skills.both", { p0: count, p1: learned.length });
  const rows = (updated.length ? line(key + ":updated", named(t("skills.updatedNames", { p0: NAME }), updated)) : "") +
    (learned.length ? line(key + ":learned", named(t("skills.learnedNames", { p0: NAME }), learned)) : "");
  return `<details class="handoff-event event-group" data-event-group="${key}"><summary><span class="sys event-line">${esc(summary)}</span></summary><div class="handoff-detail">${rows}</div></details>`;
}

function notices(key: string, entries: Receipt[]): string {
  const parts: string[] = [];
  for (let index = 0; index < entries.length;) {
    const first = entries[index++], kind = first.kind;
    if (kind === "notice") { parts.push(esc(first.name)); continue; }
    if (kind === "updated" || kind === "learned") continue;
    if (kind === "job_set" || kind === "renamed" || kind === "meeting") {
      parts.push(named(t(labels[kind], { p0: NAME }), [first]));
      continue;
    }
    const targets = new Map([[first.id, first]]);
    while (entries[index]?.kind === kind) {
      const next = entries[index++];
      targets.set(next.id, next);
    }
    const label = labels[kind];
    parts.push(named(t(targets.size === 1 ? label : `${label}Many`, { p0: NAME }), [...targets.values()]));
  }
  return line(key, parts.join(" · "));
}

export function publicEventsHTML(turn: AgentTurn, place: "work" | "inline" | "after", hasRoutine?: (id: number) => boolean): Map<number, string> {
  const out = new Map<number, string>(), shown = new Set<string>();
  const ordered = turnMessageOrder(turn);
  const entries: Receipt[] = [];
  let arrival = turn.id;
  const flush = (end = false): void => {
    if (!entries.length) return;
    const first = entries[0], key = `${turn.id}:${first.seq}`;
    const after = end && isSkill(first);
    if (place === "work" || (place === "after") === after) out.set(first.seq, isSkill(first) ? skills(key, entries) : notices(key, entries));
    entries.length = 0;
  };
  for (const message of ordered) {
    if (message.kind === "reply" || message.kind === "media" || arrival !== turnLineArrival(turn, message)) flush();
    arrival = turnLineArrival(turn, message);
    if (message.kind !== "event") continue;
    const { text, seq } = message;
    let event: Event = {};
    try { event = JSON.parse(text) ?? {}; } catch { }
    const { type, action, id, name, room_id } = event;
    if (["action", "subagent", "skill_unavailable", "next_step", "task_card", "proposal_card"].includes(type ?? "")) continue;
    if (type === "context_compacted" || type === "computer_woke") {
      if (type === "context_compacted" && turn.route !== "compact") continue;
      const words = type === "context_compacted" ? t(event.nothing === true ? "event.compactNothing" : "event.compacted") : typeof event.text === "string" && event.text.trim();
      if (!words) continue;
      flush();
      if (place !== "inline") continue;
      const mark = type === "computer_woke" ? "data-computer-woke" : "data-context-compacted";
      out.set(seq, `<div class="conversation-event-line timeline-event" data-timeline-event="${turn.id}:${seq}"><p class="bot-renamed" role="status" ${mark}>${esc(words)}</p></div>`);
      continue;
    }
    const title = typeof name === "string" && name.trim();
    if (title && (type === "skill_learned" || type === "job_set" || type === "renamed" || type === "meeting" && positive(room_id))) {
      if (place === "work") continue;
      if (type === "skill_learned") {
        if (shown.has(title)) continue;
        shown.add(title);
        if (entries.length && !isSkill(entries[0])) flush();
        entries.push({ kind: action === "updated" ? "updated" : "learned", seq, name: title });
      } else {
        if (entries.length && isSkill(entries[0])) flush();
        entries.push({ kind: type, seq, name: title, attrs: type === "meeting" ? ` data-meeting-room="${room_id}"` : undefined });
      }
      continue;
    }
    if (place !== "work") continue;
    if (title && positive(id) && (type === "routine" || type === "calendar") && (action === "created" || action === "updated" || action === "deleted")) {
      const member = Number.isSafeInteger(event.member_id) && event.member_id! >= 0 ? ` data-routine-member="${event.member_id}"` : "";
      const attrs = type === "routine" && action !== "deleted" && hasRoutine?.(id) !== false ? ` data-act="open-routine" data-routine="${id}"${member}` : undefined;
      entries.push({ kind: `${type}.${action}`, name: title, seq, id, attrs });
    } else {
      const plain = plainReplies([text])[0];
      if (plain && (plain === plainReplies([turn.text])[0] || ordered.some(reply => reply.kind === "reply" && plainReplies([reply.text])[0] === plain))) continue;
      entries.push({ kind: "notice", seq, name: /^[\s]*[\[{]/.test(text) ? t("event.changed") : plain });
    }
  }
  flush(true);
  return out;
}
