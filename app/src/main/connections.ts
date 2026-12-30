import { rememberLayerBack } from "./nav-history";
import { bindNavLayer, keepEditedField } from "./nav-layers";
import { noticeHTML } from "./missing";
import * as api from "./api";
import { type InventoryView, appOf, connectedCount, countUnknown, isConnected, whyNot } from "./apps-inventory";
import { confirmDelete, openDialog as openMemberDialog } from "./member-dialogs";
import { managedGroup, pluginTool, storePlugin, type ManagedConnector } from "./plugins-data";
import { type ConnectionForm, draftRequest, revealReport } from "./connection-draft";
export { type ConnectionForm, type PairDraft, parseMcpPairs } from "./connection-draft";
import { openMcpImport } from "./mcp-import";
import { isTopLayer, registerDismissal } from "./dismissals";
import { dayLabel, describeError, formatClock, formatShortDateTime, listText } from "./format";
import { getLocale, t } from "./i18n";
import { loadingHTML } from "./loading";
import { linkedText } from "./message-content";
import { STORE_GROUPS, popularApp, popularRank, storeGroup, storeMatches, storeNameRank, storeNear } from "./store-finder";
import type { MessageKey } from "./i18n/zh-TW";
import { serviceIconOf } from "./service-icons";
import { entryIcon, iconHTML, markLogo } from "./service-mark";
export { entryIcon, iconHTML } from "./service-mark";
import type { AppState, AuditEntry, ConnectionGroup, ConnectionTool, MainEvent, StoreService, Words } from "./types";
import { clearFieldError, type Choice, type IconName, actionRow, btn, closeMenu, esc, fieldHTML, ico, iconBtn, backButton, headerCloseButton, iconButton, openPopover, pageBar, revealButton, row, sel, st, tg, toaster } from "./ui";
import { pickFramedPicture } from "./avatar-settings";

const LOGIN_STOP_MS = 600_000;

const tr = t as unknown as (key: MessageKey) => string;
const STORE_GROUP_LABELS: Record<string, MessageKey> = {
  communication: "store.group.communication",
  productivity: "store.group.productivity",
  development: "store.group.development",
  documents: "store.group.documents",
  marketing: "store.group.marketing",
  sales: "store.group.sales",
  finance: "store.group.finance",
  media: "store.group.media",
  other: "store.group.other",
};

const GRANTS_URL: Record<string, string> = { github: "https://github.com/settings/applications" };

const AUDIT_SHOWN = 5;
const AUDIT_READ = 50;

export type Screen = "apps" | "connected";
type AppSection = "apps" | "waiting" | "off";
export interface OpenApp {
  kind: "app" | "group";
  id: string;
}
export type ToolKind = ConnectionTool["kind"];

export interface Login {
  target: string;
  name: string;
}


export interface ConnectionsView {
  configured: boolean | null;
  categories: Choice[];
  category: string;
  keyOpen: boolean;
  keyBusy: boolean;
  keyError: "" | "openrouter_key" | "consumer_key" | "auth" | "unreachable" | "unknown";
  groups: ConnectionGroup[] | "loading" | "failed";
  detailsFailed?: boolean;
  catalog: StoreService[] | "loading" | "failed";
  composioCatalog: StoreService[] | "loading" | "failed";
  composioApps?: boolean;
  inventory: InventoryView;
  placed?: ReadonlyMap<string, AppSection>;
  audit: AuditEntry[];
  screen: Screen;
  search: string;
  held?: boolean;
  shown?: number;
  recommendedAll?: boolean;
  open: OpenApp | null;
  toolsOpen: boolean;
  auditOpen: boolean;
  busy: ReadonlySet<string>;
  login: Login | null;
  loginError: { target: string; kind: string } | null;
  rowTimeout?: string | null;
  dialogNotice: { text: string; kind: "ok" | "err" } | null;
  form: ConnectionForm | null;
  now: number;
}

export const emptyConnectionsView = (): ConnectionsView => ({
  configured: null, categories: [], category: "", keyOpen: false, keyBusy: false, keyError: "",
  groups: "loading",
  catalog: "loading",
  composioCatalog: "loading",
  inventory: "loading",
  audit: [],
  screen: "apps",
  search: "",
  open: null,
  toolsOpen: false,
  auditOpen: false,
  busy: new Set(),
  login: null,
  loginError: null,
  dialogNotice: null,
  form: null,
  now: Date.now(),
});

const emptyForm = (): ConnectionForm => ({
  type: "stdio",
  name: "",
  command: "",
  args: "",
  url: "",
  pairLines: "",
  busy: false,
  error: null,
});

const PRESET_FORMS: Record<string, Pick<ConnectionForm, "type" | "name" | "pairLines" | "urlHint">> = {
  n8n: { type: "http", name: "n8n", pairLines: "Authorization=Bearer ", urlHint: "https://n8n.example.com/mcp-server/http" },
};

export function ownServerApps(serverOf: (icon: string) => string | null = () => null): StoreService[] {
  const said = (key: "store.n8nSummary" | "store.n8nAbout"): Words => { const text = t(key); return { "zh-TW": text, en: text, ja: text }; };
  const examples = [t("store.n8nTry")];
  return [{
    id: "n8n", name: "n8n", publisher: "n8n", url: "", category: "productivity", icon: "n8n", popular: false, auth: "none",
    summary: said("store.n8nSummary"), about: said("store.n8nAbout"), examples: { "zh-TW": examples, en: examples, ja: examples },
    server_id: serverOf("n8n"),
  }];
}

export function ownServerForm(id: string): { name: string; urlHint: string; header: string; prefix: string } | null {
  const preset = PRESET_FORMS[id];
  if (!preset) return null;
  const [header = "Authorization", prefix = ""] = (preset.pairLines ?? "").split(/=(.*)/s);
  return { name: preset.name, urlHint: preset.urlHint ?? "", header, prefix };
}

export const OWN_GOOGLE = "google";
export function ownGoogleEntry(googleId: string | null): StoreService {
  const said = (key: "plugins.googleDescription" | "store.googleAbout"): Words => { const text = t(key); return { "zh-TW": text, en: text, ja: text }; };
  const examples = [t("store.googleSetUp")];
  return {
    id: OWN_GOOGLE, name: t("plugins.privateGoogle"), publisher: "Google", url: "", category: "productivity", icon: "google", popular: false, auth: "none",
    summary: said("plugins.googleDescription"), about: said("store.googleAbout"), examples: { "zh-TW": examples, en: examples, ja: examples },
    server_id: googleId,
  };
}

function presetEntries(v: ConnectionsView): StoreService[] {
  if (!Array.isArray(v.catalog)) return [];
  const groups = Array.isArray(v.groups) ? v.groups : [];
  return [...ownServerApps((icon) => groups.find((g) => serviceIconOf({ name: g.name, url: g.url }) === icon)?.id ?? null),
    ownGoogleEntry(groups.find((g) => g.source === "google")?.id ?? null)];
}

const typeChoices = (): Choice[] => [
  { value: "stdio", label: t("mcp.commandTab") },
  { value: "http", label: t("mcp.urlTab") },
];

const words = (w: Words): string => w[getLocale()] ?? w.en;

const FAILURES: Record<string, MessageKey> = {
  mcp_unavailable: "missing.installation",
  not_found: "conn.err.not_found",
  timeout: "conn.err.timeout",
  auth: "conn.err.auth",
  network: "conn.err.network",
  protocol: "conn.err.protocol",
  missing_secret: "conn.err.missing_secret",
  gone: "conn.err.gone",
  denied: "conn.err.denied",
  toolkit_not_allowed: "conn.err.toolkit_not_allowed",
  invalid_request: "conn.err.invalid_request",
  error: "conn.err.error",
};

const failureText = (kind: string | null): string => tr(FAILURES[kind ?? ""] ?? FAILURES.error);

function loginFailure(kind: string): string {
  if (kind === "toolkit_not_allowed") return failureText(kind);
  if (kind === "denied") return t("conn.loginFail.denied");
  if (kind === "timeout") return t("conn.loginFail.timeout");
  return t("conn.loginFail.other", { p0: failureText(kind) });
}

const timeoutHTML = (): string => `<div class="note" role="status">${st("idle", loginFailure("timeout"))}</div>`;

const loginErrorHTML = (v: ConnectionsView, target: string): string =>
  v.loginError?.target !== target ? ""
  : v.loginError.kind === "timeout" ? timeoutHTML()
  : `<div class="note" role="alert">${st("err", loginFailure(v.loginError.kind))}</div>`;

const dialogNoticeHTML = (v: ConnectionsView): string => v.dialogNotice
  ? `<div class="note" role="${v.dialogNotice.kind === "err" ? "alert" : "status"}" data-cs-notice>${st(v.dialogNotice.kind, v.dialogNotice.text)}</div>` : "";

function entryOf(g: ConnectionGroup, v: ConnectionsView): StoreService | undefined {
  return g.catalog_id && Array.isArray(v.catalog) ? v.catalog.find((s) => s.id === g.catalog_id) : undefined;
}

const customServer = (g: ConnectionGroup): boolean => !g.source && !g.catalog_id;
export const needsLogin = (g: ConnectionGroup): boolean => g.auth !== "none" && g.status === "error" && g.error === "auth";
const WAITING_ACCOUNT: readonly string[] = ["INITIALIZING", "INITIATED"];
export const deadAccounts = (g: ConnectionGroup): string[] =>
  g.source === "composio" ? (g.accounts ?? []).filter((a) => a.status !== "ACTIVE" && !WAITING_ACCOUNT.includes(a.status)).flatMap((a) => a.id ? [a.id] : []) : [];

export function examplePrompt(s: StoreService | undefined): string | null {
  if (!s) return null;
  return (s.examples[getLocale()] ?? s.examples.en ?? [])[0] ?? null;
}

function groupIcon(g: ConnectionGroup, v: ConnectionsView, size: "md" | "xl"): string {
  const entry = entryOf(g, v);
  const icon = g.source === "google" ? "google" : entry?.icon ?? serviceIconOf({ name: g.name, command: g.command, args: g.args, url: g.url });
  return entryIcon({ name: g.name, logo: markLogo(g), icon }, size);
}

function where(g: ConnectionGroup): string {
  return g.transport === "http" ? g.url : [g.command, ...g.args].join(" ");
}

export function connectionStatusHTML(state: AppState, error?: string | null): string {
  if (state === "needs_sign_in") return st("warn", t("conn.status.relogin"));
  if (state === "error" || state === "needs_secret") {
    return st("err", t("conn.status.error", { p0: failureText(state === "needs_secret" ? "missing_secret" : error ?? null) }));
  }
  if (state === "unchecked") return esc(t("conn.status.unchecked"));
  const why = whyNot(state);
  return why ? st(state === "unknown" ? "warn" : "idle", tr(why)) : "";
}

function lineOf(g: ConnectionGroup, v: ConnectionsView): string {
  const section = v.placed?.get(g.id);
  if (section && section !== "apps" && !v.detailsFailed && isConnected(v.inventory, g.id)) return esc(t("conn.tab.installed"));
  const state = v.detailsFailed ? "unknown" : needsLogin(g) ? "needs_sign_in"
    : g.status === "error" || g.status === "unchecked" ? g.status
    : appOf(v.inventory, g.id)?.state ?? (countUnknown(v.inventory) ? "unknown" : undefined);
  const status = state && connectionStatusHTML(state, g.error);
  if (status) return status;
  const entry = entryOf(g, v);
  return esc(g.description || (entry ? words(entry.summary) : where(g)));
}

const HAVE_MARKS = 4;

const SECTION_SIZE = 6;
const LIST_STEP = 24;
const CHIP_CAP = 5;

const groupLabel = (group: string): string => tr(STORE_GROUP_LABELS[group] ?? STORE_GROUP_LABELS.other!);
const byRank = (a: StoreService, b: StoreService): number => popularRank(a) - popularRank(b) || a.name.localeCompare(b.name);

function everyApp(v: ConnectionsView): StoreService[] {
  return [...(Array.isArray(v.catalog) ? v.catalog : []), ...presetEntries(v), ...uniqueComposio(v)];
}

function searchApps(apps: StoreService[], query: string): StoreService[] {
  const found = apps.filter((s) => storeMatches(s, query)).sort((a, b) => storeNameRank(a, query) - storeNameRank(b, query) || byRank(a, b));
  const have = new Set(found);
  const near = apps.filter((s) => !have.has(s)).map((s) => [s, storeNear(s, query)] as const).filter(([, score]) => score < Infinity);
  return [...found, ...near.sort((a, b) => a[1] - b[1] || a[0].name.localeCompare(b[0].name)).map(([s]) => s)];
}

function recommendedApps(v: ConnectionsView, apps: StoreService[]): StoreService[] {
  const groups = Array.isArray(v.groups) ? v.groups : [];
  const fold = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, "");
  const present = groups.map((g) => fold(`${g.id} ${g.name} ${g.description ?? ""} ${entryOf(g, v)?.id ?? ""}`));
  const added = (s: StoreService): boolean => [fold(s.id.replace(/^composio:/i, "")), fold(s.name)].some((key) => key.length > 2 && present.some((text) => text.includes(key)));
  return apps.filter((s) => !s.server_id && popularApp(s) && !added(s)).sort(byRank);
}

interface AppsLayout {
  list: StoreService[] | null;
  recommended: StoreService[];
  recommendedMore: boolean;
  sections: { group: string; items: StoreService[]; more: boolean }[];
}

function layoutOf(v: ConnectionsView): AppsLayout {
  const apps = everyApp(v);
  if (v.search.trim()) return { list: searchApps(apps, v.search), recommended: [], recommendedMore: false, sections: [] };
  if (v.category) return { list: apps.filter((s) => storeGroup(s) === v.category).sort(byRank), recommended: [], recommendedMore: false, sections: [] };
  const all = recommendedApps(v, apps);
  const recommended = v.recommendedAll ? all : all.slice(0, SECTION_SIZE);
  const shown = new Set(recommended);
  const sections = STORE_GROUPS.map((group) => {
    const items = apps.filter((s) => storeGroup(s) === group && !shown.has(s)).sort(byRank);
    return { group, items: items.slice(0, SECTION_SIZE), more: items.length > SECTION_SIZE };
  }).filter((section) => section.items.length);
  return { list: null, recommended, recommendedMore: all.length > recommended.length, sections };
}

const tileHTML = (mark: string, size: "" | "lg" = ""): string => `<span class="cs-tile${size ? ` ${size}` : ""}" aria-hidden="true">${mark}</span>`;

type AppGroup = ConnectionGroup & { connected: boolean | null };

function appGroup(v: ConnectionsView, id: string): AppGroup | undefined {
  const group = Array.isArray(v.groups) ? v.groups.find(g => g.id === id) : undefined;
  return group && { ...group, connected: v.detailsFailed ? null : isConnected(v.inventory, id) };
}

const connectedWordHTML = (g: AppGroup | undefined): string =>
  g?.connected ? `<span class="cs-state">${esc(t("conn.tab.installed"))}</span>` : "";

const retryConnectionsHTML = (): string =>
  `<div class="alert core-note" role="alert">${st("err", t("conn.loadFailed"))}${btn(esc(t("plugins.retry")), "sm", ' data-conn="retry-connections"')}</div>`;

function joinControl(s: StoreService, v: ConnectionsView): string {
  const here = v.login?.target === s.id;
  if (s.server_id) return connectedWordHTML(appGroup(v, s.server_id));
  if (here) return btn(esc(t("conn.cancel")), "cs-connect", ' data-conn="cancel-login"');
  return btn(esc(t("conn.connect")), "cs-connect", ` data-conn="join" data-id="${esc(s.id)}" aria-label="${esc(t("conn.connectAria", { p0: s.name }))}"`);
}

const inChat = (s: StoreService): boolean => !!PRESET_FORMS[s.id] || s.id === OWN_GOOGLE || s.needs === "own_app" || s.needs === "key";
const appSlug = (id: string): string => id.replace(/^composio:/, "");

const storeMark = (s: StoreService): string => entryIcon(s, "md").replace(/<img /g, '<img decoding="async" ');

function appRowHTML(s: StoreService, v: ConnectionsView): string {
  const here = v.login?.target === s.id;
  const summary = words(s.summary);
  const line = here ? `<span class="sub wait">${esc(t(s.auth === "none" ? "conn.connecting" : "conn.loggingIn"))}</span>`
    : summary ? `<span class="ds">${esc(summary)}</span>` : "";
  const state = s.server_id ? joinControl(s, v) : "";
  return (
    `<div class="cs-card">` +
    btn(
      `${tileHTML(storeMark(s))}<span class="tx"><span class="nm">${esc(s.name)}</span>${line}</span>${state}`,
      "cs-main",
      ` data-conn="open-store" data-cut-tip data-id="${esc(s.id)}" data-k="cs-store:${esc(s.id)}"`,
    ) +
    `${state ? "" : joinControl(s, v)}</div>`
  );
}

function appRowsHTML(apps: StoreService[], v: ConnectionsView): string {
  return apps.map(s => {
    const row = appRowHTML(s, v);
    return v.rowTimeout === s.id && !s.server_id
      ? `<div role="group" aria-label="${esc(s.name)}">${row}${timeoutHTML()}</div>` : row;
  }).join("");
}

const gridHTML = (apps: StoreService[], v: ConnectionsView): string => `<div class="cs-grid">${appRowsHTML(apps, v)}</div>`;
const sectionHeadHTML = (title: string, action = ""): string => `<div class="cs-sec-head"><h2>${esc(title)}</h2>${action}</div>`;

function sectionHTML(title: string, apps: StoreService[], v: ConnectionsView, more: { attrs: string } | null): string {
  const viewAll = more ? btn(esc(t("common.showAll")), "cs-viewall", more.attrs) : "";
  return `<section class="cs-sec">${sectionHeadHTML(title, viewAll)}${gridHTML(apps, v)}</section>`;
}

function keyErrorMessage(kind: ConnectionsView["keyError"]): string {
  switch (kind) {
    case "openrouter_key": return t("plugins.keyOpenRouter");
    case "consumer_key": return t("plugins.keyConsumer");
    case "auth": return t("plugins.keyRefused");
    case "unreachable": return t("plugins.keyUnreachable");
    default: return t("plugins.keyFailed");
  }
}

export function composioKeyProblem(kind: string): string {
  return keyErrorMessage(kind === "openrouter_key" || kind === "consumer_key" || kind === "auth" ? kind : kind === "network" || kind === "timeout" ? "unreachable" : "unknown");
}

function uniqueComposio(v: ConnectionsView): StoreService[] {
  if (!v.configured || !Array.isArray(v.composioCatalog)) return [];
  const identity = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, "");
  const owned = new Set((Array.isArray(v.catalog) ? v.catalog : []).flatMap(s => [identity(s.id), identity(s.name)]));
  const seen = new Set<string>();
  return v.composioCatalog.filter(s => {
    const id = identity(s.id), name = identity(s.name);
    if (owned.has(id) || owned.has(name) || seen.has(id)) return false;
    seen.add(id); return true;
  });
}

export const COMPOSIO_KEYS_URL = "https://dashboard.composio.dev/~/project/settings/api-keys";
export const composioMark = (): string => iconHTML("Composio", "composio", "md");

const findsComposio = (search: string): boolean => {
  const query = search.normalize("NFKC").trim().toLowerCase();
  return query.length >= 3 && "composio".startsWith(query);
};

function composioRowHTML(v: ConnectionsView): string {
  const state = v.configured ? `<span class="cs-state">${esc(t("cards.templateSaved"))}</span>` : "";
  return `<div class="cs-card">` +
    btn(`${tileHTML(composioMark())}<span class="tx"><span class="nm">Composio</span></span>${state}`, "cs-main", ' data-conn="configure-composio" data-k="cs-composio"') +
    (v.configured ? "" : btn(esc(t("plugins.configure")), "cs-connect", ' data-conn="configure-composio"')) + `</div>`;
}

const closeButton = (): string => headerCloseButton(t("common.close"), ' data-conn="close" data-k="cs-close"');

function keyDialogHTML(v: ConnectionsView): string {
  return `<div class="cs-scrim" data-conn="scrim" data-dialog="composio-key"><div class="cs-dialog" id="cs-dialog" role="dialog" aria-modal="true" aria-labelledby="cs-dlg-title" tabindex="-1" data-trap>` +
    `<div class="cs-dlg-head">${composioMark()}<h2 id="cs-dlg-title">Composio</h2><span class="sp"></span>${closeButton()}</div>` +
    `<div class="cs-dlg-body cs-key-form"><p class="dlg-sub">${esc(t("missing.composioGuide"))}</p><div class="fld"><label class="flabel" for="conn-key">${esc(t("plugins.keyPrompt"))}</label>` +
    `<span class="field"><input type="password" id="conn-key" autocomplete="new-password" spellcheck="false"${v.keyBusy ? " disabled" : ""}${v.keyError ? ' aria-invalid="true" aria-describedby="conn-key-error"' : ""}>${revealButton(v.keyBusy)}</span>` +
    (v.keyError ? `<p id="conn-key-error" role="alert">${esc(keyErrorMessage(v.keyError))}</p>` : "") + `</div>` + dialogNoticeHTML(v) + `</div>` +
    actionRow({ cls: "cs-dlg-act", primary: { label: esc(t("plugins.saveKey")), attrs: ' data-conn="save-key" disabled' } }) + `</div></div>`;
}

export function bodyHTML(v: ConnectionsView, layout = layoutOf(v)): string {
  const retry = (action: string): string => `<div class="alert core-note" role="alert">${st("err", t("conn.loadFailed"))}${btn(esc(t("plugins.retry")), "sm", ` data-conn="${action}"`)}</div>`;
  const loading = loadingHTML(t("conn.loading"));
  let html = v.catalog === "loading" ? loading : v.catalog === "failed" ? retry("retry-builtin-store") : "";
  const own = layout.list && findsComposio(v.search) ? composioRowHTML(v) : "";
  if (layout.list) {
    const limit = Math.max(v.shown ?? LIST_STEP, LIST_STEP);
    if (layout.list.length || own) html += (v.search.trim() ? "" : sectionHeadHTML(groupLabel(v.category))) + `<div class="cs-grid">${own}${appRowsHTML(layout.list.slice(0, limit), v)}</div>`;
    else if (Array.isArray(v.catalog) && (!v.configured || Array.isArray(v.composioCatalog))) html += `<p class="cs-none" role="status">${esc(t("conn.noMatch"))}</p>`;
  } else {
    if (layout.recommended.length) html += sectionHTML(t("conn.recommendedFor"), layout.recommended, v, layout.recommendedMore ? { attrs: ' data-conn="recommended-all"' } : null);
    for (const section of layout.sections) html += sectionHTML(groupLabel(section.group), section.items, v, section.more ? { attrs: ` data-conn="store-group" data-id="${section.group}"` } : null);
  }
  if (v.configured) {
    if (v.composioCatalog === "loading") html += loading;
    else if (v.composioCatalog === "failed") html += retry("retry-store");
  } else if (v.configured === false && !own) {
    html += `<div class="cs-composio-setup">${composioMark()}<span>${esc(t("plugins.moreApps"))}</span>${btn(esc(t("plugins.configure")), "", ' data-conn="configure-composio"')}</div>`;
  }
  return html;
}

export function moreRows(v: ConnectionsView): boolean {
  const layout = layoutOf(v);
  return !!layout.list && layout.list.length > Math.max(v.shown ?? LIST_STEP, LIST_STEP);
}

function chipsHTML(v: ConnectionsView): string {
  const standing = STORE_GROUPS.slice(0, CHIP_CAP);
  if (v.category && !standing.includes(v.category)) standing[CHIP_CAP - 1] = v.category;
  const chip = (group: string, label: string, hidden: boolean): string =>
    btn(esc(label), "cs-chip", ` data-conn="store-group" data-id="${group}" aria-pressed="${!v.search.trim() && v.category === group}"${hidden ? " hidden data-capped" : ""}`);
  return `<div class="cs-chips" data-cs-chips role="group" aria-label="${esc(t("plugins.category"))}">` +
    chip("", t("conn.all"), false) + STORE_GROUPS.map((group) => chip(group, groupLabel(group), !standing.includes(group))).join("") +
    `<button type="button" class="sel cs-chip cs-more" aria-haspopup="menu" aria-expanded="false" data-k="conn-more"><span>${esc(t("conn.moreCategories"))}</span>${ico("down")}</button></div>`;
}

export function fitChips(row: HTMLElement): void {
  const chips = [...row.querySelectorAll<HTMLElement>('[data-conn="store-group"]:not([data-capped])')];
  for (const chip of chips) chip.hidden = false;
  const more = row.querySelector<HTMLElement>(".cs-more");
  const hiddenSome = (): boolean => !!row.querySelector('[data-conn="store-group"][hidden]');
  if (more) more.hidden = !hiddenSome();
  for (let at = chips.length - 1; at >= 0 && row.scrollWidth > row.clientWidth + 1; at--) {
    const chip = chips[at]!;
    if (chip.getAttribute("aria-pressed") === "true") continue;
    chip.hidden = true;
    if (more) more.hidden = false;
  }
  if (typeof ResizeObserver !== "undefined" && !watched.has(row)) {
    watched.add(row);
    new ResizeObserver(() => { if (row.isConnected) fitChips(row); }).observe(row);
  }
}
const watched = new WeakSet<HTMLElement>();

function hiddenCategories(root: ParentNode | null, v: ConnectionsView): string[] {
  const chips = root?.querySelector("[data-cs-chips]");
  if (chips) return [...chips.querySelectorAll<HTMLElement>('[data-conn="store-group"][hidden]')].map((chip) => chip.dataset.id ?? "").filter(Boolean);
  const standing = STORE_GROUPS.slice(0, CHIP_CAP);
  if (v.category && !standing.includes(v.category)) standing[CHIP_CAP - 1] = v.category;
  return STORE_GROUPS.filter((group) => !standing.includes(group));
}

function managementSummary(v: ConnectionsView): { connected: ConnectionGroup[]; count: number | null } {
  const connected = Array.isArray(v.groups) && !v.detailsFailed ? v.groups.filter(g => isConnected(v.inventory, g.id)) : [];
  const count = connectedCount(v.inventory);
  return { connected, count: count === connected.length ? count : null };
}

function haveChipHTML(v: ConnectionsView): string {
  if (!Array.isArray(v.groups) || !v.groups.length) return "";
  const { connected, count } = managementSummary(v);
  const marks = connected.slice(0, HAVE_MARKS).map((g) => `<span class="cs-mini">${groupIcon(g, v, "md")}</span>`).join("");
  return `<button type="button" class="btn cs-have" data-conn="connected" data-k="cs-have"><span class="cs-minis" aria-hidden="true">${marks}</span>` +
    `<span class="cs-have-t">${esc(count ? t(count === 1 ? "conn.haveOne" : "conn.have", { p0: count }) : t("conn.apps"))}</span>${ico("right")}</button>`;
}

function barHTML(v: ConnectionsView): string {
  return `<div class="cs-bar" data-stick><div class="cs-find">${fieldHTML(t("conn.searchApps"), v.search, { id: "conn-search", icon: "search", label: t("conn.searchApps") })}</div>${connectionsAddHTML()}</div>`;
}

export const connectionsAddHTML = (): string =>
  `<button type="button" class="sel cs-add" aria-haspopup="menu" aria-expanded="false" data-k="conn-add">` +
  `<span>${esc(t("conn.addMenu"))}</span>${ico("down")}</button>`;

const backHTML = (): string => backButton(t("conn.back"), ' data-conn="back" data-k="cs-back"');

function serviceSwitch(g: ConnectionGroup, attrs: string): string {
  return tg(g.enabled, t("conn.switch", { p0: g.name }), attrs);
}

function itemHTML(g: ConnectionGroup, v: ConnectionsView): string {
  const busy = v.busy.has(g.id) || v.login?.target === g.id;
  const id = esc(g.id);
  return (
    `<div class="cs-linked" data-row="connected-app" data-conn="open" data-id="${id}">` +
    btn(
      `${tileHTML(groupIcon(g, v, "md"))}<span class="tx"><span class="nm">${esc(g.name)}</span><span class="ds">${lineOf(g, v)}</span></span>`,
      "cs-main",
      ` data-conn="open" data-id="${id}" data-k="cs-open:${id}"`,
    ) +
    serviceSwitch(g, ` data-conn="enable" data-id="${id}" data-k="cs-enable:${id}"${busy ? " disabled" : ""}`) +
    `</div>`
  );
}

const appSection = (connected: boolean | null, enabled: boolean): AppSection =>
  connected !== false ? "apps" : enabled ? "waiting" : "off";

function installedHTML(v: ConnectionsView): string {
  if (v.groups === "loading") return loadingHTML(t("conn.loading"));
  if (v.groups === "failed") return `<div class="alert core-note">${st("err", t("conn.loadFailed"))}${btn(esc(t("plugins.retry")), "sm", ' data-conn="retry-connections"')}</div>`;
  if (!v.groups.length) return noticeHTML("emptyApps", "store", "apps");
  const sections: Record<AppSection, ConnectionGroup[]> = { apps: [], waiting: [], off: [] };
  for (const group of v.groups) {
    const section = v.placed?.get(group.id) ?? appSection(isConnected(v.inventory, group.id), group.enabled);
    sections[section].push(group);
  }
  const { apps: counted, waiting, off } = sections;
  const list = (groups: ConnectionGroup[]): string => `<div class="cs-grid">${groups.map((g) => itemHTML(g, v)).join("")}</div>`;
  const named = waiting.length > 0 || off.length > 0;
  if (v.detailsFailed || countUnknown(v.inventory)) return retryConnectionsHTML() + list([...counted, ...waiting, ...off]);
  const section = (title: string, body: string): string => `<section class="cs-sec"><h3>${esc(title)}</h3>${body}</section>`;
  return (
    (counted.length ? (named ? section(t("conn.apps"), list(counted)) : list(counted)) : "") +
    (waiting.length ? section(t("conn.notConnected"), list(waiting)) : "") +
    (off.length ? section(t("conn.off"), list(off)) : "")
  );
}

export function toolLabel(tool: ConnectionTool, service = ""): string {
  const title = tool.title?.trim();
  if (title) return title;
  let name = tool.name;
  const prefix = service.trim().toLowerCase();
  if (prefix) {
    for (const sep of ["-", "_"]) if (name.toLowerCase().startsWith(prefix + sep) && name.length > prefix.length + 1) name = name.slice(prefix.length + 1);
  }
  const spaced = name.replace(/[-_]+/g, " ").trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : tool.name;
}

function heldRow(g: ConnectionGroup, tool: ConnectionTool, busy: boolean): string {
  return row(
    esc(tool.name),
    esc(tool.card ?? "").replace(/\n/g, "<br>"),
    btn(esc(t("cards.pairAllow")), "sm", ` data-conn="approve" data-id="${esc(g.id)}" data-tool="${esc(tool.name)}" data-fingerprint="${esc(tool.fingerprint ?? "")}"${busy ? " disabled" : ""}`),
    { cls: "conn-tool conn-held" },
  );
}

function toolRow(g: ConnectionGroup, tool: ConnectionTool, busy: boolean): string {
  return row(
    `<span class="tool-name" title="${esc(tool.name)}">${esc(toolLabel(tool, g.name))}</span>`,
    esc(tool.description),
    tg(
      tool.enabled,
      t("conn.toolSwitch", { p0: toolLabel(tool, g.name) }),
      ` data-conn="tool" data-id="${esc(g.id)}" data-tool="${esc(tool.name)}" data-k="cs-tool:${esc(tool.name)}"${busy ? " disabled" : ""}`,
    ),
    { cls: "conn-tool" },
  );
}

const kindName = (kind: ToolKind): string => t(kind === "write" ? "conn.group.write" : "conn.group.read");

function auditHTML(v: ConnectionsView, server: string): string {
  const entries = v.audit.filter((e) => e.server === server).slice(0, AUDIT_SHOWN);
  if (!entries.length) return "";
  const outcomes: Record<AuditEntry["outcome"], { kind: "ok" | "warn" | "err" | "idle"; key: MessageKey }> = {
    ok: { kind: "ok", key: "conn.audit.ok" },
    error: { kind: "err", key: "conn.audit.error" },
    timeout: { kind: "warn", key: "conn.audit.timeout" },
    denied: { kind: "idle", key: "conn.audit.denied" },
    expired: { kind: "idle", key: "conn.audit.expired" },
    blocked: { kind: "warn", key: "conn.audit.blocked" },
    descriptor_accepted: { kind: "idle", key: "conn.audit.accepted" },
  };
  const approvers: Record<AuditEntry["approver"], MessageKey> = { auto: "conn.audit.auto", user: "conn.audit.user", none: "conn.audit.none" };
  const head = btn(
    `<span class="gt">${esc(t("conn.audit.title"))}<em class="num">${entries.length}</em></span>${ico(v.auditOpen ? "down" : "right")}`,
    "gr",
    ` data-conn="audit" aria-expanded="${v.auditOpen}" data-k="cs-audit"`,
  );
  if (!v.auditOpen) return `<div class="cs-box cs-grp cs-audit">${head}</div>`;
  const rows = entries.map((e) => {
    const when = `${dayLabel(e.at_ms, v.now)} ${formatClock(e.at_ms)}`;
    const outcome = outcomes[e.outcome] ?? outcomes.error;
    return row(esc(toolLabel({ name: e.tool, description: "", enabled: true, kind: "read" }, e.server)), esc(`${when} · ${tr(approvers[e.approver] ?? approvers.none)}`), st(outcome.kind, tr(outcome.key)), {
      cls: "conn-audit",
    });
  });
  return `<div class="cs-box cs-grp cs-audit">${head}<div class="audit">${rows.join("")}<p class="foot">${esc(t("conn.audit.foot"))}</p></div></div>`;
}

const ACCOUNT_STATUS: Record<string, { kind: "ok" | "warn" | "err" | "idle"; key: MessageKey }> = {
  ACTIVE: { kind: "ok", key: "conn.acct.active" },
  INITIALIZING: { kind: "warn", key: "conn.acct.waiting" },
  INITIATED: { kind: "warn", key: "conn.acct.waiting" },
  EXPIRED: { kind: "warn", key: "conn.acct.expired" },
  REVOKED: { kind: "warn", key: "conn.acct.revoked" },
  FAILED: { kind: "err", key: "conn.acct.failed" },
  INACTIVE: { kind: "idle", key: "conn.acct.inactive" },
};
const accountStatus = (status: string): { kind: "ok" | "warn" | "err" | "idle"; text: string } => {
  const known = ACCOUNT_STATUS[status] ?? ACCOUNT_STATUS.INACTIVE!;
  return { kind: known.kind, text: tr(known.key) };
};

function accountName(account: NonNullable<ConnectionGroup["accounts"]>[number], index: number, several = false): string {
  const identity = account.display_name || account.alias;
  if (identity && account.label && account.label !== identity) return `${identity} · ${account.label}`;
  if (identity || account.label) return identity || account.label!;
  return [t("conn.accountN", { p0: index + 1 }), several && account.created_at ? formatShortDateTime(account.created_at * 1000) : "",
    several && account.newest ? t("picker.sortNewest") : ""].filter(Boolean).join(" · ");
}

const badgeHTML = (kind: "ok" | "warn" | "err" | "idle", text: string): string => `<span class="cs-badge ${kind}">${esc(text)}</span>`;

function accountsHTML(g: ConnectionGroup, v: ConnectionsView, loggingIn: boolean): string {
  const rows: { label: string; kind: "ok" | "warn" | "err" | "idle"; text: string }[] =
    g.source === "composio" ? (g.accounts ?? []).map((account, n) => ({
      label: account.display_name ? `${g.name} · ${accountName(account, n)}` : accountName(account, n, (g.accounts?.length ?? 0) > 1),
      ...accountStatus(account.status),
    }))
    : g.source === "google" ? [{ label: g.accounts?.[0]?.label || t("conn.googleAccount"), ...accountStatus(g.accounts?.[0]?.status ?? (g.status === "ready" ? "ACTIVE" : "INACTIVE")) }]
    : g.auth !== "none" ? [{ label: g.name, ...(needsLogin(g) ? { kind: "warn" as const, text: t("conn.status.relogin") } : { kind: "ok" as const, text: t("conn.signedIn") }) }]
    : [];
  if (!rows.length) return "";
  return `<section class="cs-sec"><h3>${esc(t(rows.length > 1 ? "conn.accounts" : "conn.account"))}</h3><div class="cs-accts cs-box">${rows.map((r, n) => `<div class="cs-acct"><span class="nm">${esc(r.label)}</span>${v.detailsFailed ? "" : badgeHTML(r.kind, r.text)}${g.accounts?.[n]?.id ? iconBtn("more", `${t("mcp.actions")} · ${r.label}`, ` data-conn="account-menu" data-id="${esc(g.id)}" data-account="${esc(g.accounts[n].id!)}" aria-haspopup="menu"`) : ""}</div>`).join("")}${g.source === "composio" ? btn(loggingIn ? esc(t("conn.loggingIn")) : `${ico("plus")}${esc(t("account.add"))}`, "cs-acct-add", ` data-conn="add-account" data-id="${esc(g.id)}"${loggingIn ? " disabled" : ""}`) : ""}</div></section>`;
}

function signInWords(s: StoreService | undefined, g: ConnectionGroup | undefined): string | null {
  if (s) {
    if (s.id === OWN_GOOGLE) return "OAuth";
    if (s.needs === "key" || PRESET_FORMS[s.id]) return t("conn.info.key");
    if (s.needs === "own_app") return t("conn.info.ownApp");
    if (s.auth === "none") return t("conn.info.none");
    return "OAuth";
  }
  if (!g) return null;
  return g.auth === "none" ? t("conn.info.none") : "OAuth";
}

function providerWords(s: StoreService | undefined): string | null {
  if (!s) return null;
  if (s.source === "composio") return "Composio";
  if (s.id === OWN_GOOGLE) return "Google";
  return PRESET_FORMS[s.id] ? s.publisher : t("conn.info.builtIn");
}

const infoRow = (label: string, value: string): string => `<div class="cs-info-row"><span class="k">${esc(label)}</span><span class="v">${esc(value)}</span></div>`;

function toolsHTML(g: ConnectionGroup, v: ConnectionsView, busy: boolean, loggingIn: boolean): string {
  const id = ` data-id="${esc(g.id)}"`;
  const held = g.tools.filter((tool) => tool.held);
  const usable = g.tools.filter((tool) => !tool.held);
  const kinds = (["write", "read"] as const).filter((kind) => usable.some((tool) => tool.kind === kind));
  const on = usable.filter((tool) => tool.enabled).length;
  const heldHTML = held.length ? `<div class="cs-box cs-tool-list">${held.map((tool) => heldRow(g, tool, busy)).join("")}</div>` : "";
  if (g.tools_state === "loading" && !g.tools.length) return loadingHTML(t("conn.loading"));
  if (g.tools_state === "failed") return `<section class="cs-sec"><h3>${esc(t("conn.toolsHeading"))}</h3><div class="cs-box"><div class="note cs-tools-failed" role="alert">${esc(t("conn.loadFailed"))}${btn(esc(t("plugins.retry")), "sm", ` data-conn="refresh"${id}`)}</div></div></section>`;
  if (!g.tools.length) return `<section class="cs-sec"><h3>${esc(t("conn.toolsHeading"))}</h3><div class="cs-box"><p class="cs-count">${esc(t("conn.noTools"))}</p></div></section>`;
  if (!usable.length) return `<section class="cs-sec"><h3>${esc(t("conn.toolsHeading"))}</h3>${heldHTML}</section>`;
  return `<section class="cs-sec"><h3>${esc(t("conn.toolsHeading"))}</h3>${heldHTML}<div class="cs-box cs-grp cs-tools"><div class="cs-kind-list">${(["write", "read"] as const).map(kind => {
      const list = usable.filter(tool => tool.kind === kind), enabled = list.filter(tool => tool.enabled).length;
      return row(`${esc(kindName(kind))}<em class="num">${enabled}/${list.length}</em>`, "",
        tg(list.length > 0 && enabled === list.length, t("conn.groupSwitch", { p0: kindName(kind) }),
          ` data-conn="kind"${id} data-kind="${kind}" data-k="cs-kind:${kind}"${busy || loggingIn || !list.length ? " disabled" : ""}`), { cls: "cs-kind" });
    }).join("")}</div>` +
    btn(`<span class="gt">${esc(t(usable.length === 1 ? "conn.tools.enabledOne" : "conn.tools.enabled", { p0: on, p1: usable.length, p2: g.write_count, p3: g.read_count }))}</span>${ico(v.toolsOpen ? "down" : "right")}`,
      "gr", ` data-conn="tool-list" aria-expanded="${v.toolsOpen}" data-k="cs-count"`) +
    `</div>${v.toolsOpen ? `<div class="cs-plugin-tools">${kinds.map(kind => `<section><h3>${esc(kindName(kind))}</h3><div class="cs-box cs-tool-list">${usable.filter(tool => tool.kind === kind).map(tool => toolRow(g, tool, busy)).join("")}</div></section>`).join("")}</div>` : ""}</section>`;
}

const joinHTML = (s: StoreService, size = ""): string => s.server_id ? "" : btn(esc(t("conn.connect")), `pri cs-connect${size}`, ` data-conn="join" data-id="${esc(s.id)}"`);

function appPageHTML(s: StoreService | undefined, g: AppGroup | undefined, v: ConnectionsView): string {
  const name = g?.name ?? s!.name;
  const key = g?.id ?? s!.id;
  const busy = v.busy.has(key);
  const loggingIn = !!v.login && (v.login.target === g?.id || v.login.target === s?.id);
  const id = ` data-id="${esc(g?.id ?? "")}"`;
  const mark = g ? groupIcon(g, v, "xl") : entryIcon(s!, "xl");
  const action = g
    ? connectedWordHTML(g) +
      iconButton("more", t("mcp.actions"), ` data-conn="server-menu"${id} aria-haspopup="menu"${busy ? " disabled" : ""}`) +
      serviceSwitch(g, ` data-conn="enable"${id} data-k="cs-dlg-enable"${busy ? " disabled" : ""}`)
    : loggingIn
      ? `<span class="cs-wait" role="status">${esc(t(s!.auth === "none" ? "conn.connecting" : "conn.loggingIn"))}</span>` + btn(esc(t("conn.cancel")), "cs-connect", ' data-conn="cancel-login"')
      : joinHTML(s!);
  const late = !g && !loggingIn ? joinHTML(s!, " sm") : "";
  const head = pageBar(backHTML(), `<span class="cs-tile sm" aria-hidden="true">${mark}</span><span>${esc(name)}</span>${late}`, "", " data-late-title");
  const title = `<div class="cs-app">${tileHTML(mark, "lg")}<h2 class="big" id="cs-page-title">${esc(name)}</h2><div class="cs-join">${action}</div></div>`;
  const about = `<p class="cs-desc">${linkedText(g?.description || (s ? words(s.about) : t("conn.customServer")))}</p>`;
  const secrets = g ? [...g.env, ...g.headers] : [];
  const unread = (s?.server_id && !g) || g?.connected === null;
  const alert = v.detailsFailed ? "" : g && needsLogin(g)
    ? `<div class="ca-alert">${ico("info")}<span class="msg">${esc(t("conn.status.relogin"))}</span>` +
      btn(esc(v.login?.target === g.id ? t("conn.loggingIn") : t("conn.relogin")), "sm", ` data-conn="relogin"${id} data-k="cs-relogin-top"${busy || v.login?.target === g.id ? " disabled" : ""}`) +
      `</div>`
    : g?.status === "error"
      ? `<div class="ca-alert is-failed">${ico("info")}<span class="msg">${esc(t("conn.status.error", { p0: failureText(g.error) }))}</span></div>`
      : "";
  const example = g ? examplePrompt(s ?? entryOf(g, v)) : null;
  const refreshing = busy || g?.tools_state === "loading";
  const acts = g
    ? actionRow({
      cls: "cs-acts",
      primary: example ? { label: esc(t("conn.tryIt")), attrs: ` data-conn="try"${id} data-k="cs-try"` } : undefined,
      secondary: (g.auth !== "none" && !needsLogin(g)
        ? btn(esc(v.login?.target === g.id ? t("conn.loggingIn") : t("conn.relogin")), "sm", ` data-conn="relogin"${id} data-k="cs-relogin"${busy || v.login?.target === g.id ? " disabled" : ""}`)
        : "") +
      btn(esc(refreshing ? t("conn.refreshing") : t("conn.refresh")), "sm", ` data-conn="refresh"${id} data-k="cs-refresh"${refreshing ? " disabled" : ""}`) +
      (g.auth === "device" && g.catalog_id && GRANTS_URL[g.catalog_id] ? btn(esc(t("conn.revokeOpen", { p0: g.name })), "sm", ` data-conn="open-grants"${id}`) : ""),
    })
    : "";
  const tryItems = !g && s ? (s.examples[getLocale()] ?? s.examples.en ?? []).map((text) => `<li>${ico("chat")}<span>${esc(text)}</span></li>`).join("") : "";
  const facts: string[] = [], own = g && !s && !g.source;
  const provider = providerWords(s);
  if (provider) facts.push(infoRow(t("conn.info.provider"), provider));
  if (s) facts.push(infoRow(t("conn.info.category"), groupLabel(storeGroup(s))));
  const signIn = signInWords(s, g);
  if (signIn) facts.push(infoRow(t("conn.info.signIn"), signIn));
  const where = s?.url || (g?.transport === "http" ? g.url : "");
  if (where) facts.push(infoRow(t("conn.server"), where));
  if (own && g.transport !== "http") facts.push(infoRow(t("conn.form.command"), g.command));
  if (own && secrets.length) facts.push(infoRow(t(g.transport === "http" ? "conn.form.headers" : "conn.form.env"), listText(secrets)));
  if (g && g.tools_state !== "failed" && g.tools.length) facts.push(infoRow(t("conn.toolsHeading"), String(g.tools.length)));
  return (
    head + title + about + (unread ? retryConnectionsHTML() : "") + alert + loginErrorHTML(v, key) + dialogNoticeHTML(v) +
    (g ? accountsHTML(g, v, loggingIn) : "") +
    (tryItems ? `<section class="cs-sec"><h3>${esc(t("conn.try"))}</h3><ul class="cs-box cs-say">${tryItems}</ul></section>` : "") +
    (g ? toolsHTML(g, v, refreshing, loggingIn) : "") +
    (facts.length ? `<section class="cs-sec"><h3>${esc(t("conn.info"))}</h3><div class="cs-box cs-info">${facts.join("")}</div></section>` : "") +
    (g ? auditHTML(v, g.name) : "") + acts
  );
}

const fld = (label: string, control: string, hint = "", forId = ""): string =>
  `<div class="fld">${forId ? `<label class="flabel" for="${forId}">${esc(label)}</label>` : `<span class="flabel">${esc(label)}</span>`}${control}${hint ? `<span class="fhint">${esc(hint)}</span>` : ""}</div>`;

function pairsHTML(f: ConnectionForm): string {
  const http = f.type === "http";
  const label = http ? t("conn.form.headers") : t("conn.form.env");
  const adder = `<textarea class="field mcp-lines" id="conn-pairs" rows="4" ${f.busy ? "disabled" : ""} spellcheck="false" aria-label="${esc(label)}" placeholder="${http ? 'Authorization=Bearer ...' : 'API_KEY=...'}">${esc(f.pairLines ?? "")}</textarea>`;
  return fld(label, adder, t(f.id ? "mcp.keepSecrets" : "conn.form.secretNote"));
}

const reportHTML = (f: ConnectionForm): string => f.testReport
  ? `<p data-conn-report${f.testReport.ok ? ' role="status"' : ' class="cs-test-failed" role="alert"'}>${esc(f.testReport.text)}</p>` : "";

function formHTML(f: ConnectionForm, mark: string): string {
  const off = f.busy;
  const disabled = off ? " disabled" : "";
  const fields =
    f.type === "stdio"
      ? `<div class="two">` +
        fld(t("conn.form.command"), fieldHTML(t("conn.form.commandHint"), f.command, { id: "conn-command", label: t("conn.form.command"), disabled: off }), "", "conn-command") +
        fld(t("mcp.args"), `<textarea class="field mcp-lines" id="conn-args" rows="4" ${off ? "disabled" : ""}>${esc(f.args)}</textarea>`, "", "conn-args") +
        `</div>`
      : fld(t("conn.form.url"), fieldHTML(f.urlHint ?? t("conn.form.urlHint"), f.url, { id: "conn-url", label: t("conn.form.url"), disabled: off }), "", "conn-url");
  const error = f.error ? `<div class="note" role="alert">${st("err", f.error())}</div>` : "";
  const trust = `<div class="trust">${ico("shield")}<span><b>${esc(t("conn.form.trustTitle"))}</b> ${esc(t("conn.form.trustBody"))}</span></div>`;
  const typeSel = sel(typeChoices(), f.type, t("conn.form.type"), ` data-k="conn-type"${disabled}`);
  const icon = mark && f.id
    ? `<button type="button" class="btn conn-icon" data-conn="icon-menu" data-id="${esc(f.id)}" aria-haspopup="menu" aria-label="${esc(t("mcp.icon"))}"${off || f.testing ? " disabled" : ""}><span class="cs-tile">${mark}</span></button>`
    : "";
  return (
    pageBar(backButton(t("conn.back"), ' data-conn="form-back"'), `<h2 id="set-title" tabindex="-1">${esc(t(f.id ? "mcp.edit" : "mcp.add"))}</h2>`) +
    `<div class="cs-form-body" data-pane-scroll><div class="add-grid">` +
    `<div class="conn-who">${icon}${fld(t("conn.form.name"), fieldHTML(t("conn.form.nameHint"), f.name, { id: "conn-name", label: t("conn.form.name"), disabled: off }), "", "conn-name")}</div>` +
    fld(t("conn.form.type"), typeSel) +
    fields +
    pairsHTML(f) +
    reportHTML(f) +
    `</div></div><footer class="cs-foot">${error}${trust}` +
    actionRow({
      cls: "add-acts",
      secondary: btn(t(f.testing ? "mcp.testing" : "mcp.test"), "", ` data-conn="test-draft"${off || f.testing ? " disabled" : ""}`) + btn(esc(t("conn.form.cancel")), "", ` data-conn="form-cancel"${off ? " disabled" : ""}`),
      primary: { label: esc(off ? t("conn.form.connecting") : t("mcp.save")), attrs: ` data-conn="connect"${off || f.testing ? " disabled" : ""}` },
    }) + `</footer>`
  );
}

function openTarget(v: ConnectionsView): { entry?: StoreService; group?: AppGroup } | null {
  if (!v.open) return null;
  if (v.open.kind === "group") {
    const group = appGroup(v, v.open.id);
    return group ? { group, entry: entryOf(group, v) ?? everyApp(v).find((s) => s.server_id === group.id) } : null;
  }
  const entry = everyApp(v).find((s) => s.id === v.open!.id);
  return entry ? { entry, group: entry.server_id ? appGroup(v, entry.server_id) : undefined } : null;
}

const quietHeading = (heading: string): string => (heading ? `<div class="cs-vh">${heading}</div>` : "");

export function connectionsHTML(v: ConnectionsView, heading = "", results?: string): string {
  const key = v.keyOpen ? keyDialogHTML(v) : "";
  if (v.form) {
    const edited = v.form.id && Array.isArray(v.groups) ? v.groups.find((g) => g.id === v.form!.id) : undefined;
    return `<div class="cs cs-form">${formHTML(v.form, edited ? groupIcon(edited, v, "md") : "")}</div>`;
  }
  const target = openTarget(v);
  if (target) return `<div class="cs cs-page">${quietHeading(heading)}${appPageHTML(target.entry, target.group, v)}</div>` + key;
  if (v.screen === "connected" && Array.isArray(v.groups) && v.groups.length) {
    const title = esc(t(managementSummary(v).count ? "conn.tab.installed" : "conn.apps"));
    return `<div class="cs cs-connected">${pageBar(backHTML(), `<span>${title}</span>`, "", " data-late-title")}<h2 class="big">${title}</h2>${quietHeading(heading)}` +
      `<div class="cs-body" data-cs-body>${installedHTML(v)}</div></div>` + key;
  }
  const unread = v.groups === "failed" || v.detailsFailed || countUnknown(v.inventory) ? retryConnectionsHTML() : "";
  return `<div class="cs cs-apps"><header class="cs-top">${heading}${haveChipHTML(v)}</header>${unread}${barHTML(v)}${chipsHTML(v)}` +
    `<div class="cs-results" data-cs-scroll${v.held ? " data-held" : ""}><div class="cs-body" data-cs-body>${results ?? bodyHTML(v)}</div></div></div>` + key;
}

const focusOn = (selector: string): void => {
  if (typeof document !== "undefined") document.querySelector<HTMLElement>(selector)?.focus();
};

export interface ConnectionMenu {
  choices: Choice[];
  current: string;
  pick: (value: string) => void;
}

export interface ConnectionsHost {
  root?: HTMLElement;
  visible(): boolean;
  redraw(): void;
  tryPrompt(text: string): void;
  askConnect?(slug: string, name: string): void;
  askIcon?(name: string): void;
}

export interface Connections {
  view(): ConnectionsView;
  load(): Promise<void>;
  click(target: Element): boolean;
  input(input: HTMLInputElement): boolean;
  key(e: KeyboardEvent): boolean;
  menuFor(k: string): ConnectionMenu | null;
  painted(): void;
  scrolled(target: Element): void;
  followEvent(event: MainEvent): void;
  relogin(id: string): void;
  reset(): void;
  keepForm(): boolean;
  restoreList(): () => void;
  navView(): string;
  showNavView(key: string): void;
  keyReplaced(): Promise<void>;
}

export function createConnections(host: ConnectionsHost): Connections {
  let configured: boolean | null = null;
  let categories: Choice[] = [];
  let category = "";
  let keyOpen = false;
  let keySaves = 0;
  let keyWrite: Promise<unknown> = Promise.resolve();
  let statusReads = 0;
  let keyBusy = false;
  let keyError: ConnectionsView["keyError"] = "";
  let managed: ManagedConnector[] = [];
  let catalogLoads = 0;
  let groups: ConnectionsView["groups"] = "loading";
  let detailsFailed = false;
  let catalog: ConnectionsView["catalog"] = "loading";
  let composioCatalog: ConnectionsView["composioCatalog"] = "loading";
  let inventory: InventoryView = "loading";
  const placed = new Map<string, AppSection>();
  let audit: AuditEntry[] = [];
  let screen: Screen = "apps";
  let search = "";
  let held = false;
  let shown = LIST_STEP;
  let recommendedAll = false;
  let open: ConnectionsView["open"] = null;
  let toolsOpen = false;
  let auditOpen = false;
  const busy = new Set<string>();
  let login: Login | null = null;
  let loginError: ConnectionsView["loginError"] = null;
  let rowTimeout: string | null = null;
  let dialogNotice: ConnectionsView["dialogNotice"] = null;
  let formParent: OpenApp | null = null;
  let form: ConnectionForm | null = null;
  let originalForm = "";
  let draftRevision = 0;
  let loads = 0;
  let stopOutside: (() => void) | null = null;

  const dialogOpen = (): boolean => keyOpen || open !== null;

  let drawn: string | (() => string) | null = null;
  let results: AppsLayout | undefined;
  let seen: string | null = null;
  const places = new Map<string, number>();

  function snapshot(): string {
    if (Array.isArray(groups) && !groups.length) screen = "apps";
    if (screen === "apps") placed.clear();
    else if (typeof inventory === "object" && inventory.state === "complete" && !detailsFailed) {
      for (const app of inventory.apps) {
        if (!placed.has(app.id)) placed.set(app.id, appSection(app.connected, app.enabled));
      }
    }
    const current = view();
    results = screen === "apps" && !open && !form ? layoutOf(current) : undefined;
    return connectionsHTML(current, "", results && bodyHTML(current, results));
  }

  const refresh = (): void => {
    if (!host.visible()) { drawn = null; results = undefined; return; }
    const before = typeof drawn === "function" ? drawn() : drawn;
    const next = snapshot();
    if (next !== before) redraw(next);
    else drawn = next;
  };

  const depth = (key: string): number => (key ? key.split("/").length : 0);

  const redraw = (next?: string): void => {
    drawn = host.visible() ? next ?? snapshot() : null;
    if (host.visible()) {
      const key = navView(), from = seen, area = from !== null && from !== key ? pane() : null;
      if (area) places.set(from!, area.scrollTop);
      seen = key;
      const formScroll = form ? found(".cs-form-body")?.scrollTop : undefined;
      const keyDraft = keyOpen ? (found("#conn-key") as HTMLInputElement | null)?.value : undefined;
      host.redraw();
      if (keyDraft !== undefined) {
        const field = found("#conn-key") as HTMLInputElement | null;
        if (field) { field.value = keyDraft; syncKeySave(field); }
      }
      if (formScroll !== undefined) {
        const body = found(".cs-form-body");
        if (body) body.scrollTop = formScroll;
      }
      if (area) area.scrollTop = depth(key) < depth(from!) ? places.get(key) ?? 0 : 0;
    }
    if (keyOpen && !stopOutside && typeof document !== "undefined") {
      const root = host.root ?? document.querySelector("#cs-dialog")?.parentElement?.parentElement;
      if (root) stopOutside = registerDismissal(() => root.querySelector<HTMLElement>("#cs-dialog"), closeDialog, undefined, undefined, {
        step: direction => keyBusy || direction === "back" && keepEditedField(root.querySelector("#cs-dialog")!),
        restore: () => () => { keyOpen = true; redraw(); focusOn("#cs-dialog"); },
      });
    } else if (!keyOpen) { stopOutside?.(); stopOutside = null; }
  };

  const notify = (text: string, kind: "ok" | "err" = "ok"): void => {
    if (dialogOpen()) { dialogNotice = { text, kind }; redraw(); }
    else toaster.info(text);
  };

  const view = (): ConnectionsView => ({
    configured, categories, category, keyOpen, keyBusy, keyError,
    groups, detailsFailed, catalog, composioCatalog, composioApps: managed.some(c => c.kind === "composio"), inventory, placed, audit, screen, search, held, shown, recommendedAll, open, toolsOpen, auditOpen, busy, login, loginError, rowTimeout, dialogNotice, form, now: Date.now(),
  });

  const found = (selector: string): HTMLElement | null => (typeof document !== "undefined" ? (host.root ?? document).querySelector<HTMLElement>(selector) : null);
  const pane = (): HTMLElement | null => found(".cs")?.closest<HTMLElement>(".modal-body") ?? null;
  const scroller = (): HTMLElement | null => { const list = found("[data-cs-scroll]"); return list?.closest<HTMLElement>(".modal-body") ?? list; };

  function toStart(): void {
    const area = scroller(), list = found("[data-cs-scroll]"), bar = found("[data-stick][data-near]");
    if (!area || !list) return;
    list.toggleAttribute("data-held", held);
    area.scrollTop = held && bar ? Math.min(area.scrollTop, area.scrollTop + list.getBoundingClientRect().top - bar.getBoundingClientRect().bottom) : 0;
  }

  function repaintBody(top = false, withChips = true): void {
    const root = typeof document !== "undefined" ? host.root ?? document : null;
    const body = root?.querySelector<HTMLElement>("[data-cs-body]");
    const chips = root?.querySelector<HTMLElement>("[data-cs-chips]");
    if (!body || !chips || !host.visible() || screen !== "apps" || open) { redraw(); return; }
    const current = view();
    if (withChips) {
      const active = document.activeElement instanceof HTMLElement && chips.contains(document.activeElement) ? document.activeElement.dataset : undefined;
      chips.outerHTML = chipsHTML(current);
      const next = root!.querySelector<HTMLElement>("[data-cs-chips]");
      if (next) {
        fitChips(next);
        if (active?.conn === "store-group") next.querySelector<HTMLElement>(`[data-conn="store-group"][data-id="${active.id}"]`)?.focus({ preventScroll: true });
      }
    }
    results = layoutOf(current);
    const html = bodyHTML(current, results);
    body.innerHTML = html;
    drawn = connectionsHTML(current, "", html);
    if (top) toStart();
  }

  const groupById = (id: string): ConnectionGroup | undefined => (Array.isArray(groups) ? groups.find((g) => g.id === id) : undefined);
  const entryById = (id: string): StoreService | undefined => everyApp(view()).find(s => s.id === id);
  const openedGroup = (): ConnectionGroup | undefined => {
    if (!open) return undefined;
    if (open.kind === "group") return groupById(open.id);
    const server = entryById(open.id)?.server_id;
    return server ? groupById(server) : undefined;
  };

  async function load(): Promise<void> {
    const mine = ++loads;
    const [list, status, recent, counted, builtins] = await Promise.allSettled([api.toolsetsList(), api.connectorsStatus(), api.integrationsAudit(AUDIT_READ), api.integrationsInventory(), api.integrationsCatalog()]);
    if (mine !== loads) return;
    inventory = counted.status === "fulfilled" ? counted.value : "failed";
    detailsFailed = list.status === "rejected" || status.status === "rejected";
    if (status.status === "fulfilled") {
      configured = status.value.composio_configured;
      managed = status.value.connectors;
      statusReads++;
    }
    const previous = Array.isArray(groups) ? groups : [];
    if (list.status === "fulfilled" && status.status === "fulfilled") groups = [
      ...managed.map(c => managedGroup(c, previous.find(g => g.id === c.id))),
      ...list.value.groups.filter(g => !["connectors_composio", "connectors_google"].includes(g.id)),
    ];
    else if (!Array.isArray(groups)) groups = "failed";
    catalog = builtins.status === "fulfilled" ? builtins.value.services : "failed";
    if (Array.isArray(composioCatalog)) composioCatalog = composioCatalog.map(s => s.source ? { ...s,
      server_id: managed.find(c => c.id === `composio:${s.id}` && c.status === "ACTIVE")?.id ?? null } : s);
    if (recent.status === "fulfilled") audit = recent.value.entries;
    if (open && !(open.kind === "group" ? groupById(open.id) : entryById(open.id))) open = null;
    refresh();
    if (status.status === "fulfilled" && managed.some(c => c.accounts?.some(a => a.status === "ACTIVE"))) void rereadAccounts(mine);
    if (configured && status.status === "fulfilled" && !Array.isArray(composioCatalog)) await loadCatalog();
  }

  async function rereadAccounts(mine: number): Promise<void> {
    try {
      const read = await api.connectorsStatus(true);
      if (mine !== loads || JSON.stringify(read.connectors) === JSON.stringify(managed)) return;
    } catch { return; }
    await load();
  }

  async function loadCatalog(): Promise<void> {
    if (!configured) return;
    const mine = ++catalogLoads;
    const before = Array.isArray(composioCatalog) ? composioCatalog : null;
    if (!before) { composioCatalog = "loading"; repaintBody(); }
    try {
      const result = await api.connectorsCatalog();
      if (mine !== catalogLoads) return;
      const next = result.items.map(s => storePlugin(s, managed));
      const nextCategories = result.categories.map(c => ({ value: c.id, label: c.name }));
      const unchanged = before && JSON.stringify(before) === JSON.stringify(next) && JSON.stringify(categories) === JSON.stringify(nextCategories);
      composioCatalog = next;
      categories = nextCategories;
      if (unchanged) return;
    } catch (error) {
      if (mine !== catalogLoads) return;
      if (error instanceof Error && error.message === "missing_key") { configured = false; composioCatalog = []; }
      else composioCatalog = before ?? "failed";
    }
    redraw();
  }

  async function loadTools(id: string): Promise<void> {
    const group = groupById(id);
    if (!group?.source || group.tools_state === "loading") return;
    group.tools_state = "loading"; refresh();
    try {
      const result = await api.connectorsTools(id);
      const current = groupById(id);
      if (!current) return;
      current.tools = result.items.map(pluginTool);
      current.tools_state = "ready";
      current.tool_count = current.tools.length;
      current.write_count = current.tools.filter(t => t.kind === "write").length;
      current.read_count = current.tools.length - current.write_count;
    } catch { const current = groupById(id); if (current) current.tools_state = "failed"; }
    refresh();
  }

  async function keyReplaced(): Promise<void> {
    catalogLoads++;
    composioCatalog = "loading";
    const reads = statusReads;
    await load();
    if (statusReads === reads) managed = managed.filter(c => c.kind !== "composio");
    if (Array.isArray(groups)) {
      const left = groups.filter(g => g.source !== "composio" || managed.some(c => c.id === g.id));
      if (left.length !== groups.length) {
        groups = left;
        if (open?.kind === "group" && !groupById(open.id)) open = null;
        refresh();
      }
    }
  }

  function syncKeySave(field: HTMLInputElement): void {
    found('[data-conn="save-key"]')?.toggleAttribute("disabled", keyBusy || !field.value.trim());
  }

  async function saveKey(): Promise<void> {
    const input = (host.root ?? document).querySelector<HTMLInputElement>("#conn-key");
    if (!input?.value.trim() || keyBusy) return;
    const mine = ++keySaves;
    let key = input.value.trim();
    const keep = (): void => {
      const field = (host.root ?? document).querySelector<HTMLInputElement>("#conn-key");
      if (field) { field.value = key; syncKeySave(field); }
    };
    const replacing = configured === true;
    keyBusy = true; keyError = ""; redraw(); keep();
    try {
      const value = key;
      const write = keyWrite.catch(() => undefined).then(() => api.connectorsSetKey(value));
      keyWrite = write;
      await write;
      configured = true;
      if (mine === keySaves) {
        const field = found("#conn-key") as HTMLInputElement | null;
        if (field) field.value = "";
        input.value = "";
        keyOpen = false;
      }
      if (replacing) await keyReplaced();
      else await loadCatalog();
    } catch (error) {
      if (mine !== keySaves) return;
      const kind = error instanceof Error ? error.message : "";
      keyError = kind === "openrouter_key" || kind === "consumer_key" || kind === "auth" ? kind
        : kind === "network" || kind === "timeout" ? "unreachable" : "unknown";
    }
    finally { if (mine === keySaves) { keyBusy = false; redraw(); if (keyError) keep(); } key = ""; }
  }

  async function act(id: string, work: () => Promise<void>): Promise<void> {
    if (busy.has(id)) return;
    busy.add(id);
    redraw();
    try {
      await work();
    } catch (err) {
      notify(describeError(err), "err");
    }
    busy.delete(id);
    await load();
    if (openedGroup()?.id === id) await loadTools(id);
  }

  function openPage(next: OpenApp): void {
    open = next;
    loginError = null;
    dialogNotice = null;
    toolsOpen = false;
    auditOpen = false;
    redraw();
    const group = openedGroup();
    if (group) void loadTools(group.id);
  }

  function editServer(id: string): void {
    const group = groupById(id);
    if (!group || !customServer(group)) return;
    formParent = open;
    open = null;
    form = { ...emptyForm(), id, type: group.transport, name: group.name, command: group.command, args: group.args.join("\n"), url: group.url,
      pairLines: (group.transport === "stdio" ? group.env : group.headers).map(name => `${name}=`).join("\n") };
    originalForm = formValues(form);
    redraw(); focusOn("#conn-name");
  }

  const formValues = (draft: ConnectionForm): string =>
    JSON.stringify([draft.type, draft.name, draft.command, draft.args, draft.url, draft.pairLines]);

  function keepForm(): boolean {
    if (!form || !form.busy && formValues(form) === originalForm) return false;
    focusOn('[data-conn="form-cancel"]');
    return true;
  }

  function backFromForm(): void {
    if (!form || form.busy) return;
    if (formValues(form) !== originalForm) { focusOn('[data-conn="form-cancel"]'); return; }
    const key = navView(), parent = formParent;
    rememberLayerBack(() => {
      form = null;
      if (parent) openPage(parent); else redraw();
    }, () => showNavView(key));
  }

  function closeDialog(): void {
    loginError = null;
    dialogNotice = null;
    if (!keyOpen) return;
    keyOpen = false; keyError = ""; keySaves++; keyBusy = false;
    redraw(); focusOn('[data-conn="configure-composio"]');
  }

  function back(): void {
    const key = navView();
    if (key) rememberLayerBack(backToParent, () => showNavView(key));
  }

  function backToParent(): void {
    loginError = null;
    dialogNotice = null;
    const from = open;
    if (from) {
      open = null;
      toolsOpen = false;
      auditOpen = false;
    } else if (screen === "connected") screen = "apps";
    else return;
    redraw();
    if (from) focusOn(`[data-k="${from.kind === "group" ? "cs-open" : "cs-store"}:${typeof CSS !== "undefined" ? CSS.escape(from.id) : from.id}"]`);
    else focusOn('[data-k="cs-have"]');
  }

  async function disconnect(id: string): Promise<void> {
    const group = groupById(id);
    if (!group) return;
    const name = group.name;
    const words = !customServer(group)
      ? { title: t("confirm.disconnectTitle", { p0: name }), hint: t("conn.disconnectHint"), action: t("conn.disconnect") }
      : { title: t("confirm.deleteTitle", { p0: name }), hint: t("members.deleteHint"), action: t("mcp.delete") };
    if (!(await confirmDelete(name, { words }))) return;
    disconnectNow(id);
  }

  function disconnectNow(id: string): void {
    const group = groupById(id);
    void act(id, async () => {
      if (group?.source) await api.connectorsDisconnect(id);
      else {
        const result = await api.integrationsDisconnect(id);
        if (result.removed && !result.revoked && group && group.auth !== "none") {
          toaster.info(t("conn.revokeInApp", { p0: group.name }));
        }
      }
      if (open && (open.id === id || openedGroup()?.id === id)) open = null;
    });
  }

  async function removeAccount(id: string, accountId: string): Promise<void> {
    const group = groupById(id);
    const account = group?.accounts?.find((a) => a.id === accountId);
    if (!group || !account) return;
    const connected = account.status === "ACTIVE";
    if (group.source === "google" || (connected && (group.accounts ?? []).filter((a) => a.status === "ACTIVE").length === 1)) {
      if (!connected) { disconnectNow(id); return; }
      await disconnect(id);
      return;
    }
    const name = accountName(account, (group.accounts ?? []).indexOf(account), (group.accounts?.length ?? 0) > 1);
    if (connected && !(await confirmDelete(name, { words: { title: t("account.removeConfirm", { p0: name }), hint: t("account.removeHint"), action: t("account.remove") } }))) return;
    void act(id, async () => { await api.connectorsRemoveAccount(id, accountId); });
  }

  function nameAccount(id: string, account: { id?: string; label?: string }): void {
    if (!account.id) return;
    const dialog = openMemberDialog({title: t("account.label"), body: `<label class="mp-label">${esc(t("account.labelHelp"))}<input class="mb-fin" data-account-name maxlength="100" value="${esc(account.label || "")}" autocomplete="off"></label><p role="alert" hidden></p>`,
      actions: {secondary: btn(esc(t("common.cancel")), "", ' data-dlg="cancel"'), primary: {label: esc(t("members.save")), attrs: ` data-dlg="save"${account.label?.trim() ? "" : " disabled"}`}},
      onAct(action, button) {
        if (action === "cancel") return dialog.close();
        const label = field?.value.trim();
        if (!field || field.disabled || !label) return;
        field.disabled = true;
        button.setAttribute("disabled", "");
        void api.core("connectors.label", {id, account_id: account.id, label}).then(() => {dialog.close(); return load();}).catch(error => {
          const notice = dialog.el.querySelector<HTMLElement>('[role="alert"]')!; notice.textContent = describeError(error); notice.hidden = false;
          field.disabled = false;
          syncSave();
        });
      }});
    const field = dialog.el.querySelector<HTMLInputElement>("[data-account-name]");
    const syncSave = () => dialog.el.querySelector('[data-dlg="save"]')?.toggleAttribute("disabled", !field?.value.trim() || field.disabled);
    field?.addEventListener("input", syncSave);
    field?.focus();
  }

  async function stopLogin(): Promise<void> {
    try {
      await api.integrationsConnectCancel();
    } catch (err) {
      notify(describeError(err), "err");
      return;
    }
    for (let waited = 0; login && waited < LOGIN_STOP_MS; waited += 50) await new Promise((resolve) => setTimeout(resolve, 50));
  }

  function askConnect(slug: string, name: string): void {
    if (host.askConnect) host.askConnect(slug, name);
    else host.tryPrompt(slug === OWN_GOOGLE ? t("store.googleSetUp") : t("store.setUpInChat", { p0: name }));
  }

  function chatGroup(group: { id: string; catalog_id?: string | null; source?: string | null }): boolean {
    if (group.source === "google" || group.id === OWN_GOOGLE) return false;
    const entry = entryById(group.catalog_id ?? group.id) ?? entryById("composio:" + appSlug(group.catalog_id ?? group.id));
    return !!entry && inChat(entry);
  }

  async function signIn(target: { catalog_id: string } | { id: string }, name: string, again: boolean, replace: string[] = []): Promise<void> {
    const key = "catalog_id" in target ? target.catalog_id : target.id;
    if (login) {
      if (login.target === key) return;
      await stopLogin();
      if (login) return;
    }
    const previousAccounts = new Set((Array.isArray(groups) ? groups : []).flatMap(group => (group.accounts ?? []).map(account => account.id)));
    const fromDialog = open && (open.id === key || entryById(open.id)?.id === key || openedGroup()?.id === key) ? open : null;
    dialogNotice = null;
    login = { target: key, name };
    rowTimeout = null;
    loginError = null;
    redraw();
    let result: { connected: boolean; error?: string; connector?: ManagedConnector };
    try {
      result = ("catalog_id" in target ? !entryById(target.catalog_id)?.source : !groupById(target.id)?.source) ? await api.integrationsConnect(target)
        : "id" in target && groupById(target.id)?.source === "google"
        ? await api.connectorsGoogleConnect()
        : await api.connectorsConnect(key.replace(/^composio:/, ""), undefined, replace, again);
    } catch (error) {
      result = { connected: false, error: error instanceof Error && error.message === "toolkit_not_allowed" ? "toolkit_not_allowed" : "error" };
    }
    login = null;
    if (result.connected) {
      loginError = null;
    } else if (result.error !== "cancelled") {
      if (!fromDialog && result.error === "timeout") rowTimeout = key;
      else if (!fromDialog || open === fromDialog) loginError = { target: key, kind: result.error ?? "error" };
      if (result.error === "timeout") refresh();
      if (!fromDialog && result.error !== "timeout") notify(result.error === "toolkit_not_allowed" ? failureText(result.error) : t("plugins.connectFailed"), "err");
    }
    await load();
    if (result.connected) {
      const group = groupById(result.connector?.id || (key.startsWith("composio:") || key === "google" ? key : "composio:" + key));
      const account = result.connector?.accounts?.find(account => !previousAccounts.has(account.id)) || group?.accounts?.find(account => !previousAccounts.has(account.id));
      if (group && account && !again) nameAccount(group.id, account);
    }
  }


  function followEvent(event: MainEvent): void {
    if ((event.type === "ConnectionsChanged" || event.type === "ConnectionLost") && host.visible()) void load();
  }

  async function connectCustom(): Promise<void> {
    const f = form;
    if (!f || f.busy || f.testing) return;
    const request = draftRequest(f);
    if (!request) { redraw(); return; }
    f.busy = true;
    f.error = null;
    redraw();
    try {
      if (f.id) await api.integrationsUpdate(f.id, request);
      else await api.integrationsAdd(request);
      form = null;
      screen = "connected";
      await load();
      return;
    } catch (err) {
      f.busy = false;
      const text = describeError(err);
      f.error = () => text;
    }
    await load();
    redraw();
  }

  function clearDraftResult(f: ConnectionForm): void {
    draftRevision++;
    f.testReport = undefined;
    f.error = null;
    found("[data-conn-report]")?.remove();
    found(".cs-foot > .note")?.remove();
  }

  function paintTest(f: ConnectionForm): void {
    const grid = found(".cs-form-body .add-grid");
    if (!grid) return;
    const test = found('[data-conn="test-draft"]');
    if (test) test.textContent = t(f.testing ? "mcp.testing" : "mcp.test");
    for (const action of ["test-draft", "connect", "icon-menu"]) {
      found(`.cs-form [data-conn="${action}"]`)?.toggleAttribute("disabled", !!f.testing);
    }
    if (f.testReport) {
      grid.insertAdjacentHTML("beforeend", reportHTML(f));
      revealReport(grid.querySelector<HTMLElement>("[data-conn-report]")!);
    }
    drawn = connectionsHTML(view());
  }

  async function testDraft(): Promise<void> {
    const f = form;
    if (!f || f.busy || f.testing) return;
    clearDraftResult(f);
    const request = draftRequest(f);
    if (!request) { redraw(); return; }
    const mine = draftRevision;
    const test = found('[data-conn="test-draft"]');
    const restoreFocus = test && test === document.activeElement;
    f.testing = true;
    paintTest(f);
    try {
      const result = await api.integrationsTest(request);
      if (mine === draftRevision) f.testReport = { ok: result.ok, text: result.ok
        ? `${t("mcp.testOk")} (${result.tools.length}): ${result.tools.join(", ")}`
        : `${t("mcp.testFailed")}: ${result.error ?? ""}` };
    } catch (error) {
      if (mine === draftRevision) f.testReport = { ok: false, text: describeError(error) };
    } finally {
      f.testing = false;
      if (form === f) {
        paintTest(f);
        if (restoreFocus && document.activeElement === document.body) test.focus({ preventScroll: true });
      }
    }
  }

  async function setIcon(id: string, image: string | null): Promise<void> {
    const f = form;
    if (!f || f.busy || f.id !== id) return;
    f.busy = true; f.error = null; redraw();
    try {
      await api.integrationsSetIcon(id, image);
      await load();
    } catch (error) { const message = describeError(error); f.error = () => message; }
    f.busy = false; redraw();
  }

  const menuWords = (icon: IconName, label: string): string => `<span class="ck">${ico(icon)}</span><span class="mt">${esc(label)}</span>`;

  function actionMenu(button: HTMLElement, id: string, items: { act: string; label: string; icon: IconName; danger?: boolean }[], label: string, placement?: "below"): void {
    const panel = openPopover(button, items.map(({ act, label, icon, danger }) => `<button type="button" role="menuitem"${danger ? ' class="danger"' : ""} data-conn="${act}" data-id="${esc(id)}">${menuWords(icon, label)}</button>`).join(""), { className: "menu", role: "menu", label, placement });
    panel.addEventListener("click", event => {
      const action = (event.target as Element).closest("[data-conn]");
      if (action) {
        closeMenu();
        if ((action as HTMLElement).dataset.conn === "disconnect") button.focus({ preventScroll: true });
        click(action);
      }
    });
    panel.querySelector<HTMLButtonElement>("button")?.focus();
  }

  function click(target: Element): boolean {
    const button = target.closest<HTMLElement>("[data-conn]");
    if (!button) {
      const name = target.closest(".cs-card")?.querySelector<HTMLElement>('[data-conn="open-store"]');
      if (!name) return false;
      if (entryById(name.dataset.id ?? "")) openPage({ kind: "app", id: name.dataset.id! });
      return true;
    }
    const id = button.dataset.id ?? "";
    switch (button.dataset.conn) {
      case "server-menu": {
        const group = groupById(id);
        if (!group) return true;
        const items: { act: string; label: string; icon: IconName; danger?: boolean }[] = [
          ...(customServer(group) ? [{ act: "test-server", label: t("mcp.test"), icon: "zap" as const }, { act: "edit-server", label: t("mcp.edit"), icon: "pencil" as const }] : []),
          { act: "disconnect", label: t(customServer(group) ? "mcp.delete" : "conn.disconnect"), icon: customServer(group) ? "trash" : "unplug", danger: true },
        ];
        actionMenu(button, id, items, t("mcp.actions"));
        break;
      }
      case "icon-menu": {
        const group = groupById(id);
        if (!group || form?.busy) return true;
        actionMenu(button, id, [
          { act: "icon-upload", label: t("mcp.iconUpload"), icon: "upload" },
          { act: "icon-ask", label: t("mcp.iconAsk"), icon: "sparkle" },
          ...(group.icon_image ? [{ act: "icon-clear", label: t("mcp.iconReset"), icon: "refresh" as const }] : []),
        ], t("mcp.icon"), "below");
        break;
      }
      case "icon-upload": pickFramedPicture(picture => setIcon(id, picture.data), () => t("mcp.icon")); break;
      case "icon-clear": void setIcon(id, null); break;
      case "icon-ask": {
        const group = groupById(id);
        if (group) host.askIcon?.(group.name);
        break;
      }
      case "test-server":
        void api.integrationsTest({ id }).then(result => notify(result.ok ? t("mcp.testOk") + ` (${result.tools.length})` : t("mcp.testFailed") + `: ${result.error ?? ""}`, result.ok ? "ok" : "err"), error => notify(describeError(error), "err"));
        break;
      case "edit-server": {
        editServer(id);
        break;
      }
      case "test-draft": void testDraft(); break;
      case "connected":
        screen = "connected";
        redraw();
        focusOn('[data-k="cs-back"]');
        break;
      case "open":
        if (groupById(id)) openPage({ kind: "group", id });
        break;
      case "scrim":
        break;
      case "close":
        closeDialog();
        break;
      case "tool-list":
        toolsOpen = !toolsOpen;
        redraw();
        focusOn('[data-k="cs-count"]');
        break;
      case "audit":
        auditOpen = !auditOpen;
        redraw();
        break;
      case "try": {
        const group = groupById(id);
        const text = group ? examplePrompt(entryOf(group, view()) ?? everyApp(view()).find(s => s.server_id === group.id)) : null;
        if (text) host.tryPrompt(text);
        break;
      }
      case "open-store":
        if (entryById(id)) openPage({ kind: "app", id });
        break;
      case "back":
        back();
        break;
      case "form-back":
        backFromForm();
        break;
      case "enable": {
        const group = groupById(id);
        if (group) void act(id, async () => {
          if (group.source) await api.connectorsSetTools(id, { enabled: !group.enabled });
          else await api.integrationsSetEnabled(id, !group.enabled);
        });
        break;
      }
      case "kind": {
        const group = groupById(id), kind = button.dataset.kind;
        const tools = group?.tools.filter(tool => tool.kind === kind && !tool.held) ?? [];
        if (group && (kind === "write" || kind === "read") && tools.length && group.tools_state !== "loading" && group.tools_state !== "failed") void act(id, async () => {
          const on = !tools.every(tool => tool.enabled);
          if (group.source) {
            const disabled = new Set(group.disabled_tools ?? []);
            for (const tool of tools) { if (on) disabled.delete(tool.name); else disabled.add(tool.name); }
            await api.connectorsSetTools(id, { disabled_tools: [...disabled] });
          } else await api.integrationsSetToolsEnabled(id, tools.map(tool => tool.name), on);
        });
        break;
      }
      case "tool": {
        const group = groupById(id);
        const tool = group?.tools.find((x) => x.name === button.dataset.tool);
        if (tool && group && group.tools_state !== "loading") void act(id, async () => {
          if (group.source) {
            const disabled = new Set(group.disabled_tools ?? []);
            if (tool.enabled) disabled.add(tool.name); else disabled.delete(tool.name);
            await api.connectorsSetTools(id, { disabled_tools: [...disabled] });
          } else await api.integrationsSetToolEnabled(id, tool.name, !tool.enabled);
        });
        break;
      }
      case "approve": {
        const tool = groupById(id)?.tools.find((x) => x.name === button.dataset.tool);
        if (tool?.held) void act(id, async () => {
          await api.integrationsApproveTool(id, tool.name, button.dataset.fingerprint ?? "");
        });
        break;
      }
      case "refresh":
        if (groupById(id)?.source) { void loadTools(id); break; }
        void act(id, async () => {
          await api.integrationsRefresh(id);
        });
        break;
      case "disconnect":
        void disconnect(id);
        break;
      case "join": {
        const entry = entryById(id);
        if (!entry || entry.server_id) break;
        if (inChat(entry)) { askConnect(appSlug(entry.id), entry.name); break; }
        void signIn({ catalog_id: entry.id }, entry.name, false);
        break;
      }
      case "relogin": {
        const group = groupById(id);
        if (group && chatGroup(group)) askConnect(appSlug(group.catalog_id ?? group.id), group.name);
        else if (group) void signIn({ id }, group.name, true);
        break;
      }
      case "open-grants": {
        const url = GRANTS_URL[groupById(id)?.catalog_id ?? ""];
        if (url) void api.openLink(url).catch((err) => notify(describeError(err), "err"));
        break;
      }
      case "cancel-login":
        void api.integrationsConnectCancel().catch((err) => notify(describeError(err), "err"));
        break;
      case "form-cancel":
        form = null;
        redraw();
        break;
      case "connect":
        void connectCustom();
        break;
      case "configure-composio": keyOpen = true; keyError = ""; redraw(); focusOn("#conn-key"); break;
      case "save-key": void saveKey(); break;
      case "account-menu": {
        const group = groupById(id);
        const accountId = button.dataset.account ?? "";
        if (!group?.accounts?.some((a) => a.id === accountId)) return true;
        const attrs = ` data-id="${esc(id)}" data-account="${esc(accountId)}"`;
        const dead = deadAccounts(group).includes(accountId);
        const panel = openPopover(button,
          (dead ? `<button type="button" role="menuitem" data-conn="account-relogin"${attrs}>${menuWords("refresh", t("conn.relogin"))}</button>` : "") +
          `<button type="button" role="menuitem" data-conn="account-label"${attrs}>${menuWords("pencil", t("members.rename"))}</button>` +
          `<button type="button" role="menuitem" class="danger" data-conn="account-remove"${attrs}>${menuWords("trash", t("account.remove"))}</button>`,
          { className: "menu", role: "menu", label: t("mcp.actions") });
        panel.addEventListener("click", (event) => {
          const action = (event.target as Element).closest("[data-conn]");
          if (action) { closeMenu(); click(action); }
        });
        panel.querySelector<HTMLButtonElement>("button")?.focus();
        break;
      }
      case "account-remove":
        void removeAccount(id, button.dataset.account ?? "");
        break;
      case "account-label": {
        const account = groupById(id)?.accounts?.find(a => a.id === button.dataset.account);
        if (account) nameAccount(id, account);
        break;
      }
      case "account-relogin": {
        const group = groupById(id);
        if (group && chatGroup(group)) askConnect(appSlug(group.catalog_id ?? group.id), group.name);
        else if (group) void signIn({ id }, group.name, true, [button.dataset.account ?? ""].filter(Boolean));
        break;
      }
      case "add-account": {
        const group = groupById(id);
        if (group && chatGroup(group)) askConnect(appSlug(group.catalog_id ?? group.id), group.name);
        else if (group) void signIn({id}, group.name, false);
        break;
      }
      case "retry-connections": void load(); break;
      case "retry-builtin-store": void load(); break;
      case "store-group":
        chooseCategory(id);
        break;
      case "recommended-all":
        recommendedAll = true;
        repaintBody();
        break;
      case "retry-store": void (configured ? loadCatalog() : load()); break;
      default:
        return false;
    }
    return true;
  }

  function input(el: HTMLInputElement): boolean {
    if (el.id === "conn-search") {
      const searching = search.trim() !== "";
      search = el.value; shown = LIST_STEP;
      held = search.trim() !== "" && (held || found("[data-stick][data-near]") !== null);
      repaintBody(true, searching !== (search.trim() !== ""));
      return true;
    }
    if (el.id === "conn-key") {
      keyError = "";
      clearFieldError(el, found("#conn-key-error"));
      syncKeySave(el);
      return true;
    }
    if (!form || !el.id.startsWith("conn-")) return false;
    switch (el.id) {
      case "conn-pairs": form.pairLines = el.value; break;
      case "conn-name":
        form.name = el.value;
        break;
      case "conn-command":
        form.command = el.value;
        break;
      case "conn-args":
        form.args = el.value;
        break;
      case "conn-url":
        form.url = el.value;
        break;
      default:
        return false;
    }
    clearDraftResult(form);
    return true;
  }

  function key(e: KeyboardEvent): boolean {
    if (e.key === "Enter" && (e.target as HTMLElement)?.id === "conn-key") { e.preventDefault(); void saveKey(); return true; }
    const panel = typeof document !== "undefined" ? (host.root ?? document).querySelector<HTMLElement>("#cs-dialog") : null;
    if (e.key === "Escape" && panel && !isTopLayer(panel)) return false;
    if (e.key === "Escape" && !e.defaultPrevented && (keyOpen || form || open || screen === "connected")) {
      e.preventDefault();
      if (keyOpen) closeDialog(); else if (form) backFromForm(); else back();
      return true;
    }
    const el = e.target as HTMLElement | null;
    if (e.key !== "Enter" || !form || !el?.id?.startsWith("conn-") || el instanceof HTMLTextAreaElement) return false;
    e.preventDefault();
    void connectCustom();
    return true;
  }

  function chooseCategory(id: string): void {
    if (id === category && !search.trim()) return;
    category = id; search = ""; held = false; shown = LIST_STEP;
    const input = typeof document !== "undefined" ? (host.root ?? document).querySelector<HTMLInputElement>("#conn-search") : null;
    if (input) input.value = "";
    repaintBody(true);
  }

  function painted(): void {
    const panel = typeof document !== "undefined" ? (host.root ?? document).querySelector<HTMLElement>(".cs") : null;
    if (panel && drawn === null) { drawn = snapshot(); seen = navView(); }
    if (panel) bindNavLayer(panel, () => { if (form) backFromForm(); else back(); }, {
      active: () => !!form || !!open || screen === "connected",
      step: () => !!form?.busy,
    });
    const row = typeof document !== "undefined" ? (host.root ?? document).querySelector<HTMLElement>("[data-cs-chips]") : null;
    if (row) fitChips(row);
  }

  function scrolled(target: Element): void {
    const layout = results, list = layout?.list;
    if (!list || shown >= list.length || screen !== "apps" || open || form) return;
    if (!(target instanceof HTMLElement) || target !== scroller()) return;
    if (target.scrollTop + target.clientHeight < target.scrollHeight - 320) return;
    const from = shown;
    shown += LIST_STEP;
    const grid = target.querySelector<HTMLElement>("[data-cs-body] > .cs-grid");
    if (!grid) { repaintBody(); return; }
    const current = view();
    grid.insertAdjacentHTML("beforeend", appRowsHTML(list.slice(from, shown), current));
    drawn = () => connectionsHTML(current, "", bodyHTML(current, layout));
  }

  function menuFor(k: string): ConnectionMenu | null {
    switch (k) {
      case "conn-more":
        return {
          choices: hiddenCategories(typeof document !== "undefined" ? host.root ?? document : null, view()).map((group) => ({ value: group, label: groupLabel(group) })),
          current: category,
          pick: chooseCategory,
        };
      case "conn-add":
        return {
          choices: ([["custom", "mcp.add", "plus"], ["paste", "mcp.paste", "clipboard"], ["import", "mcp.fromApps", "download"]] as const).map(([value, key, icon]) => ({ value, label: t(key), lead: `<span class="ck">${ico(icon)}</span>` })),
          current: "",
          pick: (value) => {
            if (value === "paste" || value === "import") { openMcpImport(value === "import", () => void load()); return; }
            if (value !== "custom" || form?.busy) return;
            formParent = open;
            open = null;
            form = emptyForm();
            originalForm = formValues(form);
            redraw();
            focusOn("#conn-name");
          },
        };
      case "conn-type":
        return form
          ? {
              choices: typeChoices(),
              current: form.type,
              pick: (value) => {
                if (form && (value === "stdio" || value === "http") && value !== form.type) {
                  form.type = value;
                  form.pairLines = "";
                  clearDraftResult(form);
                  redraw();
                }
              },
            }
          : null;
      default:
        return null;
    }
  }

  function reset(): void {
    placed.clear();
    catalogLoads++;
    category = ""; shown = LIST_STEP; recommendedAll = false;
    keyError = ""; keyOpen = false; keySaves++; keyBusy = false;
    stopOutside?.(); stopOutside = null;
    form = null;
    originalForm = "";
    open = null;
    toolsOpen = false;
    auditOpen = false;
    search = ""; held = false;
    screen = "apps";
    seen = null; places.clear();
    rowTimeout = null;
    loginError = null;
    dialogNotice = null;
    drawn = null; results = undefined;
    loads++;
  }

  function navView(): string {
    const parts: string[] = [];
    if (screen === "connected") parts.push("connected");
    if (form) parts.push("form:" + (form.id ?? ""));
    else if (open) parts.push(`${open.kind}:${open.id}`);
    return parts.join("/");
  }
  function showNavView(key: string): void {
    const parts = key ? key.split("/") : [];
    const nextScreen: Screen = parts[0] === "connected" ? "connected" : "apps";
    const page = /^(app|group):(.+)$/.exec(parts.find(part => /^(app|group):/.test(part)) ?? "");
    const editor = parts.find(part => part.startsWith("form:"));
    if (editor) {
      screen = nextScreen;
      const id = editor.slice(5);
      if (form && (form.id ?? "") === id) return;
      if (id && groupById(id)) { editServer(id); return; }
      if (!id) { formParent = open; open = null; form = emptyForm(); originalForm = formValues(form); redraw(); focusOn("#conn-name"); return; }
    }
    form = null;
    const wanted: OpenApp | null = page && (page[1] === "app" ? entryById(page[2]) : groupById(page[2])) ? { kind: page[1] as OpenApp["kind"], id: page[2] } : null;
    if (wanted && open?.kind === wanted.kind && open.id === wanted.id && screen === nextScreen) return;
    screen = nextScreen;
    if (wanted) { if (open?.kind !== wanted.kind || open.id !== wanted.id) { openPage(wanted); return; } }
    else if (open) { open = null; toolsOpen = false; auditOpen = false; loginError = null; dialogNotice = null; }
    redraw();
  }

  function relogin(id: string): void {
    const group = groupById(id);
    if (!group) return;
    openPage({ kind: "group", id });
    void signIn({ id }, group.name, true);
  }

  function restoreList(): () => void {
    const chosen = { screen, category, search, shown, recommendedAll };
    return () => {
      ({ screen, category, search, shown, recommendedAll } = chosen);
      redraw();
    };
  }

  return { view, load, click, input, key, menuFor, painted, scrolled, followEvent, reset, keepForm, restoreList, navView, showNavView, relogin, keyReplaced };
}
