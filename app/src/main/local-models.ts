import { formatBytes, GB, MB, formatPercent } from "./format";
import { t } from "./i18n";
import { spinnerHTML } from "./loading";
import type { ConfirmWords } from "./member-dialogs";
import type { LocalModel } from "./types";
import { btn, dotted, esc, iconButton } from "./ui";

export interface LocalView {
  models: LocalModel[] | "loading" | "failed";
  active: string | null;
  fallback?: string | null;
  download: { name: string; done: number; total: number } | null;
}

export type LocalState =
  | { kind: "absent" }
  | { kind: "downloading"; percent: number }
  | { kind: "installing" }
  | { kind: "ready" }
  | { kind: "fallback" }
  | { kind: "active" };

export function formatSize(bytes: number): string {
  return formatBytes(bytes >= GB ? bytes : Math.round(bytes / MB) * MB, 1000);
}

const LANGUAGES: Record<string, () => string> = {
  zh: () => t("local.langZh"),
  en: () => t("local.langEn"),
  ja: () => t("local.langJa"),
  ko: () => t("local.langKo"),
  yue: () => t("local.langYue"),
  multi: () => t("local.langMulti"),
};

export const languagesText = (codes: readonly string[]): string => codes.map((code) => LANGUAGES[code]?.() ?? code).join(t("local.listSeparator"));

const NOTES: Record<string, () => string> = {
  dictionary: () => t("local.noteDictionary"),
  fast: () => t("local.noteFast"),
  taiwan: () => t("local.noteTaiwan"),
  mandarin: () => t("local.noteMandarin"),
  chinese: () => t("local.noteChinese"),
  multilingual: () => t("local.noteMultilingual"),
  balanced: () => t("local.noteBalanced"),
  small: () => t("local.noteSmall"),
};

const percentOf = (done: number, total: number): number => (total > 0 ? Math.min(100, Math.floor((done / total) * 100)) : 0);

export function localState(model: LocalModel, view: LocalView): LocalState {
  const { download } = view;
  if (download?.name === model.name) {
    return download.total > 0 && download.done >= download.total ? { kind: "installing" } : { kind: "downloading", percent: percentOf(download.done, download.total) };
  }
  if (model.name === view.active) return { kind: "active" };
  if (model.ready && model.name === view.fallback) return { kind: "fallback" };
  return model.ready ? { kind: "ready" } : { kind: "absent" };
}

export function stateText(state: LocalState): string {
  switch (state.kind) {
    case "absent":
      return t("local.stateAbsent");
    case "downloading":
      return t("local.stateDownloading", { p0: formatPercent(state.percent) });
    case "installing":
      return t("local.stateInstalling");
    case "ready":
      return t("local.stateReady");
    case "fallback":
      return t("local.stateFallback");
    case "active":
      return t("local.stateActive");
  }
}

export function faceTitle(view: LocalView): string | null {
  if (view.active === null) return null;
  const model = view.models === "loading" || view.models === "failed" ? undefined : view.models.find((m) => m.name === view.active);
  return `${t("picker.tabLocal")} · ${model?.title ?? view.active}`;
}

export function deleteWords(model: LocalModel, view: LocalView): ConfirmWords {
  const hint = t("local.deleteHint");
  const words = { title: t("local.confirmDelete", { p0: model.title, p1: formatSize(model.size) }), action: t("local.delete") };
  if (model.name !== view.fallback || view.models === "loading" || view.models === "failed") return { ...words, hint };
  const next = view.models.find((other) => other.ready && other.name !== model.name);
  return { ...words, hint: `${hint}${next ? t("local.afterNext", { p0: next.title }) : t("local.afterNone")}` };
}

function rowHTML(model: LocalModel, view: LocalView, selectionOnly: boolean): string {
  const state = localState(model, view);
  const busy = view.download !== null;
  const size = formatSize(model.size);
  const open = `<div class="lm-row" data-name="${esc(model.name)}">`;
  const languages = languagesText(model.languages);
  const note = NOTES[model.note]?.() ?? "";
  const sub = [languages, size.replace(" ", "\u00a0"), note].filter(Boolean).join(" · ");
  const label = [model.title, languages, size, note, stateText(state)].filter(Boolean).join(", ");
  const fetching = state.kind === "downloading" || state.kind === "installing";
  const bar = fetching
    ? `<span class="lm-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${state.kind === "installing" ? 100 : state.percent}" aria-label="${esc(model.title)}"><i style="width:${state.kind === "installing" ? 100 : state.percent}%"></i></span>`
    : "";
  const main =
    `<button type="button" class="lm-main"${selectionOnly ? ' role="radio"' : ""} data-act="use" data-name="${esc(model.name)}"${state.kind === "active" ? ' aria-current="true"' : ""}${busy ? " disabled" : ""} aria-label="${esc(label)}">` +
    `<span class="mc-radio" aria-hidden="true"></span>` +
    `<span class="mp-main"><span class="mp-line"><span class="mp-name">${esc(model.title)}</span></span>` +
    `<span class="mp-sub">${esc(dotted(sub))}</span>${bar}</span><span class="lm-state mc-price num" data-state>${esc(stateText(state))}</span></button>`;
  let action = "";
  if (fetching) {
    action = btn(esc(t("local.cancel")), "sm", ` data-act="cancel" aria-label="${esc(t("local.cancelDownload", { p0: model.title }))}"`);
  } else if (!model.ready && !busy && !selectionOnly) {
    action = btn(esc(t("local.download")), "sm", ` data-act="download" data-name="${esc(model.name)}" aria-label="${esc(t("local.downloadLabel", { p0: model.title, p1: size }))}"`);
  } else if (model.ready && state.kind !== "active" && !busy) {
    action = iconButton("trash", t("local.deleteLabel", { p0: model.title }), ` data-act="local-delete" data-name="${esc(model.name)}"`, "", { danger: true });
  }
  return `${open}${main}${action}</div>`;
}

export function localListHTML(view: LocalView, selectionOnly = false): string {
  if (view.models === "loading") return `<p class="mp-empty">${spinnerHTML()}</p>`;
  if (view.models === "failed") return `<p class="mp-empty" role="status">${esc(t("local.unavailable"))}</p>`;
  if (!view.models.length) return `<p class="empty-card" role="status">${esc(t("local.unavailable"))}</p>`;
  return view.models.map((model) => rowHTML(model, view, selectionOnly)).join("");
}
