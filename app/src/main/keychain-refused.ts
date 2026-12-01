import * as api from "./api";
import { t } from "./i18n";
import { btn, esc, toaster } from "./ui";

export function keychainRefusedHTML(): string {
  return `<span class="keychain-refused" role="status">${esc(t("keychain.refused"))}</span>` +
    btn(esc(t("keychain.askAgain")), "sm", " data-keychain-ask-again");
}

export function warnKeychainRefused(doc: Document = document): void {
  if (doc.querySelector(".toast .keychain-refused")) return;
  toaster.notice(keychainRefusedHTML);
  const toast = [...doc.querySelectorAll<HTMLElement>(".toast")].find(shown => shown.querySelector(".keychain-refused"));
  toast?.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-keychain-ask-again]");
    if (!button || button.disabled) return;
    button.disabled = true;
    api.keychainAskAgain().then(() => toast.remove(), () => { button.disabled = false; });
  });
}
