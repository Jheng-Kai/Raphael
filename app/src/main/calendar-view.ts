// What the Calendar page draws: one chip, one time format, one colour for each source and one
// way of saying what Google is. An own event is ink on the page; a routine takes the colour of its member's slime; a
// Google event is an outline with Google's mark.
import { formatClock } from "./format";
import type { GoogleCalendarState, HomeItem } from "./home-types";
import { t } from "./i18n";
import type { MessageKey } from "./i18n/zh-TW";
import { faceHTML, memberSlime, scheduleText } from "./members";
import { dateKey, localDay, shiftDay } from "./schedule-picker";
import { occurrences } from "./automation-calendar";
import { iconHTML } from "./service-mark";
import { slimeColorOf } from "./slime";
import type { Routine, RoutineRun } from "./types";
import { btn, esc, ico, iconButton } from "./ui";
import "./calendar-view.css";

export type EntryKind = "own" | "routine" | "event";
export type CalendarPerson = { id: number; name: string; avatar?: string | null };

const skipReasonKeys = new Map<string, Extract<MessageKey, `auto.skip${string}`>>([
  ["run_limit", "auto.skipRunLimit"],
  ["outside_window", "auto.skipOutsideWindow"],
  ["busy", "auto.skipBusy"],
  ["refused", "auto.skipRefused"],
  ["paused", "auto.skipPaused"],
  ["routine_changed", "auto.skipRoutineChanged"],
  ["precheck_unchanged", "auto.skipPrecheckUnchanged"],
  ["member_unavailable", "auto.skipMemberUnavailable"],
  ["worker_disabled", "auto.skipWorkerDisabled"],
  ["worker_busy", "auto.skipWorkerBusy"],
]);

export function skipReason(reason: RoutineRun["reason"]): string | undefined {
  const key = reason == null ? undefined : skipReasonKeys.get(reason);
  return key === undefined ? undefined : t(key);
}

/** One thing on the calendar, whichever source it comes from. `end` is exclusive; an all-day entry runs midnight to midnight. */
export interface CalendarEntry {
  id: string;
  kind: EntryKind;
  title: string;
  start: number;
  end: number;
  allDay: boolean;
  /** The row of the rail that shows or hides it. */
  source: string;
  /** Who runs a routine, or the member who added an own event; none when the owner added it. */
  member?: CalendarPerson;
  notes?: string;
  eventId?: number;
  routine?: Routine;
  run?: RoutineRun;
  rhythm?: boolean;
  timing?: string;
  runs?: { at: number; run?: RoutineRun }[];
}

export function isRhythm(schedule: Routine["schedule"]): boolean {
  if (schedule?.kind !== "every" || (schedule.minutes ?? (schedule.hours ?? 1) * 60) >= 1440) return false;
  const minutes = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  return !schedule.from || !schedule.to || minutes(schedule.to) - minutes(schedule.from) >= (schedule.minutes ?? (schedule.hours ?? 1) * 60);
}

/** Scheduled work shares one quiet bar; only a failure or owner question interrupts the hours. */
export function routineEntries(routine: Routine, member: CalendarPerson | undefined, from: Date, to: Date, history: readonly RoutineRun[], remaining = Infinity): CalendarEntry[] {
  const runs = history.flatMap(run => {
    const at = run.scheduled ?? run.started;
    return at !== null && at >= from.getTime() && at < to.getTime() ? [{ at, run }] : [];
  });
  const upcoming = occurrences(routine,from,to,remaining).filter(o=>!runs.some(r=>r.at===o.at));
  const moments: {at:number;run?:RoutineRun}[] = [...runs,...upcoming].sort((a,b)=>a.at-b.at);
  const timed = (o: {at:number;run?:RoutineRun}): CalendarEntry => ({id:`routine:${routine.id}:${o.at}`,kind:"routine",title:routine.title,start:o.at,end:o.at+ROUTINE_DRAWN_MS,allDay:false,
    source:memberSource(routine.member_id),member,routine,run:o.run});
  if (!isRhythm(routine.schedule)) return moments.map(timed);
  const keys=[...new Set(moments.map(o=>dateKey(new Date(o.at))))];
  const bars: CalendarEntry[]=[];
  for (const key of keys) {
    const start=localDay(key).getTime(), end=shiftDay(localDay(key),1).getTime(), previous=bars[bars.length-1];
    if (previous?.end===start) previous.end=end;
    else bars.push({...timed({at:start}),id:`rhythm:${routine.id}:${key}`,end,allDay:true,rhythm:true,timing:scheduleText(routine.schedule),runs:moments});
  }
  return [...bars,...moments.filter(o=>o.run && ["error","confirm"].includes(o.run.status)).map(timed)];
}

export const OWN_SOURCE = "own";
export const GOOGLE_SOURCE = "google";
export const memberSource = (id: number): string => `member:${id}`;

const HOUR = 3_600_000;

/** A routine's occurrence has a moment and no length; it is drawn an hour long, which holds its time, title and face. */
export const ROUTINE_DRAWN_MS = HOUR;

export const googleMark = (): string => `<span class="cal-mark" aria-hidden="true">${iconHTML("Google Calendar", "googlecalendar", "md")}</span>`;

/** The colour of a chip that stands for someone: its slime's, the first member's included. */
export const chipColor = (member: CalendarPerson | undefined): string =>
  member ? ` style="--chip:${slimeColorOf({ id: member.id, avatar: memberSlime(member) })}"` : "";

/** The time an entry shows on a chip. */
export const chipClock = (entry: { allDay: boolean; start: number }): string => (entry.allDay ? t("auto.allDay") : formatClock(entry.start));

/** The inside of a chip: its time and title, then who it is about. */
type ChipEntry = Pick<CalendarEntry, "kind" | "title" | "allDay" | "start" | "member" | "rhythm" | "timing"> & {run?: Pick<RoutineRun,"status">};
export const isRunException = (entry: Pick<ChipEntry,"run">): boolean => !!entry.run && ["error","confirm"].includes(entry.run.status);
/** The mark of a run that failed or waits for the owner; nothing for any other. */
export const runMarkHTML = (entry: Pick<ChipEntry,"run">): string => entry.run && isRunException(entry)
  ? `<span class="cal-run-mark" data-status="${entry.run.status}" aria-label="${esc(t(entry.run.status === "error" ? "auto.error" : "auto.waiting"))}">${ico(entry.run.status === "error" ? "x" : "info")}</span>` : "";
/** The dot of a chip of the hours that says how its last run went, whatever the answer was. */
const runDotHTML = (entry: Pick<ChipEntry,"run">): string => entry.run ? `<i class="au-history-mark" data-status="${entry.run.status}"></i>` : "";
export function chipBody(entry: ChipEntry, o: { clock?: boolean; face?: number; timing?: boolean; history?: boolean } = {}): string {
  const time = o.clock === false || entry.rhythm ? "" : `<time>${esc(chipClock(entry))}</time>`;
  const lead = entry.kind === "event" ? googleMark() : entry.member && o.face ? faceHTML(entry.member, o.face) : "";
  // Both marks of a run stand in one place at the chip's end, icon first, and cost the title no width (R-CAL-10). `is-dot` says there is no icon.
  const icon = runMarkHTML(entry), marks = `${icon}${o.history ? runDotHTML(entry) : ""}`;
  const copy = `<span class="cal-chip-copy">${time}<b>${esc(entry.title)}</b>${entry.rhythm && entry.timing && o.timing !== false ? `<small>&#160;${esc(entry.timing)}</small>` : ""}</span>`;
  return entry.rhythm ? `${lead}${copy}` : `${copy}${marks ? `<span class="cal-chip-end${icon ? "" : " is-dot"}">${marks}</span>` : ""}${lead}`;
}

/** The one chip of the calendar. `cls` and `attrs` place it. */
export function chipHTML(entry: ChipEntry, cls = "", attrs = "", o: { clock?: boolean; face?: number; timing?: boolean; history?: boolean } = {}): string {
  const style = entry.kind === "routine" || entry.kind === "own" ? chipColor(entry.member) : "";
  return btn(chipBody(entry, o), `cal-chip is-${entry.kind}${entry.rhythm ? " is-rhythm" : ""}${cls ? ` ${cls}` : ""}`, `${style}${attrs}`);
}

/**
 * The time of a draft or a chip being moved: from start to end where `fits` says the chip has room for the whole range, otherwise
 * its start alone, as every other chip says it (R-UI-142). `range` is the whole of it, for a tooltip.
 */
export function fittedRange(start: number, end: number, fits: (words: string) => boolean): { text: string; range: string; short: boolean } {
  const range = `${formatClock(start)} – ${formatClock(end)}`, short = !fits(range);
  return { text: short ? formatClock(start) : range, range, short };
}

/** Its time from start to end, as a popover says it. */
export function clockRange(entry: Pick<CalendarEntry, "start" | "end" | "allDay" | "kind">): string {
  if (entry.allDay) return t("auto.allDay");
  return entry.kind === "routine" ? formatClock(entry.start) : `${formatClock(entry.start)} – ${formatClock(entry.end)}`;
}

/** An entry of the calendar projection (`home.overview`): an own event, or a connected one. */
export function entryOfItem(item: HomeItem): CalendarEntry {
  const allDay = item.all_day === true;
  const end = item.end_ms ?? item.at_ms + (allDay ? 24 * HOUR : HOUR);
  if (item.kind === "own") {
    const member = item.added_by === null || item.added_by === undefined || !item.name ? undefined : { id: item.added_by, name: item.name, avatar: item.avatar };
    return { id: item.id, kind: "own", title: item.title, start: item.at_ms, end, allDay, source: OWN_SOURCE, member, notes: item.notes ?? "", eventId: item.event_id };
  }
  return { id: item.id, kind: "event", title: item.title, start: item.at_ms, end, allDay, source: GOOGLE_SOURCE };
}

/** Whether it belongs in the row above the hours: all day, or a day long and more. */
export const isAllDayRow = (entry: CalendarEntry): boolean => entry.allDay || entry.end - entry.start >= 24 * HOUR;

/** The local dates an entry touches, the first and the last. */
export function entryDays(entry: Pick<CalendarEntry, "start" | "end">): { first: string; last: string } {
  return { first: dateKey(new Date(entry.start)), last: dateKey(new Date(Math.max(entry.end - 1, entry.start))) };
}

export interface Segment { entry: CalendarEntry; start: number; end: number; lane: number; lanes: number }

/**
 * The part of each timed entry on one day, with its place across the day: entries that overlap stand side by side, and a
 * group of overlaps shares its width evenly. `shortest` is how long an entry is drawn at the least, so that two short
 * ones that would touch on screen stand apart too.
 */
export function dayLayout(entries: readonly CalendarEntry[], day: Date, shortest = 30 * 60_000): Segment[] {
  const from = day.getTime(), to = shiftDay(day, 1).getTime();
  const parts = entries
    .filter(entry => !isAllDayRow(entry) && entry.start < to && Math.max(entry.end, entry.start + 1) > from)
    .map(entry => ({ entry, start: Math.max(entry.start, from), end: Math.min(entry.end, to), lane: 0, lanes: 1 }))
    .sort((a, b) => a.start - b.start || b.end - a.end || a.entry.id.localeCompare(b.entry.id));
  let group: Segment[] = [], ends: number[] = [], groupEnd = -Infinity;
  const close = (): void => { for (const part of group) part.lanes = ends.length; group = []; ends = []; };
  for (const part of parts) {
    if (group.length && part.start >= groupEnd) { close(); groupEnd = -Infinity; }
    const drawnEnd = Math.max(part.end, part.start + shortest);
    let lane = ends.findIndex(end => end <= part.start);
    if (lane < 0) { lane = ends.length; ends.push(drawnEnd); } else ends[lane] = drawnEnd;
    part.lane = lane;
    group.push(part);
    groupEnd = Math.max(groupEnd, drawnEnd);
  }
  close();
  return parts;
}

export interface Bar { entry: CalendarEntry; column: number; span: number; row: number; startsBefore: boolean; endsAfter: boolean }

/**
 * The all-day row: each entry a bar across the days it covers, in the first row where it fits. What does not fit in
 * `rows` rows is counted per day in `more`, except on the days named in `open` (date keys): such a day draws every
 * entry it has, however far down, and counts none. A bar that crosses an open and a folded day is drawn in pieces, one
 * per run of days that show it, so the open day keeps it and the folded day never shows what is below its limit.
 * `used` is the height of a folded day (its drawn rows, `rows` at most); `bottoms` is the rows each day draws.
 */
export function allDayBars(entries: readonly CalendarEntry[], days: readonly Date[], rows = 3, open: ReadonlySet<string> = new Set()): { bars: Bar[]; more: number[]; used: number; bottoms: number[] } {
  const keys = days.map(dateKey), first = keys[0]!, last = keys[keys.length - 1]!;
  const shown = entries.filter(isAllDayRow).filter(entry => { const { first: a, last: b } = entryDays(entry); return a <= last && b >= first; });
  const span = (entry: CalendarEntry): [number, number, boolean, boolean] => {
    const { first: a, last: b } = entryDays(entry);
    const from = a < first ? 0 : keys.indexOf(a), to = b > last ? keys.length - 1 : keys.indexOf(b);
    return [from, to, a < first, b > last];
  };
  const ordered = [...shown].sort((a, b) => Number(!!a.rhythm) - Number(!!b.rhythm) || span(a)[0] - span(b)[0] || span(b)[1] - span(a)[1] || a.start - b.start || a.id.localeCompare(b.id));
  const taken: number[][] = [];
  const bars: Bar[] = [], more = keys.map(() => 0), bottoms = keys.map(() => 0);
  const occupied: boolean[][] = [], later: { entry: CalendarEntry; column: number; to: number; startsBefore: boolean; endsAfter: boolean }[] = [];
  const place = (entry: CalendarEntry, a: number, b: number, row: number, startsBefore: boolean, endsAfter: boolean): void => {
    bars.push({ entry, column: a, span: b - a + 1, row, startsBefore, endsAfter });
    for (let n = a; n <= b; n++) { (occupied[row] ??= [])[n] = true; bottoms[n] = Math.max(bottoms[n]!, row + 1); }
  };
  for (const entry of ordered) {
    const [from, to, startsBefore, endsAfter] = span(entry);
    let row = taken.findIndex(ends => ends.every((end, index) => index % 2 === 1 || end > to || ends[index + 1]! < from));
    if (row < 0) { row = taken.length; taken.push([]); }
    taken[row]!.push(from, to);
    if (row < rows) { place(entry, from, to, row, startsBefore, endsAfter); continue; }
    // Below the folded rows only the open days draw it, in one piece for each run of them.
    for (let n = from, run = -1; n <= to + 1; n++) {
      const here = n <= to && open.has(keys[n]!);
      if (n <= to && !here) more[n]!++;
      if (here && run < 0) run = n;
      else if (!here && run >= 0) { later.push({ entry, column: run, to: n - 1, startsBefore: startsBefore || run > from, endsAfter: endsAfter || n - 1 < to }); run = -1; }
    }
  }
  // Those pieces then settle into the first rows free in their days, so an open day has no gap above them.
  for (const piece of later) {
    let row = 0;
    while (occupied[row]?.slice(piece.column, piece.to + 1).some(Boolean)) row++;
    place(piece.entry, piece.column, piece.to, row, piece.startsBefore, piece.endsAfter);
  }
  return { bars, more, used: Math.min(rows, taken.length), bottoms };
}

/** The entries of one day of a month's grid, the all-day ones first. */
export function monthEntries(entries: readonly CalendarEntry[], key: string): CalendarEntry[] {
  return entries.filter(entry => { const { first, last } = entryDays(entry); return first <= key && last >= key; })
    .sort((a, b) => Number(isAllDayRow(b)) - Number(isAllDayRow(a)) || Number(!!a.rhythm) - Number(!!b.rhythm) || a.start - b.start || a.id.localeCompare(b.id));
}

// ---------- what the calendar says of Google ----------

const OFFER_KEY = "raphael.calendar.googleOffer";

/** The owner closed the offer to connect: it is not made again. */
export function offerDismissed(state: GoogleCalendarState): boolean {
  try { return localStorage.getItem(`${OFFER_KEY}.${state}`) === "dismissed"; } catch { return false; }
}
export function dismissOffer(state: GoogleCalendarState): void {
  try { localStorage.setItem(`${OFFER_KEY}.${state}`, "dismissed"); } catch { /* It comes back next time; nothing is lost. */ }
}

/**
 * One quiet line that keeps "not connected" and "could not read it" from reading as an empty calendar, with the place to
 * go. Not being connected is offered once: closed, it is never made again, and `wordsAfter` leaves its bare words where
 * the list of sources stands. A read that failed stays until it works, and says where to check.
 */
export function googleNoticeHTML(state: GoogleCalendarState | undefined, o: { go: string; dismiss: string; wordsAfter?: boolean; reason?: string }): string {
  if (!state || state === "connected") return "";
  const failed = state === "unreadable";
  const words = failed && o.reason ? o.reason : t(failed ? "cal.googleFailed" : "cal.googleOff");
  const closed = !failed && offerDismissed(state);
  if (closed && !o.wordsAfter) return "";
  const action = closed ? "" : btn(esc(t(state === "not_connected" ? "cal.googleConnect" : "cal.googleCheck")), "sm", ` ${o.go}`);
  const close = closed || failed ? "" : iconButton("x", t("common.close"), ` ${o.dismiss}="${state}"`, "cal-notice-close");
  return `<div class="cal-notice is-${state}${closed ? " is-closed" : ""}" role="${failed ? "status" : "note"}">${googleMark()}<span class="cal-notice-words">${esc(words)}</span>${action}${close}</div>`;
}
