import { describeError } from "./format";
import { getLocale, t } from "./i18n";
import { openDialog, type Dialog } from "./member-dialogs";
import { plainLine, routineSentenceHTML } from "./members";
import type { ProactiveProposal } from "./types";
import { closeMenu, esc, ico, iconButton, openMenu, toaster, type MenuAction } from "./ui";

export interface PreviewHooks {
  face(id: number, size: number): string;
  start(proposal: ProactiveProposal): Promise<boolean>;
  like(proposal: ProactiveProposal, liked: boolean): Promise<ProactiveProposal>;
  skip(proposal: ProactiveProposal): Promise<void>;
  dismiss(proposal: ProactiveProposal): Promise<void>;
}

function stepsHTML(proposal: ProactiveProposal, face: PreviewHooks["face"]): string {
  const steps = proposal.steps ?? [];
  if (!steps.length) return "";
  return `<div class="rz-preview-h">${esc(t("proactive.included"))}</div><ol class="rz-preview-steps">` + steps.map((step, index) => {
    const who = step.kind === "create_member"
      ? `<span class="rz-new">${ico("plus")}</span>${esc(step.member_name || t("proactive.newMember"))}`
      : step.member_id !== null ? `${face(step.member_id, 16)}${esc(step.member_name)}` : esc(step.member_name);
    return `<li><span class="rz-preview-n">${index + 1}</span><span class="rz-preview-goal"><b>${esc(step.goal)}</b>${step.note ? `<small>${esc(step.note)}</small>` : ""}</span>` +
      (who ? `<span class="rz-step-who">${who}</span>` : "") + `</li>`;
  }).join("") + `</ol>`;
}

export function newcomers(proposal: ProactiveProposal): string {
  const names = (proposal.steps ?? []).filter(step => step.kind === "create_member").map(step => step.member_name || t("proactive.newMember"));
  return names.length ? t("proactive.willCreate", { p0: new Intl.ListFormat(getLocale(), { style: "long", type: "conjunction" }).format(names) }) : "";
}

function newcomersHTML(proposal: ProactiveProposal): string {
  const words = newcomers(proposal);
  return words && `<p class="rz-preview-new"><span class="rz-new">${ico("plus")}</span><span>${esc(words)}</span></p>`;
}

export function previewBodyHTML(proposal: ProactiveProposal, face: PreviewHooks["face"]): string {
  const routine = proposal.kind === "routine" && proposal.routine
    ? `<div class="rz-preview-routine">${routineSentenceHTML({ schedule: proposal.routine.schedule })}<span class="rz-step-who">${face(proposal.routine.member_id, 16)}${esc(proposal.routine.member_name)}</span></div>`
    : "";
  return `${proposal.reason ? `<p class="rz-preview-why">${esc(plainLine(proposal.reason))}</p>` : ""}${routine}${newcomersHTML(proposal)}${stepsHTML(proposal, face)}`;
}

export const startLabel = (proposal: ProactiveProposal): string => t(proposal.kind === "routine" ? "members.offerYes" : "proactive.start");

export function ideaActions(proposal: ProactiveProposal, hooks: PreviewHooks, pick: (work: () => Promise<boolean>) => () => void,
  rated: (next: ProactiveProposal) => void = () => {}): MenuAction[] {
  return [
    { label: t("proactive.like"), icon: proposal.liked ? "check" : "heart", run: pick(async () => { rated(await hooks.like(proposal, !proposal.liked)); return false; }) },
    { label: t("proactive.skip"), icon: "arrowRight", run: pick(async () => { await hooks.skip(proposal); return true; }) },
    { label: t("proactive.dismiss"), icon: "eyeOff", run: pick(async () => { await hooks.dismiss(proposal); return true; }) },
  ];
}

export function openPreview(first: ProactiveProposal, hooks: PreviewHooks): Dialog {
  let proposal = first, busy = false;
  const run = async (dialog: Dialog, button: HTMLElement | null, work: () => Promise<boolean>): Promise<void> => {
    if (busy) return;
    busy = true; button?.setAttribute("aria-busy", "true"); button?.toggleAttribute("disabled", true);
    try { if (await work()) dialog.close(); }
    catch (error) { toaster.info(describeError(error)); }
    busy = false; button?.removeAttribute("aria-busy"); button?.toggleAttribute("disabled", false);
  };
  const dialog = openDialog({
    title: proposal.title,
    cls: "mb-confirm rz-preview",
    describedByBody: true,
    body: previewBodyHTML(proposal, hooks.face),
    actions: {
      secondary: iconButton("more", t("chat.more"), ' data-dlg="more" aria-haspopup="menu"'),
      primary: { label: esc(startLabel(proposal)), attrs: ' data-dlg="start"' },
    },
    onAct(act, target, opened) {
      const pick = (work: () => Promise<boolean>) => () => { closeMenu(); void run(opened, null, work); };
      if (act === "start") void run(opened, target, () => hooks.start(proposal));
      else if (act === "more") openMenu(target, [], "", () => {}, undefined, ideaActions(proposal, hooks, pick, next => { proposal = next; }));
    },
  });
  return dialog;
}
