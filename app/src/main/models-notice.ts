import { t } from "./i18n";
import { btn, esc, toaster } from "./ui";

export type ModelRole = "answer" | "quick" | "cleanup" | "stt";
const ROLES: readonly ModelRole[] = ["answer", "quick", "cleanup", "stt"];
const MISSING = { answer: "models.missing.answer", quick: "models.missing.quick", cleanup: "models.missing.cleanup", stt: "models.missing.stt" } as const;

export function modelMissingHTML(role: ModelRole): string {
  return `<span class="model-missing" role="status">${esc(t(MISSING[role]))}</span>` +
    btn(esc(t("models.choose")), "sm", ` data-model-missing="${role}"`);
}

const toastOf = (doc: Document, role: ModelRole): HTMLElement | undefined =>
  [...doc.querySelectorAll<HTMLElement>(".toast")].find(toast => toast.querySelector(`[data-model-missing="${role}"]`));

export function warnModelMissing(missing: { role: string }, choose: (role: ModelRole) => void, doc: Document = document): void {
  const role = ROLES.find(item => item === missing.role);
  if (!role || toastOf(doc, role)) return;
  toaster.notice(() => modelMissingHTML(role));
  const toast = toastOf(doc, role);
  toast?.addEventListener("click", event => {
    if (!(event.target as Element).closest("[data-model-missing]")) return;
    toast.remove();
    choose(role);
  });
}
