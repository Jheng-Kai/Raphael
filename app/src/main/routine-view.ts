import { t } from "./i18n";
import { openDialog, type Dialog } from "./member-dialogs";
import { faceHTML, routineSentenceHTML, routineStatusHTML } from "./members";
import { linkedText } from "./message-content";
import type { Member, Routine } from "./types";
import { esc, row, st } from "./ui";

type Shown = Pick<Routine, "title" | "prompt" | "schedule"> & Partial<Routine>;

export function routineViewHTML(routine: Shown, members: readonly Member[]): string {
  const member = members.find(item => item.id === routine.member_id);
  const status = routine.when || routine.last_error || routine.last_found_nothing ? routineStatusHTML(routine) : "";
  const failed = !!(routine.last_failed && routine.last_error);
  const times = failed && routine.when && !routine.when.webhook ? routineStatusHTML({ ...routine, last_error: "" }) : "";
  return `<div class="slist">` +
    row(esc(t("auto.when")), "", routineSentenceHTML(routine), { cls: "rv-when" }) +
    (member ? row(esc(t("completion.kindMember")), "", `${faceHTML(member, 20)}<span>${esc(member.name)}</span>`, { cls: "rv-who" }) : "") +
    (status ? `<div class="row rv-status${failed ? " is-failed" : ""}">${failed ? `${times ? `<p>${times}</p>` : ""}${st("err", routine.last_error!)}` : `<p>${status}</p>`}</div>` : "") + `</div>` +
    `<section class="sgroup"><h3>${esc(t("members.instructions"))}</h3><div class="slist"><p class="rv-prompt">${linkedText(routine.prompt)}</p></div></section>`;
}

export function openRoutineView(routine: Shown, members: readonly Member[]): Dialog {
  return openDialog({ title: routine.title, body: routineViewHTML(routine, members), cls: "rv-dialog", actions: {}, onAct: () => {} });
}
