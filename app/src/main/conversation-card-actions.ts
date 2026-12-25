import * as api from "./api";
import { mountInlineConnectionSetup } from "./connection-setup";
import { cardAttempt, cardFailureReason, holdCard } from "./card";
import { chatCardAction } from "./chat-cards";
import { describeError } from "./format";
import { t } from "./i18n";
import { mountMailActions } from "./mail-actions";
import { saveSecret, syncSecretSave } from "./secret-card";
import { toaster } from "./ui";


async function answerRunPermission(thread: HTMLElement, act: HTMLButtonElement): Promise<void> {
  const card = act.closest<HTMLElement>(".permission-card"), failed = cardAttempt(thread, act), answered = holdCard(thread, act);
  const buttons = [...(card?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
  const choice = act.dataset.act === "perm-deny" ? "deny" : act.dataset.act === "perm-always" ? "always" : "allow";
  for (const button of buttons) button.disabled = true;
  try {
    await api.permissionAnswer(choice, act.dataset.card ?? "", card?.dataset.digest ?? "");
  } catch (error) {
    if (!failed(cardFailureReason(error))) toaster.info(describeError(error));
    for (const button of buttons) button.disabled = false;
  } finally {
    answered();
  }
}

export function mountConversationCardActions(thread: HTMLElement, manageConnections: () => void): void {
  mountInlineConnectionSetup(thread, async (id, fields) => {
    const result = await api.cardConnect(id, fields);
    return { connected: result.started || !["pending", "failed", "cancelled"].includes(result.card.state), error: result.card.error ?? undefined };
  });
  mountMailActions(thread, error => toaster.info(describeError(error)), text => toaster.info(text));
  const fieldsChanged = (event: Event): void => {
    const input = (event.target as Element).closest<HTMLInputElement>("input[data-secret-input], input[data-login-user]");
    if (input) syncSecretSave(input);
  };
  thread.addEventListener("input", fieldsChanged);
  thread.addEventListener("keydown", event => {
    const field = (event.target as Element).closest<HTMLInputElement>("input[data-secret-input]");
    if (!field || event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    const save = field.closest(".secret-card")?.querySelector<HTMLButtonElement>('[data-act="card-save"]');
    if (save && !save.disabled) save.click();
  });
  thread.addEventListener("click", event => {
    const target = event.target as Element;
    const shared = target.closest<HTMLElement>('[data-act^="pairing-"], [data-act^="template-"], [data-act="bot-link"]');
    if (shared) { chatCardAction(shared); return; }
    const permission = target.closest<HTMLButtonElement>('[data-act^="perm-"][data-source="run"]');
    if (permission) { if (!permission.disabled) void answerRunPermission(thread, permission); return; }
    const button = target.closest<HTMLButtonElement>('[data-act^="card-"]');
    if (!button || button.disabled) return;
    const id = button.dataset.card ?? "";
    const action = button.dataset.act;
    if (action === "card-setup") {
      button.closest("[data-connector]")?.querySelector<HTMLInputElement>("[data-setup-field]")?.focus();
      return;
    }
    if (action === "card-settings") { manageConnections(); return; }
    let call: Promise<unknown>;
    if (action === "card-connect") call = api.cardConnect(id).then(result => { if (!result.started) toaster.info(t("card.busy")); });
    else if (action === "card-cancel") call = api.cardCancel(id);
    else if (action === "card-resume") call = api.cardResume(id);
    else if (action === "card-save") { void saveSecret(thread, button); return; }
    else return;
    const failed = cardAttempt(thread, button), answered = holdCard(thread, button);
    button.disabled = true;
    void call.catch(error => { if (!failed(cardFailureReason(error))) toaster.info(describeError(error)); }).finally(() => { button.disabled = false; answered(); });
  });
}
