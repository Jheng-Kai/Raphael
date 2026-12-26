import { zoneLabel } from "./timezones";
import { presenceAttributes, slimeFaceHTML, type Moving } from "./slime";
import { RAPHAEL_SLIME, raphaelName } from "./raphael";
import { catalogs, t } from "./i18n";
import { dotted, esc, ico } from "./ui";
import { formatClock, formatDate } from "./format";
import type { MessageKey } from "./i18n/zh-TW";
import type { Member, MemberGroup, MemberSource, MembersList, Routine } from "./types";
import { findsName } from "./find-match";
import { previewSource } from "./message-blocks";
import { BLOCK_HTML } from "./markdown-text";
import { SERVICE_ICONS } from "./service-icons";

export function stableMember<T extends Partial<Member>>(member: T): Omit<T, "preview" | "last_at" | "unread" | "unread_from" | "unread_kind" | "waiting" | "activity" | "activity_label" | "unread_threads" | "waiting_cards" | "unfinished" | "main_conversation_id"> {
  const { preview: _preview, last_at: _lastAt, unread: _unread, unread_from: _unreadFrom, unread_kind: _unreadKind, waiting: _waiting, activity: _activity, activity_label: _label, unread_threads: _unreadThreads, waiting_cards: _waitingCards, unfinished: _unfinished, main_conversation_id: _mainConversation, ...rest } = member;
  return rest;
}

export function unreadThreads(member: Member, conversation?: number): Member["unread_threads"] {
  const current = conversation ?? member.main_conversation_id ?? null;
  return member.unread_threads?.filter(thread => (thread.conversation_id ?? member.main_conversation_id ?? null) === current);
}

export function unreadFromIn(member: Member, conversation?: number): number | null {
  const threads = unreadThreads(member, conversation);
  return threads ? firstUnreadTurn(threads) : member.unread_from ?? null;
}

export function firstUnreadTurn(threads: NonNullable<Member["unread_threads"]>): number | null {
  let first: number | null = null;
  for (const { from } of threads) if (from !== null && (first === null || from < first)) first = from;
  return first;
}

export const RAPHAEL_ID = 0;

export const liveWords = (member: Member | undefined): string | undefined => member?.activity === "blocked" ? undefined : member?.activity_label;

export const memberRole = (member: { id: number; role?: string; chief?: boolean }): string =>
  member.chief ? t("rooms.chief") : member.role ?? "";

export const ROLE_MAX = 24;
export const PERSONALITY_MAX = 2000;
export const GROUP_NAME_MAX = 24;

export const memberPlaceholder = (name: string): string => t("members.placeholder", { p0: name });

export const cleanName = (value: string): string => value.trim().replace(/\s+/g, " ");

export function isMemberNameTaken(name: string, taken: readonly string[]): boolean {
  const key = cleanName(name).toLocaleLowerCase();
  const reserved = Object.values(catalogs).map((c) => cleanName(c["nav.agent"]).toLocaleLowerCase());
  return reserved.includes(key) || taken.some((other) => cleanName(other).toLocaleLowerCase() === key);
}

const fold = (text: string): string => text.normalize("NFKC").toLocaleLowerCase();

export function memberMatches(member: Pick<Member, "id" | "name" | "role" | "blurb">, query: string): boolean {
  const q = fold(query.trim());
  return q === "" || fold(member.name).includes(q) || fold(memberRole(member)).includes(q) || fold(member.blurb ?? "").includes(q) ||
    findsName([member.name, memberRole(member)], q);
}

export interface MemberSection {
  group: MemberGroup | null;
  members: Member[];
}

export function memberSections(list: MembersList, query = "", firstId: number | null = null): MemberSection[] {
  const searching = query.trim() !== "";
  const groups = [...list.groups].sort((a, b) => a.position - b.position || a.id - b.id);
  const known = new Set(groups.map((group) => group.id));
  const people = list.members.filter((member) => member.id !== RAPHAEL_ID && member.id !== firstId && !member.hidden && memberMatches(member, query));
  const sections: MemberSection[] = groups.map((group) => ({ group, members: people.filter((member) => member.group_id === group.id) }));
  sections.push({ group: null, members: people.filter((member) => member.group_id === null || !known.has(member.group_id)) });
  return sections.filter((section) => (searching || section.group === null ? section.members.length > 0 : true));
}

export function raphaelOf(list: MembersList | null): Member {
  const found = list?.members.find((member) => member.id === RAPHAEL_ID);
  return (
    found ?? {
      id: RAPHAEL_ID, name: raphaelName(), role: "", instructions: "", avatar: "", group_id: null, model: "", tools: null,
      position: -1, created: 0, unread: false, waiting: false, preview: "", last_at: null, raphael: true,
    }
  );
}

export const memberOf = (list: MembersList | null, id: number): Member | undefined =>
  id === RAPHAEL_ID ? raphaelOf(list) : list?.members.find((member) => member.id === id);

export function primaryIdOf(list: MembersList | null): number | null {
  const id = list?.team_context?.primary_id;
  return typeof id === "number" && id !== RAPHAEL_ID && list!.members.some((member) => member.id === id) ? id : null;
}

export function chiefFirst<T extends { id: number }>(members: readonly T[], chiefId: number | null): T[] {
  const slimes = members.filter(member => member.id !== RAPHAEL_ID), at = slimes.findIndex(member => member.id === chiefId);
  return at > 0 ? [slimes[at], ...slimes.slice(0, at), ...slimes.slice(at + 1)] : slimes;
}

export function orderedMembers(list: MembersList | null): Member[] {
  if (!list) return [];
  const chiefId = primaryIdOf(list), chief = chiefId === null ? undefined : list.members.find(member => member.id === chiefId);
  return [...(chief ? [chief] : []), ...memberSections(list, "", chiefId).flatMap(section => section.members)];
}

export function fallbackMemberId(list: MembersList | null, leaving: number): number {
  return orderedMembers(list).find(member => member.id !== leaving && !member.hidden)?.id ?? RAPHAEL_ID;
}

export function pinReplacements(list: MembersList | null): Member[] {
  const primary = primaryIdOf(list);
  return orderedMembers(list).filter(m => m.id !== primary && !m.pinned && !m.hidden);
}

export function plainLine(text: string): string {
  const ellipsis = text.endsWith("\u2026") ? "\u2026" : "";
  const words = ellipsis ? text.slice(0, -1) : text;
  return previewSource(words)
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/<((?:https?:\/\/|mailto:)[^\s<>]+)>/gi, "$1")
    .replace(/<\/?([a-z][\w:-]*)(?=[\s/>]|$)(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^"'<>])*(?:>|$)/gi,
      (_, name: string) => BLOCK_HTML.has(name.toLowerCase()) || /^(?:br|hr|li|td|th|tr)$/i.test(name) ? " " : "")
    .replace(/^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(?:\|[ \t]*:?-{2,}:?[ \t]*)*\|?[ \t]*$/gm, "")
    .replace(/^[ \t]*\|(.*)\|?[ \t]*$/gm, (_, cells: string) => cells.replace(/\|/g, " "))
    .replace(/(^|\s)#{1,6}(?:[ \t]+|$)/gm, "$1")
    .replace(/^[ \t]*(?:>[ \t]*|(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)+/gm, "")
    .replace(/!?\[([^\]\n]*)\]\((?:(?:[^()\n]|\([^()\n]*\))*\)|[^\n]*$)/g, (_, label: string) => label.replace(/\[/g, ""))
    .replace(/\[(?=[^[\]\n]*\([ \t]*https?:\/\/)/gi, "")
    .replace(/\\([*_~`])|\*{2,}|_{2,}|~{2,}|`+|(?<![\p{L}\p{N}*_])[*_](?=[^\s*_])|(?<=[^\s*_])[*_](?![\p{L}\p{N}*_])/gu, "$1")
    .replace(/\s+/g, " ")
    .trim() + ellipsis;
}

export function previewOf(member: Member, last: string | undefined): { text: string; waiting: boolean; question?: string } {
  const line = plainLine(last ?? "");
  if (member.waiting) return { text: line ? t("members.waiting", { p0: line }) : t("members.waitingShort"), waiting: true, question: line };
  return { text: line, waiting: false };
}

const DATA_URL = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/;

export const isPictureUrl = (url: unknown): url is string => typeof url === "string" && DATA_URL.test(url);

export const initialOf = (name: string): string => Array.from(name.trim())[0] ?? "";

export const memberSlime = (member: { id: number; avatar?: string | null }): string | null | undefined =>
  member.id === RAPHAEL_ID ? RAPHAEL_SLIME : member.avatar;

export function faceHTML(member: { id: number; name: string; avatar?: string | null; avatar_url?: string | null }, size: number, o: { moving?: Moving; cls?: string } = {}): string {
  if (member.id === RAPHAEL_ID) return slimeFaceHTML({ ...member, avatar: RAPHAEL_SLIME }, size, o.cls, o.moving);
  if (member.avatar?.startsWith("file:") && member.avatar_url?.startsWith("data:image/"))
    return `<span class="av mb-av mb-av-pic${o.cls ? ` ${o.cls}` : ""}" ${presenceAttributes(member.id)} style="--av:${Math.round(size)}px" aria-hidden="true">` +
      `<img src="${member.avatar_url.replace(/"/g, "%22")}" alt="" draggable="false"></span>`;
  return slimeFaceHTML(member, size, o.cls, o.moving);
}

export function groupFacesHTML(members: readonly Parameters<typeof faceHTML>[0][], size: number): string {
  const faces = members.slice(0, 4);
  return `<span class="room-avatar" data-faces="${faces.length}" style="--av:${size}px" aria-hidden="true">${faces.map(member => faceHTML(member, size)).join("")}</span>`;
}

const DAY_KEYS: readonly MessageKey[] = ["members.day0", "members.day1", "members.day2", "members.day3", "members.day4", "members.day5", "members.day6"];
const tr = t as unknown as (key: MessageKey) => string;

export const dayName = (n: number): string => tr(DAY_KEYS[((n % 7) + 7) % 7]);
const dayNames = (days: readonly number[]): string => [...new Set(days)].sort((a, b) => a - b).map(dayName).join(t("members.daysJoin"));

export function connectionName(id: string): string {
  const key = id.replace(/^composio:/i, "").toLowerCase();
  return Object.prototype.hasOwnProperty.call(SERVICE_ICONS, key) ? SERVICE_ICONS[key as keyof typeof SERVICE_ICONS].title : id;
}

export type RoutineTrigger = Pick<Routine, "schedule"> & Partial<Pick<Routine, "when" | "app_name">>;

function triggerSentence(routine: RoutineTrigger, showWindow = true): { icon: "repeat" | "link" | "clock"; verb: string; object: string } {
  const s = routine.schedule, when = routine.when;
  if (when?.webhook) return {icon:"link", verb:t("trigger.postVerb"), object:"POST"};
  if (when) return {icon:"link", verb:t("trigger.eventVerb"), object:`${routine.app_name || connectionName(when.app)}${when.filter.equals ? ` · ${when.filter.equals}` : ""}`};
  if (!s) return {icon:"link", verb:t("auto.onEvent"), object:""};
  if (s.kind === "monthly") return {icon:"repeat", verb:t("trigger.monthVerb"), object:t("trigger.dateObject", {p0:s.day,p1:s.time})};
  if (s.kind === "every") return {icon:"repeat", verb:!s.minutes && s.hours === 1 ? t("members.everyHour") : t("trigger.every"), object:(!s.minutes && s.hours === 1 ? "" : s.minutes ? t(s.minutes === 1 ? "trigger.minuteOne" : "trigger.minuteObject",{p0:s.minutes}) : t("trigger.hours",{p0:s.hours ?? 1})) + (showWindow && s.from ? `${s.days ? ` · ${s.days.join() === "1,2,3,4,5" ? t("trigger.weekdays") : dayNames(s.days)}` : ""} · ${s.from}–${s.to}` : "")};
  if (s.kind === "weekly") return {icon:"repeat", verb:t("members.weeklyAt", {p0:dayNames(s.days),p1:""}).trim(), object:s.time};
  if (s.kind === "once") return {icon:"clock", verb:t("trigger.once"), object:`${s.start_date ?? ""} ${s.time}`.trim()};
  return {icon:"repeat", verb:t(s.kind === "daily" ? "trigger.daily" : "trigger.weekdays"), object:s.time};
}

export function routineSentence(routine: RoutineTrigger, showWindow = true): ReturnType<typeof triggerSentence> {
  const sentence = triggerSentence(routine, showWindow);
  const zone = routine.schedule?.timezone;
  return zone ? {...sentence, object:t("members.inZone", {p0:sentence.object, p1:zoneLabel(zone)})} : sentence;
}

const unbroken = (text: string): string => `<span class="routine-stamp">${esc(text)}</span>`;

export function routineSentenceHTML(routine: RoutineTrigger): string {
  const sentence = routineSentence(routine), kind = routine.schedule?.kind;
  const stamp = !routine.when && (kind === "once" || kind === "monthly") ? triggerSentence(routine).object : "";
  const object = esc(dotted(sentence.object));
  return `<span class="routine-sentence">${ico(sentence.icon)}<strong>${esc(sentence.verb)}</strong> <span class="routine-object">${stamp ? object.replace(esc(stamp), unbroken(stamp)) : object}</span></span>`;
}

export function routineText(routine: RoutineTrigger): string {
  const sentence = routineSentence(routine);
  return `${sentence.verb} ${sentence.object}`.trim();
}

const dateTime = (value: number): string => `${formatDate(value)} ${formatClock(value)}`;

export function routineStatusHTML(routine: Parameters<typeof routineStatus>[0]): string {
  const stamps = new Set([routine.last_checked, routine.last_run].flatMap(value => value ? [dateTime(value)] : []));
  return [...stamps].reduce((html, stamp) => html.split(esc(stamp)).join(unbroken(stamp)), esc(routineStatus(routine)));
}

export function routineStatus(routine: Pick<Routine, "when" | "last_error"> & Partial<Routine>): string {
  if (routine.last_found_nothing && routine.last_run && !routine.last_error) return t("auto.nothingNew", { p0: dateTime(routine.last_run) });
  if (!routine.when || routine.when.webhook) return routine.last_error ?? "";
  const date = (value: number | null | undefined): string => value ? dateTime(value) : t("auto.notYet");
  return t("auto.triggerStatus", { p0: date(routine.last_checked), p1: date(routine.last_run) }) + (routine.last_error ? `\n${routine.last_error}` : "");
}

export function parseSource(text: string): MemberSource | null {
  const typed = text.trim();
  if (typed === "") return null;
  const github = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/?#].*)?$/i.exec(typed);
  if (github) return { kind: "github", ref: `${github[1]}/${github[2]}` };
  if (/^[\w.-]+\/[\w.-]+$/.test(typed) && !/^\.|\/\./.test(typed)) return { kind: "github", ref: typed };
  if (/^(?:https?:\/\/)?(?:[\w-]+\.)?notion\.(?:so|site)\/\S+$/i.test(typed)) return { kind: "notion", ref: typed };
  if (/^[0-9a-f]{32}$/i.test(typed.replace(/-/g, ""))) return { kind: "notion", ref: typed };
  return null;
}

export function sourceLabel(source: MemberSource): string {
  if (source.kind === "github") return source.ref;
  const path = source.ref.replace(/^(?:https?:\/\/)?[^/]+\//, "").split(/[?#]/)[0];
  const last = path.split("/").filter(Boolean).pop() ?? source.ref;
  const words = last.replace(/-?[0-9a-f]{32}$/i, "").replace(/-/g, " ").trim();
  return words || "Notion";
}
