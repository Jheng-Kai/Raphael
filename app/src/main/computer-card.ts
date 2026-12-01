import { cardHTML, cardPromptText, waitingCloseHTML } from "./card";
import { t } from "./i18n";
import type { AgentTurn, ComputerCard } from "./types";
import { btn, esc, ico } from "./ui";

export function certificateNoteText(note: string | null | undefined, window: string, done: string): string | undefined {
  if (note === "certificate_refused") return t("memberComputer.certificateRefused", { p0: window, p1: done });
  if (note === "certificate_unmatched") return t("memberComputer.certificateUnmatched", { p0: window, p1: done });
  return undefined;
}

function reasonText(reason: string, window: string): string {
  switch (reason) {
    case "sign_in": return t("card.pcSignIn", { p0: window });
    case "password": return t("card.pcPassword", { p0: window });
    case "payment": return t("card.pcPayment", { p0: window });
    case "two_factor": return t("memberComputer.verification", { p0: window });
    case "certificate": return t("memberComputer.certificate", { p0: window, p1: t("card.pcDone") });
    case "captcha": return t("card.pcCaptcha", { p0: window });
    default: return t("card.pcOther", { p0: window });
  }
}

const windowOf = (card: ComputerCard): string => card.app || t("card.pcTitle");

export function computerStateText(card: ComputerCard): string {
  const certificate = card.reason === "certificate" ? certificateNoteText(card.note, windowOf(card), t("card.pcDone")) : undefined;
  return certificate ?? (card.browser && card.note && card.note !== "still" ? card.note : reasonText(card.reason, windowOf(card)));
}

export function computerCardHTML(card: ComputerCard): string {
  if (card.state !== "control") return "";
  const on = (act: string): string => ` data-act="${act}" data-card="${esc(card.id)}"`;
  return cardHTML({ title: t("card.pcTitle"), status: "waiting", statusText: cardPromptText("computer"), body: computerStateText(card),
    content: `<div class="card-computer-screen" data-card-screen><button type="button" class="btn"${on("card-takeover")} aria-label="${esc(t("cards.takeover"))}">${ico("monitor")}</button></div>` +
      (card.note === "still" ? `<p class="card-body">${esc(t("card.pcStill"))}</p>` : ""),
    actions: btn(esc(t("cards.takeover")), "sm pri", on("card-takeover")) + btn(esc(t("card.pcDone")), "sm", on("card-done")), cls: "computer-card",
    close: waitingCloseHTML(on("card-stop"), t("cards.skip")), statusInHeading: true,
    attrs: ` data-computer-card="${esc(card.id)}" data-card-state="control"${card.note ? ` data-card-note="${esc(card.note)}"` : ""}`,
  });
}

export function computerCardsHTML(turn: AgentTurn): string {
  return (turn.computers ?? []).map(computerCardHTML).join("");
}

