import { t } from "./i18n";
import { btn, esc } from "./ui";

export function modelMissingHTML(): string {
  return `<span class="model-missing" role="status">${esc(t("models.missing.answer"))}</span>` +
    btn(esc(t("models.choose")), "sm", ' data-model-missing="answer"');
}
