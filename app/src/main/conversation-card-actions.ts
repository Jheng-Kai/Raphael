import * as api from "./api";
import { carryInlineSetup, mountInlineConnectionSetup } from "./connection-setup";
import { cardAttempt, cardFailureReason, holdCard } from "./card";
import { chatCardAction } from "./chat-cards";
import { describeError } from "./format";
import { t } from "./i18n";
import { answerRow } from "./typed-permission";
import type { PagesHost } from "./page-card";
import { carryMail } from "./mail-card";
import { mountMailActions } from "./mail-actions";
import { carryTyped, saveSecret, syncSecretSave } from "./secret-card";
import { toaster } from "./ui";

interface CardHost {
  answer?(act: HTMLButtonElement, approved: boolean, always: boolean): Promise<void>;
  refresh?(): Promise<unknown>;
  takeover?(): void;
}

export function carryCardInputs(node: Element, made: HTMLElement, pages: PagesHost, replace?: () => void) {
  const restore = carryTyped(node, made), mail = carryMail(node, made), shown = pages.carry(node, made), setup = carryInlineSetup(node, made);
  return () => {
    node.before(made);
    shown(); setup();
    replace?.();
    node.remove();
    restore(); mail();
  };
}

export function mountConversationCardActions(thread: HTMLElement, manageConnections: () => void, host: CardHost = {}): void {
  async function action(button: HTMLButtonElement): Promise<void> {
    const act = button.dataset.act!, id = button.dataset.card ?? "";
    const permission = act.startsWith("perm-");
    const source = button.dataset.source;
    if (permission && source === "background") return;
    if (act === "card-takeover") { host.takeover?.(); return; }
    const card = button.closest(".conversation-card");
    const failed = cardAttempt(thread, button), answered = holdCard(thread, button);
    const controls = [...(card?.querySelectorAll<HTMLButtonElement>("button") ?? [button])].filter(control => !control.disabled);
    for (const control of controls) control.disabled = true;
    try {
      if (permission) {
        const choice = act === "perm-always" ? "always" : act === "perm-once" ? "allow" : "deny";
        if (act === "perm-never") await api.settingsSet("local_commands_mode", "never");
        if (source === "ask") await host.answer?.(button, choice !== "deny", choice === "always");
        else if (source === "routine") await answerRow(button, choice, () => host.refresh?.() ?? Promise.resolve());
      } else if (act === "card-cancel") await api.cardCancel(id);
      else if (act === "card-resume") await api.cardResume(id);
      else if (act === "card-stop") await api.cardStop(id);
      else if (act === "card-done") await api.cardDone(id);
      else {
        const result = await api.cardConnect(id);
        if (!result.started && ["pending", "failed", "cancelled"].includes(result.card.state)) toaster.info(t("card.busy"));
      }
    } catch (error) {
      const why = card?.classList.contains("computer-card") ? t(act === "card-stop" ? "memberComputer.stopFailed" : "memberComputer.returnFailed") : cardFailureReason(error);
      if (!failed(why)) toaster.info(describeError(error));
    } finally {
      for (const control of controls) control.disabled = false;
      answered();
    }
  }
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
    const button = target.closest<HTMLButtonElement>('[data-act^="card-"],[data-act^="perm-"]');
    if (!button || button.disabled) return;
    switch (button.dataset.act) {
      case "card-setup":
        button.closest("[data-connector]")?.querySelector<HTMLInputElement>("[data-setup-field]")?.focus();
        break;
      case "card-settings": manageConnections(); break;
      case "card-save": void saveSecret(thread, button); break;
      case "card-connect": case "card-cancel": case "card-resume": case "card-done": case "card-stop": case "card-takeover":
      case "perm-deny": case "perm-once": case "perm-always": case "perm-never":
        void action(button);
        break;
    }
  });
}
