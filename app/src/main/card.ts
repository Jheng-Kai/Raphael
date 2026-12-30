import "./card.css";
import { core } from "./api";
import { describeError } from "./format";
import { t } from "./i18n";
import { btn, copyButton, esc, headerCloseButton, ico, toaster } from "./ui";
import { inlineMarkdownHTML, linkedText } from "./message-content";
import type { AgentTurn, OwnerQuestion } from "./types";

export const stoppedTurn = (turn: AgentTurn): boolean => turn.status === "cancelled" || turn.task?.state === "cancelled";

export type CardStatus = "waiting" | "ready" | "done" | "failed";
const CARD_PROMPTS = { key: "cards.inputWaiting", question: null, handover: "cards.answerWaiting", computer: "cards.needsYou", permission: "cards.waiting", draft: "cards.mailReady", connect: "cards.needsYou" } as const;
export const cardPromptText = (kind: keyof typeof CARD_PROMPTS): string | undefined => CARD_PROMPTS[kind] ? t(CARD_PROMPTS[kind]) : undefined;
export interface CardOptions {
  title: string;
  markdownTitle?: boolean;
  header?: string;
  status: CardStatus;
  statusText?: string;
  hideStatus?: boolean;
  mark?: string;
  lead?: string;
  body?: string;
  failure?: string;
  content?: string;
  actions?: string;
  close?: string;
  statusInHeading?: boolean;
  cls?: string;
  attrs?: string;
}

export function cardStatusHTML(status: CardStatus, text?: string): string {
  return `<span class="card-status is-${status}" role="status"><i aria-hidden="true"></i><span data-card-status-text>${esc(text ?? t(({waiting: "cards.waiting", ready: "cards.ready", done: "cards.done", failed: "cards.failed"} as const)[status]))}</span></span>`;
}

export const failedClose = (): string => headerCloseButton(t("common.close"), " data-card-failed-close", "card-close");

export const waitingOwnerQuestion = (turn: AgentTurn, cardId: string): OwnerQuestion | undefined =>
  turn.owner_questions?.find(question => question.state === "asked" && question.card_id === cardId && question.kind !== "ask_owner" && question.kind !== "show_page");

export const waitingCloseHTML = (attrs: string, label = t("common.cancel")): string => headerCloseButton(label, attrs, "card-close");

export const cardCloseHTML = (id: string): string => waitingCloseHTML(` data-card-close="${esc(id)}"`);

export function cardHTML(card: CardOptions): string {
  const actions = card.actions ?? "";
  const close = card.close ?? (card.status === "failed" ? failedClose() : "");
  const status = card.hideStatus ? "" : cardStatusHTML(card.status, card.statusText);
  const inHeading = card.statusInHeading || !!close && /\bservice-card\b/.test(card.cls ?? "");
  return `<section class="conversation-card connector-card ${card.cls ?? ""}"${card.attrs ?? ""} role="group" aria-label="${esc(card.title)}">` +
    (card.header ?? `<header class="card-head"><div class="card-heading">${card.mark ?? ""}<b class="card-title cc-name">${card.markdownTitle ? inlineMarkdownHTML(card.title) : esc(card.title)}</b>${inHeading ? status : ""}</div>` +
    (inHeading ? "" : status) + close + `</header>`) +
    (card.failure ? `<p class="card-body cc-state card-failure-note" role="alert">${esc(card.failure)}</p>` : "") + (card.lead ?? "") +
    (card.body ? `<p class="card-body cc-state">${linkedText(card.body)}</p>` : "") +
    (card.content ?? "") + (actions ? `<footer class="card-actions cc-actions">${actions}</footer>` : "") + `</section>`;
}

export function cardToggleHTML(id: string, { label = t("cards.show"), openLabel, expanded = false, hidden = false }: {
  label?: string; openLabel?: string; expanded?: boolean; hidden?: boolean;
} = {}): string {
  const open = openLabel ? ` data-open-label="${esc(openLabel)}"` : "";
  return btn(`${ico("right")}<span>${esc(label)}</span>`, "card-disclosure-toggle", ` data-card-disclosure${hidden ? " hidden" : ""} aria-expanded="${expanded}" aria-controls="card-detail-${esc(id)}"${open}`);
}

export function cardDisclosureHTML(id: string, content: string, label = t("cards.show"), openLabel?: string, expanded = false): string {
  if (!content.trim()) return "";
  return `<div class="card-disclosure">${cardToggleHTML(id, { label, openLabel, expanded })}<div class="card-detail" id="card-detail-${esc(id)}"${expanded ? "" : " hidden"}>${content}</div></div>`;
}

export function showDisclosure(button: HTMLElement, open: boolean): void {
  const detail = button.parentElement?.querySelector<HTMLElement>(":scope > .card-detail");
  if (detail) detail.hidden = !open;
  button.setAttribute("aria-expanded", String(open));
  if (open) button.hidden = false;
  const label = button.classList.contains("card-disclosure-toggle") && button.querySelector("span");
  if (label) {
    if (open) button.dataset.closedLabel ??= label.textContent ?? t("cards.show");
    label.textContent = open ? button.dataset.openLabel ?? t("cards.hide") : button.dataset.closedLabel ?? t("cards.show");
  }
}

if (typeof document !== "undefined") document.addEventListener("click", event => {
  const copy = (event.target as Element).closest<HTMLButtonElement>("[data-copy-command]");
  if (copy) { void copyButton(copy, copy.parentElement!.querySelector("pre")!.textContent ?? ""); return; }
  const closing = (event.target as Element).closest<HTMLButtonElement>("[data-card-close]");
  if (closing) {
    if (closing.disabled) return;
    closing.disabled = true;
    void core("integrations.card_close", { id: closing.dataset.cardClose }).catch(error => { closing.disabled = false; toaster.info(describeError(error)); });
    return;
  }
  const close = (event.target as Element).closest("[data-card-failed-close]");
  if (close) { const card = close.closest<HTMLElement>(".conversation-card"); if (card) card.hidden = true; return; }
  const button = (event.target as Element).closest<HTMLButtonElement>("[data-card-disclosure]");
  if (!button) return;
  showDisclosure(button, button.getAttribute("aria-expanded") !== "true");
});

export function cardFailureReason(error: unknown): string | undefined {
  const message = describeError(error);
  return message === t("missing.unknown") ? undefined : message;
}

const CARD_KEYS = ["permissionCard", "ownerQuestion", "connector", "secretCard", "mailCard", "mailOffer", "mcpProposal", "computerCard", "desktopWork", "pairingCard", "templateCardId"] as const;
const CONTROL_KEYS = ["act", "ownerOption", "ownerSkip", "ownerAnswer", "mcpOperation", "mcpChoice", "rz", "member", "bgq", "inlineSubmit", "dlg", "secretGuideOpen"] as const;

export function cardKey(card: HTMLElement): string | undefined {
  const step = card.closest<HTMLElement>("[data-rz-key]")?.dataset.rzKey;
  const question = card.closest<HTMLElement>("[data-bgq-card]")?.dataset.bgqCard;
  const kind = CARD_KEYS.find(key => card.dataset[key] !== undefined);
  if (kind || step || question) return JSON.stringify([step, question, kind, kind && card.dataset[kind]]);
  const close = card.querySelector<HTMLElement>(":scope > .card-head .card-close")?.dataset.cardClose;
  if (close) return JSON.stringify(["close", close]);
  const line = card.closest<HTMLElement>("[data-key]");
  if (line) return JSON.stringify(["line", line.dataset.key, [...line.querySelectorAll(".conversation-card")].indexOf(card)]);
}

interface Failure {
  control: [string, string][];
  message?: string;
  retry?: (current: HTMLElement) => void;
}

const failures = new WeakMap<Element, Map<string, Failure>>();
const displayed = new WeakMap<Element, Failure>();

function currentControl(card: HTMLElement, failure: Pick<Failure, "control">): HTMLElement | undefined {
  if (!failure.control.length) return card;
  return [...card.querySelectorAll<HTMLButtonElement>("button")].find(button =>
    failure.control.every(([name, value]) => button.dataset[name] === value));
}

interface Hold {
  control: Failure["control"];
  disabled: Set<HTMLButtonElement | HTMLTextAreaElement>;
}

const holds = new WeakMap<Element, Map<string, Hold>>();
const HELD = "button:not(.card-close, [data-card-disclosure]), [data-owner-answer-input]";
const cardRoot = (host: Element, button: Element): Element => button.closest(".thread, .bgq-list, .rz-pane") ?? host;
const cardsIn = (root: Element): Map<string | undefined, HTMLElement> =>
  new Map([...root.querySelectorAll<HTMLElement>(".conversation-card, [data-owner-question]")].map(card => [cardKey(card), card]));
const controlOf = (button: HTMLElement): Failure["control"] =>
  CONTROL_KEYS.flatMap(name => button.dataset[name] === undefined ? [] : [[name, button.dataset[name]]]);

export function watchCardAnswers(scroll: HTMLElement, answer: (card: HTMLElement) => void, signal: AbortSignal): void {
  const stage = scroll.parentElement?.matches(".ra-stage, .room-side-thread") ? scroll.parentElement : scroll;
  stage.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("button");
    const card = button?.closest<HTMLElement>(".conversation-card, [data-owner-question]");
    if (!card || !button || button.disabled || card.closest("[hidden]")) return;
    if (!scroll.contains(card) && !card.closest(".ra-dock, .room-thread-dock")) return;
    if (button.matches('[role="checkbox"], [data-card-disclosure], [data-act="card-settings"], [data-act="card-setup"], [data-act="template-view"]')) return;
    if (button.matches(".card-close") && card.querySelector(":scope > .card-failure")) return;
    if (button.matches(".card-actions button, .card-close, [data-owner-option], [data-owner-skip], [data-owner-answer], [data-act][data-card], [data-card-desktop], [data-card-retry], [data-rz=assign], [data-mcp-operation]")) answer(card);
  }, { capture: true, signal });
}

export function holdCard(host: Element, button: HTMLElement): () => void {
  const root = cardRoot(host, button);
  const card = button.closest<HTMLElement>(".conversation-card, [data-owner-question]");
  const key = card && cardKey(card), control = controlOf(button);
  if (!key || !control.length) return () => {};
  const waiting = holds.get(root) ?? new Map<string, Hold>();
  holds.set(root, waiting);
  const hold: Hold = { control, disabled: waiting.get(key)?.disabled ?? new Set() };
  const taken = new Set([...hold.disabled].map(nameOf));
  waiting.set(key, hold);
  return () => {
    if (waiting.get(key) !== hold) return;
    const pressed = new Map([...card.querySelectorAll<HTMLButtonElement | HTMLTextAreaElement>(HELD)].map(each => [nameOf(each), each.disabled]));
    hold.disabled.forEach(each => { each.disabled = !taken.has(nameOf(each)) && (pressed.get(nameOf(each)) ?? false); });
    waiting.delete(key);
  };
}

const nameOf = (control: HTMLElement): string => JSON.stringify([control.tagName, controlOf(control)]);

function release(waiting: Map<string, Hold> | undefined, key: string): void {
  waiting?.get(key)?.disabled.forEach(each => { each.disabled = false; });
  waiting?.delete(key);
}

function keepHeld(root: Element): void {
  const waiting = holds.get(root);
  if (!waiting?.size) return;
  const cards = cardsIn(root);
  for (const [key, hold] of waiting) {
    const card = cards.get(key);
    const pressed = card && currentControl(card, hold);
    if (!pressed) continue;
    markSent(card, pressed);
    for (const each of card.querySelectorAll<HTMLButtonElement | HTMLTextAreaElement>(HELD)) {
      if (each.disabled) continue;
      each.disabled = true;
      hold.disabled.add(each);
    }
  }
}

export function markSent(card: Element, control?: Element | null): void {
  card.querySelectorAll(".question-choice[aria-current]").forEach(choice => choice.removeAttribute("aria-current"));
  if (control?.matches(".question-choice:not([role])")) control.setAttribute("aria-current", "true");
}

export function carryCardFailures(root: Element): void {
  keepHeld(root);
  const pending = failures.get(root);
  if (!pending?.size) return;
  const cards = cardsIn(root);
  for (const [key, failure] of pending) {
    const card = cards.get(key);
    const pressed = card && currentControl(card, failure);
    if (!card || card.matches(".mail-done") || !pressed) {
      pending.delete(key);
      continue;
    }
    markSent(card, pressed);
    if (displayed.get(card) === failure) continue;
    displayed.set(card, failure);
    const forget = (): void => { if (pending.get(key) === failure) pending.delete(key); };
    cardFailure(card, () => {
      if (pending.get(key) !== failure || !root.contains(card)) return;
      const control = currentControl(card, failure);
      forget();
      if (!control) return;
      if (failure.retry) failure.retry(control);
      else control.click();
    }, () => { forget(); markSent(card); }, failure.message, pressed === card ? undefined : pressed);
  }
}

function focusAgain(root: Element, pressed: HTMLElement, key: string | undefined, control: Failure["control"]): void {
  if (document.activeElement && document.activeElement !== document.body) return;
  const card = key ? [...root.querySelectorAll<HTMLElement>(".conversation-card, [data-owner-question]")].find(item => cardKey(item) === key) : undefined;
  const current = pressed.isConnected ? pressed : card && currentControl(card, { control });
  const target = current?.closest("[hidden]") ? card?.querySelector<HTMLElement>("[data-card-retry]") : current;
  target?.focus({ preventScroll: true });
}

export function cardAttempt(host: Element, button: HTMLElement, retry?: Failure["retry"]): (message?: string) => boolean {
  const root = cardRoot(host, button);
  const card = button.closest<HTMLElement>(".conversation-card, [data-owner-question]");
  const key = card && cardKey(card);
  const control = controlOf(button);
  if (card && key && failures.get(root)?.delete(key)) clearFailures.get(card)?.();
  if (card) markSent(card, button);
  const focused = document.activeElement === button;
  return message => {
    if (focused) setTimeout(() => focusAgain(root, button, key || undefined, control));
    if (!key) return false;
    release(holds.get(root), key);
    const pending = failures.get(root) ?? new Map<string, Failure>();
    failures.set(root, pending);
    pending.set(key, { control, retry, message });
    carryCardFailures(root);
    return pending.has(key);
  };
}

function nameDismiss(button: HTMLElement): () => void {
  const original = ["aria-label", "title"].map(key => [key, button.getAttribute(key)] as const);
  for (const [key] of original) button.setAttribute(key, t("common.close"));
  return () => {
    for (const [key, value] of original) {
      if (value === null) button.removeAttribute(key); else button.setAttribute(key, value);
    }
  };
}

const clearFailures = new WeakMap<Element, () => void>();

export function liftCardFailure(card: Element): void {
  clearFailures.get(card)?.();
  displayed.delete(card);
}

export function cardFailure(card: Element | null, retry: () => void, dismiss?: () => void, message?: string | null, control?: Element): boolean {
  if (!card) return false;
  clearFailures.get(card)?.();
  let failure = card.querySelector<HTMLElement>(":scope > .card-failure");
  if (!failure) { failure = document.createElement("div"); failure.className = "card-failure"; card.append(failure); }
  const original = [...card.querySelectorAll<HTMLElement>(":scope > .card-actions:not([hidden])")];
  original.forEach(footer => { footer.hidden = true; });
  const inPlace = !!control && card.contains(control) && !control.closest(".card-close") && !control.parentElement?.closest("[hidden]");
  const status = card.querySelector(".card-status");
  const prior = status?.outerHTML;
  failure.toggleAttribute("data-waiting", !!status?.classList.contains("is-waiting"));
  const head = card.querySelector<HTMLElement>(":scope > .card-head");
  let dismissButton = head?.querySelector<HTMLElement>(".card-close") ?? null;
  const added = !dismissButton;
  const restoreName = dismissButton && nameDismiss(dismissButton);
  const previous = card.querySelector(":scope > .card-failure-note");
  let note: HTMLElement | null = null;
  if (message !== null) {
    note = document.createElement("p");
    note.className = "card-body cc-state card-failure-note";
    note.setAttribute("role", "alert");
    note.textContent = message ?? previous?.textContent ?? t(status ? "cards.tryAgain" : "cards.retained");
    if (previous) previous.replaceWith(note);
    else if (head) head.after(note);
    else card.prepend(note);
  }
  let moved: Element | null = null;
  const clear = (): void => {
    clearFailures.delete(card);
    retryButton?.removeEventListener("click", onRetry);
    dismissButton?.removeEventListener("click", onDismiss);
    if (previous) note?.replaceWith(previous); else note?.remove();
    failure.remove();
    restoreName?.();
    if (added) dismissButton?.remove();
    if (moved) head!.append(card.querySelector(".card-status")!);
    original.forEach(footer => { footer.hidden = false; });
    const pill = card.querySelector(".card-status");
    if (prior && pill) pill.outerHTML = prior;
  };
  const onRetry = (): void => { clear(); retry(); };
  const onDismiss = (event: Event): void => { event.stopPropagation(); clear(); dismiss?.(); };
  clearFailures.set(card, clear);
  if (status && !status.classList.contains("is-failed")) status.outerHTML = cardStatusHTML("failed", t("cards.failed"));
  failure.innerHTML = inPlace ? "" : `<div class="card-actions">${btn(esc(t("cards.retry")), "sm pri", " data-card-retry")}</div>`;
  if (head && !dismissButton) {
    head.insertAdjacentHTML("beforeend", headerCloseButton(t("common.close"), " data-card-dismiss", "card-close"));
    dismissButton = head.querySelector<HTMLElement>("[data-card-dismiss]");
    moved = card.matches(".service-card") && !card.closest(".composer-failure") ? head.querySelector(":scope > .card-status") : null;
    if (moved) head.querySelector(":scope > .card-heading")!.append(moved);
  }
  const retryButton = failure.querySelector("[data-card-retry]")!;
  retryButton?.addEventListener("click", onRetry);
  dismissButton?.addEventListener("click", onDismiss);
  return true;
}
