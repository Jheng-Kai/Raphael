import { t } from "./i18n";
import { esc } from "./ui";

export type Light = "waiting" | "failed" | "done" | "message";

export interface LightSource {
  waiting?: boolean;
  activity?: string;
  unread?: boolean;
  unread_kind?: "message" | "done" | "failed" | null;
}

export const LIGHTS: readonly Light[] = ["waiting", "failed", "done", "message"];

export function lightOf(row: LightSource, open = false): Light | null {
  if (row.waiting || row.activity === "blocked") return "waiting";
  if (open) return null;
  if (row.activity === "error" || (row.unread && row.unread_kind === "failed")) return "failed";
  if (!row.unread) return null;
  return row.unread_kind === "done" ? "done" : "message";
}

export const strongest = (lights: readonly (Light | null)[]): Light | null => LIGHTS.find((light) => lights.includes(light)) ?? null;

export const lightClass = (light: Light): string => ({ waiting: "is-wait", failed: "is-failed", done: "is-done", message: "is-unread" })[light];

export const lightName = (light: Light): string =>
  ({ waiting: t("members.waitingShort"), failed: t("members.lightFailed"), done: t("members.lightDone"), message: t("members.unread") })[light];

export const lightHTML = (light: Light | null, described = false): string => {
  if (!light) return "";
  const label = described ? 'aria-hidden="true"' : `role="img" aria-label="${esc(lightName(light))}"`;
  return `<span class="mb-dot ${lightClass(light)}" data-light="${light}" ${label}></span>`;
};
