import { describeError } from "./format";
import { getLocale, t } from "./i18n";
import { confirmAsk, openDialog, type Dialog } from "./member-dialogs";
import { routineSentenceHTML } from "./members";
import { raphaelName } from "./raphael";
import type { ProactiveProposal } from "./types";
import { btn, esc, ico, iconButton, toaster } from "./ui";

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

function newcomersHTML(proposal: ProactiveProposal): string {
  const names = (proposal.steps ?? []).filter(step => step.kind === "create_member").map(step => step.member_name || t("proactive.newMember"));
  if (!names.length) return "";
  const list = new Intl.ListFormat(getLocale(), { style: "long", type: "conjunction" }).format(names);
  return `<p class="rz-preview-new"><span class="rz-new">${ico("plus")}</span><span>${esc(t("proactive.willCreate", { p0: list }))}</span></p>`;
}

export function previewBodyHTML(proposal: ProactiveProposal, face: PreviewHooks["face"]): string {
  const routine = proposal.kind === "routine" && proposal.routine
    ? `<div class="rz-preview-routine">${routineSentenceHTML({ schedule: proposal.routine.schedule })}<span class="rz-step-who">${face(proposal.routine.member_id, 16)}${esc(proposal.routine.member_name)}</span></div>`
    : "";
  return `${proposal.reason ? `<p class="rz-preview-why">${esc(proposal.reason)}</p>` : ""}${routine}${newcomersHTML(proposal)}${stepsHTML(proposal, face)}`;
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
    tools: iconButton("heart", t("proactive.like"), ` data-dlg="like" aria-pressed="${proposal.liked}"`, "rz-like") +
      iconButton("eyeOff", t("proactive.dismiss"), ' data-dlg="dismiss"'),
    body: previewBodyHTML(proposal, hooks.face),
    actions: {
      secondary: btn(esc(t("proactive.skip")), "", ' data-dlg="skip"'),
      primary: { label: esc(t(proposal.kind === "routine" ? "members.offerYes" : "proactive.start")), attrs: ' data-dlg="start"' },
    },
    onAct(act, target, opened) {
      if (act === "start") void run(opened, target, () => hooks.start(proposal));
      else if (act === "skip" || act === "dismiss") void run(opened, target, async () => {
        const sure = await confirmAsk(act === "skip"
          ? { title: t("proactive.skipAsk"), hint: t("proactive.skipHint"), action: t("proactive.skip") }
          : { title: t("proactive.dismissAsk"), hint: t("proactive.dismissHint", { p0: raphaelName() }), action: t("proactive.dismiss") });
        if (sure) await hooks[act](proposal);
        return sure;
      });
      else if (act === "like") void run(opened, null, async () => {
        proposal = await hooks.like(proposal, !proposal.liked);
        target.setAttribute("aria-pressed", String(proposal.liked));
        return false;
      });
    },
  });
  return dialog;
}
