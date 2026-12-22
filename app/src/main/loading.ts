import { t } from "./i18n";
import { esc } from "./ui";

export const loadingHTML = (label = t("common.loading")): string =>
  `<div class="page-loading" role="status" aria-label="${esc(label)}">` +
  `<span class="loading-line"></span><span class="loading-line"></span><span class="loading-line"></span></div>`;

export const spinnerHTML = (label = t("common.loading")): string => `<span class="spin" role="status" aria-label="${esc(label)}"></span>`;
