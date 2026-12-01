import { t } from "./i18n";
import { btn, esc, toaster } from "./ui";

export function connectionLostHTML(name: string, id: string): string {
  return `<span class="connection-lost" role="status">${esc(t("conn.lost", { p0: name }))}</span>` +
    btn(esc(t("conn.relogin")), "sm", ` data-connection-relogin="${esc(id)}"`);
}

const toastOf = (doc: Document, id: string): HTMLElement | undefined =>
  [...doc.querySelectorAll<HTMLElement>(".toast")].find(toast =>
    [...toast.querySelectorAll<HTMLElement>("[data-connection-relogin]")].some(button => button.dataset.connectionRelogin === id));

export function warnConnectionLost(lost: { id: string; name: string }, relogin: (id: string) => void, doc: Document = document): void {
  if (toastOf(doc, lost.id)) return;
  toaster.notice(() => connectionLostHTML(lost.name, lost.id));
  const toast = toastOf(doc, lost.id);
  toast?.addEventListener("click", event => {
    if (!(event.target as Element).closest("[data-connection-relogin]")) return;
    toast.remove();
    relogin(lost.id);
  });
}
