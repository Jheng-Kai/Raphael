// Search, reading, vision, PDF and speech services are configured in Settings > Tools.
// Capabilities use grouped settings rows and open their own pages. Keys are sent once to
// services.set_key and never retained in view state. The core returns configuration status only.
// servicesHTML draws snapshots; createServices owns actions.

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
import type { BrainSettings, ServiceOption, ServicesStatus, SpeechOption, SpeechVoice } from "./types";
import { type IconName, actionRow, btn, esc, fieldHTML, ico, backButton, iconBtn, iconButton, openMenu, row, sel, settingsSection, st, tg, toaster } from "./ui";

/** The capabilities, in the order of the list. */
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
  /** Whether the capability is on until the owner turns it off (the core's default). */
  on: boolean;
  label: () => string;
  about: () => string;
}[];

export type Capability = (typeof CAPABILITIES)[number]["kind"];

const capability = (kind: string): (typeof CAPABILITIES)[number] | undefined => CAPABILITIES.find((c) => c.kind === kind);

/** How long the dialog takes to go (connections.css: the way out of `.cs-scrim`). */

/** The services by their names: brands, the same in every language. `builtin` is said in the window's language. */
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
};

/** Each named service uses its own brand mark from service-icons.ts. */
const MARKS: Record<string, ServiceIconId> = {
  openrouter: "openrouter", brave: "brave", tavily: "tavily", exa: "exa",
  searxng: "searxng", jina: "jina", firecrawl: "firecrawl",
  openai: "openai", elevenlabs: "elevenlabs", gemini: "googlegemini",
};

/** App-owned icons for choices without a bundled provider mark. */
const LOCAL_ICONS: Record<string, IconName> = {
  builtin: "monitor", same: "sparkle", model: "bot", edge: "volume2", fish_audio: "volume2",
};

function serviceMark(id: string, name: string): string {
  const local = LOCAL_ICONS[id];
  return local ? `<span class="mono md" aria-hidden="true">${ico(local)}</span>` : iconHTML(name, MARKS[id] ?? null, "md");
}

/**
 * What choosing a service means, in one line: what it costs and what it needs. Shown under the service in the list and at the top of its page.
 */
const WHY: Record<string, MessageKey> = {
  "search.openrouter": "services.why.searchOpenrouter", "search.brave": "services.why.searchBrave", "search.tavily": "services.why.searchTavily",
  "search.exa": "services.why.searchExa", "search.searxng": "services.why.searchSearxng",
  "read.builtin": "services.why.readBuiltin", "read.jina": "services.why.readJina", "read.firecrawl": "services.why.readFirecrawl", "read.tavily": "services.why.readTavily",
  "pdf.builtin": "services.why.pdfBuiltin", "pdf.openrouter": "services.why.pdfOpenrouter",
  "vision.same": "services.why.visionSame", "vision.model": "services.why.visionModel",
};
const tr = t as unknown as (key: MessageKey) => string;
const whyOf = (kind: Capability, id: string): string => (WHY[`${kind}.${id}`] ? tr(WHY[`${kind}.${id}`]!) : "");

/** The name of a service: 內建 for this computer's own, its brand for the others, its id for one this app does not know yet. */
export const serviceName = (id: string): string => (id === "builtin" ? t("services.builtin") : (NAMES[id] ?? id));

/** The vision "services": the model that answers, or one chosen to look at images (the picker's). */
export const VISION_SAME = "same";
export const VISION_MODEL = "model";

export interface ServicesView {
  status: ServicesStatus | "loading" | "failed";
  /** The service whose key or address is on its way to the core, or being removed; "switch" while a switch is being turned. */
  busy: string | null;
  /** The dialog that is open: the capability, and the service whose settings are shown in place of the list (null: the list). */
  open: { kind: Capability; service: string | null } | null;
  /** Which way the dialog's view is moving, for the one drawing that follows a change of view. */
  slide: "in" | "out" | null;
  replaceKey?: string | null;
  speechVoices?: { voices?: SpeechVoice[]; error?: string } | null;
  /** The models the provider listed for the account, or null while none are listed. */
  speechModels?: SpeechVoice[] | null;
  speechTest?: { ok?: boolean; error?: string } | null;
}

export const emptyServicesView = (): ServicesView => ({ status: "loading", busy: null, open: null, slide: null });

/** The id of the field of `service`'s key on the page. */
export const keyInputId = (service: string): string => `svc-key-${service}`;
/** The id of SearXNG's address field. */
export const URL_INPUT_ID = "svc-url";

/** Whether `text` may be SearXNG's address: blank (none), or an http(s) URL. */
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

// ---------- what is on, what is chosen, what can be used ----------

const loaded = (v: ServicesView): ServicesStatus | null => (typeof v.status === "object" ? v.status : null);

/** The last part of a model's id (`anthropic/claude-haiku-5.5` is `claude-haiku-5.5`), for a window that has no catalogue to name it. */
const shortModel = (id: string): string => id.slice(id.lastIndexOf("/") + 1);
/** What the small muted words call a model: the catalogue's name for it ("GPT-6 Sol"), never its id. */
export type ModelNames = (id: string) => string;

/**
 * Whether the owner has `kind` on. The settings the window holds are the freshest (they change the
 * moment a switch is turned, while the status is read again a moment later); the core's status
 * says it when the settings are not there yet, and the default (on) before that.
 */
export function isOn(kind: Capability, status: ServicesStatus | null, brain: BrainSettings | null): boolean {
  const entry = capability(kind)!;
  const saved = brain?.[entry.enabled];
  if (typeof saved === "boolean") return saved;
  return status?.[kind]?.enabled ?? entry.on;
}

/** The id of the service in use for `kind` (for the vision: `VISION_SAME` or `VISION_MODEL`). */
export function chosenOf(kind: Capability, status: ServicesStatus | null, brain: BrainSettings | null): string {
  if (kind === "vision") return (status?.vision.model ?? brain?.vision_model ?? "") === "" ? VISION_SAME : VISION_MODEL;
  const entry = capability(kind)!;
  return status?.[kind]?.service ?? String(brain?.[entry.setting] ?? (kind === "speech" ? "edge" : ""));
}

/** What the open dialog lists for one service. */
export interface ServiceRow {
  id: string;
  name: string;
  /** The muted words under the name. */
  note: string;
  /** In use: the one the capability stands on. */
  chosen: boolean;
  /** It can be used now: it has what it needs (a key, an address). */
  usable: boolean;
  /** It has a mark of its own in the app. */
  mark: ServiceIconId | null;
}

/** What a service says of itself under its name. */
function noteOf(option: ServiceOption): string {
  if (option.id === "searxng") return t(option.url_set ? "services.keySet" : "services.needUrl");
  if (option.needs_key) return t(option.has_key ? "services.keySet" : "services.needKey");
  if (option.key_optional) return t(option.has_key ? "services.keySet" : "services.noKey");
  if (option.id === "builtin") return t("services.local");
  if (option.id === "edge") return t("speech.edge");
  if (option.id === "openrouter") return t("services.shared");
  return "";
}

/** Whether `option` can be used now: its key is stored (when it needs one), SearXNG's address is set. */
export function usableOption(option: ServiceOption): boolean {
  if (option.needs_key && !option.has_key) return false;
  if (option.id === "searxng" && !option.url_set) return false;
  return true;
}

/** The services of `kind` as the dialog lists them; none until the core has said. */
export function serviceRows(kind: Capability, status: ServicesStatus | null, brain: BrainSettings | null, names: ModelNames = shortModel): ServiceRow[] {
  if (!status) return [];
  const chosen = chosenOf(kind, status, brain);
  if (kind === "vision") {
    const model = status.vision.model;
    const sees = status.vision.supports_images !== false;
    // The model that really reads the images: a command-line brain never does, so the core names the one it falls back to.
    const resolved = names(status.vision.resolved_model ?? "");
    return [
      { id: VISION_SAME, name: t("services.sameAsAnswer"), note: chosen === VISION_SAME ? resolved : "", chosen: chosen === VISION_SAME, usable: chosen !== VISION_SAME || sees, mark: null },
      { id: VISION_MODEL, name: t("services.visionModel"), note: names(model), chosen: chosen === VISION_MODEL, usable: model !== "" && sees, mark: null },
    ];
  }
  const options: (ServiceOption | SpeechOption)[] = status[kind]?.options ?? [];
  return options.map((option) => ({
    id: option.id,
    name: "name" in option ? option.name : serviceName(option.id),
    note: noteOf(option),
    chosen: option.id === chosen,
    usable: usableOption(option),
    mark: MARKS[option.id] ?? null,
  }));
}

/** The words under a row's name that say which service is in use, whole: never a cut name or a raw model id; 「尚未設定」 while none is set up. */
function nowLabel(kind: Capability, status: ServicesStatus | null, brain: BrainSettings | null, names: ModelNames): string {
  const chosen = chosenOf(kind, status, brain);
  if (kind === "vision") return t("services.nowUsing", { p0: names(status?.vision.resolved_model || status?.vision.model || brain?.vision_model || "") || t("services.sameAsAnswer") });
  // The core says "none" while nothing is set up (the default search): no service is no name. Before it has said (the setting
  // is still "auto", or unknown), the line stays empty rather than name a service that may not be the one.
  if (chosen === "none") return t("services.nowNone");
  const name = kind === "speech" ? status?.speech?.options.find(option => option.id === chosen)?.name : undefined;
  return chosen === "" || chosen === "auto" ? "" : t("services.nowUsing", { p0: name ?? serviceName(chosen) });
}

/** Whether the service in use for `kind` can be used now (a status the core has not given: no). */
export function canTurnOn(kind: Capability, status: ServicesStatus | null, brain: BrainSettings | null): boolean {
  const chosen = chosenOf(kind, status, brain);
  return serviceRows(kind, status, brain).some((row) => row.id === chosen && row.usable);
}

// ---------- drawing ----------

/** A capability's picture: its icon, bare. */
const capIcon = (icon: IconName, size = ""): string => `<span class="ic svc-ic${size ? " " + size : ""}" aria-hidden="true">${ico(icon)}</span>`;

function capabilitySwitch(entry: (typeof CAPABILITIES)[number], v: ServicesView, brain: BrainSettings | null): string {
  const status = loaded(v);
  const id = entry.kind;
  return tg(isOn(id, status, brain), t("services.switch", { p0: entry.label() }),
    ` data-svc="toggle" data-id="${id}" data-k="svc-toggle:${id}"${status && v.busy === null ? "" : " disabled"}`);
}

/** One settings row with its own switch and an independent button to open the capability. */
function settingsItemHTML(entry: (typeof CAPABILITIES)[number], v: ServicesView, brain: BrainSettings | null, names: ModelNames): string {
  const id = entry.kind;
  const name = entry.label();
  const detail = nowLabel(id, loaded(v), brain, names) || entry.about();
  const open = ` data-svc="open" data-id="${id}"`;
  return row(esc(name), esc(detail), capabilitySwitch(entry, v, brain) + iconBtn("right", name, `${open} data-k="svc-open:${id}"`), { attrs: open });
}

/** The first-run guide's ability row, with a mark and a description. */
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

/**
 * The page of a service is cards, one per group. A card's rows stand at one height with a hairline between: the name of what the
 * row holds at the left, its value or its control at the right, so every label starts at one edge and every control ends at one.
 */
const cardHTML = (rows: string): string => (rows ? `<div class="svc-card">${rows}</div>` : "");
const settingRow = (label: string, control: string, attrs = ""): string => row(esc(label), "", control, { cls: "svc-row", attrs });

/** Removing a stored key: the unplugged plug the connected accounts have, red (the key is a stored secret), asked in the shared dialog. */
const removeButton = (name: string, attrs: string): string =>
  iconButton("unplug", `${t("services.remove")} ${name}`, attrs, "row svc-remove", { danger: true });

/**
 * The row of a service's key: the field and its save, or 「已設定」 in muted words with two small icon buttons, to replace the key
 * (the field opens in the row) and to remove it. Jina's key is optional: its row says so.
 */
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

/** SearXNG's address, as the settings have it (no secret: it is shown in its field to be changed). */
function urlRowHTML(option: ServiceOption, v: ServicesView, url: string): string {
  const name = serviceName(option.id);
  const off = v.busy === option.id ? " disabled" : "";
  return settingRow(t("services.url", { p0: name }),
    fieldHTML("https://…", url, { id: URL_INPUT_ID, label: t("services.url", { p0: name }), disabled: v.busy === option.id }) +
    btn(esc(t("services.save")), "", ` data-svc="url" data-service="${esc(option.id)}"${off}`), ` data-svc-line="${esc(option.id)}"`);
}

/** The dialog's first view: the services of the capability, under 「已安裝」. */
function listViewHTML(entry: (typeof CAPABILITIES)[number], v: ServicesView, brain: BrainSettings | null, names: ModelNames, pageClose: string): string {
  const status = loaded(v);
  const name = entry.label();
  const on = isOn(entry.kind, status, brain);
  const head =
    `<div class="cs-dlg-head svc-head">` +
    backButton(t("conn.back"), ' data-svc="close" data-k="svc-close" data-nav-back data-page-back') +
    `${capIcon(entry.icon, "md")}<h2 class="cs-dlg-name" id="svc-dlg-title">${esc(name)}</h2><span class="sp"></span>` +
    tg(on, t("services.switch", { p0: name }), ` data-svc="toggle" data-id="${entry.kind}" data-k="svc-dlg-toggle"${status && v.busy === null ? "" : " disabled"}`) +
    pageClose + `</div>`;
  if (!status) {
    const body = v.status === "failed" ? `<div class="alert core-note" role="alert">${st("err", t("services.loadFailed"))}</div>` : `<p class="settings-loading" role="status">${esc(t("conn.loading"))}</p>`;
    return head + body;
  }
  const rows = serviceRows(entry.kind, status, brain, names)
    .map((row) => {
      const mark = serviceMark(row.id, row.name);
      const why = whyOf(entry.kind, row.id);
      return (
        `<div class="cs-item svc-srv" data-svc="service" data-service="${esc(row.id)}">` +
        btn(
          `<span class="ic">${mark}</span><span class="tx"><span class="nm">${esc(row.name)}${row.note ? `<span class="svc-tag">${esc(row.note)}</span>` : ""}</span>${why ? `<span class="ds">${esc(why)}</span>` : ""}</span>`,
          "cs-open",
          ` data-svc="service" data-service="${esc(row.id)}" data-k="svc-svc:${esc(row.id)}"`,
        ) +
        `<span class="svc-chk"${row.chosen ? ` role="img" aria-label="${esc(t("services.inUse"))}">${ico("check")}` : ' aria-hidden="true">'}</span>` +
        `<span class="chev" aria-hidden="true">${ico("right")}</span></div>`
      );
    })
    .join("");
  return head + `<h3 class="svc-h">${esc(t("services.installed"))}</h3><div class="cs-list" data-stagger="svc:${entry.kind}">${rows}</div>`;
}

/** The service setup page owns its shared key/address and Use action. */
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
  // The footer offers Use until the provider is active, then shows its status.
  const acts = inUse
    ? `<div class="action-row svc-acts"><span class="svc-inuse" role="status" data-k="svc-use">${ico("check")}<span>${esc(t("services.inUse"))}</span></span></div>`
    : actionRow({
      cls: "svc-acts",
      primary: { label: esc(t("services.useThis", { p0: name })), attrs: ` data-svc="use" data-service="${esc(service)}" data-k="svc-use"${!row?.usable || idle ? " disabled" : ""}` },
    });
  return head + (why ? `<p class="cs-desc svc-why">${esc(why)}</p>` : "") + cards + (entry.kind === "vision" && service === VISION_SAME && !row?.usable ? noticeHTML("sameVision") : "") + acts;
}

/**
 * A capability's own page in place of the list in the tab (as Team skills opens a plugin): its services, then one
 * service's settings. The way back, Esc and a step back go up one level; nothing covers the settings.
 */
function pageHTML(v: ServicesView, visionPicker: string, brain: BrainSettings | null, names: ModelNames, pageClose: string): string {
  const open = v.open;
  const entry = open ? capability(open.kind) : undefined;
  if (!open || !entry) return "";
  const inner = open.service === null ? listViewHTML(entry, v, brain, names, pageClose) : subViewHTML(entry, open.service, v, visionPicker, brain, names, pageClose);
  const slide = v.slide === "in" ? " slide-in" : v.slide === "out" ? " slide-out" : "";
  // The page names what it shows (the same words as `navView`), so that a step forward can reopen it after a step back.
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

/**
 * The model a provider speaks with, as saved, or its first; offered from the list the provider gave for the account when
 * it lists its own, else from the documented models. A saved model the list leaves out stays on the menu.
 */
function modelChoices(option: SpeechOption, brain: BrainSettings | null, listed?: SpeechVoice[] | null) {
  const key = `speech_${option.id}_model` as keyof BrainSettings;
  const ids = listed?.length ? listed.map(row => row.id) : option.models;
  const saved = (brain as Record<string, unknown> | null)?.[key];
  const value = typeof saved === "string" && saved && (option.models.includes(saved) || option.lists_models) ? saved : ids[0] ?? "";
  const values = value && !ids.includes(value) ? [value, ...ids] : ids;
  return { key, value, options: values.map(value => ({ value, label: value })) };
}

/**
 * The speech card shows the model and voice. A fixed model is shown as a value.
 * Fish Audio accepts a voice ID in a field with its own Save button.
 */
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

/** The outcome of the test a save ran: under way, a mark that pops in with 「連線成功」, or the cause. */
function speechTestHTML(v: ServicesView): string {
  if (v.busy === "speech-test") return `<p class="svc-tested testing" role="status">${esc(t("mcp.testing"))}</p>`;
  if (v.speechTest?.ok) return `<p class="svc-tested ok" role="status">${ico("check")}<span>${esc(t("mcp.tested"))}</span></p>`;
  if (v.speechTest?.error) return `<p class="svc-tested err" role="status">${esc(speechFailure(v.speechTest.error))}</p>`;
  return "";
}

/**
 * The section and, when one is open, the dialog of a capability. `visionPicker` is the button of the
 * 看圖片 picker (`modelPickerHTML`), which the settings draw with the catalog they hold; it is in the
 * dialog's page for 「指定模型」 only. `brain` gives what is chosen while the core has not said
 * (`status` is loading or failed).
 */
export function servicesHTML(v: ServicesView, visionPicker: string, brain: BrainSettings | null, names: ModelNames = shortModel, pageClose = ""): string {
  if (v.open && capability(v.open.kind)) return pageHTML(v, visionPicker, brain, names, pageClose);
  const rows = CAPABILITIES.map((entry) => settingsItemHTML(entry, v, brain, names));
  return settingsSection(t("services.title"), rows, "", " data-svc-section") + servicesLoadError(v);
}

const servicesLoadError = (v: ServicesView): string =>
  v.status === "failed" ? `<div class="note" role="alert">${st("err", t("services.loadFailed"))}</div>` : "";

/** The guide uses its own ability list and the same capability and provider pages as Settings. */
export function onboardingAbilitiesHTML(v: ServicesView, visionPicker: string, brain: BrainSettings | null): string {
  if (servicesPageOpen(v)) return servicesHTML(v, visionPicker, brain);
  const rows = CAPABILITIES.map((entry) => onboardingItemHTML(entry, v, brain)).join("");
  return `<section class="sgroup svc" data-svc-section><h2>${esc(t("services.title"))}</h2><div class="cs-list" data-stagger="svc">${rows}</div>${servicesLoadError(v)}</section>`;
}

/** Whether a capability's page stands in the tab in place of the list. */
export const servicesPageOpen = (v: ServicesView | null | undefined): boolean => !!v?.open && !!capability(v.open.kind);

// ---------- state ----------

export interface ServicesHost {
  root?: HTMLElement;
  visible(): boolean;
  redraw(): void;
  /** The settings of the brain as the window holds them now (null before they are read). */
  brain(): BrainSettings | null;
  /** Changes a setting of the brain (`settings.set`) the way the rest of the panel does; tells a refusal itself. */
  changeSetting(key: keyof BrainSettings, value: string | boolean): Promise<void>;
}

export interface ServicesPanel {
  openRepair(kind: Capability, service?: string | null): void;
  view(): ServicesView;
  load(): Promise<void>;
  /** A click on the page: whether it was the section's. */
  click(target: Element): boolean;
  /** Enter in one of the dialog's fields sends it; Esc with the dialog open closes it. */
  key(e: KeyboardEvent): boolean;
  /** The 看圖片 picker chose `id` ("" is 「與回答相同」). */
  chooseVision(id: string): Promise<void>;
  reset(): void;
  /** The dialog on screen in words the way back keeps: its capability, and the service shown in it (`search:brave`); "" for none. */
  navView(): string;
  /** Shows the dialog `navView` named, or closes it for "". */
  showNavView(key: string): void;
}

/** Focuses the element `selector` names, if the page is there (not in a test without one). */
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

  const redraw = (): void => {
    if (host.visible()) host.redraw();
  };
  const view = (): ServicesView => ({ status, busy, open, slide, replaceKey, speechVoices, speechModels, speechTest });
  const current = (): ServicesStatus | null => (typeof status === "object" ? status : null);

  /** Draws once with the movement of the dialog's view, which only that drawing has. */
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
      status = next;
    } catch {
      if (mine !== loads) return;
      if (typeof status !== "object") status = "failed";
    }
    redraw();
  }

  async function set(key: keyof BrainSettings, value: string | boolean): Promise<void> {
    await host.changeSetting(key, value);
    await load();
  }

  const speechOption = (): SpeechOption | undefined =>
    open?.kind === "speech" ? current()?.speech?.options.find(option => option.id === open?.service) : undefined;

  function clearDetails(): void {
    voiceLoads++;
    replaceKey = speechVoices = speechModels = speechTest = null;
  }

  /** The voices and the models a provider lists for the account, once its key is in. */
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

  // ----- the dialog -----

  /** Opens the page of `kind` at its list, or at one service's settings, with the focus in it. */
  function openDialog(kind: Capability, service: string | null = null): void {
    clearDetails();
    open = { kind, service };
    move("in");
    focusOn("#svc-dialog");
    void loadDetails();
  }

  /** Back to the list of the tab, the focus on the row the page was opened from. */
  function closeDialog(): void {
    if (!open) return;
    const kind = open.kind;
    open = null;
    clearDetails();
    redraw();
    focusOn(`[data-k="svc-open:${kind}"]`);
  }

  /** Shows one service's settings in place of the list. */
  function showService(service: string): void {
    if (!open) return;
    clearDetails();
    open = { kind: open.kind, service };
    move("in");
    focusOn("#svc-dialog");
    void loadDetails();
  }

  /** Back to the list, the focus on the service it came from. */
  function showList(): void {
    if (!open) return;
    const from = open.service;
    clearDetails();
    open = { kind: open.kind, service: null };
    move("out");
    if (from) focusOn(`[data-k="svc-svc:${typeof CSS !== "undefined" ? CSS.escape(from) : from}"]`);
  }

  /** The page's back arrow from a service; what it closed is kept for a step forward by the tab's pages (`bindPageForward`). */
  function backToList(): void {
    if (open?.service) showList();
  }

  // ----- the switch and 「使用」 -----

  /**
   * The switch of `kind`: off turns it off; on turns it on when the service in use can be used, and
   * otherwise opens that service's settings (there is a key or an address to give).
   */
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

  /** 「使用」: the service becomes the one in use, and the capability is turned on if it was off. */
  async function use(service: string): Promise<void> {
    const kind = open?.kind;
    const entry = kind ? capability(kind) : undefined;
    const now = current();
    if (!kind || !entry || !now || busy !== null) return;
    const brain = host.brain();
    const row = serviceRows(kind, now, brain).find((r) => r.id === service);
    if (!row?.usable || (row.chosen && isOn(kind, now, brain))) return;
    busy = "switch";
    redraw();
    if (kind === "vision") {
      if (service === VISION_SAME) await host.changeSetting("vision_model", "");
    } else if (!row.chosen) await host.changeSetting(entry.setting, service);
    if (!isOn(kind, now, host.brain())) await host.changeSetting(entry.enabled, true);
    busy = null;
    await load();
  }

  // ----- keys and the address -----

  /**
   * Sends the key typed for `service` to the vault. The field is emptied first, so that the key is
   * on the page no longer than the press that sent it; a key that is refused is typed again.
   */
  async function saveKey(service: string): Promise<void> {
    if (busy !== null || typeof document === "undefined") return;
    const input = document.getElementById(keyInputId(service)) as HTMLInputElement | null;
    if (!input) return;
    const key = input.value.trim();
    input.value = "";
    if (key === "") return;
    busy = service;
    redraw();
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
    void loadDetails();
    // A speech key is tried at once: the page says it works, or why not, without a button to test.
    if (saved && open?.kind === "speech" && open.service === service) await testSpeech();
  }

  /** Removing a stored key asks first, in the shared confirmation. */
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
    redraw();
    await host.changeSetting("searxng_url", url);
    busy = null;
    await load();
  }

  // ----- the page's events -----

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

  /** Esc closes the dialog; Enter in a key's field sends it, as 「儲存」 does; Enter in the address saves it. */
  function key(e: KeyboardEvent): boolean {
    const panel = typeof document !== "undefined" ? (host.root ?? document).querySelector<HTMLElement>("#svc-dialog") : null;
    // Esc on a page goes up one level before it closes Settings, as Team skills does; a menu open over it takes it first.
    const dialog = panel?.closest<HTMLElement>(".modal");
    if (e.key === "Escape" && dialog && !isTopLayer(dialog)) return false;
    if (e.key === "Escape" && open && !e.defaultPrevented) {
      e.preventDefault();
      if (busy !== null || (panel && keepEditedField(panel))) return true;
      // The page's own arrow does it, so that Esc, the arrow and a step back all leave the same trail for a step forward.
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

  /** The picker chose a model (or 「與回答相同」, ""): it is the one chosen; 「使用」 turns the capability on if it is off. */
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

  /** The page on screen, as the settings' way back keeps it. */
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
