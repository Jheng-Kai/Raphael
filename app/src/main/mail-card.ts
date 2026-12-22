import { cardDisclosureHTML, cardHTML, cardPromptText, stoppedTurn } from "./card";
import { noticeHTML } from "./missing";
import { NAME, eventLineHTML } from "./event-line";
import { appLogo } from "./app-logos";
import { t } from "./i18n";
import type { MessageKey } from "./i18n/zh-TW";
import { linkedText } from "./message-content";
import { connectionMarkHTML } from "./secret-card";
import { serviceIconOf } from "./service-icons";
import type { AgentTurn, MailDraft, MailDraftCard, MailDraftHanded } from "./types";
import { btn, esc, ico, sel } from "./ui";

const plain = (key: MessageKey): string => (t as (key: MessageKey) => string)(key);

export const MAIL_FIELDS = ["to", "cc", "subject", "body"] as const;
export type MailField = (typeof MAIL_FIELDS)[number];

const ERRORS: Record<string, MessageKey> = {
  no_sender: "mail.noSender",
  invalid_recipient: "mail.errRecipient",
  cc_unsupported: "mail.errCc",
  empty: "mail.errEmpty",
  forbidden: "mail.errForbidden",
  interrupted: "mail.errInterrupted",
};

export interface MailLook {
  memberFace?: (id: number, size?: number) => string;
}

export const mailEditable = (draft: MailDraftCard): boolean => draft.state === "draft" || draft.state === "failed";

export function mailErrorText(draft: MailDraftCard): string {
  if (draft.kind === "slack") {
    if (draft.state === "failed") return t("slack.errFailed");
    if (draft.error === "no_sender") return t("slack.noSender");
    if (draft.error === "forbidden") return t("slack.errForbidden");
    if (draft.error === "empty") return t("slack.errEmpty");
  }
  if (draft.state === "failed") return plain(draft.error === "interrupted" ? "mail.errInterrupted" : "mail.errFailed");
  if (!draft.error) return "";
  return plain(ERRORS[draft.error] ?? "mail.errOther");
}

export function senderMarkHTML(name: string): string {
  return name && (serviceIconOf({ name }) || appLogo(name)) ? connectionMarkHTML(name) : `<span class="mono md" aria-hidden="true">${ico("mail")}</span>`;
}

function recipientsLine(to: string): string {
  const all = to.split(/[,;\s]+/u).filter(Boolean);
  return all.length > 1 ? `${all[0]} +${all.length - 1}` : all[0] ?? "";
}

function fieldRow(draft: MailDraftCard, field: Exclude<MailField, "body">, label: string, editable: boolean): string {
  const id = `${draft.id}-${field}`;
  return `<label class="mail-row" for="${esc(id)}"><span class="mail-k">${esc(label)}</span>` +
    `<input id="${esc(id)}" class="mb-fin mail-in" data-mail-field="${field}" value="${esc(draft[field])}" maxlength="${field === "subject" ? 300 : 1000}"` +
    ` autocomplete="off" spellcheck="false"${field === "subject" || draft.kind === "slack" ? "" : ' inputmode="email" autocapitalize="off"'}${editable ? "" : " disabled"}></label>`;
}

const fromOf = (draft: MailDraftCard): MailDraftCard["senders"][number] | undefined =>
  draft.from.key ? draft.senders.find(sender => sender.key === draft.from.key) : draft.senders[0];

function senderRow(draft: MailDraftCard, editable: boolean): string {
  const choices = draft.senders.map((sender) => ({ value: sender.key, label: sender.name }));
  const from = fromOf(draft);
  const label = draft.kind === "slack" ? t("slack.from") : plain("mail.from");
  const unavailable = draft.kind === "slack" ? t("slack.noSender") : plain("mail.noSender");
  const control = draft.senders.length === 0
    ? `<span class="mail-none">${esc(unavailable)}</span>`
    : sel(from ? choices : [{ value: "", label: unavailable }, ...choices], from?.key ?? "", label, ` data-act="mail-from" data-via="${esc(from?.key ?? draft.from.key)}"${editable ? "" : " disabled"}`);
  return `<div class="mail-row"><span class="mail-k">${esc(label)}</span>${control}</div>`;
}

function editableHTML(draft: MailDraftCard, connecting: boolean): string {
  const editable = mailEditable(draft), sending = draft.state === "sending", failed = draft.state === "failed";
  const uncertain = failed && draft.error === "outcome_unknown";
  const from = fromOf(draft);
  const canSend = editable && !!from;
  const slack = draft.kind === "slack";
  const well = `<div class="card-well"><div class="mail-rows">${senderRow(draft, editable)}${fieldRow(draft, "to", slack ? t("slack.to") : plain("mail.to"), editable)}` +
    (draft.cc ? fieldRow(draft, "cc", plain("mail.cc"), editable) : "") + (slack ? "" : fieldRow(draft, "subject", plain("mail.subject"), editable)) + `</div>` +
    `<textarea class="mb-fin mb-ta mail-body" data-mail-field="body" aria-label="${esc(plain("mail.body"))}" rows="5" maxlength="50000" spellcheck="false"${editable ? "" : " disabled"}>${esc(draft.body)}</textarea></div>`;
  return cardHTML({ title: slack ? t("slack.title") : plain("mail.title"), mark: senderMarkHTML(from?.name ?? draft.from.name), status: failed ? "failed" : sending ? "waiting" : "ready",
    hideStatus: uncertain,
    statusText: failed ? t("cards.sendFailed") : sending ? t("mail.sending") : slack ? t("slack.confirm") : cardPromptText("draft"),
    body: failed && !uncertain ? t("cards.retained") : draft.author_name ? t("mail.handedBy", { p0: draft.author_name }) : undefined,
    content: well + (!from && !connecting ? noticeHTML(slack ? "slack" : "mail", "store") : "") +
      (mailErrorText(draft) ? `<div class="mail-note" role="status" data-mail-error="${esc(draft.error ?? draft.state)}">${esc(mailErrorText(draft))}</div>` : ""),
    actions: sending ? "" : (uncertain ? "" : btn(esc(failed ? t("cards.retry") : plain("mail.send")), "sm pri", ` data-act="mail-send" data-mail="${esc(draft.id)}"${canSend ? "" : " disabled"}`)) +
      btn(esc(plain("mail.discard")), "sm", ` data-act="mail-discard" data-mail="${esc(draft.id)}"`),
    cls: "mail-card", attrs: ` data-draft-kind="${draft.kind ?? "email"}" data-mail-card="${esc(draft.id)}" data-mail-state="${esc(draft.state)}" data-digest="${esc(draft.digest)}" data-version="${draft.version}" data-from="${esc(draft.from.key)}" data-senders="${esc(JSON.stringify(draft.senders))}"`,
  });
}

function settledHTML(draft: MailDraftCard, stopped = false): string {
  const sent = draft.state === "sent";
  if (stopped && !sent) return cardHTML({ title: draft.kind === "slack" ? t("slack.title") : draft.subject || plain("mail.title"), mark: senderMarkHTML(draft.from.name), status: "ready", hideStatus: true,
    cls: "mail-done", attrs: ` data-mail-card="${esc(draft.id)}" data-mail-state="${esc(draft.state)}"` });
  return cardHTML({ title: draft.kind === "slack" ? t("slack.title") : draft.subject || plain("mail.title"), mark: senderMarkHTML(draft.from.name), status: sent ? "done" : "ready",
    statusText: sent ? t("cards.done") : t("mail.discardedShort"),
    content: cardDisclosureHTML(draft.id, `<div class="card-well"><p class="card-body">${esc(sent ? t("mail.sent", { p0: recipientsLine(draft.to) }) : draft.kind === "slack" ? t("slack.discarded") : plain("mail.discarded"))}</p><p class="card-body">${linkedText(draft.subject)}</p><p class="card-body">${linkedText(draft.body)}</p></div>`),
    cls: "mail-done", attrs: ` data-mail-card="${esc(draft.id)}" data-mail-state="${esc(draft.state)}"`,
  });
}

function offerHTML(draft: MailDraftCard, _look: MailLook): string {
  if (!draft.offer || draft.state !== "draft") return "";
  const on = (act: string): string => ` data-act="${act}" data-mail="${esc(draft.id)}"`;
  return cardHTML({ title: t("mail.handover", { p0: draft.offer.name }), status: "waiting", statusText: cardPromptText("handover"), actions:
    btn(esc(plain("mail.handoverYes")), "sm pri", on("mail-handover-yes")) + btn(esc(plain("mail.handoverNo")), "sm", on("mail-handover-no")),
    cls: "mail-offer", attrs: ` data-mail-offer="${esc(draft.id)}"`,
  });
}

export function mailCardHTML(draft: MailDraftCard, look: MailLook = {}, stopped = false, connecting = false): string {
  const over = draft.state === "sent" || draft.state === "discarded";
  return (over ? settledHTML(draft, stopped) : editableHTML(draft, connecting)) + offerHTML(draft, look);
}

export function mailHandedLineHTML(draft: MailDraftHanded, face: string): string {
  return `<div class="conversation-event-line" data-mail-handed="${esc(draft.id)}">` +
    eventLineHTML(t("handoff.forwarded", { p0: NAME }), face, draft.holder_name) + `</div>`;
}

export function mailCardsHTML(turn: AgentTurn, look: MailLook = {}): string {
  const connecting = !!turn.connectors?.some(card => ["pending", "authorizing", "failed"].includes(card.state));
  return (turn.drafts ?? []).filter(draft => turn.scope !== "room" || draft.mode !== "card" || draft.kind !== "slack").map((draft: MailDraft) => (draft.mode === "card" ? mailCardHTML(draft, look, stoppedTurn(turn), connecting) : "")).join("");
}

export function mailHandedLinesHTML(turn: AgentTurn, look: MailLook = {}): string {
  return (turn.scope === "room" ? [] : turn.drafts ?? []).map((draft: MailDraft) =>
    draft.mode === "handed" ? mailHandedLineHTML(draft, look.memberFace?.(draft.holder_id, 18) ?? "") : "").join("");
}

export function readMail(card: Element): { to: string; cc: string; subject: string; body: string; via: string } {
  const value = (field: MailField): string =>
    card.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-mail-field="${field}"]`)?.value ?? "";
  const via = card.querySelector<HTMLElement>('[data-act="mail-from"]')?.dataset.via ?? (card as HTMLElement).dataset.from ?? "";
  return { to: value("to"), cc: value("cc"), subject: value("subject"), body: value("body"), via };
}

export function mailDirty(card: Element): boolean {
  for (const field of card.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-mail-field]")) {
    if (field.value !== field.defaultValue) return true;
  }
  const from = card.querySelector<HTMLElement>('[data-act="mail-from"]');
  return from !== null && from.dataset.via !== (card as HTMLElement).dataset.from;
}

export function carryMail(before: Element, after: Element, active = document.activeElement): () => void {
  const focused: { field: HTMLInputElement | HTMLTextAreaElement; start: number | null; end: number | null }[] = [];
  for (const old of before.querySelectorAll<HTMLElement>("[data-mail-card]")) {
    const id = old.dataset.mailCard ?? "";
    const fresh = [...after.querySelectorAll<HTMLElement>("[data-mail-card]")].find((card) => card.dataset.mailCard === id);
    if (!fresh || fresh.dataset.mailState === undefined || !fresh.querySelector("[data-mail-field]:not([disabled])")) continue;
    for (const field of old.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-mail-field]")) {
      const name = field.dataset.mailField ?? "";
      const next = fresh.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-mail-field="${name}"]`);
      if (!next) continue;
      if (field.value !== field.defaultValue) next.value = field.value;
      if (field === active) focused.push({ field: next, start: field.selectionStart, end: field.selectionEnd });
    }
  }
  return () => {
    for (const item of focused) {
      const field = item.field;
      if (field.disabled) continue;
      field.focus({ preventScroll: true });
      if (item.start !== null && item.end !== null) field.setSelectionRange(Math.min(item.start, field.value.length), Math.min(item.end, field.value.length));
    }
  };
}
