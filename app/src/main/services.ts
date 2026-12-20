import { keepEditedField } from "./nav-layers";
import { noticeHTML } from "./missing";
import * as api from "./api";
import { isTopLayer } from "./dismissals";
import { confirmDelete } from "./member-dialogs";
import { iconHTML } from "./connections";
import { describeError } from "./format";
import { t } from "./i18n";
import type { MessageKey } from "./i18n/zh-TW";
import type { ServiceIconId } from "./service-icons";
import { speechFailure } from "./reply-speech";
import type { BrainSettings, SearchMember, SearchStatus, SearchTest, ServiceOption, ServicesStatus, SpeechOption, SpeechVoice } from "./types";
import { CLIS } from "./cli-list";
import { type IconName, actionRow, btn, esc, fieldHTML, ico, backButton, iconBtn, iconButton, openMenu, row, sel, settingsSection, st, tg, toaster } from "./ui";

export const CAPABILITIES = [
  { kind: "search", icon: "search", enabled: "web_search_enabled", setting: "web_search_service", on: true, label: () => t("services.search"), about: () => t("services.searchAbout") },
  { kind: "read", icon: "globe", enabled: "web_read_enabled", setting: "web_read_service", on: true, label: () => t("services.read"), about: () => t("services.readAbout") },
  { kind: "vision", icon: "image", enabled: "vision_enabled", setting: "vision_model", on: true, label: () => t("services.vision"), about: () => t("services.visionAbout") },
  { kind: "pdf", icon: "file", enabled: "pdf_enabled", setting: "pdf_service", on: true, label: () => t("services.pdf"), about: () => t("services.pdfAbout") },
  { kind: "speech", icon: "volume2", enabled: "speech_enabled", setting: "speech_provider", on: true, label: () => t("speech.output"), about: () => t("speech.about") },
] as const satisfies readonly {
  kind: keyof ServicesStatus;
  icon: IconName;
  enabled: keyof BrainSettings;
  setting: keyof BrainSettings;
  on: boolean;
  label: () => string;
  about: () => string;
}[];

export type Capability = (typeof CAPABILITIES)[number]["kind"];

const capability = (kind: string): (typeof CAPABILITIES)[number] | undefined => CAPABILITIES.find((c) => c.kind === kind);

const NAMES: Record<string, string> = {
  openrouter: "OpenRouter",
  edge: "Edge TTS",
  openai: "OpenAI",
  elevenlabs: "ElevenLabs",
  fish_audio: "Fish Audio",
  gemini: "Google Gemini",
  brave: "Brave",
  tavily: "Tavily",
  exa: "Exa",
  searxng: "SearXNG",
  jina: "Jina",
  firecrawl: "Firecrawl",
  "exa-free": "Exa",
  "parallel-free": "Parallel",
};

export const SEARCH_AUTO = "auto";

const MARKS: Record<string, ServiceIconId> = {
  openrouter: "openrouter", brave: "brave", tavily: "tavily", exa: "exa",
  searxng: "searxng", jina: "jina", firecrawl: "firecrawl",
  openai: "openai", elevenlabs: "elevenlabs", gemini: "googlegemini", edge: "microsoft", fish_audio: "fish_audio",
};

const LOCAL_ICONS: Record<string, IconName> = {
  builtin: "monitor", same: "sparkle", model: "bot", [SEARCH_AUTO]: "sparkle",
};

function serviceMark(id: string, name: string): string {
  const local = LOCAL_ICONS[id];
  return local ? `<span class="mono md" aria-hidden="true">${ico(local)}</span>` : iconHTML(name, MARKS[id] ?? null, "md");
}

const WHY: Record<string, MessageKey> = {
  "search.auto": "services.why.searchAuto", "search.openrouter": "services.why.searchOpenrouter", "search.brave": "services.why.searchBrave", "search.tavily": "services.why.searchTavily",
  "search.exa": "services.why.searchExa", "search.searxng": "services.why.searchSearxng",
  "read.builtin": "services.why.readBuiltin", "read.jina": "services.why.readJina", "read.firecrawl": "services.why.readFirecrawl", "read.tavily": "services.why.readTavily",
  "pdf.builtin": "services.why.pdfBuiltin", "pdf.openrouter": "services.why.pdfOpenrouter",
  "vision.same": "services.why.visionSame", "vision.model": "services.why.visionModel",
};
const tr = t as unknown as (key: MessageKey) => string;
const whyOf = (kind: Capability, id: string): string => (WHY[`${kind}.${id}`] ? tr(WHY[`${kind}.${id}`]!) : "");

export const serviceName = (id: string): string =>
  id === "builtin" ? t("services.builtin") : id === SEARCH_AUTO ? t("services.automatic") : (NAMES[id] ?? id);

export const VISION_SAME = "same";
export const VISION_MODEL = "model";

export interface ServicesView {
  status: ServicesStatus | "loading" | "failed";
  busy: string | null;
  open: { kind: Capability; service: string | null } | null;
  slide: "in" | "out" | null;
  replaceKey?: string | null;
  speechVoices?: { voices?: SpeechVoice[]; error?: string } | null;
  speechModels?: SpeechVoice[] | null;
  speechTest?: { ok?: boolean; error?: string } | null;
  searchTests?: Record<number, SearchTest | "testing">;
}

export const emptyServicesView = (): ServicesView => ({ status: "loading", busy: null, open: null, slide: null });

export const keyInputId = (service: string): string => `svc-key-${service}`;
export const URL_INPUT_ID = "svc-url";

export function isServiceUrl(text: string): boolean {
  const value = text.trim();
  if (value === "") return true;
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && url.hostname !== "";
  } catch {
    return false;
  }
}

const loaded = (v: ServicesView): ServicesStatus | null => (typeof v.status === "object" ? v.status : null);

const shortModel = (id: string): string => id.slice(id.lastIndexOf("/") + 1);
export type ModelNames = (id: string) => string;

export function isOn(kind: Capability, status: ServicesStatus | null, brain: BrainSettings | null): boolean {
  const entry = capability(kind)!;
  const saved = brain?.[entry.enabled];
  if (typeof saved === "boolean") return saved;
  return status?.[kind]?.enabled ?? entry.on;
}

export function chosenOf(kind: Capability, status: ServicesStatus | null, brain: BrainSettings | null): string {
  if (kind === "vision") return (status?.vision.model ?? brain?.vision_model ?? "") === "" ? VISION_SAME : VISION_MODEL;
  const entry = capability(kind)!;
  if (kind === "search" && status?.search.choice) return status.search.choice;
  return status?.[kind]?.service ?? String(brain?.[entry.setting] ?? (kind === "speech" ? "edge" : ""));
}

export interface ServiceRow {
  id: string;
  name: string;
  note: string;
  chosen: boolean;
  usable: boolean;
  mark: ServiceIconId | null;
}

function noteOf(option: ServiceOption): string {
  if (option.id === "searxng") return t(option.url_set ? "services.keySet" : "services.needUrl");
  if (option.needs_key) return t(option.has_key ? "services.keySet" : "services.needKey");
  if (option.key_optional) return t(option.has_key ? "services.keySet" : "services.noKey");
  if (option.id === "builtin") return t("services.local");
  if (option.id === "edge") return t("speech.edge");
  if (option.id === "openrouter") return t("services.shared");
  return "";
}

export function usableOption(option: ServiceOption): boolean {
  if (option.needs_key && !option.has_key) return false;
  if (option.id === "searxng" && !option.url_set) return false;
  return true;
}

export function serviceRows(kind: Capability, status: ServicesStatus | null, brain: BrainSettings | null, names: ModelNames = shortModel): ServiceRow[] {
  if (!status) return [];
  const chosen = chosenOf(kind, status, brain);
  if (kind === "vision") {
    const model = status.vision.model;
    const sees = status.vision.supports_images !== false;
    const resolved = names(status.vision.resolved_model ?? "");
    return [
      { id: VISION_SAME, name: t("services.sameAsAnswer"), note: chosen === VISION_SAME ? resolved : "", chosen: chosen === VISION_SAME, usable: chosen !== VISION_SAME || sees, mark: null },
      { id: VISION_MODEL, name: t("services.visionModel"), note: names(model), chosen: chosen === VISION_MODEL, usable: model !== "" && sees, mark: null },
    ];
  }
  const options: (ServiceOption | SpeechOption)[] = status[kind]?.options ?? [];
  const automatic: ServiceRow[] = kind !== "search" ? [] :
    [{ id: SEARCH_AUTO, name: serviceName(SEARCH_AUTO), note: "", chosen: chosen === SEARCH_AUTO, usable: true, mark: null }];
  return automatic.concat(options.map((option) => ({
    id: option.id,
    name: "name" in option ? option.name : serviceName(option.id),
    note: noteOf(option),
    chosen: option.id === chosen,
    usable: usableOption(option),
    mark: MARKS[option.id] ?? null,
  })));
}

function nowLabel(kind: Capability, status: ServicesStatus | null, brain: BrainSettings | null, names: ModelNames): string {
  const chosen = chosenOf(kind, status, brain);
  if (kind === "vision") return t("services.nowUsing", { p0: names(status?.vision.resolved_model || status?.vision.model || brain?.vision_model || "") || t("services.sameAsAnswer") });
  const name = kind === "speech" ? status?.speech?.options.find(option => option.id === chosen)?.name : undefined;
  return chosen === "" ? "" : t("services.nowUsing", { p0: name ?? serviceName(chosen) });
}

export function canTurnOn(kind: Capability, status: ServicesStatus | null, brain: BrainSettings | null): boolean {
  const chosen = chosenOf(kind, status, brain);
  return serviceRows(kind, status, brain).some((row) => row.id === chosen && row.usable);
}

const capIcon = (icon: IconName): string => `<span class="ic svc-ic" aria-hidden="true">${ico(icon)}</span>`;

function capabilitySwitch(entry: (typeof CAPABILITIES)[number], v: ServicesView, brain: BrainSettings | null): string {
  const status = loaded(v);
  const id = entry.kind;
  return tg(isOn(id, status, brain), t("services.switch", { p0: entry.label() }),
    ` data-svc="toggle" data-id="${id}" data-k="svc-toggle:${id}"${status && v.busy === null ? "" : " disabled"}`);
}

function settingsItemHTML(entry: (typeof CAPABILITIES)[number], v: ServicesView, brain: BrainSettings | null, names: ModelNames): string {
  const id = entry.kind;
  const name = entry.label();
  const detail = nowLabel(id, loaded(v), brain, names) || entry.about();
  const open = ` data-svc="open" data-id="${id}"`;
  return row(esc(name), esc(detail), capabilitySwitch(entry, v, brain) + iconBtn("right", name, `${open} data-k="svc-open:${id}"`), { cls: "row-open", attrs: open });
}

function onboardingItemHTML(entry: (typeof CAPABILITIES)[number], v: ServicesView, brain: BrainSettings | null): string {
  const status = loaded(v);
  const on = isOn(entry.kind, status, brain);
  const name = entry.label();
  const id = entry.kind;
  return (
    `<div class="cs-item svc-item${on ? "" : " off"}" data-svc="open" data-id="${id}">` +
    btn(
      `${capIcon(entry.icon)}<span class="tx"><span class="nm">${esc(name)}</span><span class="ds">${esc(entry.about())}</span>` +
        `<span class="svc-now">${esc(nowLabel(entry.kind, status, brain, shortModel))}</span></span>`,
      "cs-open",
      ` data-svc="open" data-id="${id}" data-k="svc-open:${id}"`,
    ) +
    `<span class="chev" aria-hidden="true">${ico("right")}</span>` +
    capabilitySwitch(entry, v, brain) + `</div>`
  );
}

const cardHTML = (rows: string): string => (rows ? `<div class="slist svc-card">${rows}</div>` : "");
const settingRow = (label: string, control: string, attrs = ""): string => row(esc(label), "", control, { cls: "svc-row", attrs });

const removeButton = (name: string, attrs: string): string =>
  iconButton("unplug", `${t("services.remove")} ${name}`, attrs, "row svc-remove", { danger: true });

function keyRowHTML(option: ServiceOption, v: ServicesView, speech?: SpeechOption): string {
  const name = speech?.name ?? serviceName(option.id);
  const off = v.busy !== null ? " disabled" : "";
  const label = t(option.needs_key ? "services.key" : "services.keyOptional");
  const attrs = ` data-svc-line="${esc(option.id)}"`;
  if (option.has_key && v.replaceKey !== option.id) {
    const removable = !speech || speech.has_service_key;
    return settingRow(label,
      `<span class="val">${esc(t("services.keySet"))}</span>` +
      iconBtn("pencil", t("providers.replace"), ` data-svc="replace" data-k="svc-replace"${off}`) +
      (removable ? removeButton(name, ` data-svc="clear" data-service="${esc(option.id)}" data-k="svc-remove"${off}`) : ""), attrs);
  }
  return settingRow(label,
    fieldHTML("", "", { id: keyInputId(option.id), type: "password", label: t("services.keyLabel", { p0: name }), disabled: !!off }) +
    btn(esc(t("services.save")), "", ` data-svc="save" data-service="${esc(option.id)}"${off}`) +
    (v.replaceKey === option.id ? iconBtn("x", t("common.cancel"), ' data-svc="cancel-replace" data-k="svc-cancel-replace"') : ""), attrs);
}

function urlRowHTML(option: ServiceOption, v: ServicesView, url: string): string {
  const name = serviceName(option.id);
  const off = v.busy === option.id ? " disabled" : "";
  return settingRow(t("services.url", { p0: name }),
    fieldHTML("https://…", url, { id: URL_INPUT_ID, label: t("services.url", { p0: name }), disabled: v.busy === option.id }) +
    btn(esc(t("services.save")), "", ` data-svc="url" data-service="${esc(option.id)}"${off}`), ` data-svc-line="${esc(option.id)}"`);
}

function listViewHTML(entry: (typeof CAPABILITIES)[number], v: ServicesView, brain: BrainSettings | null, names: ModelNames, pageClose: string): string {
  const status = loaded(v);
  const name = entry.label();
  const on = isOn(entry.kind, status, brain);
  const head =
    `<div class="cs-dlg-head svc-head">` +
    backButton(t("conn.back"), ' data-svc="close" data-k="svc-close" data-nav-back data-page-back') +
    `<h2 class="cs-dlg-name" id="svc-dlg-title">${esc(name)}</h2><span class="sp"></span>` +
    tg(on, t("services.switch", { p0: name }), ` data-svc="toggle" data-id="${entry.kind}" data-k="svc-dlg-toggle"${status && v.busy === null ? "" : " disabled"}`) +
    pageClose + `</div>`;
  if (!status) {
    const body = v.status === "failed" ? `<div class="alert core-note" role="alert">${st("err", t("services.loadFailed"))}</div>` : `<p class="settings-loading" role="status">${esc(t("conn.loading"))}</p>`;
    return head + body;
  }
  const rows = serviceRows(entry.kind, status, brain, names).map(option => {
    const why = whyOf(entry.kind, option.id);
    return btn(
      `<span class="ic">${serviceMark(option.id, option.name)}</span>` +
      `<span class="lbl"><span class="t"><span class="nm">${esc(option.name)}</span>` +
      (option.note ? `<span class="svc-tag">${esc(option.note)}</span>` : "") + `</span>` +
      (why ? `<span class="d">${esc(why)}</span>` : "") + `</span>` +
      `<span class="ctl"><span class="svc-chk"${option.chosen ? ` role="img" aria-label="${esc(t("services.inUse"))}">${ico("check")}` : ' aria-hidden="true">'}` +
      `</span><span class="chev" aria-hidden="true">${ico("right")}</span></span>`,
      "row row-open svc-srv", ` data-svc="service" data-service="${esc(option.id)}" data-k="svc-svc:${esc(option.id)}"`,
    );
  });
  return head + settingsSection(t("services.installed"), rows, "", " data-svc-providers") +
    (entry.kind === "search" && on ? searchMembersHTML(status.search, v) : "");
}

const cliName = (id: string): string => CLIS.find((cli) => cli.id === id)?.name ?? id;

const searchName = (id: string): string =>
  id.endsWith("-free") ? t("services.free", { p0: serviceName(id) }) : CLIS.some((cli) => cli.id === id) ? t("services.ownSearch", { p0: cliName(id) }) : serviceName(id);

function searchRoute(member: SearchMember): string {
  if (member.why === "refused") return t("services.refused");
  const name = searchName(member.own || member.service);
  if (member.why === "asks") return t("services.asksFirst", { p0: name });
  return member.why === "api_only" ? t("services.apiOnly", { p0: name }) : name;
}

function searchCause(kind: string): string {
  if (kind === "auth") return t("providers.auth");
  if (kind === "credits") return t("agent.reason.credits");
  if (kind === "monthly_budget") return t("agent.reason.budget");
  if (["rate_limit", "usage_limit", "quota", "rate_limited"].includes(kind)) return t("services.cause.limit");
  if (["auth_expired", "login"].includes(kind)) return t("brains.signedOut");
  return t(["missing_secret", "no_key", "not_configured", "unsupported", "missing"].includes(kind) ? "services.cause.unset" : "services.cause.failed");
}

function searchTestHTML(test: SearchTest | "testing" | undefined): string {
  if (!test) return "";
  if (test === "testing") return `<span class="svc-tested testing" role="status">${esc(t("mcp.testing"))}</span>`;
  const tried = Object.entries(test.tried ?? {}).map(([id, kind]) => `${searchName(id)}: ${searchCause(kind)}`);
  if (test.ok) {
    const said = [t("services.answered", { p0: searchName(test.own || test.service || "") }), ...tried].join(" · ");
    return `<span class="svc-tested ok" role="status">${ico("check")}<span>${esc(said)}</span></span>`;
  }
  return `<span class="svc-tested err" role="status">${esc([t("services.noAnswer"), ...tried, t("services.setUp")].join(" · "))}</span>`;
}

function searchMembersHTML(search: SearchStatus, v: ServicesView): string {
  const members = search.members ?? [];
  if (!members.length) return "";
  const rows = members.map((member) => {
    const test = v.searchTests?.[member.id];
    return row(esc(member.name), esc(searchRoute(member)) + searchTestHTML(test), member.why === "refused" ? "" :
      btn(esc(t("services.test")), "", ` data-svc="search-test" data-id="${member.id}" data-k="svc-search-test:${member.id}"` +
        ` aria-label="${esc(t("services.testMember", { p0: member.name }))}"${test === "testing" ? " disabled" : ""}`));
  });
  const foot = search.choice === "searxng" ? "" : esc(t("services.freeNote"));
  return settingsSection(t("services.members"), rows, foot, " data-svc-members");
}

function subViewHTML(entry: (typeof CAPABILITIES)[number], service: string, v: ServicesView, visionPicker: string, brain: BrainSettings | null, names: ModelNames, pageClose: string): string {
  const status = loaded(v);
  const row = serviceRows(entry.kind, status, brain, names).find((r) => r.id === service);
  const speech = entry.kind === "speech" ? status?.speech?.options.find(o => o.id === service) : undefined;
  const option = entry.kind === "vision" ? undefined : status?.[entry.kind]?.options.find((o) => o.id === service);
  const name = row?.name ?? (service === VISION_SAME ? t("services.sameAsAnswer") : service === VISION_MODEL ? t("services.visionModel") : serviceName(service));
  const on = isOn(entry.kind, status, brain);
  const head =
    `<div class="cs-dlg-head svc-head sub">` +
    backButton(t("conn.back"), ' data-svc="back" data-k="svc-back" data-nav-back data-page-back') +
    `<span class="ic">${serviceMark(service, name)}</span><h2 class="cs-dlg-name" id="svc-dlg-title">${esc(name)}</h2><span class="sp"></span>` +
    pageClose +
    `</div>`;
  let cards = "";
  if (entry.kind === "vision") {
    if (service === VISION_MODEL) cards = cardHTML(settingRow(t("speech.model"), `<div class="svc-pick">${visionPicker}</div>`));
  } else if (option) {
    if (option.id === "searxng") cards = cardHTML(urlRowHTML(option, v, brain?.searxng_url ?? ""));
    else if (option.needs_key || option.key_optional) cards = cardHTML(keyRowHTML(option, v, speech) + (speech ? speechTestHTML(v) : ""));
    if (speech) cards += speechCardHTML(speech, v, brain);
  }
  const inUse = !!row?.chosen && on && !!row.usable;
  const idle = v.busy !== null;
  const why = whyOf(entry.kind, service);
  const acts = inUse
    ? `<div class="action-row svc-acts"><span class="svc-inuse" role="status" data-k="svc-use">${ico("check")}<span>${esc(t("services.inUse"))}</span></span></div>`
    : actionRow({
      cls: "svc-acts",
      primary: { label: esc(t("services.useThis", { p0: name })), attrs: ` data-svc="use" data-service="${esc(service)}" data-k="svc-use"${!row?.usable || idle ? " disabled" : ""}` },
    });
  return head + (why ? `<p class="cs-desc svc-why">${esc(why)}</p>` : "") + cards + (entry.kind === "vision" && service === VISION_SAME && !row?.usable ? noticeHTML("sameVision") : "") + acts;
}

function pageHTML(v: ServicesView, visionPicker: string, brain: BrainSettings | null, names: ModelNames, pageClose: string): string {
  const open = v.open;
  const entry = open ? capability(open.kind) : undefined;
  if (!open || !entry) return "";
  const inner = open.service === null ? listViewHTML(entry, v, brain, names, pageClose) : subViewHTML(entry, open.service, v, visionPicker, brain, names, pageClose);
  const slide = v.slide === "in" ? " slide-in" : v.slide === "out" ? " slide-out" : "";
  const shown = open.service === null ? open.kind : `${open.kind}:${open.service}`;
  return (
    `<section class="svc-page" id="svc-dialog" data-svc-page="${entry.kind}" data-page-forward="${esc(shown)}" data-tab-page aria-labelledby="svc-dlg-title" tabindex="-1">` +
    `<div class="svc-view${slide}">${inner}</div></section>`
  );
}

function voiceChoices(option: SpeechOption, v: ServicesView, brain: BrainSettings | null) {
  const key = `speech_${option.id}_voice` as const;
  const value = brain?.[key] ?? "";
  const options = (v.speechVoices?.voices ?? option.voices).map(voice => ({
    value: voice.id,
    label: option.id === "edge" ? voice.name.replace(/Neural$/, "") :
      option.id === "openai" ? voice.name.replace(/^./, letter => letter.toUpperCase()) : voice.name,
  }));
  if (value && !options.some(voice => voice.value === value)) options.push({ value, label: value });
  options.unshift({ value: "", label: t(option.id === "edge" ? "speech.automatic" : "speech.defaultVoice") });
  return { key, value, options };
}

function modelChoices(option: SpeechOption, brain: BrainSettings | null, listed?: SpeechVoice[] | null) {
  const key = `speech_${option.id}_model` as keyof BrainSettings;
  const ids = listed?.length ? listed.map(row => row.id) : option.models;
  const saved = (brain as Record<string, unknown> | null)?.[key];
  const value = typeof saved === "string" && saved && (option.models.includes(saved) || option.lists_models) ? saved : ids[0] ?? "";
  const values = value && !ids.includes(value) ? [value, ...ids] : ids;
  return { key, value, options: values.map(value => ({ value, label: value })) };
}

function speechCardHTML(option: SpeechOption, v: ServicesView, brain: BrainSettings | null): string {
  const choices = voiceChoices(option, v, brain);
  const disabled = v.busy !== null ? " disabled" : "";
  const models = modelChoices(option, brain, v.speechModels);
  const model = t("speech.model");
  const modelRow = models.value ? settingRow(model, models.options.length > 1
    ? sel(models.options, models.value, model, ' data-svc="speech-model" data-k="speech-model"' + disabled)
    : `<span class="val">${esc(models.value)}</span>`) : "";
  const voice = t("speech.voice");
  const voiceRow = option.id === "fish_audio" ?
    settingRow(t("speech.voiceId"), fieldHTML("", choices.value, { id: "svc-speech-voice-id", label: t("speech.voiceId"), disabled: !!disabled }) +
      btn(esc(t("services.save")), "", ' data-svc="speech-save-voice"' + disabled)) :
    settingRow(voice, sel(choices.options, choices.value, voice, ' data-svc="speech-voice" data-k="speech-voice"' + disabled));
  const voicesError = v.speechVoices?.error ? `<p class="svc-note" role="status">${esc(t("speech.voicesFailed"))}</p>` : "";
  return cardHTML(modelRow + voiceRow + voicesError);
}

function speechTestHTML(v: ServicesView): string {
  if (v.busy === "speech-test") return `<p class="svc-tested testing" role="status">${esc(t("mcp.testing"))}</p>`;
  if (v.speechTest?.ok) return `<p class="svc-tested ok" role="status">${ico("check")}<span>${esc(t("mcp.tested"))}</span></p>`;
  if (v.speechTest?.error) return `<p class="svc-tested err" role="status">${esc(speechFailure(v.speechTest.error))}</p>`;
  return "";
}

export function servicesHTML(v: ServicesView, visionPicker: string, brain: BrainSettings | null, names: ModelNames = shortModel, pageClose = ""): string {
  if (v.open && capability(v.open.kind)) return pageHTML(v, visionPicker, brain, names, pageClose);
  const rows = CAPABILITIES.map((entry) => settingsItemHTML(entry, v, brain, names));
  return settingsSection(t("services.title"), rows, "", " data-svc-section") + servicesLoadError(v);
}

const servicesLoadError = (v: ServicesView): string =>
  v.status === "failed" ? `<div class="note" role="alert">${st("err", t("services.loadFailed"))}</div>` : "";

export function onboardingAbilitiesHTML(v: ServicesView, visionPicker: string, brain: BrainSettings | null): string {
  if (servicesPageOpen(v)) return servicesHTML(v, visionPicker, brain);
  const rows = CAPABILITIES.map((entry) => onboardingItemHTML(entry, v, brain)).join("");
  return `<section class="sgroup svc" data-svc-section><h2>${esc(t("services.title"))}</h2><div class="cs-list" data-stagger="svc">${rows}</div>${servicesLoadError(v)}</section>`;
}

export const servicesPageOpen = (v: ServicesView | null | undefined): boolean => !!v?.open && !!capability(v.open.kind);

export interface ServicesHost {
  root?: HTMLElement;
  visible(): boolean;
  redraw(): void;
  brain(): BrainSettings | null;
  changeSetting(key: keyof BrainSettings, value: string | boolean): Promise<void>;
}

export interface ServicesPanel {
  openRepair(kind: Capability, service?: string | null): void;
  view(): ServicesView;
  load(): Promise<void>;
  click(target: Element): boolean;
  key(e: KeyboardEvent): boolean;
  chooseVision(id: string): Promise<void>;
  reset(): void;
  navView(): string;
  showNavView(key: string): void;
}

const focusOn = (selector: string): void => {
  if (typeof document !== "undefined") document.querySelector<HTMLElement>(selector)?.focus();
};

export function createServices(host: ServicesHost): ServicesPanel {
  let status: ServicesView["status"] = "loading";
  let busy: string | null = null;
  let open: ServicesView["open"] = null;
  let slide: ServicesView["slide"] = null;
  let loads = 0;
  let voiceLoads = 0;
  let replaceKey: ServicesView["replaceKey"] = null;
  let speechVoices: ServicesView["speechVoices"] = null;
  let speechModels: ServicesView["speechModels"] = null;
  let speechTest: ServicesView["speechTest"] = null;
  let searchTests: NonNullable<ServicesView["searchTests"]> = {};
  let searchRound = 0;

  const redraw = (): void => {
    if (host.visible()) host.redraw();
  };
  const view = (): ServicesView => ({ status, busy, open, slide, replaceKey, speechVoices, speechModels, speechTest, searchTests });
  const current = (): ServicesStatus | null => (typeof status === "object" ? status : null);

  function move(direction: "in" | "out"): void {
    slide = direction;
    redraw();
    slide = null;
  }

  async function load(): Promise<void> {
    const mine = ++loads;
    try {
      const next = await api.servicesStatus();
      if (mine !== loads) return;
      if (JSON.stringify(current()?.search.members) !== JSON.stringify(next.search.members)) forgetSearchTests();
      status = next;
    } catch {
      if (mine !== loads) return;
      if (typeof status !== "object") status = "failed";
    }
    redraw();
  }

  async function set(key: keyof BrainSettings, value: string | boolean): Promise<void> {
    forgetSearchTests();
    await host.changeSetting(key, value);
    await load();
  }

  const speechOption = (): SpeechOption | undefined =>
    open?.kind === "speech" ? current()?.speech?.options.find(option => option.id === open?.service) : undefined;

  function forgetSearchTests(): void {
    searchRound++;
    searchTests = Object.fromEntries(Object.entries(searchTests).filter(([, test]) => test === "testing"));
  }

  function clearDetails(): void {
    voiceLoads++;
    forgetSearchTests();
    replaceKey = speechVoices = speechModels = speechTest = null;
  }

  async function loadDetails(): Promise<void> {
    const option = speechOption();
    if (!option?.has_key || (option.id !== "elevenlabs" && !option.lists_models)) return;
    const page = open, mine = ++voiceLoads;
    const [voices, models] = await Promise.all([
      option.id === "elevenlabs" ? api.speechVoices(option.id).catch(() => ({ error: "network" })) : Promise.resolve(null),
      option.lists_models ? api.speechModels(option.id).catch(() => null) : Promise.resolve(null),
    ]);
    if (open !== page || mine !== voiceLoads) return;
    speechVoices = voices;
    speechModels = models?.models?.length ? models.models : null;
    redraw();
  }

  async function testSpeech(): Promise<void> {
    const option = speechOption();
    if (!option?.has_key || busy !== null) return;
    const page = open;
    busy = "speech-test";
    speechTest = null;
    redraw();
    const result = await api.speechTest(option.id).catch(() => ({ error: "network" }));
    if (busy === "speech-test") busy = null;
    if (open === page) speechTest = result;
    redraw();
  }

  async function testSearch(member: number): Promise<void> {
    if (searchTests[member] === "testing") return;
    const round = searchRound;
    searchTests = { ...searchTests, [member]: "testing" };
    redraw();
    const result = await api.searchTest(member).catch((): SearchTest => ({ error: "network" }));
    const { [member]: _, ...others } = searchTests;
    searchTests = round === searchRound ? { ...others, [member]: result } : others;
    redraw();
  }

  async function saveSpeechSetting(key: keyof BrainSettings, value: string): Promise<void> {
    if (busy !== null) return;
    busy = "speech-setting";
    speechTest = null;
    redraw();
    try {
      await set(key, value);
    } finally {
      if (busy === "speech-setting") busy = null;
      redraw();
    }
  }

  async function saveVoiceId(): Promise<void> {
    const option = speechOption();
    const field = (host.root ?? document).querySelector<HTMLInputElement>("#svc-speech-voice-id");
    if (option?.id !== "fish_audio" || !field) return;
    await saveSpeechSetting("speech_fish_audio_voice", field.value.trim());
    if (speechOption()?.has_key) await testSpeech();
  }

  function openDialog(kind: Capability, service: string | null = null): void {
    clearDetails();
    open = { kind, service };
    move("in");
    focusOn("#svc-dialog");
    void loadDetails();
  }

  function closeDialog(): void {
    if (!open) return;
    const kind = open.kind;
    open = null;
    clearDetails();
    redraw();
    focusOn(`[data-k="svc-open:${kind}"]`);
  }

  function showService(service: string): void {
    if (!open) return;
    clearDetails();
    open = { kind: open.kind, service };
    move("in");
    focusOn("#svc-dialog");
    void loadDetails();
  }

  function showList(): void {
    if (!open) return;
    const from = open.service;
    clearDetails();
    open = { kind: open.kind, service: null };
    move("out");
    if (from) focusOn(`[data-k="svc-svc:${typeof CSS !== "undefined" ? CSS.escape(from) : from}"]`);
  }

  function backToList(): void {
    if (open?.service) showList();
  }

  async function toggle(kind: Capability): Promise<void> {
    const entry = capability(kind);
    const now = current();
    if (!entry || !now || busy !== null) return;
    const brain = host.brain();
    if (isOn(kind, now, brain)) {
      busy = "switch";
      redraw();
      await set(entry.enabled, false);
      busy = null;
      redraw();
      return;
    }
    if (!canTurnOn(kind, now, brain)) {
      const chosen = chosenOf(kind, now, brain);
      if (open?.kind === kind) showService(chosen);
      else openDialog(kind, chosen);
      return;
    }
    busy = "switch";
    redraw();
    await set(entry.enabled, true);
    busy = null;
    redraw();
  }

  async function use(service: string): Promise<void> {
    const kind = open?.kind;
    const entry = kind ? capability(kind) : undefined;
    const now = current();
    if (!kind || !entry || !now || busy !== null) return;
    const brain = host.brain();
    const row = serviceRows(kind, now, brain).find((r) => r.id === service);
    if (!row?.usable || (row.chosen && isOn(kind, now, brain))) return;
    busy = "switch";
    forgetSearchTests();
    redraw();
    if (kind === "vision") {
      if (service === VISION_SAME) await host.changeSetting("vision_model", "");
    } else if (!row.chosen) await host.changeSetting(entry.setting, service);
    if (!isOn(kind, now, host.brain())) await host.changeSetting(entry.enabled, true);
    busy = null;
    await load();
  }

  async function saveKey(service: string): Promise<void> {
    if (busy !== null || typeof document === "undefined") return;
    const input = document.getElementById(keyInputId(service)) as HTMLInputElement | null;
    if (!input) return;
    const key = input.value.trim();
    if (key === "") return;
    const keep = (): void => { const field = document.getElementById(keyInputId(service)) as HTMLInputElement | null; if (field) field.value = key; };
    busy = service;
    redraw();
    keep();
    let saved = false;
    try {
      await api.servicesSetKey(service, key);
      clearDetails();
      saved = true;
    } catch (err) {
      toaster.info(describeError(err));
    }
    busy = null;
    await load();
    if (!saved) keep();
    void loadDetails();
    if (saved && open?.kind === "speech" && open.service === service) await testSpeech();
  }

  async function removeKey(service: string): Promise<void> {
    if (busy !== null) return;
    const name = speechOption()?.name ?? serviceName(service);
    const sure = await confirmDelete(name, {
      words: { title: t("services.removeKeyTitle", { p0: name }), hint: t("services.removeKeyHint", { p0: name }), action: t("services.remove") },
    });
    if (sure) await clearKey(service);
  }

  async function clearKey(service: string): Promise<void> {
    if (busy !== null) return;
    busy = service;
    redraw();
    try {
      await api.servicesClearKey(service);
      clearDetails();
    } catch (err) {
      toaster.info(describeError(err));
    }
    busy = null;
    await load();
    void loadDetails();
  }

  async function saveUrl(): Promise<void> {
    if (busy !== null || typeof document === "undefined") return;
    const input = document.getElementById(URL_INPUT_ID) as HTMLInputElement | null;
    if (!input) return;
    const url = input.value.trim();
    if (!isServiceUrl(url)) {
      toaster.info(t("services.urlInvalid"));
      return;
    }
    busy = "searxng";
    forgetSearchTests();
    redraw();
    await host.changeSetting("searxng_url", url);
    busy = null;
    await load();
  }

  function click(target: Element): boolean {
    const button = target.closest<HTMLElement>("[data-svc]");
    if (!button || (button as HTMLButtonElement).disabled) return false;
    const id = button.dataset.id ?? "";
    const service = button.dataset.service ?? "";
    switch (button.dataset.svc) {
      case "speech-model":
      case "speech-voice": {
        const option = speechOption();
        if (!option || busy !== null) return true;
        const choices = button.dataset.svc === "speech-model" ? modelChoices(option, host.brain(), speechModels) : voiceChoices(option, view(), host.brain());
        openMenu(button, choices.options, choices.value, next => {
          if (open?.service === option.id && next !== choices.value) void saveSpeechSetting(choices.key, next);
        });
        return true;
      }
      case "speech-save-voice":
        void saveVoiceId();
        return true;
      case "search-test":
        void testSearch(Number(id));
        return true;
      case "replace": {
        const at = open?.service;
        if (!at || busy !== null) return true;
        replaceKey = at;
        speechTest = null;
        redraw();
        focusOn("#" + keyInputId(at));
        return true;
      }
      case "cancel-replace":
        replaceKey = null;
        redraw();
        focusOn('[data-svc="replace"]');
        return true;
      case "open":
        if (capability(id)) openDialog(id as Capability);
        return true;
      case "toggle":
        void toggle(id as Capability);
        return true;
      case "close":
        if (busy === null && !keepEditedField(button.closest("#svc-dialog")!)) closeDialog();
        return true;
      case "service":
        showService(service);
        return true;
      case "back":
        if (busy === null && !keepEditedField(button.closest("#svc-dialog")!)) backToList();
        return true;
      case "use":
        void use(service);
        return true;
      case "save":
        void saveKey(service);
        return true;
      case "clear":
        void removeKey(service);
        return true;
      case "url":
        void saveUrl();
        return true;
    }
    return false;
  }

  function key(e: KeyboardEvent): boolean {
    const panel = typeof document !== "undefined" ? (host.root ?? document).querySelector<HTMLElement>("#svc-dialog") : null;
    const dialog = panel?.closest<HTMLElement>(".modal");
    if (e.key === "Escape" && dialog && !isTopLayer(dialog)) return false;
    if (e.key === "Escape" && open && !e.defaultPrevented) {
      e.preventDefault();
      if (busy !== null || (panel && keepEditedField(panel))) return true;
      const arrow = panel?.querySelector<HTMLElement>("[data-page-back]");
      if (arrow) arrow.click();
      else if (open.service) backToList();
      else closeDialog();
      return true;
    }
    const input = e.target as HTMLInputElement | null;
    if (e.key !== "Enter" || e.isComposing || !input?.id) return false;
    if (input.id === URL_INPUT_ID) {
      e.preventDefault();
      void saveUrl();
      return true;
    }
    if (input.id === "svc-speech-voice-id") {
      e.preventDefault();
      void saveVoiceId();
      return true;
    }
    if (!input.id.startsWith("svc-key-")) return false;
    e.preventDefault();
    void saveKey(input.id.slice("svc-key-".length));
    return true;
  }

  async function chooseVision(id: string): Promise<void> {
    await host.changeSetting("vision_model", id);
    await load();
  }

  function reset(): void {
    loads++;
    clearDetails();
    busy = null;
    open = null;
    slide = null;
  }

  const navView = (): string => (open ? `${open.kind}${open.service ? `:${open.service}` : ""}` : "");
  function showNavView(key: string): void {
    if (!key) { closeDialog(); return; }
    const at = key.indexOf(":");
    const kind = (at < 0 ? key : key.slice(0, at)) as Capability, service = at < 0 ? null : key.slice(at + 1);
    if (!open || open.kind !== kind) openDialog(kind, service);
    else if (service !== open.service) { if (service) showService(service); else showList(); }
  }

  return { view, load, click, key, chooseVision, reset, openRepair: openDialog, navView, showNavView };
}
