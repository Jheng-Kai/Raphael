import { LOCALES, t } from "../i18n";
import { detectedTimezone, zoneLabel } from "../timezones";
import { ownerProfileHTML } from "../owner-settings";

import { brandIcon } from "../brand";
import { type ConnectionsView, connectionsHTML } from "../connections";
import { DICTATION_MODES } from "../dictation";
import { KEEP_FOREVER_DAYS, formatRetention, formatUsd } from "../format";
import { type UsageAnalysisView, usageAnalysisHTML } from "../usage-analysis";
import { type LanguageGroup, languageSelectHTML, normalizeLanguages } from "../languages";
import { type RulesView, rulesHTML } from "../safety-rules";
import { type VaultView, emptyVaultView, vaultHTML } from "../vault";
import { type SkillLibraryView, emptySkillLibraryView, importButtonHTML, skillLibraryHTML } from "../skill-library";
import { AUTO_MICROPHONE, microphoneChoices } from "../microphone";
import type { AccessNeeded } from "../api";
import { accessibilityNote, missingHTML } from "../missing";
import type { LocalView } from "../local-models";
import { type ModelPickerLook, modelDisplayName, modelPickerHTML, modelsFor, onPlan, planRef, priceDescription, priceHTML, splitEffort } from "../model-picker";
import { type ServicesView, servicesHTML, servicesPageOpen } from "../services";
import { type ProvidersView, providersHTML, providersAddHTML, emptyProvidersView } from "../providers";
import { type CliBrainsView, cliBrainsHTML, cliDirectoryHTML, cliModels, emptyCliBrainsView } from "../cli-brains";
import { pricingNote } from "../pricing";
import { type HotkeyField, shortcutCaps, shortcutsFor, speechInUse } from "../hotkey-recording";
import type { AudioDevices, BrainSettings, DeviceSettings, LocalModel, ModelCatalog, ModelRole, SettingsPane, Status } from "../types";
import { micRow } from "../setup-rows";
import { type Choice, type IconName, btn, esc, headerCloseButton, ico, iconBtn, note, row, sel, settingsSection as section, st, tabs, tg } from "../ui";

const DEFAULT_MODELS = { cleanup: "openai/gpt-6-luna", answer: "openai/gpt-6-luna", stt: "elevenlabs/scribe-v2" } as const;
export const APPEARANCES: Choice[] = [
  { value: "system", get label() { return t("settings.013"); } },
  { value: "light", get label() { return t("settings.015"); } },
  { value: "dark", get label() { return t("settings.016"); } },
];
export const WORKER_COST_CAPS: Choice[] = [
  { value: "0.1", label: "US$0.10" },
  { value: "0.2", label: "US$0.20" },
  { value: "0.5", label: "US$0.50" },
  { value: "1", label: "US$1.00" },
  { value: "2", label: "US$2.00" },
  { value: "5", label: "US$5.00" },
  { value: "10", label: "US$10.00" },
  { value: "20", label: "US$20.00" },
];
export const SIZES: Choice[] = [
  { value: "120", get label() { return t("settings.017"); }, get desc() { return t("settings.018"); } },
  { value: "150", get label() { return t("settings.019"); }, get desc() { return t("settings.020"); } },
  { value: "194", get label() { return t("settings.021"); }, get desc() { return t("settings.022"); } },
];
export const UI_LANGUAGES: Choice[] = LOCALES.map(({ id, native, english }) => ({ value: id, label: native, desc: english }));

export const RETENTIONS: Choice[] = [1, 7, 30, 365, KEEP_FOREVER_DAYS].map((days) => ({
  value: String(days),
  get label() { return formatRetention(days); },
}));

const PRICES_LOADING = () => t("settings.026");

export const PANES: { id: SettingsPane; icon: IconName; title: () => string }[] = [
  { id: "general", icon: "gear", title: () => t("settings.paneGeneral") },
  { id: "models", icon: "bot", title: () => t("providers.title") },
  { id: "usage", icon: "gauge", title: () => t("models.usage") },
  { id: "tools", icon: "steps", title: () => t("settings.paneTools") },
  { id: "skills", icon: "sparkle", title: () => t("settings.paneSkills") },
  { id: "dictation", icon: "mic", title: () => t("settings.paneDictation") },
  { id: "safety", icon: "lock", title: () => t("settings.paneSafety") },
  { id: "about", icon: "info", title: () => t("common.about") },
  { id: "connections", icon: "plug", title: () => t("nav.apps") },
];

export const STANDALONE_PANE: SettingsPane = "connections";

const paneButton = (p: (typeof PANES)[number]): string =>
  `<button type="button" class="nav" data-pane="${p.id}" aria-current="false">${ico(p.icon)}<span>${esc(p.title())}</span></button>`;

export const paneListHTML = (): string => PANES.filter((p) => p.id !== STANDALONE_PANE).map(paneButton).join("");

export const canonicalPane = (id: SettingsPane): SettingsPane =>
  id === "agent" ? "tools" : id === "data" ? "dictation" : id === "appearance" || id === "messaging" || id === "memory" ? "general" : id;
export const paneTitle = (id: SettingsPane): string => PANES.find((p) => p.id === canonicalPane(id))!.title();
export type UsageTab = "overview" | "analysis";

export const HOTKEY_ROWS: Record<HotkeyField, string> = { dictation_keys: "hotkey", agent_keys: "agent-hotkey", tidy_keys: "tidy-hotkey", paste_last_keys: "paste-hotkey" };

export interface SettingsView {
  usageTab?: UsageTab;
  analysis?: UsageAnalysisView;
  pane: SettingsPane;
  device: DeviceSettings;
  brain: BrainSettings | null;
  hasKey: boolean;
  openrouter: Status["openrouter"] | null;
  spend: Status["spend"] | null;
  catalog: ModelCatalog | "loading" | "failed";
  devices: AudioDevices | null;
  altgr: boolean;
  microphone?: import("../types").MicrophonePermission | null;
  accessibility?: AccessNeeded | null;
  keychainRefused?: boolean;
  lockedFile?: string;
  keepAwake?: boolean | null;
  keepAwakeSaving?: boolean;
  version: string;
  rules?: RulesView;
  vault?: VaultView;
  skillLibrary?: SkillLibraryView;
  services?: ServicesView;
  providers?: ProvidersView;
  cliBrains?: CliBrainsView;
  languageGroups: LanguageGroup[] | null;
  now: number;
  connections: ConnectionsView;
  localModels: LocalModel[] | "loading" | "failed";
  localDownload: { name: string; done: number; total: number } | null;
}

export const languagesOf = (v: SettingsView): string[] => normalizeLanguages(v.brain?.languages);
export const sttEngine = (v: SettingsView): string => v.brain?.stt_engine ?? "cloud";
export const sttModel = (v: SettingsView): string => v.brain?.stt_cloud_model ?? DEFAULT_MODELS.stt;
export const sttLocalModel = (v: SettingsView): string => v.brain?.stt_local_model ?? "qwen3-asr";
export const sttIsLocal = (v: SettingsView): boolean => sttEngine(v) === "local";
export const localView = (v: SettingsView): LocalView => ({
  models: v.localModels,
  active: sttIsLocal(v) ? sttLocalModel(v) : null,
  fallback: sttIsLocal(v) ? null : (v.brain?.stt_local_model ?? null),
  download: v.localDownload,
});
export const cleanupModel = (v: SettingsView): string => v.brain?.cleanup_model ?? DEFAULT_MODELS.cleanup;
export const agentModel = (v: SettingsView): string => v.brain?.agent_model ?? DEFAULT_MODELS.answer;
export const quickModels = (v: SettingsView) => [
  ...(catalogOf(v) ? modelsFor(catalogOf(v)!, "answer").filter(m => m.roles.answer?.usable &&
    v.providers?.providers.find(p => p.id === m.provider_id)?.enabled !== false) : []),
  ...cliModels(v.cliBrains?.clis ?? []),
];
export const quickPickerLook = (v: SettingsView): ModelPickerLook => ({
  ...modelPickerLook(v, "answer"), key: "quick-model", label: t("settings.quickModel"),
  current: `${v.brain?.quick_model ?? ""}?effort=${v.brain?.quick_effort ?? "low"}`, inheritFrom: agentModel(v), defaultEffort: "low",
  lead: { id: "", name: t("services.sameAsAnswer") },
});
const quickRow = (v: SettingsView): string =>
  row(t("settings.quickModel"), priceSpan(v, "quick-model", "price num"),
    modelPickerHTML(quickPickerLook(v)), { cls: "row-model", attrs: ' data-row="quick-model"' });
export const workerCostCap = (v: SettingsView): string => String(v.brain?.worker_cost_cap_usd ?? 0.2);
const catalogOf = (v: SettingsView): ModelCatalog | null => (typeof v.catalog === "object" ? v.catalog : null);

export const settingsMicrophones = (v: SettingsView): Choice[] => microphoneChoices(v.devices, v.device.microphone, true);

const MIC_METER_SEGMENTS = 46;

function chosenPrice(catalog: ModelCatalog, role: ModelRole, id: string): string {
  const models = modelsFor(catalog, role);
  const base = splitEffort(id, models).model;
  if (planRef(base)) return t("brains.subscription");
  const model = models.find((m) => m.id === base);
  return model ? priceDescription(model, role) : t("pricing.001");
}

export function priceTexts(v: SettingsView): Record<string, string> {
  const catalog = catalogOf(v);
  const local = sttIsLocal(v) ? t("settings.sttLocalPrice") : null;
  const quick = v.brain?.quick_model || agentModel(v);
  const quickSubscription = planRef(quick) ? t("brains.subscription") : null;
  if (v.catalog === "loading") return { model: PRICES_LOADING(), "quick-model": quickSubscription ?? PRICES_LOADING(), "stt-model": local ?? PRICES_LOADING(), note: "" };
  if (!catalog) return { model: "", "quick-model": quickSubscription ?? "", "stt-model": local ?? "", note: t("settings.030") };
  return {
    model: chosenPrice(catalog, "cleanup", cleanupModel(v)),
    "quick-model": quickSubscription ?? chosenPrice(catalog, "answer", quick),
    "stt-model": local ?? chosenPrice(catalog, "stt", sttModel(v)),
    note: pricingNote(catalog, v.now),
  };
}

export const priceMarkup = (k: string, text: string): string => (k === "note" ? esc(text) : priceHTML(text));

const priceSpan = (v: SettingsView, k: string, cls = ""): string =>
  `<span${cls ? ` class="${cls}"` : ""} data-price="${k}">${priceMarkup(k, priceTexts(v)[k] ?? "")}</span>`;

export const MODEL_ROWS: readonly { role: ModelRole | "image" | "video"; k: string; label: () => string }[] = [
  { role: "answer", k: "quick-model", label: () => t("settings.quickModel") },
  { role: "cleanup", k: "model", label: () => t("settings.035") },
  { role: "stt", k: "stt-model", label: () => t("settings.031") },
  { role: "image", k: "image-model", label: () => t("media.image") },
  { role: "video", k: "video-model", label: () => t("media.video") },
];

export function modelPickerLook(v: SettingsView, role: ModelRole | "image" | "video"): ModelPickerLook {
  const { k, label } = MODEL_ROWS.find((r) => r.role === role)!;
  const media = role === "image" || role === "video";
  return {
    role,
    key: k,
    label: label(),
    current: media ? v.brain?.[role === "image" ? "image_model" : "video_model"] ?? "" : role === "stt" ? sttModel(v) : role === "cleanup" ? cleanupModel(v) : agentModel(v),
    catalog: catalogOf(v),
    providers: v.providers?.providers,
    clis: role === "answer" ? v.cliBrains?.clis : undefined,
    ...(role === "answer" ? { chatgpt: v.cliBrains?.chatgpt ?? null, chatgptError: v.cliBrains?.chatgptError ?? "" } : {}),
    ...(role === "image" ? { chatgpt: v.cliBrains?.chatgpt ?? null } : {}),
    loading: v.catalog === "loading",
    favorites: v.brain?.model_favorites?.[media ? "answer" : role as ModelRole] ?? [],
    ...(media ? { lead: { id: "", name: t("media.unset"), source: "" } } : {}),
    ...(role === "stt" ? { local: localView(v) } : {}),
    showPrice: false,
    disabled: v.brain === null,
    ...((role === "cleanup" || role === "answer" || role === "stt") && v.providers?.state === "ready" ? { shipped: DEFAULT_MODELS[role] } : {}),
  };
}

export function visionPickerLook(v: SettingsView): ModelPickerLook {
  const status = typeof v.services?.status === "object" ? v.services.status : null;
  return {
    role: "vision",
    key: "svc-vision",
    label: t("services.vision"),
    current: status?.vision.model ?? v.brain?.vision_model ?? "",
    catalog: catalogOf(v),
    providers: v.providers?.providers,
    loading: v.catalog === "loading",
    favorites: v.brain?.model_favorites?.answer ?? [],
    lead: { id: "", name: t("services.sameAsAnswer"), source: "" },
    showPrice: false,
    disabled: v.brain === null,
  };
}

export function mediaRowPrice(v: SettingsView, role: "image" | "video"): string {
  const chosen = v.brain?.[role === "image" ? "image_model" : "video_model"] ?? "";
  const models = catalogOf(v) ? modelsFor(catalogOf(v)!, role) : [];
  const model = models.find(m => m.id === chosen);
  if (model && onPlan(model)) return t("brains.subscription");
  return [model ? priceDescription(model, role) : chosen ? t("media.unavailable") : t("media.unset"), t("media.paid")].filter(Boolean).join(" · ") +
    (!chosen && !models.length && v.catalog !== "loading" ? ` · ${t("media.none")}` : "");
}
const modelRow = (v: SettingsView, { role, k, label }: (typeof MODEL_ROWS)[number]): string =>
  row(label(), role === "image" || role === "video" ? `<span data-media-price="${role}">${priceHTML(mediaRowPrice(v, role))}</span>` : priceSpan(v, k, "price num"),
    modelPickerHTML(modelPickerLook(v, role)), { cls: "row-model", attrs: ` data-row="${k}"` });

export const limitOf = (v: Pick<SettingsView, "spend" | "brain">): number | null => {
  const limit = v.spend ? v.spend.limit_usd : v.brain?.monthly_limit_usd ?? null;
  return typeof limit === "number" && Number.isFinite(limit) && limit >= 0 ? limit : null;
};

function spendCardHTML(v: SettingsView): string {
  const { spend } = v;
  const label = `<p class="spend-label">${esc(t("usage.spent"))}<small class="spend-aside">${esc(t("usage.spentAside"))}</small></p>`;
  const gear = iconBtn("gear", t("common.monthlyLimit"), ` data-act="usage-cap" data-k="usage-cap" aria-haspopup="dialog" aria-expanded="false"${v.brain === null ? " disabled" : ""}`, "spend-cap");
  if (!spend) return `<section class="sgroup usage-month"><div class="spend-card" data-row="raphael-spend">${label}<p class="spend-note">${esc(t("settings.usageUnavailable"))}</p>${gear}</div></section>`;
  const limit = limitOf(v);
  const share = limit !== null ? Math.round(Math.max(0, Math.min(100, limit > 0 ? spend.month_usd / limit * 100 : 100))) : null;
  const forecast = Number.isFinite(spend.forecast_usd) && spend.forecast_usd > spend.month_usd ? spend.forecast_usd : null;
  const note = [forecast ? t("settings.spendForecast", { p0: formatUsd(forecast) }) : "",
    limit === null ? t("usage.noLimit") : t("usage.limitUsed", { p0: formatUsd(limit), p1: share ?? 0 })].filter(Boolean).join(" · ");
  return `<section class="sgroup usage-month"><div class="spend-card" data-row="raphael-spend">` +
    label +
    `<p class="spend-value"><strong class="num">${esc(formatUsd(spend.month_usd))}</strong></p>` +
    `<p class="spend-note">${esc(note)}</p>` +
    (share !== null ? `<div class="spend-bar" role="progressbar" aria-label="${esc(t("common.monthlyLimit"))}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${share}"><i style="width:${share}%"></i></div>` : "") +
    gear + `</div></section>`;
}

const shortcutRow = (name: string, bindings: readonly string[], field?: HotkeyField): string =>
  row(name, "", `<span class="caps">${shortcutCaps(bindings)}</span>`, { cls: "row-shortcut", attrs: field ? ` data-row="${HOTKEY_ROWS[field]}"` : "" });

function shortcutsSection(v: SettingsView): string {
  const enabled = v.device.dictation !== false;
  const toggle = row(t("settings.dictation"), t("settings.dictationHelp"), tg(enabled, t("settings.dictation"), ' data-k="dictation-enabled"'));
  const rows = shortcutsFor(v.device).flatMap(({ field, name }) => {
    const bindings = v.device[field] ?? [];
    return [shortcutRow(name(), bindings, field), ...(field === "dictation_keys" || field === "agent_keys" ? altgrNote(v, bindings) : [])];
  });
  return `<section class="sgroup set-shortcuts"><div class="data-heading"><h2>${esc(t("home.shortcuts"))}</h2>` +
    btn(esc(t("keys.edit")), "sm", ' data-act="keys-edit" data-k="keys-edit"') + `</div>` +
    `<div class="slist">${[toggle, ...rows, shortcutRow(t("common.cancel"), ["Escape"])].join("")}</div></section>`;
}

const altgrNote = (v: SettingsView, bindings: readonly string[]): string[] =>
  v.altgr && bindings.some((binding) => binding.split("+").includes("AltRight")) ? [note(st("warn", t("settings.054")))] : [];

const microphoneNote = (v: SettingsView): string =>
  v.microphone === "undecided"
    ? `<div class="missing-note" role="status"><span>${esc(t("settings.micUndecided"))}</span>${btn(esc(t("settings.micAsk")), "sm", ' data-act="mic-ask"')}</div>`
    : v.microphone === "denied" || v.microphone === "restricted"
      ? missingHTML({ resource: "microphone", requirement: "microphone", state: "missing", repair: null })
      : "";

export const headingHTML = (v: SettingsView): string =>
  `<h1 id="set-title" tabindex="-1">${esc(paneTitle(v.pane))}</h1>`;

const settingsCloseHTML = (): string => headerCloseButton(t("common.close"), ' data-act="close" data-k="settings-close" data-nav-back', "modal-x");
const settingsHeaderHTML = (v: SettingsView, action = ""): string => `<header class="set-head">${headingHTML(v)}${action}${settingsCloseHTML()}</header>`;

const coreNote = (v: SettingsView): string => (v.brain === null ? `<div class="alert core-note">${st("err", t("settings.052"))}</div>` : "");

const keychainNote = (v: SettingsView): string => v.keychainRefused
  ? `<div class="missing-note keychain-refused" role="status"><span>${esc(t("keychain.refused"))}</span>${btn(esc(t("keychain.askAgain")), "sm", ' data-act="keychain-ask"')}</div>`
  : "";

const keyMissingNote = (v: SettingsView): string => v.lockedFile
  ? `<div class="missing-note keychain-missing" role="alert"><span>${esc(t("keychain.missing", { path: v.lockedFile }))}</span>${btn(esc(t("learnHint.dismiss")), "sm", ' data-act="keychain-dismiss"')}</div>`
  : "";

function generalHTML(v: SettingsView): string {
  return (
    settingsHeaderHTML(v) +
    coreNote(v) + `<section class="sgroup set-account"><h2>${esc(t("settings.ownerSection"))}</h2>` + ownerProfileHTML(v.brain) + `</section>` +
    `<div class="appearance-settings">` + section(t("skin.title"), [
      row(t("settings.067"), "", sel(APPEARANCES, v.device.appearance, t("settings.067"), ' data-k="appearance"')),
      row(t("settings.059"), "", sel(UI_LANGUAGES, v.device.ui_language, t("settings.059"), ' data-k="ui-language"')),
    ]) + `</div>` +
    section(t("agent.title"), [
      row(t("zone.title"), t("zone.help"), sel([{value:v.brain?.routine_timezone ?? "",label:v.brain?.routine_timezone ? zoneLabel(v.brain.routine_timezone) : `${t("zone.auto")} · ${zoneLabel(detectedTimezone())}`}], v.brain?.routine_timezone ?? "", t("zone.title"), ' data-k="routine-timezone"' + (v.brain === null ? ' disabled' : ''))),
      row(t("settings.nextMessagePrediction"), "", tg(v.brain?.next_message_prediction !== false, t("settings.nextMessagePrediction"),
        ' data-k="next-message-prediction"' + (v.brain === null ? " disabled" : ""))),
      row(t("settings.memoryBackground"), t("settings.memoryBackgroundHelp"), tg(v.brain?.memory_background !== false, t("settings.memoryBackground"),
        ' data-k="memory-background"' + (v.brain === null ? " disabled" : ""))),
      row(t("auto.awake"), t("auto.keepAwake"), tg(v.keepAwake === true, t("auto.awake"), ' data-k="keep-awake"' + (v.keepAwake == null || v.keepAwakeSaving ? " disabled" : ""))),
    ])
  );
}

function dictationHTML(v: SettingsView): string {
  const d = v.device;
  return (
    settingsHeaderHTML(v) +
    coreNote(v) +
    (v.accessibility ? accessibilityNote(v.accessibility) : "") +
    (speechInUse(d) ? microphoneNote(v) : "") +
    shortcutsSection(v) +
    section(t("settings.groupStart"), [row(t("settings.055"), "", sel(DICTATION_MODES, d.dictation_mode, t("settings.055"), ' data-k="mode"'))]) +
    section(t("settings.groupListen"), [
      row(
        t("transcription.title"),
        "",
        languageSelectHTML(v.languageGroups ?? [], languagesOf(v), ` data-k="languages"${v.brain ? "" : " disabled"}`),
        { cls: "row-lang" },
      ),
      micRow({
        choices: settingsMicrophones(v),
        current: d.microphone ?? AUTO_MICROPHONE,
        selAttrs: ' data-k="mic"',
        meter: { place: "after", segments: MIC_METER_SEGMENTS },
        row: { cls: "row-mic" },
      }),
    ]) +
    section(t("main.003"), [
      row(t("settings.autoLearn"), t("settings.autoLearnHelp"), tg(d.auto_learn ?? false, t("settings.autoLearn"), ' data-k="auto-learn"')),
    ]) +
    section(t("data.groupDictation"), [row(t("data.retention"), "", sel(retentionChoices(v), retentionOf(v), t("data.retention"), ` data-k="retention"${v.brain === null ? " disabled" : ""}`))])
  );
}

function toolsHTML(v: SettingsView): string {
  const page = servicesPageOpen(v.services);
  return (page ? "" : settingsHeaderHTML(v)) + coreNote(v) +
    (v.services ? servicesHTML(v.services, modelPickerHTML(visionPickerLook(v)), v.brain, (id) => modelDisplayName(catalogOf(v), id), page ? settingsCloseHTML() : "") : "");
}

function skillsHTML(v: SettingsView): string {
  return skillLibraryHTML(v.skillLibrary ?? emptySkillLibraryView(), {
    listHeader: settingsHeaderHTML(v, importButtonHTML()), pageClose: settingsCloseHTML(), notice: coreNote(v),
  });
}

function safetyHTML(v: SettingsView): string {
  if (v.vault?.kind) return coreNote(v) + vaultHTML(v.vault, settingsCloseHTML());
  return settingsHeaderHTML(v) + coreNote(v) + vaultHTML(v.vault ?? emptyVaultView()) + (v.rules ? rulesHTML(v.rules) : "");
}

function connectionsTabHTML(v: SettingsView): string {
  return connectionsHTML(v.connections, headingHTML(v), settingsCloseHTML());
}

export function retentionChoices(v: SettingsView): Choice[] {
  const current = retentionOf(v);
  return RETENTIONS.some((c) => c.value === current) ? RETENTIONS : [...RETENTIONS, { value: current, label: formatRetention(Number(current)) }];
}

export const retentionOf = (v: SettingsView): string => String(v.brain?.history_retention_days ?? 30);

function modelsHTML(v: SettingsView): string {
  const providers = v.providers ?? emptyProvidersView();
  return settingsHeaderHTML(v) + coreNote(v) + keychainNote(v) + keyMissingNote(v) + `<div class="models-page">` +
    section(t("models.used"), [quickRow(v), ...MODEL_ROWS.slice(1).map(r => modelRow(v, r))], v.catalog === "failed" ? priceSpan(v, "note") : "") +
    cliBrainsHTML(v.cliBrains ?? emptyCliBrainsView()) + providersHTML(providers) + providersAddHTML(providers, cliDirectoryHTML(v.cliBrains ?? emptyCliBrainsView(), providers.role)) +
    `</div>`;
}

const USAGE_TABS: readonly UsageTab[] = ["overview", "analysis"];

const detailedAnalysisHTML = (v: SettingsView): string =>
  section("", [row(t("analysis.detailed"), t("analysis.detailedHelp"), tg(v.device.detailed_analysis ?? false, t("analysis.detailed"), ' data-k="detailed-analysis"'))]);

function usageHTML(v: SettingsView): string {
  const selected = v.usageTab ?? "overview";
  const content = selected === "overview" ? spendCardHTML(v) + `<div data-usage-host></div>`
    : detailedAnalysisHTML(v) + (v.analysis ? usageAnalysisHTML(v.analysis, { model: (id) => modelDisplayName(catalogOf(v), id) }) : "");
  return settingsHeaderHTML(v) + coreNote(v) + `<div class="usage-page">` +
    tabs(USAGE_TABS.map((id) => ({
      id, label: id === "overview" ? t("usage.overview") : t("usage.analysis"),
      attrs: ` id="usage-tab-${id}" data-usage-tab="${id}" data-k="usage-tab:${id}" aria-controls="usage-panel-${id}" tabindex="${id === selected ? 0 : -1}"`,
    })), selected, { label: t("models.usage"), kind: "nav", plain: true }) +
    USAGE_TABS.map((id) => `<div class="usage-content" id="usage-panel-${id}" role="tabpanel" aria-labelledby="usage-tab-${id}"${id === selected ? "" : " hidden"}>${id === selected ? content : ""}</div>`).join("") + `</div>`;
}

function aboutHTML(v: SettingsView): string {
  return (
    settingsHeaderHTML(v) +
    `<div class="about-brand">${brandIcon("about-icon")}<span class="about-name">Raphael</span></div>` +
    `<div class="slist about">` +
    row(t("settings.078"), "", `<span class="val num">${esc(v.version)}</span>`) +
    row(t("nav.help"), "", iconBtn("external", t("desktop.openShort"), ' data-act="help"')) +
    row(t("settings.079"), t("settings.080"), iconBtn("right", t("settings.081"), ' data-act="license"')) +
    `</div>`
  );
}

export function paneHTML(v: SettingsView): string {
  switch (v.pane) {
    case "appearance":
    case "messaging":
    case "memory":
    case "general":
      return generalHTML(v);
    case "data":
    case "dictation":
      return dictationHTML(v);
    case "agent":
    case "tools":
      return toolsHTML(v);
    case "safety":
      return safetyHTML(v);
    case "skills":
      return skillsHTML(v);
    case "connections":
      return connectionsTabHTML(v);
    case "models":
      return modelsHTML(v);
    case "usage":
      return usageHTML(v);
    case "about":
      return aboutHTML(v);
  }
}

export function loadingHTML(v: SettingsView): string {
  return settingsHeaderHTML(v) +
    `<p class="settings-loading" role="status">${esc(t("settings.loading"))}</p>` +
    `<div class="settings-skeleton" aria-hidden="true">${Array.from({ length: 3 }, () =>
      `<div class="skeleton-section"><i class="skeleton-heading"></i><div class="skeleton-card"><div class="skeleton-row"><i></i><i></i></div><div class="skeleton-row"><i></i><i></i></div></div></div>`).join("")}</div>`;
}
