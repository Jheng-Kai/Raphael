import { cardDisclosureHTML, cardHTML, cardPromptText, stoppedTurn, waitingCloseHTML } from "./card";
import { composioText, isComposioTool } from "./composio-result";
import { turnQuestionOrder } from "./conversation";
import { getLocale, t } from "./i18n";
import type { MessageKey } from "./i18n/zh-TW";
import { linkedText, messageHTML } from "./message-content";
import { connectionMarkHTML } from "./secret-card";
import { serviceIconOf } from "./service-icons";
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
const nameOf = (card: PermissionCard): string => card.kind === "tool" || card.kind === "tool_descriptor" ? card.service || t("cards.connectedApps") : localCard(card) && card.service ? card.service === "Raphael" ? raphaelName() : card.service : t("card.pcTitle");

export function approvalCopy(text: string, name = raphaelName()): { title: string; body: string } {
  const lead = text.split("\n")[0].trim();
  const create = /^(建立角色|建立成員|Create member|メンバーを作成)$/.test(lead);
  const known = create || /^(更新設定|永久刪除這個角色和它的所有資料|匯入技能|儲存指令|更新成員|永久刪除成員及其所有資料|建立群組|重新命名群組|匯入成員技能|儲存成員指令|建立例行任務|更新例行任務|刪除例行任務|Update member|Permanently delete member and all its data|Create group|Rename group|Import member skills|Save member command|Create routine|Update routine|Delete routine|メンバーを更新|メンバーと全データを完全に削除|グループを作成|グループ名を変更|スキルをインポート|コマンドを保存|定期タスクを作成|定期タスクを更新|定期タスクを削除)$/.test(lead);
  return { title: create ? t("cards.createMember", {p0:name}) : known ? t("cards.actionTitle", {p0:name,p1:lead}) : t("cards.permission", {p0:name}),
    body: create ? t("cards.createMemberWhy") : known ? t("cards.actionReview") : lead };
}

const markOf = (card: PermissionCard): string => {
  if (card.kind !== "tool" && card.kind !== "tool_descriptor") return `<span class="mono md" aria-hidden="true">${ico("monitor")}</span>`;
  const name = serviceIconOf({ name: card.service }) ? card.service : card.tool === "COMPOSIO_MULTI_EXECUTE_TOOL" ? "" : card.tool.replace(/_/g, " ");
  return connectionMarkHTML(name);
};

function standingPermission(card: PermissionCard): string {
  if (localCard(card)) return t("perm.commandHere");
  if (card.service === "Raphael" && card.tool === "web_search") return t("perm.searchHere");
  if (card.service === "Raphael" && card.tool === "web_read") return t("perm.domainHere");
  if (["computer", "owner_files"].includes(card.service) && ["write_file", "edit_file", "browser_download"].includes(card.tool)) return t("perm.editsHere");
  return t("perm.always");
}

const commandHTML = (command: string): string =>
  command.split(/(\s+)/).map(piece => piece.includes("-") ? `<span>${esc(piece)}</span>` : esc(piece)).join("");

function actionHTML(card: PermissionCard, answerable: boolean): string {
  if (!waitsForYes(card)) return "";
  const on = (act: string): string => ` data-act="${act}" data-card="${esc(card.id)}" data-source="${esc(card.source)}"${answerable ? "" : " disabled"}`;
  return btn(esc(t(card.kind === "local_command" ? "local.allow" : "perm.once")), "sm pri", on("perm-once")) +
    (card.always ? btn(esc(standingPermission(card)), "sm", on("perm-always")) : "") +
    `<span class="card-refusals">` + btn(esc(t(card.kind === "local_access" ? "local.deny" : "perm.deny")), "sm", on("perm-deny")) +
    (card.kind === "local_access" ? btn(esc(t("local.never")), "sm card-quiet", on("perm-never")) : "") + `</span>`;
}

function messageFields(card: PermissionCard): string {
  const labels = { workspace: "cards.workspace", to: "mail.to", cc: "mail.cc", subject: "mail.subject", thread: "cards.thread" } as const;
  return card.message ? Object.entries(labels).map(([key, label]) => {
    const value = card.message?.[key as keyof typeof labels];
    return value ? `<div class="card-field"><span>${esc(t(label))}</span><span>${esc(value)}</span></div>` : "";
  }).join("") + `<p class="card-body">${linkedText(card.message.body)}</p>` : "";
}

export function permissionCardHTML(card: PermissionCard, answerable = true, memberName?: string, stopped = false): string {
  const descriptor = card.kind === "tool_descriptor";
  const routed = isComposioTool(card.service, card.tool);
  if (!descriptor && routed) card = { ...card, summary: composioText(card.summary, card.tool, "tool") };
  const waiting = waitsForYes(card);
  const actor = memberName || (localCard(card) ? nameOf(card) : raphaelName());
  const approval = card.source === "ask" && card.kind === "tool" && !routed && !card.service ? approvalCopy(card.summary, actor) : undefined;
  const payment = card.kind === "tool" && card.tool === "fill_card";
  const [own = "", ...rule] = descriptor ? [] : (card.explain ?? "").split("\n");
  const reason = localCard(card) ? rule.join("\n") : card.reason;
  const body = waiting && (descriptor || payment) ? card.summary : waiting && (card.kind === "local_access" || localCard(card) && !own) ? t(card.kind === "local_access" ? "local.consent" : "cards.localReview") : undefined;
  let title = approval?.title ?? t("cards.useApp", { p0: actor, p1: nameOf(card) });
  if (own) title = actor + (/^(zh|ja)/.test(getLocale()) ? "：" : ": ") + own;
  else if (descriptor) title = t("cards.reviewTool", { p0: nameOf(card), p1: card.tool });
  else if (localCard(card)) title = t("cards.localCommand", { p0: actor });
  else if (card.message) title = /^GMAIL_/i.test(card.tool) || /gmail/i.test(card.service)
    ? t("cards.sendEmail", { p0: actor }) : t("cards.sendAppMessage", { p0: actor, p1: nameOf(card) });
  const quiet = stopped && card.state === "cancelled";
  const outcome = !waiting && !quiet ? `<p class="card-body">${esc(permissionStateText(card))}</p>` : "";
  const details = `<div class="card-well">${outcome}${approval ? `<p class="ask-q card-body">${esc(card.summary)}</p>` : card.message ? messageFields(card) : localCard(card) ? `<pre class="local-command">${commandHTML(card.summary)}</pre>${card.reason ? `<p class="card-body">${esc(card.reason)}</p>` : ""}` : `<div class="card-field"><span>${esc(nameOf(card))}</span><span>${linkedText(card.summary)}</span></div>`}</div>`;
  return cardHTML({
    title, markdownTitle: !!own, mark: approval ? undefined : markOf(card),
    status: waiting ? "waiting" : card.state === "allowed" || card.state === "always" ? "done" : "ready",
    statusText: waiting ? cardPromptText("permission") : card.save_failed ? t("perm.notSaved") : t(({ allowed: "cards.allowed", always: "cards.always", denied: "cards.denied", expired: "cards.expired", cancelled: "cards.cancelled", pending: "cards.waiting" } as const)[card.state]),
    lead: waiting && reason ? `<p class="card-body cc-state">${esc(reason)}</p>` : "",
    body,
    content: waiting && !descriptor && !payment && (card.message || card.kind === "local_access" || card.source === "routine" || !own) ? details : !waiting || card.message || !(descriptor || payment) ? cardDisclosureHTML(card.id, details) : "",
    actions: actionHTML(card, answerable), cls: "permission-card", ...(quiet ? { hideStatus: true } : {}),
    attrs: ` data-permission-card="${esc(card.id)}" data-card-state="${esc(card.state)}" data-source="${esc(card.source)}" data-kind="${esc(card.kind)}" data-digest="${esc(card.digest)}"${card.source === "routine" ? ` data-offer="${card.task_id}"` : ""}`,
  });
}

function blockedStepHTML(card: PermissionCard, member?: string): string {
  if (waitsForYes(card)) {
    const content = card.service ? [card.summary, card.reason].filter(Boolean).join("\n") : card.reason || card.summary;
    return permissionCardHTML({ ...card, summary: content, reason: null, ...(card.service ? {} : { kind: "local_command" as const, explain: card.summary }) }, true, member);
  }
  const outcome = card.explain || (card.state === "expired" || card.save_failed ? permissionStateText(card) : "");
  return outcome ? `<p class="sys event-line">${esc(`${card.summary} · ${outcome}`)}</p>` : "";
}

const reportPermissions = (turn: AgentTurn, member?: string): string =>
  (turn.task?.routine_permissions ?? []).map(card => blockedStepHTML(card, member)).join("");

export function permissionCardsHTML(turn: AgentTurn, answerable: (id: string) => boolean = () => true, memberName?: string): string {
  return (turn.permissions ?? []).filter(card => card.id !== turn.review?.id && waitsForYes(card)).map(card =>
    permissionCardHTML(card, card.source === "run" || answerable(card.id), memberName, stoppedTurn(turn))).join("") + reportPermissions(turn, memberName);
}

export function settledQuestions(turn: AgentTurn, within: (question: OwnerQuestion) => boolean, replies: readonly { seq: number; at_ms: number }[], memberName?: string): (beforeSeq: number) => string {
  const quiet = stoppedTurn(turn);
  const resolved = (turn.permissions ?? []).filter(card => card.after_seq !== undefined && !waitsForYes(card));
  const pending = turnQuestionOrder((turn.owner_questions ?? [])
    .filter(question => within(question) && question.state !== "asked" && (question.kind === "ask_owner" || question.kind === "show_page")), replies);
  return beforeSeq => {
    const due: string[] = [];
    while (resolved.length && resolved[0]!.after_seq! < beforeSeq) due.push(permissionCardHTML(resolved.shift()!, false, memberName, quiet));
    while (pending.length && pending[0]!.before <= beforeSeq) due.push(ownerQuestionHTML(pending.shift()!.question, quiet));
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
  question.kind === "ask_owner" || question.kind === "show_page" ? !settledByMessage(question)
    : question.state === "asked" && !drawsCard(turn, question.card_id);

export const standsLast = (question: OwnerQuestion): boolean => question.state === "asked" && question.kind === "ask_owner";

export const ownerQuestionsHTML = (turn: AgentTurn, settled?: boolean, apart = false): string => (turn.owner_questions ?? [])
  .filter(question => !(apart && standsLast(question)) && (settled === undefined || (question.state !== "asked") === settled) && showsOwnerQuestion(turn, question)).map(question =>
  question.kind === "ask_owner" || question.kind === "show_page" ? ownerQuestionHTML(question, stoppedTurn(turn)) :
    `<div class="cc-actions" data-owner-question="${esc(question.id)}">` +
      btn(esc(t("common.cancel")), "sm", ' data-owner-answer="cancel"') + `<div role="alert" hidden></div></div>`).join("");
