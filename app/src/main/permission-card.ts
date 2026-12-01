// A permission card: when a step in a typed private chat needs the owner's yes (a connection's tool that sends or
// changes something, the first use of an app on the computer, a step that sends, deletes or buys), that turn shows
// the exact action in plain words with 允許一次, 一律允許 and 拒絕. Always allow is a narrow rule for that kind of
// action only, and it is offered only where it can take effect: where one of the owner's rules asks first, that rule
// has the last word and the card has no 一律允許. A yes is for this action alone (its digest); a card whose time ran
// out, whose action changed or that was answered answers nothing.
// Every state comes from the core (`agent.permissions`). Nothing here keeps what the action was given: the card says
// it in the core's words. The question itself is the one the window already holds (the shell keeps it, `source`
// "ask"), or the card's own door for a task that went on after the computer was given back (`source` "run").

import { cardDisclosureHTML, cardHTML, cardPromptText, stoppedTurn, waitingCloseHTML } from "./card";
import { composioText, isComposioTool } from "./composio-result";
import { turnQuestionOrder } from "./conversation";
import { getLocale, t } from "./i18n";
import type { MessageKey } from "./i18n/zh-TW";
import { linkedText } from "./message-content";
import { connectionMarkHTML } from "./secret-card";
import { serviceIconOf } from "./service-icons";
import type { AgentTurn, OwnerQuestion, PermissionCard } from "./types";
import { btn, esc, ico } from "./ui";
import { raphaelName } from "./raphael";

const plain = (key: MessageKey): string => (t as (key: MessageKey) => string)(key);

/** Whether the card still waits for the owner's answer. */
export const waitsForYes = (card: PermissionCard): boolean => card.state === "pending";

/** The card that waits for the answer to question `id`, if a turn shows one. */
export function permissionFor(turns: readonly AgentTurn[], id: string): PermissionCard | undefined {
  for (const turn of turns) {
    const card = turn.permissions?.find((item) => item.id === id && waitsForYes(item));
    if (card) return card;
  }
  return undefined;
}

/** What the card says of where its question stands: the action itself while it waits, else what became of it. */
export function permissionStateText(card: PermissionCard): string {
  switch (card.state) {
    case "pending": return card.kind === "tool_descriptor" ? card.summary : isComposioTool(card.service, card.tool) ? composioText(card.summary, card.tool, "tool") : composioText(card.summary);
    case "allowed": return plain("perm.allowed");
    case "always": return plain("perm.alwaysDone");
    case "denied": return plain("perm.denied");
    case "expired": return plain("perm.expired");
    default: return plain("perm.cancelled");
  }
}

/** The destination app, or the computer when the step is on it. */
const localCard = (card: PermissionCard): boolean => card.kind === "local_access" || card.kind === "local_command";
const nameOf = (card: PermissionCard): string => card.kind === "tool" || card.kind === "tool_descriptor" ? card.service || t("cards.connectedApps") : localCard(card) && card.service ? card.service === "Raphael" ? raphaelName() : card.service : t("card.pcTitle");

/** The core's known administration headings describe an action; arbitrary tool questions keep the generic title. */
export function approvalCopy(text: string, name = raphaelName()): { title: string; body: string } {
  const lead = text.split("\n")[0].trim();
  const create = /^(建立角色|建立成員|Create member|メンバーを作成)$/.test(lead);
  const known = create || /^(更新設定|永久刪除這個角色和它的所有資料|匯入技能|儲存指令|更新成員|永久刪除成員及其所有資料|建立群組|重新命名群組|匯入成員技能|儲存成員指令|建立例行任務|更新例行任務|刪除例行任務|Update member|Permanently delete member and all its data|Create group|Rename group|Import member skills|Save member command|Create routine|Update routine|Delete routine|メンバーを更新|メンバーと全データを完全に削除|グループを作成|グループ名を変更|スキルをインポート|コマンドを保存|定期タスクを作成|定期タスクを更新|定期タスクを削除)$/.test(lead);
  return { title: create ? t("cards.createMember", {p0:name}) : known ? t("cards.actionTitle", {p0:name,p1:lead}) : t("cards.permission", {p0:name}),
    body: create ? t("cards.createMemberWhy") : known ? t("cards.actionReview") : lead };
}

/** The mark: the connection's own, bare, or the computer's icon. */
const markOf = (card: PermissionCard): string => {
  if (card.kind !== "tool" && card.kind !== "tool_descriptor") return `<span class="mono md" aria-hidden="true">${ico("monitor")}</span>`;
  const name = serviceIconOf({ name: card.service }) ? card.service : card.tool === "COMPOSIO_MULTI_EXECUTE_TOOL" ? "" : card.tool.replace(/_/g, " ");
  return connectionMarkHTML(name);
};

/** Allow once first, then the available alternatives. */
function actionHTML(card: PermissionCard, answerable: boolean): string {
  if (!waitsForYes(card)) return "";
  const on = (act: string): string => ` data-act="${act}" data-card="${esc(card.id)}" data-source="${esc(card.source)}"${answerable ? "" : " disabled"}`;
  // Declining is the card's × (`denyCloseHTML`), never a button of its own beside 允許.
  return btn(esc(t(card.kind === "local_command" ? "local.allow" : "perm.once")), "sm pri", on("perm-once")) +
    (card.always ? btn(esc(t("perm.always")), "sm", on("perm-always")) : "") +
    (card.kind === "local_access" ? btn(esc(t("local.never")), "sm card-quiet", on("perm-never")) : "");
}

/** The × of a permission card that waits: it declines, with the words the deny button had as its name. */
function denyCloseHTML(card: PermissionCard, answerable: boolean): string {
  const label = t(localCard(card) ? card.kind === "local_access" ? "local.deny" : "local.skip" : "perm.deny");
  return waitingCloseHTML(` data-act="perm-deny" data-card="${esc(card.id)}" data-source="${esc(card.source)}"${answerable ? "" : " disabled"}`, label);
}

/**
 * One card. `answerable` is false while the window holds no question to answer it with (an `ask` card whose
 * question has not come yet, or is being answered): the buttons are there and cannot be pressed.
 */
export function permissionCardHTML(card: PermissionCard, answerable = true, memberName?: string, stopped = false): string {
  const descriptor = card.kind === "tool_descriptor";
  if (!descriptor && isComposioTool(card.service, card.tool)) card = { ...card, summary: composioText(card.summary, card.tool, "tool") };
  const waiting = waitsForYes(card);
  const actor = memberName || (localCard(card) ? nameOf(card) : raphaelName());
  const payment = card.kind === "tool" && card.tool === "fill_card";
  const body = waiting ? descriptor ? [card.reason, card.summary].filter(Boolean).join("\n") : payment ? card.summary : localCard(card) ? t(card.kind === "local_access" ? "local.consent" : "cards.localReview") : card.reason || undefined : undefined;
  let title = t("cards.useApp", { p0: actor, p1: nameOf(card) });
  if (descriptor) title = t("cards.reviewTool", { p0: nameOf(card), p1: card.tool });
  else if (localCard(card)) title = t("cards.localCommand", { p0: actor });
  else if (card.message) title = /^GMAIL_/i.test(card.tool) || /gmail/i.test(card.service)
    ? t("cards.sendEmail", { p0: actor }) : t("cards.sendAppMessage", { p0: actor, p1: nameOf(card) });
  const labels = { workspace: "cards.workspace", to: "mail.to", cc: "mail.cc", subject: "mail.subject", thread: "cards.thread" } as const;
  const message = card.message ? Object.entries(labels).map(([key, label]) => {
    const value = card.message?.[key as keyof typeof labels];
    return value ? `<div class="card-field"><span>${esc(t(label))}</span><span>${esc(value)}</span></div>` : "";
  }).join("") + `<p class="card-body">${linkedText(card.message.body)}</p>` : "";
  // A question the owner's Stop closed keeps its action and says nothing of the stop (R-CHAT-STOP-02).
  const quiet = stopped && card.state === "cancelled";
  const outcome = !waiting && !quiet ? `<p class="card-body">${esc(permissionStateText(card))}</p>` : "";
  const details = `<div class="card-well">${outcome}${card.message ? message : localCard(card) ? `<pre class="local-command">${esc(card.summary)}</pre>${card.reason ? `<p class="card-body">${esc(card.reason)}</p>` : ""}` : `<div class="card-field"><span>${esc(nameOf(card))}</span><span>${linkedText(card.summary)}</span></div>`}</div>`;
  return cardHTML({
    title, mark: markOf(card),
    status: waiting ? "waiting" : card.state === "allowed" || card.state === "always" ? "done" : "ready",
    statusText: waiting ? cardPromptText("permission") : t(({ allowed: "cards.allowed", always: "cards.always", denied: "cards.denied", expired: "cards.expired", cancelled: "cards.cancelled", pending: "cards.waiting" } as const)[card.state]),
    body,
    // A command that waits is shown itself, not behind a disclosure: the owner allows what they can read. Once answered it folds away with the rest.
    content: waiting && localCard(card) ? details : !waiting || card.message || !body?.includes(card.summary) ? cardDisclosureHTML(card.id, details) : "",
    actions: actionHTML(card, answerable), cls: "permission-card", ...(quiet ? { hideStatus: true } : {}),
    ...(waiting ? { close: denyCloseHTML(card, answerable), statusInHeading: true } : {}),
    attrs: ` data-permission-card="${esc(card.id)}" data-card-state="${esc(card.state)}" data-source="${esc(card.source)}" data-kind="${esc(card.kind)}" data-digest="${esc(card.digest)}"`,
  });
}

/** The cards a turn shows, below what it said. `answerable` says whether the window can answer a question by its id now. */
export function permissionCardsHTML(turn: AgentTurn, answerable: (id: string) => boolean = () => true, settled = false, memberName?: string): string {
  return (turn.permissions ?? []).filter(card => waitsForYes(card) !== settled).map(card =>
    permissionCardHTML(card, card.source === "run" || answerable(card.id), memberName, stoppedTurn(turn))).join("");
}

/** Owner questions share the conversation card, with choices instead of permission controls. */
/**
 * Draw settled questions before the next reply sequence. The core supplies the questions in insertion order.
 * Older cards use the first reply after the time they were asked. `Infinity` drains the remaining cards.
 */
export function settledQuestions(turn: AgentTurn, within: (question: OwnerQuestion) => boolean, replies: readonly { seq: number; at_ms: number }[]): (beforeSeq: number) => string {
  const quiet = stoppedTurn(turn);
  const pending = turnQuestionOrder((turn.owner_questions ?? [])
    .filter(question => within(question) && question.state !== "asked" && (question.kind === "ask_owner" || question.kind === "show_page")), replies);
  return beforeSeq => {
    const due: string[] = [];
    while (pending.length && pending[0]!.before <= beforeSeq) due.push(ownerQuestionHTML(pending.shift()!.question, quiet));
    return due.join("");
  };
}

const letter = (index: number): string => String.fromCharCode(65 + index);

/** One row of the card's well: a small square letter badge (a mark on a chosen row of a several-choice card) and the words, with a grey line under them when the member gave one. */
const choiceRow = (index: number, words: string, note: string | undefined, attrs: string, multiple: boolean): string =>
  btn(`<span data-choice-letter><span>${letter(index)}</span>${multiple ? ico("check") : ""}</span>` +
    `<span class="question-words"><span>${esc(words)}</span>${note ? `<span class="question-note">${esc(note)}</span>` : ""}</span>`, "question-choice", attrs);

/** The words a card shows once the owner answered it (the chosen rows joined, 已略過 for a skip, what they typed), or null when it holds none. */
export function questionAnswerText(question: OwnerQuestion): string | null {
  if (question.state !== "answered") return null;
  if (question.result?.skipped) return t("ownerQuestion.skipped");
  const answer = question.result?.answer;
  if (Array.isArray(answer)) return answer.join(/^(zh|ja)/.test(getLocale()) ? "、" : ", ");
  return answer ? answer.replace(/\s*\n\s*/g, " ") : t("ownerQuestion.answered");
}

/** The card while it waits: the rows, the own-answer row, and a several-choice card's submit. */
function waitingForm(question: OwnerQuestion, id: string, multiple: boolean): string {
  const rows = question.options.map((option, index) => choiceRow(index, option, question.descriptions?.[index],
    ` data-owner-option="${esc(option)}"${multiple ? ' role="checkbox" aria-checked="false"' : ""}`, multiple)).join("") +
    (question.skip ? choiceRow(question.options.length, t("ownerQuestion.skip"), undefined, " data-owner-skip", false) : "");
  const own = question.free_text ? `<div class="question-own question-submit"><textarea class="mb-fin" rows="1" data-owner-answer-input="${id}" aria-label="${esc(t("cards.answer"))}" maxlength="4000" placeholder="${esc(t("cards.answer"))}"></textarea>` +
    (multiple ? "" : btn(esc(t("ownerQuestion.submit")), "sm pri", ' data-owner-answer="text" hidden disabled')) + `</div>` : "";
  return `<div class="owner-question-form">` +
    (question.kind === "show_page" ? `<div class="card-actions">${btn(esc(t("desktop.done")), "sm pri", ` data-owner-option="${esc(t("desktop.done"))}"`)}</div>` : "") +
    (rows || own ? `<div class="card-well question-choices">${rows}${own}</div>` : "") +
    `<div role="alert" hidden></div></div>`;
}

export function ownerQuestionHTML(question: OwnerQuestion, stopped = false): string {
  const waiting = question.state === "asked", id = esc(question.id);
  const multiple = !!question.multiple && question.options.length > 1;
  const line = questionAnswerText(question);
  // Answered, the card is its title and one row (the words in the quiet colour, a check at the right); closed unanswered it keeps a quiet pill.
  const left = question.result?.by === "message";
  return cardHTML({ title: question.question, linkTitle: true, status: waiting ? "waiting" : question.state === "cancelled" ? "ready" : "done",
    statusText: waiting ? cardPromptText("question") : question.state === "cancelled" ? t(left ? "ownerQuestion.left" : "ownerQuestion.cancelled") : t("ownerQuestion.answered"),
    hideStatus: (waiting && cardPromptText("question") === undefined) || (!waiting && line !== null) || (stopped && question.state === "cancelled" && !left),
    body: waiting ? question.subtitle || (multiple ? t("ownerQuestion.many") : undefined) : undefined,
    content: waiting ? waitingForm(question, id, multiple) : line !== null
      ? `<div class="card-well question-answer">${btn(`<span class="question-answer-text">${esc(line)}</span>${ico("check")}`, "question-answer-line", ' data-owner-line aria-expanded="false"')}</div>` : "",
    actions: waiting && multiple ? btn(esc(t("ownerQuestion.submit")), "sm pri", ' data-owner-answer="choices" disabled') : "",
    close: waiting ? waitingCloseHTML(' data-owner-answer="cancel"', t("common.close")) : "", cls: "permission-card owner-question",
    attrs: ` data-owner-question="${id}" data-owner-turn="${question.turn_id}" data-owner-kind="${esc(question.kind)}" data-owner-page="${esc(question.kind === "show_page" ? question.card_id : "")}" data-card-state="${question.state}"${multiple ? ' data-owner-multiple="true"' : ""} tabindex="0"`,
  });
}

/** Whether the turn draws the card a background question waits on: that card then holds the question's way out (its own × or 捨棄). */
const drawsCard = (turn: AgentTurn, id: string): boolean =>
  [...turn.secrets ?? [], ...turn.connectors ?? [], ...turn.drafts ?? [], ...turn.connection_proposals ?? []].some(card => card.id === id);

/**
 * A question card stands at the end of the thread only while it waits for the owner. Once answered,
 * cancelled or expired it is part of the conversation and stands where it was asked (settledQuestions).
 * `settled` picks the cards that no longer wait (true), the ones that wait (false) or all of them (undefined).
 * A background question on another card (a key, an app, a draft) is answered from that card; only one whose card is not
 * drawn keeps a 取消 of its own.
 */
export const ownerQuestionsHTML = (turn: AgentTurn, settled?: boolean): string => (turn.owner_questions ?? [])
  .filter(question => settled === undefined || (question.state !== "asked") === settled).map(question =>
  question.kind === "ask_owner" || question.kind === "show_page" ? ownerQuestionHTML(question, stoppedTurn(turn)) :
    question.state === "asked" && !drawsCard(turn, question.card_id) ? `<div class="cc-actions" data-owner-question="${esc(question.id)}">` +
      btn(esc(t("common.cancel")), "sm", ' data-owner-answer="cancel"') + `<div role="alert" hidden></div></div>` : "").join("");
