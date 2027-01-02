import { approvalHTML } from "./approval";
import { cardHTML, cardPromptText, stoppedTurn, waitingCloseHTML } from "./card";
import { composioText, isComposioTool } from "./composio-result";
import { turnQuestionOrder } from "./conversation";
import { getLocale, t } from "./i18n";
import type { MessageKey } from "./i18n/zh-TW";
import { messageHTML } from "./message-content";
import type { AgentTurn, OwnerQuestion, PermissionCard } from "./types";
import { btn, esc, ico } from "./ui";
import { raphaelName } from "./raphael";

const plain = (key: MessageKey): string => (t as (key: MessageKey) => string)(key);

export const waitsForYes = (card: PermissionCard): boolean => card.state === "pending";

export function permissionFor(turns: readonly AgentTurn[], id: string): PermissionCard | undefined {
  for (const turn of turns) {
    const card = turn.permissions?.find((item) => item.id === id && waitsForYes(item));
    if (card) return card;
  }
  return undefined;
}

export function permissionStateText(card: PermissionCard): string {
  switch (card.state) {
    case "pending": return card.kind === "tool_descriptor" ? card.summary : isComposioTool(card.service, card.tool) ? composioText(card.summary, card.tool, "tool") : composioText(card.summary);
    case "allowed": return card.save_failed ? t("perm.notSaved") : plain("perm.allowed");
    case "always": return standingPermission(card) === t("perm.always") ? plain("perm.alwaysDone") : standingPermission(card);
    case "denied": return plain("perm.denied");
    case "expired": return plain("perm.expired");
    default: return plain("perm.cancelled");
  }
}

const localCard = (card: PermissionCard): boolean => card.kind === "local_access" || card.kind === "local_command";

function standingPermission(card: PermissionCard): string {
  if (localCard(card)) return t("perm.commandHere");
  if (card.service === "Raphael" && card.tool === "web_search") return t("perm.searchHere");
  if (card.service === "Raphael" && card.tool === "web_read") return t("perm.domainHere");
  if (["computer", "owner_files"].includes(card.service) && ["write_file", "edit_file", "browser_download"].includes(card.tool)) return t("perm.editsHere");
  return t("perm.always");
}

function actionHTML(card: PermissionCard, answerable: boolean): string {
  if (!waitsForYes(card)) return "";
  const on = (act: string): string => ` data-act="${act}" data-card="${esc(card.id)}" data-source="${esc(card.source)}"${answerable ? "" : " disabled"}`;
  return btn(esc(t(card.always ? "perm.once" : "local.allow")), "sm pri", on("perm-once")) +
    (card.always ? btn(esc(standingPermission(card)), "sm", on("perm-always")) : "") +
    `<span class="card-refusals">` + btn(esc(t(card.kind === "local_access" ? "local.deny" : "perm.deny")), "sm", on("perm-deny")) +
    (card.kind === "local_access" ? btn(esc(t("local.never")), "sm card-quiet", on("perm-never")) : "") + `</span>`;
}

export function permissionCardHTML(card: PermissionCard, answerable = true, memberName?: string): string {
  const descriptor = card.kind === "tool_descriptor";
  const routed = isComposioTool(card.service, card.tool);
  if (!descriptor && routed) card = { ...card, summary: composioText(card.summary, card.tool, "tool") };
  const actor = memberName || (localCard(card) && card.service && card.service !== "Raphael" ? card.service : raphaelName());
  const outcome = card.state === "pending" ? undefined
    : card.save_failed ? t("perm.notSaved") : card.source === "routine" && card.explain ? card.explain
    : t(({ allowed: "cards.allowed", always: "cards.always", denied: "cards.denied", expired: "cards.expired", cancelled: "cards.cancelled" } as const)[card.state]);
  return approvalHTML({
    id: card.id, actor, summary: card.summary, facts: card.facts, card, outcome, actions: actionHTML(card, answerable), cls: "permission-card",
    attrs: ` data-permission-card="${esc(card.id)}" data-card-state="${esc(card.state)}" data-source="${esc(card.source)}" data-kind="${esc(card.kind)}" data-digest="${esc(card.digest)}"${card.source === "routine" ? ` data-offer="${card.task_id}"` : ""}`,
  });
}

function blockedStepHTML(card: PermissionCard, member?: string): string {
  if (!waitsForYes(card) && !card.explain && card.state !== "expired" && !card.save_failed) return "";
  return permissionCardHTML(card, true, member);
}

const reportPermissions = (turn: AgentTurn, member?: string): string =>
  (turn.task?.routine_permissions ?? []).map(card => blockedStepHTML(card, member)).join("");

export function permissionCardsHTML(turn: AgentTurn, answerable: (id: string) => boolean = () => true, memberName?: string): string {
  return (turn.permissions ?? []).filter(card => card.id !== turn.review?.id && waitsForYes(card)).map(card =>
    permissionCardHTML(card, answerable(card.id), memberName)).join("") + reportPermissions(turn, memberName);
}

const WAITED_CARDS = ["secrets", "connectors", "drafts", "connection_proposals"] as const;

const ownCard = (question: OwnerQuestion): boolean => question.kind === "ask_owner" || question.kind === "show_page";

const cardIds = (question: OwnerQuestion): readonly string[] => question.card_ids ?? [question.card_id];

export const answeredCards = (turn: AgentTurn): Set<string> => new Set((turn.owner_questions ?? [])
  .filter(question => question.state !== "asked" && !ownCard(question)).flatMap(cardIds).filter(id => drawsCard(turn, id)));

export function withCards(turn: AgentTurn, keep: (id: string) => boolean): AgentTurn {
  const kept = { ...turn };
  for (const kind of WAITED_CARDS) if (turn[kind]) Object.assign(kept, { [kind]: turn[kind].filter(card => keep(card.id)) });
  return kept;
}

export function settledQuestions(turn: AgentTurn, within: (question: OwnerQuestion) => boolean, replies: readonly { seq: number; at_ms: number }[], memberName?: string,
  cardsHTML: (turn: AgentTurn) => string = () => ""): (beforeSeq: number) => string {
  const quiet = stoppedTurn(turn);
  const resolved = (turn.permissions ?? []).filter(card => card.after_seq !== undefined && !waitsForYes(card) && card.state !== "cancelled");
  const pending = turnQuestionOrder((turn.owner_questions ?? [])
    .filter(question => within(question) && question.state !== "asked" && (ownCard(question) || cardIds(question).some(id => drawsCard(turn, id)))), replies);
  return beforeSeq => {
    const due: string[] = [];
    while (resolved.length && resolved[0]!.after_seq! < beforeSeq) due.push(permissionCardHTML(resolved.shift()!, false, memberName));
    while (pending.length && pending[0]!.before <= beforeSeq) {
      const { question } = pending.shift()!;
      due.push(ownCard(question) ? ownerQuestionHTML(question, quiet) : cardsHTML(withCards(turn, id => cardIds(question).includes(id))));
    }
    return due.join("");
  };
}

const letter = (index: number): string => String.fromCharCode(65 + index);

const choiceRow = (index: number, words: string, note: string | undefined, attrs: string): string =>
  btn(`<span data-choice-letter><span>${letter(index)}</span>${ico("check")}</span>` +
    `<span class="question-words"><span>${esc(words)}</span>${note ? `<span class="question-note">${esc(note)}</span>` : ""}</span>`, "question-choice", attrs);

export function questionAnswerText(question: OwnerQuestion): string | null {
  if (question.state !== "answered") return null;
  if (question.result?.skipped) return t("ownerQuestion.skipped");
  const answer = question.result?.answer;
  if (Array.isArray(answer)) return answer.join(/^(zh|ja)/.test(getLocale()) ? "、" : ", ");
  return answer ? answer.replace(/\s*\n\s*/g, " ") : t("ownerQuestion.answered");
}

function answerMark(question: OwnerQuestion): string {
  const answer = question.result?.answer, chosen = Array.isArray(answer) && answer.length === 1 ? answer[0] : answer;
  const index = question.result?.skipped ? (question.skip ? question.options.length : -1) : typeof chosen === "string" ? question.options.indexOf(chosen) : -1;
  return `<span data-choice-letter>${index < 0 ? ico("check") : `<span>${letter(index)}</span>`}</span>`;
}

function waitingForm(question: OwnerQuestion, id: string, multiple: boolean): string {
  const rows = question.options.map((option, index) => choiceRow(index, option, question.descriptions?.[index],
    ` data-owner-option="${esc(option)}"${multiple ? ' role="checkbox" aria-checked="false"' : ""}`)).join("") +
    (question.skip ? choiceRow(question.options.length, t("ownerQuestion.skip"), undefined, " data-owner-skip") : "");
  const own = question.free_text ? `<div class="question-own question-submit"><textarea class="mb-fin" rows="1" data-owner-answer-input="${id}" aria-label="${esc(t("cards.answer"))}" maxlength="4000" placeholder="${esc(t("cards.answer"))}"></textarea>` +
    (multiple ? "" : btn(esc(t("ownerQuestion.submit")), "sm pri", ' data-owner-answer="text" hidden disabled')) + `</div>` : "";
  return `<div class="owner-question-form">` +
    (rows || own ? `<div class="question-choices">${rows}${own}</div>` : "") +
    `</div>`;
}

export const settledByMessage = (question: OwnerQuestion): boolean => question.result?.by === "message";

export function ownerQuestionHTML(question: OwnerQuestion, stopped = false): string {
  if (settledByMessage(question)) return "";
  const waiting = question.state === "asked", id = esc(question.id);
  const multiple = !!question.multiple && question.options.length > 1;
  const line = questionAnswerText(question);
  const [head = "", ...more] = question.question.split("\n"), rest = more.join("\n").trim();
  return cardHTML({ title: head.trim(), markdownTitle: true, status: waiting ? "waiting" : question.state === "cancelled" ? "ready" : "done",
    lead: rest ? `<div class="message-text question-text">${messageHTML(rest, "", true)}</div>` : undefined,
    statusText: waiting ? cardPromptText("question") : question.state === "cancelled" ? t("ownerQuestion.cancelled") : t("ownerQuestion.answered"),
    hideStatus: (waiting && cardPromptText("question") === undefined) || (!waiting && line !== null) || (stopped && question.state === "cancelled"),
    body: waiting ? question.subtitle || (multiple ? t("ownerQuestion.many") : undefined) : undefined,
    content: waiting ? waitingForm(question, id, multiple) : line !== null
      ? `<div class="question-answer">${btn(`${answerMark(question)}<span class="question-answer-text">${esc(line)}</span>`, "question-answer-line", ' data-owner-line aria-expanded="false"')}</div>` : "",
    actions: !waiting ? "" : (multiple ? btn(esc(t("ownerQuestion.submit")), "sm pri", ' data-owner-answer="choices" disabled') : "") +
      (question.kind === "show_page" ? btn(esc(t("desktop.done")), "sm pri", ` data-owner-option="${esc(t("desktop.done"))}"`) : ""),
    close: waiting ? waitingCloseHTML(' data-owner-answer="cancel"', t("common.close")) : "", cls: "permission-card owner-question",
    attrs: ` data-owner-question="${id}" data-owner-turn="${question.turn_id}" data-owner-kind="${esc(question.kind)}" data-owner-page="${esc(question.kind === "show_page" ? question.card_id : "")}" data-card-state="${question.state}"${multiple ? ' data-owner-multiple="true"' : ""} tabindex="0"`,
  });
}

const drawsCard = (turn: AgentTurn, id: string): boolean =>
  [...turn.secrets ?? [], ...turn.connectors ?? [], ...turn.drafts ?? [], ...turn.connection_proposals ?? []].some(card => card.id === id);

export const showsOwnerQuestion = (turn: AgentTurn, question: OwnerQuestion): boolean =>
  ownCard(question) ? !settledByMessage(question)
    : question.state === "asked" && !drawsCard(turn, question.card_id);

export const standsLast = (question: OwnerQuestion): boolean => question.state === "asked" && question.kind === "ask_owner";

export const ownerQuestionsHTML = (turn: AgentTurn, settled?: boolean, apart = false): string => (turn.owner_questions ?? [])
  .filter(question => !(apart && standsLast(question)) && (settled === undefined || (question.state !== "asked") === settled) && showsOwnerQuestion(turn, question)).map(question =>
  ownCard(question) ? ownerQuestionHTML(question, stoppedTurn(turn)) :
    `<div class="cc-actions" data-owner-question="${esc(question.id)}">` +
      btn(esc(t("common.cancel")), "sm", ' data-owner-answer="cancel"') + `<div role="alert" hidden></div></div>`).join("");
