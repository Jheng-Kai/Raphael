import { t } from "./i18n";

import type { DeviceSettings } from "./types";
import type { Choice } from "./ui";

export type DictationMode = DeviceSettings["dictation_mode"];

export const DICTATION_MODES: Choice[] = [
  { value: "toggle", get label() { return t("dictation.001"); }, get desc() { return modeDescription("toggle"); } },
  { value: "hold", get label() { return t("dictation.002"); }, get desc() { return modeDescription("hold"); } },
];

export function isDictationMode(value: unknown): value is DictationMode {
  return value === "toggle" || value === "hold";
}

export function modeDescription(mode: DictationMode): string {
  return mode === "toggle" ? t("dictation.003") : t("dictation.004");
}

export function homeHint(mode: DictationMode): string {
  return mode === "toggle" ? t("dictation.005") : t("dictation.006");
}

export function historyEmptyHint(mode: DictationMode, key: string): string {
  return mode === "toggle" ? t("dictation.007", { p0: key }) : t("dictation.008", { p0: key });
}
