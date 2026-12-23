import { t } from "./i18n";

export const UPDATE_STATUS_MS = 2000;

export function updateErrorText(error: string): string {
  if (error === "install" || error === "storage") return t("update.installError");
  return t(error === "not_configured" ? "update.unavailable" : error === "version" ? "update.versionError"
    : error === "verification" ? "update.signatureError" : "update.feedError");
}
