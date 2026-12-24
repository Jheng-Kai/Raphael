import { cardSave } from "./api";
import { cardAttempt, cardFailureReason, cardCloseHTML, cardDisclosureHTML, cardHTML, cardPromptText, stoppedTurn, waitingCloseHTML, waitingOwnerQuestion } from "./card";
import { NAME, eventLineHTML } from "./event-line";
import { t } from "./i18n";
import type { MessageKey } from "./i18n/zh-TW";
import { syncQuestionCard } from "./owner-question-sync";
import { SERVICE_ICONS, type MonoIconId, brandStyle, hasLogo, serviceIconOf, serviceIconSVG, serviceLogoHTML } from "./service-icons";
import { appLogo } from "./app-logos";
import { entryMark, genericMark } from "./service-mark";
import type { AgentTurn, OwnerQuestion, SecretCard } from "./types";
import { btn, esc, ico, revealButton } from "./ui";

const FAILURES: Record<string, MessageKey> = {
  invalid: "card.keyInvalid",
  vault: "card.keyVault",
  gone: "card.keyGone",
};

const plain = (key: MessageKey): string => (t as (key: MessageKey) => string)(key);

export function connectionMarkHTML(name: string, inline = false): string {
  const id = serviceIconOf({ name });
  if (id && hasLogo(id)) return `<span class="mono md logo-art">${serviceLogoHTML(id)}</span>`;
  if (id && id in SERVICE_ICONS) {
    const mono = id as MonoIconId;
    return `<span class="mono md logo-mono"${brandStyle(mono)}>${serviceIconSVG(mono)}</span>`;
  }
  const picture = entryMark({ name, logo: appLogo(name) }, "md");
  if (picture) return picture;
  return inline ? ico("app") : genericMark("md");
}

export const secretNeedsInput = (card: SecretCard): boolean => card.state === "pending" || (card.state === "failed" && card.error !== "gone");

export function secretStateText(card: SecretCard): string {
  switch (card.state) {
    case "pending": return card.login ? t("card.loginHint") : card.secret;
    case "failed": return plain(FAILURES[card.error ?? ""] ?? "card.keyVault");
    case "saved": return plain(card.error ? "card.keyNotResumed" : "card.keySaved");
    case "resuming": return plain("card.keyResuming");
    case "resumed": return plain("card.keyResumed");
    case "expired": return plain("card.expired");
    default: return plain("card.stopped");
  }
}

function actionHTML(card: SecretCard): string {
  const on = (act: string): string => ` data-act="${act}" data-card="${esc(card.id)}"`;
  if (secretNeedsInput(card)) {
    const label = card.platform ? `${card.name} ${t("msg.tg.token")}` : card.key ? card.name : `${card.name} ${card.secret}`;
    if (card.login) return `<div class="sc-form sc-login"><label><span>${esc(t("card.loginUser"))}</span><span class="field sc-field"><input data-login-user="${esc(card.id)}" autocomplete="off" spellcheck="false"></span></label>` +
      `<label><span>${esc(t("card.loginPassword"))}</span><span class="field sc-field"><input type="password" data-secret-input="${esc(card.id)}" autocomplete="off" spellcheck="false" autocapitalize="off">${revealButton()}</span></label>` +
      btn(esc(t("card.keySave")), "sm pri", `${on("card-save")} disabled`) + `</div>`;
    return `<div class="sc-form"><label class="field sc-field">` +
      `<input type="password" data-secret-input="${esc(card.id)}" placeholder="${esc(card.login ? t("card.loginPassword") : card.platform ? t("msg.tg.tokenHint") : t("card.keyField"))}" aria-label="${esc(label)}" ` +
      `autocomplete="off" spellcheck="false" autocapitalize="off">${revealButton()}</label>` +
      btn(esc(t("card.keySave")), "sm pri", `${on("card-save")} disabled`) + `</div>`;
  }
  if (card.state === "saved" && card.error) return btn(esc(t("card.retry")), "sm pri", on("card-resume"));
  return "";
}

function secretStatus(card: SecretCard, failed: boolean) {
  if (card.state === "expired" && !card.error) return { status: "ready", statusText: t("cards.expired") } as const;
  if (failed) return { status: "failed", statusText: t("cards.failed") } as const;
  if (secretNeedsInput(card)) return { status: "waiting", statusText: cardPromptText("key") } as const;
  if (card.state === "resuming") return { status: "waiting", statusText: t("cards.needsYou") } as const;
  return { status: "done", statusText: t("cards.done") } as const;
}

const SLACK_SCOPES = ["im:read", "im:history", "chat:write", "files:read", "files:write"] as const;
function botCardHTML(card: SecretCard & { platform: "telegram" | "slack" | "discord" }, close: string | undefined): string {
  const active = secretNeedsInput(card), resume = card.state === "saved" && !!card.error;
  const failed = card.state === "failed" ? plain(card.error === "offline" ? "cards.botOffline" : card.error === "invalid" ? "cards.botInvalid" : (FAILURES[card.error ?? ""] ?? "card.keyVault")) : "";
  const make = btn(`<span>${esc(t(card.platform === "telegram" ? "cards.botFather" : "msg.createBot"))}</span>${ico("link")}`, "sm", ` data-act="bot-link" data-platform="${card.platform}"`);
  return cardHTML({ title: active ? t("cards.botTitle", { p0: card.name }) : card.name, mark: connectionMarkHTML(card.name),
    ...secretStatus(card, !!failed || resume),
    failure: resume ? secretStateText(card) : failed,
    actions: resume ? actionHTML(card) : "",
    body: active && !failed ? plain(card.platform === "telegram" ? "cards.botHowTelegram" : card.platform === "slack" ? "cards.botHowSlack" : "cards.botHowDiscord") : undefined,
    content: active ? (card.platform === "slack" ? `<p class="card-body card-well bot-scopes">${SLACK_SCOPES.map((scope) => `<code>${scope}</code>`).join(" ")}</p>` : "") + `<div class="card-actions-inline">${make}</div>` + actionHTML(card) + `<p class="card-shield">${ico("lock")}<span>${esc(t("cards.vault"))}</span></p>` : "",
    close, statusInHeading: !!close || !!card.error,
    cls: "secret-card service-card bot-card", attrs: ` data-secret-card="${esc(card.id)}" data-card-state="${esc(card.state)}" data-platform="${card.platform}"${card.error ? ` data-card-error="${esc(card.error)}"` : ""}`,
  });
}

function keyCardHTML(card: SecretCard, close: string | undefined): string {
  const active = secretNeedsInput(card), action = actionHTML(card);
  return cardHTML({ title: active ? (card.purpose ? t("cards.keyTitleFor", { p0: card.purpose }) : t("cards.keyTitle")) : card.name,
    ...secretStatus(card, card.state === "failed" || !!card.error),
    failure: card.error || card.state === "failed" ? secretStateText(card) : undefined,
    body: active || card.error ? undefined : card.purpose,
    content: active ? `<div class="key-context"><code class="key-name" translate="no">${esc(card.name)}</code>${card.purpose ? "" : `<p class="card-body cc-state">${esc(t("cards.keyWhy"))}</p>`}</div>` +
      action + `<p class="card-shield"><span>${esc(t("cards.vault"))}</span></p>` : card.error ? "" : cardDisclosureHTML(`key-${card.id}`, `<p class="card-body">${esc(secretStateText(card))}</p>`),
    actions: active ? "" : action, close, statusInHeading: !!close,
    cls: "secret-card key-card", attrs: ` data-secret-card="${esc(card.id)}" data-card-state="${esc(card.state)}" data-key-card=""${card.error ? ` data-card-error="${esc(card.error)}"` : ""}`,
  });
}

export function secretCardHTML(card: SecretCard, canCancelTurn = false, waiting?: OwnerQuestion, stopped = false): string {
  if (stopped && card.state === "cancelled") return cardHTML({ title: card.name, mark: card.key ? undefined : connectionMarkHTML(card.name), status: "ready", hideStatus: true,
    cls: `secret-card${card.key ? " key-card" : " service-card"}`, attrs: ` data-secret-card="${esc(card.id)}" data-card-state="cancelled"` });
  if (card.state === "cancelled" && card.error === "skipped") return cardHTML({ title: card.name, mark: card.key ? undefined : connectionMarkHTML(card.name),
    status: "ready", statusText: t("ownerQuestion.left"), cls: `secret-card${card.key ? " key-card" : " service-card"}`,
    attrs: ` data-secret-card="${esc(card.id)}" data-card-state="cancelled" data-card-error="skipped"` });
  const close = canCancelTurn && secretNeedsInput(card) ? waitingCloseHTML(' data-act="cancel-secret-turn"')
    : waiting || secretNeedsInput(card) ? cardCloseHTML(card.id) : undefined;
  if (card.platform) return botCardHTML(card as SecretCard & { platform: "telegram" | "slack" | "discord" }, close);
  if (card.key) return keyCardHTML(card, close);
  const active = secretNeedsInput(card), action = actionHTML(card);
  return cardHTML({ title: active ? t("cards.connect", { p0: card.name }) : card.name, mark: connectionMarkHTML(card.name),
    ...secretStatus(card, card.state === "failed" || !!card.error),
    failure: card.error || card.state === "failed" ? secretStateText(card) : undefined,
    body: active && card.state !== "failed" ? t("cards.keyWhy") : undefined,
    content: active ? action + `<p class="card-shield">${ico("lock")}<span>${esc(t("cards.vault"))}</span></p>` + cardDisclosureHTML(`key-${card.id}`, `<div class="card-well card-body" data-secret-guide="${esc(card.name)}">${esc(card.login ? t("card.loginHint") : card.secret)}</div>`, t("setup.where")) : card.error ? "" : cardDisclosureHTML(`key-${card.id}`, `<p class="card-body">${esc(secretStateText(card))}</p>`),
    actions: active ? "" : action, close, statusInHeading: !!close || !!card.error,
    cls: "secret-card service-card", attrs: ` data-secret-card="${esc(card.id)}" data-card-state="${esc(card.state)}"${card.error ? ` data-card-error="${esc(card.error)}"` : ""}`,
  });
}

export function secretCardsHTML(turn: AgentTurn, canCancelTurn = false): string {
  return (turn.secrets ?? []).map(card => secretCardHTML(card, canCancelTurn, waitingOwnerQuestion(turn, card.id), stoppedTurn(turn))).join("");
}

export function secretResumedLineHTML(turn: AgentTurn): string {
  const names = turn.resumed_secrets ?? [];
  if (!names.length) return "";
  return `<div class="conversation-event-line" data-resumed="${esc(turn.id)}">` +
    eventLineHTML(t("card.keyResumedLine", { p0: NAME }), connectionMarkHTML(names[0], true), names.join(" · ")) + `</div>`;
}

const secretFields = "input[data-secret-input], input[data-login-user]";

export function syncSecretSave(target: Element): void {
  const card = target.closest(".secret-card");
  const save = card?.querySelector<HTMLButtonElement>('[data-act="card-save"]');
  if (card && save) save.disabled = [...card.querySelectorAll<HTMLInputElement>(secretFields)].some(input => input.readOnly || !input.value.trim());
}

export async function saveSecret(thread: HTMLElement, button: HTMLElement): Promise<void> {
  const id = button.dataset.card;
  const card = button.closest(".secret-card");
  if (!id || !card) return;
  const inputs = [...card.querySelectorAll<HTMLInputElement>(secretFields)];
  const field = card.querySelector<HTMLInputElement>("[data-secret-input]");
  if (!field || inputs.some(input => input.readOnly || !input.value.trim())) return;
  const user = card.querySelector<HTMLInputElement>("[data-login-user]");
  const value = user ? JSON.stringify({ username: user.value, password: field.value }) : field.value;
  const failed = cardAttempt(thread, button, current => {
    current.closest(".secret-card")?.querySelector<HTMLInputElement>("input")?.focus();
    current.click();
  });
  for (const input of inputs) input.readOnly = true;
  syncSecretSave(button);
  let saved = false;
  try {
    const result = await cardSave(id, value);
    saved = result.saved;
    if (!saved) failed(result.card.state === "failed" ? secretStateText(result.card) : undefined);
  } catch (error) {
    failed(cardFailureReason(error));
  } finally {
    const current = thread.querySelector(`[data-secret-card="${CSS.escape(id)}"]`);
    for (const input of current?.querySelectorAll<HTMLInputElement>(secretFields) ?? []) {
      if (saved) input.value = "";
      input.readOnly = false;
    }
    if (current) syncSecretSave(current);
  }
}

export function carryTyped(before: Element, after: Element, active = document.activeElement): () => void {
  for (const guide of before.querySelectorAll<HTMLElement>("[data-secret-guide]:has([data-secret-guide-open])")) {
    const id = guide.closest<HTMLElement>("[data-secret-card]")?.dataset.secretCard;
    const next = id && after.querySelector<HTMLElement>(`[data-secret-card="${CSS.escape(id)}"] [data-secret-guide]`);
    if (next && next.dataset.secretGuide === guide.dataset.secretGuide) next.replaceWith(guide);
  }
  for (const old of before.querySelectorAll<HTMLButtonElement>("[data-card-disclosure][aria-expanded=true]")) {
    const fresh = [...after.querySelectorAll<HTMLButtonElement>("[data-card-disclosure]")].find(button => button.getAttribute("aria-controls") === old.getAttribute("aria-controls"));
    const detail = fresh?.parentElement?.querySelector<HTMLElement>(".card-detail");
    if (fresh && detail) { fresh.setAttribute("aria-expanded", "true"); fresh.dataset.closedLabel = old.dataset.closedLabel; fresh.innerHTML = old.innerHTML; detail.hidden = false; }
  }
  const kept: { id: string; value: string; readOnly: boolean; focused: boolean; start: number | null; end: number | null }[] = [];
  const focus: { field: HTMLInputElement | HTMLTextAreaElement; start: number | null; end: number | null }[] = [];
  const resized: HTMLTextAreaElement[] = [];
  for (const oldCard of before.querySelectorAll<HTMLElement>("[data-mcp-proposal]")) {
    const freshCard = [...after.querySelectorAll<HTMLElement>("[data-mcp-proposal]")].find(card =>
      card.dataset.mcpProposal === oldCard.dataset.mcpProposal && card.dataset.mcpRevision === oldCard.dataset.mcpRevision);
    if (!freshCard) continue;
    for (const old of oldCard.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-mcp-field]")) {
      const fresh = [...freshCard.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-mcp-field]")].find(field => field.dataset.mcpField === old.dataset.mcpField);
      if (!fresh || fresh.readOnly) continue;
      fresh.value = old.value;
      if (fresh instanceof HTMLTextAreaElement) resized.push(fresh);
      if (old === active) focus.push({ field: fresh, start: old.selectionStart, end: old.selectionEnd });
    }
  }
  for (const old of before.querySelectorAll<HTMLElement>('[data-owner-question] .question-choice[aria-current="true"]')) {
    const id = old.closest<HTMLElement>("[data-owner-question]")!.dataset.ownerQuestion;
    const fresh = [...after.querySelectorAll<HTMLElement>("[data-owner-question] .question-choice:not([role])")].find(row =>
      row.dataset.ownerOption === old.dataset.ownerOption && row.dataset.ownerSkip === old.dataset.ownerSkip && row.closest<HTMLElement>("[data-owner-question]")!.dataset.ownerQuestion === id);
    fresh?.setAttribute("aria-current", "true");
  }
  for (const old of before.querySelectorAll<HTMLElement>('[data-owner-question][data-card-state=asked] [data-owner-option][aria-checked="true"]')) {
    const id = old.closest<HTMLElement>("[data-owner-question]")!.dataset.ownerQuestion;
    const fresh = [...after.querySelectorAll<HTMLElement>("[data-owner-question] [data-owner-option]")].find(row =>
      row.dataset.ownerOption === old.dataset.ownerOption && row.closest<HTMLElement>("[data-owner-question]")!.dataset.ownerQuestion === id);
    if (fresh) { fresh.setAttribute("aria-checked", "true"); syncQuestionCard(fresh.closest("[data-owner-question]")!); }
  }
  const fields = "input[data-secret-input], input[data-login-user], [data-owner-answer-input]";
  const identity = (input: HTMLInputElement | HTMLTextAreaElement): string => input.dataset.loginUser ? `login:${input.dataset.loginUser}` : input.dataset.secretInput ?? input.dataset.ownerAnswerInput ?? "";
  for (const old of before.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(fields)) {
    if (!old.value) continue;
    kept.push({ id: identity(old), value: old.value, readOnly: old.readOnly, focused: old === active, start: old.selectionStart, end: old.selectionEnd });
  }
  for (const item of kept) {
    const fresh = [...after.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(fields)].find(input => identity(input) === item.id);
    if (!fresh) continue;
    fresh.value = item.value;
    if (fresh.matches(secretFields)) {
      fresh.readOnly = item.readOnly;
      syncSecretSave(fresh);
    }
    const question = fresh.closest("[data-owner-question]");
    if (question) syncQuestionCard(question);
    if (fresh instanceof HTMLTextAreaElement) resized.push(fresh);
    if (item.focused) focus.push({ field: fresh, start: item.start, end: item.end });
  }
  return () => {
    for (const field of resized) { field.style.height = "auto"; field.style.height = `${field.scrollHeight}px`; }
    for (const item of focus) {
      item.field.focus({ preventScroll: true });
      if (item.start !== null && item.end !== null) item.field.setSelectionRange(item.start, item.end);
    }
  };
}
