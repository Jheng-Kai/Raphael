import { getLocale, onLocaleChange, t } from "./i18n";
import * as api from "./api";
import type { MessageKey } from "./i18n/zh-TW";
import type { PageArgument, PageId } from "./types";
import { btn, esc, patchHTML, toaster } from "./ui";
import { IS_MAC } from "../shared/platform";
import { updateErrorText, UPDATE_STATUS_MS } from "./updates";
import { parseSlime, slimeSVG } from "./slime";
import { RAPHAEL_SLIME } from "./raphael";
import "./missing.css";

function mountStartupUpdate(panel: HTMLElement, instructions: () => string): () => void {
  const speak = toaster.hush();
  let view: api.UpdateView | null = null;
  let busy = false;
  let disposed = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const draw = (): void => {
    const state = view?.state;
    const status = state === "checking" ? t("update.checking") : state === "downloading" ? t("update.downloading")
      : state === "waiting" ? t("update.waiting") : state === "installing" ? t("update.restart")
      : state === "idle" ? t("update.current") : state === "error" ? updateErrorText(view!.error) : "";
    const unavailable = state === "error" && view?.error === "not_configured";
    const label = busy ? status || t("update.checking") : t(state === "waiting" ? "update.cancel" : "update.now");
    patchHTML(panel, `<div class="startup-update">${instructions()}` +
      (unavailable ? "" : btn(esc(label), "pri", ` data-startup-update${busy || state === "installing" ? " disabled" : ""}`)) +
      `<p class="startup-update-result${state === "error" ? " is-failed" : ""}" role="status"${!status || busy ? " hidden" : ""}>${esc(status)}</p></div>`);
  };
  const read = async (progress: boolean): Promise<void> => {
    try {
      const status = await api.updateControl("status");
      if (disposed || busy !== progress) return;
      if (progress ? status.state !== "downloading" : view?.state !== "waiting") return;
      view = status;
      if (!busy && status.state !== "waiting") clearInterval(timer);
      draw();
    } catch { }
  };
  const click = async (event: MouseEvent): Promise<void> => {
    if (busy || !(event.target as Element).closest("[data-startup-update]")) return;
    const action = view?.state === "waiting" ? "cancel" : "install";
    busy = true;
    if (action === "install") view = { state: "checking", version: "", notes: "", error: "" };
    draw();
    clearInterval(timer);
    timer = setInterval(() => void read(busy), UPDATE_STATUS_MS);
    try { view = await api.updateControl(action); }
    catch { view = { state: "error", version: "", notes: "", error: "feed" }; }
    finally {
      busy = false;
      if (view?.state !== "waiting") clearInterval(timer);
      if (!disposed) draw();
    }
  };
  panel.addEventListener("click", click);
  const stopLocale = onLocaleChange(draw);
  draw();
  return () => {
    disposed = true;
    clearInterval(timer);
    stopLocale();
    panel.removeEventListener("click", click);
    speak();
  };
}

const RELEASES_URL = "https://github.com/Jheng-Kai/Raphael/releases";
const UPDATING = new Set<api.UpdateView["state"]>(["checking", "downloading", "waiting", "installing"]);

export function mountNewerDataUpdate(panel: HTMLElement): () => void {
  const speak = toaster.hush();
  let view: api.UpdateView | null = null;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const draw = (): void => {
    const updating = !view || UPDATING.has(view.state);
    const line = updating ? t("update.toLatest") : view?.state === "ready" ? t("update.found", { p0: view.version })
      : view?.state === "error" ? updateErrorText(view.error) : t("update.current");
    const retry = view?.state === "ready" || (view?.state === "error" && view.error !== "not_configured");
    const way = updating ? "" : retry ? btn(esc(t("update.now")), "pri", " data-startup-update")
      : btn(esc(t("update.openReleases")), "", " data-startup-releases");
    const slime = slimeSVG(parseSlime(RAPHAEL_SLIME)!, updating ? { state: "done", moving: true } : {});
    patchHTML(panel, `<div class="startup-update is-latest"><span class="startup-slime">${slime}</span>` +
      `<p class="startup-update-result${view?.state === "error" ? " is-failed" : ""}" role="status">${esc(line)}</p>${way}</div>`);
  };
  const update = async (action: "install" | "status"): Promise<void> => {
    if (action === "install") {
      view = null;
      draw();
    }
    try { view = await api.updateControl(action); }
    catch { view = { state: "error", version: "", notes: "", error: "feed" }; }
    if (disposed) return;
    draw();
    if (UPDATING.has(view.state)) timer = setTimeout(() => void update("status"), UPDATE_STATUS_MS);
  };
  const click = (event: MouseEvent): void => {
    const target = event.target as Element;
    if (target.closest("[data-startup-update]")) void update("install");
    else if (target.closest("[data-startup-releases]")) void api.openExternalUrl(RELEASES_URL).catch(() => {});
  };
  panel.addEventListener("click", click);
  const stopLocale = onLocaleChange(draw);
  void update("install");
  return () => {
    disposed = true;
    clearTimeout(timer);
    stopLocale();
    panel.removeEventListener("click", click);
    speak();
  };
}

export interface DatabaseRecovery {
  database: string | null;
  backup: string | null;
  reason?: "backup";
}

export function databaseRecovery(error: unknown): DatabaseRecovery | null {
  const text = error instanceof Error ? error.message : error;
  const prefix = "[1008] database_recovery";
  if (typeof text !== "string" || (text !== prefix && !text.startsWith(prefix + " "))) return null;
  try {
    const data: unknown = JSON.parse(text.slice(prefix.length));
    if (data && typeof data === "object") {
      return {
        database: "database" in data && typeof data.database === "string" ? data.database : null,
        backup: "backup" in data && typeof data.backup === "string" ? data.backup : null,
        ...("reason" in data && data.reason === "backup" ? { reason: "backup" as const } : {}),
      };
    }
  } catch {}
  return { database: null, backup: null };
}

export function mountDatabaseRecovery(panel: HTMLElement, recovery: DatabaseRecovery): () => void {
  const { database, backup, reason } = recovery;
  const path = database ? `<p class="startup-update-result">${esc(t("missing.databaseRecoveryPath", { p0: database }))}</p>` : "";
  if (reason === "backup") {
    return mountStartupUpdate(panel, () => `<p class="missing-note" role="status">${esc(t("missing.databaseBackupFailed"))}</p>${path}`);
  }
  return mountStartupUpdate(panel, () =>
    `<p class="missing-note" role="status">${esc(t("missing.databaseRecovery"))}</p>` +
      path +
      `<p class="startup-update-result">${esc(backup ? t("missing.databaseRecoveryBackup", { p0: backup }) : t("missing.databaseRecoveryNoBackup"))}</p>`);
}

export interface Missing {
  resource: string;
  requirement: string;
  state: "missing" | "broken" | "unknown" | "off";
  repair: string | null;
}

const repairs = new Set(["models", "connections", "store", "search", "read", "vision", "pdf", "computer", "dictation"]);
const APPS_PAGE = new Set(["connections", "store"]);
type MissingKey = Exclude<Extract<MessageKey, `missing.${string}`>, "missing.accessibility" | "missing.accessibilityAdd" |
  "missing.databaseRecoveryPath" | "missing.databaseRecoveryBackup"> | "conn.emptyInstalled";
const messages: Record<string, MissingKey> = {
  "hidden": "missing.hidden",
  "routines": "missing.routines",
  "startup": "missing.startup",
  "newer_database": "missing.newerDatabase",
  "learned": "missing.learned",
  "models": "missing.models",
  "retired": "missing.retired",
  "sameVision": "missing.sameVision",
  "modelFormat": "missing.modelFormat",
  "noModels": "missing.noModels",
  "mail": "missing.mail",
  "slack": "missing.slack",
  "attachment": "missing.attachment",
  "allowance": "missing.allowance",
  "encrypted": "missing.encrypted",
  "bad_pdf": "missing.bad_pdf",
  "no_text": "missing.no_text",
  "urlRead": "missing.urlRead",
  "unknown": "missing.unknown",
  "microphone": "missing.microphone",
  "docker": "missing.docker",
  "member_computer": "missing.memberComputer",
  "image_generation": "missing.imageGeneration",
  "video_generation": "missing.videoGeneration",
  "audio_transcriber": "missing.audio_transcriber",
  "audio_ffmpeg": "missing.audio_ffmpeg",
  "audio_decode": "missing.audio_decode",
  "cli": "missing.cli",
  "chatgpt_scope": "missing.chatgpt_scope",
  "chatgpt_plan_unavailable": "missing.chatgpt_plan_unavailable",
  emptyApps: "conn.emptyInstalled",
};

export function missingText(value: Missing): string {
  if (value.requirement === "google_client") return t("card.notConfigured");
  if (value.requirement === "composio_key") return t("card.needsComposioKey");
  const repairMessages: Record<string, MissingKey> = {search: "missing.search", read: "missing.read", vision: "missing.vision", pdf: "missing.pdf"};
  const key = value.state === "unknown" ? "missing.unknown" : value.state === "off" ? "missing.off" : messages[value.requirement] ??
    (value.requirement === "provider" ? (value.resource === "chatgpt" ? "missing.chatgptAuth" : value.state === "broken" ? "missing.providerAuth" : "missing.provider") : value.requirement === "installation" ? "missing.installation" :
    value.requirement === "url" && value.resource === "searxng" ? "missing.url" : repairMessages[value.repair ?? ""] ?? "missing.unknown");
  return t(key);
}

const SYSTEM_PANES: Record<string, string> = {
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
  microphone: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
};
const MAC_ONLY_PANES = new Set(["microphone"]);

export function missingHTML(value: Missing, text = missingText(value), action = ""): string {
  const pane = MAC_ONLY_PANES.has(value.requirement) && !IS_MAC ? undefined : SYSTEM_PANES[value.requirement];
  const repair = repairButton(value) || (pane ? btn(esc(t("missing.open")), "sm", ` data-missing-pane="${esc(pane)}"`) : "");
  return `<div class="missing-note" role="status"><span>${esc(text)}</span>` + (repair || action) + `</div>`;
}

export function accessibilityNote({ list, full }: api.AccessNeeded): string {
  const text = full ? t("missing.accessibilityAdd", { p0: list, p1: full }) : t("missing.accessibility", { p0: list });
  return missingHTML({ resource: "hotkeys", requirement: "accessibility", state: "missing", repair: null }, text);
}

export function accessibilityTeller(wanted: () => boolean): () => void {
  let told = false;
  return () => {
    if (told || !IS_MAC || !document.hasFocus() || !wanted()) return;
    told = true;
    void api.accessibilityAccess().then(needed => {
      if (needed && !needed.asks) toaster.notice(() => accessibilityNote(needed));
    }).catch(() => {});
  };
}

export function missingRepairHTML(value: Missing): string {
  const repair = repairButton(value);
  return repair ? `<div class="missing-note is-repair" role="status">${repair}</div>` : missingHTML(value);
}

function repairButton(value: Missing): string {
  if (value.resource === "app" && value.requirement === "startup" && value.state === "broken") {
    return btn(esc(t("update.restartApp")), "sm", " data-restart-app");
  }
  const repair = value.repair && repairs.has(value.repair) ? value.repair : null;
  if (!repair) return "";
  const resource = value.requirement === "image_generation" ? "image" : value.requirement === "video_generation" ? "video" : value.resource;
  return btn(esc(t(APPS_PAGE.has(repair) ? "card.openConnections" : "missing.open")), "sm", ` data-missing-repair="${esc(repair)}" data-missing-resource="${esc(resource)}"`);
}

const startupNotices = new WeakMap<Document, () => void>();

export function showCoreDown(missing: Missing, doc: Document = document): void {
  const main = doc.getElementById("main");
  if (!main || startupNotices.has(doc)) return;
  const note = doc.createElement("div");
  note.className = "core-down";
  note.innerHTML = missingHTML(missing);
  const guide = doc.getElementById("ob");
  const place = (): void => {
    const body = guide && !guide.hidden && guide.querySelector(".ob-body");
    if (body) body.prepend(note);
    else main.before(note);
  };
  place();
  const watch = new MutationObserver(place);
  if (guide) watch.observe(guide, { childList: true, attributeFilter: ["hidden"] });
  const stopLocale = onLocaleChange(() => {
    const button = note.querySelector<HTMLButtonElement>("[data-restart-app]");
    if (button) button.textContent = t("update.restartApp");
    note.querySelector("span")!.textContent = missingText(missing);
  });
  startupNotices.set(doc, () => {
    watch.disconnect();
    stopLocale();
    note.remove();
    startupNotices.delete(doc);
  });
}

export const clearCoreDown = (doc: Document = document): void => startupNotices.get(doc)?.();

export function noticeHTML(requirement: string, repair: string | null = null, resource = repair ?? "app"): string {
  return missingHTML({resource, requirement, state: "missing", repair});
}

export function bindMissing(root: Document | HTMLElement, go: (page: PageId, arg?: PageArgument) => void): () => void {
  const click = (event: Event): void => {
    const restart = (event.target as Element).closest<HTMLButtonElement>("[data-restart-app]");
    if (restart) {
      if (restart.disabled) return;
      restart.disabled = true;
      void api.updateControl("restart").catch(() => {
        restart.disabled = false;
        restart.textContent = t("cards.retry");
      });
      return;
    }
    const pane = (event.target as Element).closest<HTMLButtonElement>("[data-missing-pane]");
    const link = pane?.dataset.missingPane ?? "";
    if (pane && link === SYSTEM_PANES.accessibility) {
      pane.closest(".toast")?.remove();
      void api.permissionGuideOpen("accessibility", getLocale()).catch(() => api.openLink(link).catch(() => {}));
      return;
    }
    if (pane && Object.values(SYSTEM_PANES).includes(link)) { void api.openLink(link); return; }
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-missing-repair]");
    if (!button || button.disabled || !repairs.has(button.dataset.missingRepair ?? "")) return;
    button.closest(".toast")?.remove();
    button.closest(".model-chooser")?.querySelector<HTMLButtonElement>('[data-dlg="close"]')?.click();
    go("settings", `repair:${button.dataset.missingRepair}:${button.dataset.missingResource ?? "app"}`);
  };
  root.addEventListener("click", click);
  return () => root.removeEventListener("click", click);
}
