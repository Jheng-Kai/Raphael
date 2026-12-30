import { t } from "./i18n";

export function publicEventText({ kind, text }: { kind: string; text: string }): string {
  if (kind !== "event") return text;
  if (!/^[\s]*[\[{]/.test(text)) return text;
  try {
    const event = JSON.parse(text);
    if (event?.type === "action") return "";
    if (event?.type === "context_compacted") return t(event.nothing === true ? "event.compactNothing" : "event.compacted");
    if (typeof event?.name === "string" && (event.type === "job_set" || event.type === "renamed")) return t(event.type === "job_set" ? "members.jobSetNotice" : "members.renamedNotice", {p0: event.name});
    if (!["routine", "calendar", "meeting", "skill_learned"].includes(event?.type)) return text;
    if (typeof event?.text === "string") return event.text;
    if (typeof event?.name === "string") {
      const labels = {
        "routine.created": "event.routine.created", "routine.updated": "event.routine.updated", "routine.deleted": "event.routine.deleted",
        "calendar.created": "event.calendar.created", "calendar.updated": "event.calendar.updated", "calendar.deleted": "event.calendar.deleted",
        "meeting": "rooms.meetingOpened", "skill_learned": "skills.learnedNotice", "skill_learned.updated": "skills.updatedNotice",
      } as const;
      const key = `${event.type}.${event.action}` in labels ? `${event.type}.${event.action}` : event.type;
      if (Object.prototype.hasOwnProperty.call(labels, key)) return t(labels[key as keyof typeof labels], {p0: event.name});
    }
  } catch { return text; }
  return t("event.changed");
}
