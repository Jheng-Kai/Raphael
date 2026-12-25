import { getLocale, t } from "../i18n";
import type { MessageKey } from "../i18n/zh-TW";

import { type InventoryView, appOf, isConnected } from "../apps-inventory";
import { spinnerHTML } from "../loading";
import { CLIS, type CliBrainsView } from "../cli-brains";
import { composioMark, connectionStatusHTML, entryIcon, ownServerForm } from "../connections";
import { nameScore } from "../find-match";
import { popularServices } from "./helpers";
import { providerMark } from "../provider-marks";
import { type ProvidersView, description, emptyProvidersView, providersAddHTML } from "../providers";
import type { AppState, ProviderKind, StoreService } from "../types";
import { slimeFaceHTML } from "../slime";
import { slimePickerHTML } from "../slime-tabs";
import { btn, esc, fieldHTML, ico, st } from "../ui";

export type GuideStep = "welcome" | "slime" | "tools" | "services" | "abilities";

interface Floater { avatar: string; side: "left" | "right"; x: number; y: number; px: number }
const FLOATERS: Record<Exclude<GuideStep, "welcome" | "slime">, readonly Floater[]> = {
  tools: [
    { avatar: "slime:goggles-green", side: "left", x: 2, y: 2, px: 42 },
    { avatar: "slime:horn-lavender", side: "right", x: 4, y: 40, px: 36 },
    { avatar: "slime:wolf-star", side: "right", x: 18, y: -18, px: 28 },
  ],
  services: [
    { avatar: "slime:small-horns-pink", side: "left", x: 9, y: 38, px: 36 },
    { avatar: "slime:streaks-charcoal", side: "right", x: 1, y: 6, px: 42 },
    { avatar: "slime:horns-red", side: "left", x: 20, y: -16, px: 28 },
  ],
  abilities: [
    { avatar: "slime:tuft-pink", side: "left", x: 0, y: -8, px: 38 },
    { avatar: "slime:horn-sash-blue", side: "right", x: 12, y: 42, px: 32 },
    { avatar: "slime:bowtie-green", side: "right", x: 0, y: -14, px: 30 },
  ],
};

function floaters(step: Exclude<GuideStep, "welcome" | "slime">): string {
  const one = (floater: Floater, index: number): string =>
    `<span class="ob-fl" style="${floater.side}:${floater.x}%;top:${floater.y}px">${slimeFaceHTML({ id: -1 - index, avatar: floater.avatar }, floater.px)}</span>`;
  return `<div class="ob-floaters" aria-hidden="true">${FLOATERS[step].map(one).join("")}</div>`;
}

export const head = (title: string, step?: Exclude<GuideStep, "welcome" | "slime">): string => (step ? floaters(step) : "") + `<h2 tabindex="-1">${esc(title)}</h2>`;

const tick = (word: string): string => `<span class="ob-tick" role="img" aria-label="${esc(word)}">${ico("check")}</span>`;

function tile(o: { id: string; mark: string; name: string; line?: string; lineHTML?: string; status?: boolean; control?: string; on?: string; wide?: boolean; entry?: boolean; why?: string; short?: string }): string {
  const line = o.lineHTML ?? (o.line ? esc(o.line) : "");
  return (
    `<div class="ob-tile${o.wide || o.entry ? " wide" : ""}${o.entry ? " entry" : ""}${o.on ? " on" : ""}" data-item="${esc(o.id)}">` +
    `<span class="ob-ic">${o.mark}</span>` +
    `<span class="ob-tx"><span class="nm">${esc(o.name)}</span>${line ? `<span class="ds${o.why || o.short ? " is-state" : ""}"${o.why || o.short ? ` title="${esc(o.why || o.short!)}"` : ""}${o.status ? ' role="status"' : ""}>${line}</span>` : ""}` +
    `${o.why ? `<span class="ob-sr" id="ob-why-${esc(o.id)}">${esc(o.why)}</span>` : ""}</span>` +
    `<span class="ob-ctl">${o.control ?? ""}${o.on && !o.wide && !o.entry ? tick(o.on) : ""}</span>` +
    `</div>`
  );
}

const alert = (html: string): string => `<div class="ob-alert" role="alert">${html}</div>`;
const fieldError = (text: string): string => `<p class="ob-err" role="alert">${esc(text)}</p>`;

export const DEMOS = [
  ["onboarding.demo1Ask", "onboarding.demo1Reply"], ["onboarding.demo2Ask", "onboarding.demo2Reply"],
  ["onboarding.demo3Ask", "onboarding.demo3Reply"], ["onboarding.demo4Ask", "onboarding.demo4Reply"],
  ["onboarding.demo5Ask", "onboarding.demo5Reply"], ["onboarding.demo6Ask", "onboarding.demo6Reply"],
] as const satisfies readonly (readonly [MessageKey, MessageKey])[];
export const demoAsk = (demo: (typeof DEMOS)[number]): string => t(demo[0]);
export const demoReply = (demo: (typeof DEMOS)[number]): string => t(demo[1]);

export function welcomeHTML(): string {
  return (
    `<div class="ob-emblem" aria-hidden="true"><canvas class="ob-emb"></canvas></div>` +
    `<h2 tabindex="-1" class="ob-wordmark"><span class="ob-wm" aria-hidden="true"></span><span class="ob-name">${esc(t("onboarding.welcomeTitle"))}</span></h2>` +
    `<div class="ob-demo"><p class="ob-sr">${esc(t("onboarding.demoSummary"))}</p>` +
    `<p class="ob-demo-ask" aria-hidden="true"><span data-ob-typed>${esc(demoAsk(DEMOS[0]))}</span><span class="ob-caret"></span></p>` +
    `<p class="ob-demo-reply" aria-hidden="true" data-ob-reply>${esc(demoReply(DEMOS[0]))}</p></div>`
  );
}

export const FIRST_NAME_MAX = 16;

export const FIRST_FACE_PX = 112;

export interface FirstSlimeView { name: string; avatar: string; busy: boolean }

export const firstFaceHTML = (avatar: string): string => slimeFaceHTML({ id: -1, avatar, crowned: true }, FIRST_FACE_PX);

export function firstSlimeHTML(v: FirstSlimeView): string {
  return (
    head(t("onboarding.slimeTitle")) +
    `<div class="ob-main ob-first">` +
    `<div class="ob-first-face" data-ob-face>${firstFaceHTML(v.avatar)}</div>` +
    `<div class="ob-find ob-first-name">${fieldHTML(t("members.name"), v.name, { id: "ob-first-name", max: FIRST_NAME_MAX, disabled: v.busy })}</div>` +
    `<div class="menu mb-avpop ob-first-picker" role="group" aria-label="${esc(t("settings.avatar"))}">${slimePickerHTML(v.avatar, esc)}</div>` +
    `</div>`
  );
}

type ToolId = "chatgpt" | (typeof CLIS)[number]["id"];

export interface ToolCard {
  id: ToolId;
  mark: string;
  name: string;
  line: string;
  ready: boolean;
  action: { label: string; attrs: string } | null;
}

const versionOf = (text: string | undefined): string => text?.match(/\d+(?:\.\d+)+(?:[-+][\w.-]+)?/)?.[0] ?? "";

export function toolCards(v: CliBrainsView): ToolCard[] {
  const waiting = v.state !== "ready";
  const waitLine = t(v.state === "loading" ? "common.loading" : "missing.cli");
  const chatgpt = v.chatgpt;
  const signing = !!chatgpt?.signing_in;
  const signedIn = !!chatgpt?.signed_in && !signing && chatgpt.plan_scope_granted !== false;
  const cards: ToolCard[] = [
    {
      id: "chatgpt",
      mark: providerMark("openai"),
      name: "ChatGPT",
      line: waiting ? waitLine : signing ? t("brains.chatgptSigning") : signedIn ? chatgpt?.email || t("brains.usingPlan") : chatgpt?.signed_in ? t("brains.chatgptNoPlan") : t("brains.signedOut"),
      ready: !waiting && signedIn,
      action: waiting || signedIn ? null : signing ? { label: t("common.cancel"), attrs: ' data-chatgpt="cancel" data-k="chatgpt:cancel"' } : { label: t("providers.connect"), attrs: ' data-chatgpt="sign-in" data-k="chatgpt:sign-in"' },
    },
  ];
  for (const known of CLIS) {
    const cli = v.clis.find((c) => c.id === known.id);
    const ready = !waiting && !!cli?.available;
    const label = t(cli?.installed ? "providers.connect" : "brains.install");
    const version = versionOf(cli?.version);
    cards.push({
      id: known.id,
      mark: providerMark(known.mark),
      name: known.name,
      line: waiting ? waitLine : ready ? [t("brains.ready"), version].filter(Boolean).join(" · ") : t(cli?.disconnected ? "brains.disconnected" : !cli?.installed ? "brains.missing" : "brains.signedOut"),
      ready,
      action: waiting || ready ? null : { label, attrs: ` data-cli="${known.id}" data-k="cli:${known.id}" aria-label="${esc(`${label} ${known.name}`)}"${v.busy ? " disabled" : ""}` },
    });
  }
  return cards;
}

const toolTile = (card: ToolCard): string =>
  tile({ id: card.id, mark: card.mark, name: card.name, line: card.line, on: card.ready ? t("brains.ready") : undefined, control: !card.ready && card.action ? btn(esc(card.action.label), "sm", card.action.attrs) : "" });

function keyEntry(o: { id: string; placeholder: string; label: string; busy: boolean; invalid: boolean; cancel: string; paste: string }): string {
  return (
    fieldHTML(o.placeholder, "", { label: o.label, id: o.id, type: "password", invalid: o.invalid, disabled: o.busy }) +
    btn(esc(t("common.cancel")), "sm", ` data-ob="${o.cancel}"${o.busy ? " disabled" : ""}`) +
    btn(esc(o.busy ? t("common.checking") : t("common.paste")), "sm", ` data-ob="${o.paste}"${o.busy ? " disabled" : ""}`)
  );
}

const GROUP_TITLE: Record<ProviderKind["group"], MessageKey> = { official: "providers.official", gateway: "providers.gateway", local: "providers.local" };

function providerTile(kind: ProviderKind, v: ProvidersView): string {
  const provider = v.providers.find((p) => p.kind === kind.kind);
  const control = provider
    ? btn(esc(t("providers.manage")), "sm", ` data-pv="open" data-id="${esc(provider.id)}" aria-label="${esc(`${t("providers.manage")} ${kind.name}`)}"${v.busy ? " disabled" : ""}`)
    : btn(esc(t("providers.connect")), "sm", ` data-pv="add" data-id="${esc(kind.kind)}" aria-label="${esc(`${t("providers.connect")} ${kind.name}`)}"${kind.available && !v.busy ? "" : " disabled"}`);
  return tile({ id: `provider:${kind.kind}`, mark: providerMark(kind.kind), name: kind.name, line: kind.available ? description(kind) : t("providers.soon"), on: provider ? t("providers.connected") : undefined, control });
}

const tr = t as unknown as (key: MessageKey) => string;

interface ToolTile { id: string; name: string; group: "accounts" | ProviderKind["group"]; html: string }

export const POPULAR_TOOLS = ["chatgpt", "claude", "codex", "provider:openai", "provider:anthropic", "provider:google"] as const;
const GROUPS = ["accounts", "official", "gateway", "local"] as const;
const groupTitle = (group: ToolTile["group"]): string => (group === "accounts" ? t("brains.accounts") : tr(GROUP_TITLE[group]));

function toolTiles(accounts: CliBrainsView, providers: ProvidersView): ToolTile[] {
  const tiles: ToolTile[] = toolCards(accounts).map((card) => ({ id: card.id, name: card.name, group: "accounts", html: toolTile(card) }));
  if (providers.state === "ready") {
    for (const kind of providers.kinds) {
      if (kind.kind !== "chatgpt") tiles.push({ id: `provider:${kind.kind}`, name: kind.name, group: kind.group, html: providerTile(kind, providers) });
    }
  }
  return tiles;
}

const toolGrid = (tiles: readonly ToolTile[], attrs: string): string => `<div class="ob-grid"${attrs}>${tiles.map((tile) => tile.html).join("")}</div>`;

export function toolsListHTML(accounts: CliBrainsView, providers: ProvidersView = emptyProvidersView(), query = ""): string {
  const tiles = toolTiles(accounts, providers);
  const wanted = query.trim();
  if (wanted) {
    const found = tiles.map((tile) => ({ tile, score: nameScore([tile.name, tile.id.replace(/^provider:/, "")], wanted) })).filter((hit) => hit.score < Infinity).sort((a, b) => a.score - b.score);
    return found.length ? toolGrid(found.map((hit) => hit.tile), " data-ob-found") : `<p class="ob-state">${esc(t("onboarding.toolsNone"))}</p>`;
  }
  const popular = POPULAR_TOOLS.map((id) => tiles.find((tile) => tile.id === id)).filter((tile): tile is ToolTile => !!tile);
  const rest = tiles.filter((tile) => !popular.includes(tile));
  const byName = (a: ToolTile, b: ToolTile): number => a.name.localeCompare(b.name, "en");
  return `<h3 class="ob-section">${esc(t("onboarding.popular"))}</h3>${toolGrid(popular, ' data-ob-group="popular"')}` +
    GROUPS.map((group) => {
      const shown = rest.filter((tile) => tile.group === group).sort(byName);
      return shown.length ? `<h3 class="ob-section">${esc(groupTitle(group))}</h3>${toolGrid(shown, ` data-ob-group="${group}"`)}` : "";
    }).join("") +
    (providers.state === "failed" ? alert(st("err", t("providers.error"))) : "");
}

export function toolsHTML(accounts: CliBrainsView, accountError: string, providers: ProvidersView = emptyProvidersView(), query = ""): string {
  return (
    head(t("onboarding.toolsTitle"), "tools") +
    `<div class="ob-main"><div class="ob-find">${fieldHTML(t("conn.search"), query, { icon: "search", id: "ob-tools-find" })}</div>` +
    (accountError ? alert(st("err", accountError)) : "") +
    `<div data-ob-tools>${toolsListHTML(accounts, providers, query)}</div>` +
    `</div>` + providersAddHTML(providers)
  );
}

export interface ComposioView {
  configured: boolean | null;
  entering: boolean;
  busy: boolean;
  error: string | null;
}

export const emptyComposioView = (): ComposioView => ({ configured: null, entering: false, busy: false, error: null });

export interface ServerEntry { id: string; busy: boolean; error: string | null }

export interface ServicesState {
  services: StoreService[] | "loading" | "failed";
  inventory: InventoryView;
  savedServers: ReadonlyMap<string, string>;
  waiting: string | null;
  failed: string | null;
  query?: string;
  composio?: ComposioView;
  server?: ServerEntry | null;
}

const FOUND_SHOWN = 30;

export function matchServices(services: readonly StoreService[], query: string): StoreService[] {
  const text = (value: string): string => value.toLowerCase().replace(/\s+/g, "");
  const wanted = text(query.trim());
  if (!wanted) return [...services];
  const exact = services.filter((s) => text(s.name).includes(wanted) || text(s.id).includes(wanted));
  if (exact.length) return exact;
  return services.map((s) => ({ s, score: nameScore([s.name, s.id], query.trim()) }))
    .filter((hit) => hit.score < Infinity).sort((a, b) => a.score - b.score).map((hit) => hit.s);
}

const summaryOf = (s: StoreService): string => s.summary[getLocale()] ?? s.summary.en ?? "";

function shortStateHTML(state: AppState): string {
  if (state === "needs_secret") return st("err", t("rooms.appKey"));
  return state === "error" ? st("err", t("card.error")) : connectionStatusHTML(state);
}

const FIRST_RUN_REASONS = new Set(["timeout", "network", "denied", "toolkit_not_allowed", "invalid_request", "mcp_unavailable"]);

function stateReason(state: AppState, error: string | null | undefined, button: string, rereads: boolean): string {
  if (state === "needs_secret") return rereads ? t("rooms.appKey") : t("onboarding.savedKey", { p0: button });
  const holder = document.createElement("template");
  holder.innerHTML = state !== "error" ? connectionStatusHTML(state)
    : error && FIRST_RUN_REASONS.has(error) ? connectionStatusHTML(state, error) : st("err", t("card.error"));
  return holder.content.textContent ?? "";
}

function serviceTile(s: StoreService, v: ServicesState): string {
  const mark = entryIcon(s, "md");
  const own = ownServerForm(s.id);
  if (v.waiting === s.id) {
    return tile({ id: s.id, mark, name: s.name, lineHTML: st("idle", t("onboarding.connWaiting")), short: t("onboarding.connWaiting"), control: btn(esc(t("common.cancel")), "sm", ' data-ob="conn-cancel"') });
  }
  if (own && v.server?.id === s.id) return serverTile(s, mark, own, v.server);
  if (s.server_id !== null) {
    const base = { id: s.id, mark, name: s.name };
    const connected = isConnected(v.inventory, s.server_id);
    if (connected) return tile({ ...base, line: summaryOf(s), on: t("onboarding.connConnected") });
    if (v.inventory === "loading" && !v.savedServers.has(s.id)) return tile({ ...base, line: summaryOf(s), control: spinnerHTML(t("conn.loading")) });
    const app = connected === null ? undefined : appOf(v.inventory, s.server_id)!;
    const state = app?.state ?? "unknown";
    if (state === "disabled" || v.inventory === "loading") return tile({ ...base, status: true, lineHTML: st("idle", t("cards.templateSaved")) });
    const repair = state === "needs_sign_in" || state === "needs_secret" || state === "error";
    const action = !repair ? "retry-inventory" : own ? "server-open"
      : s.needs === "key" || s.needs === "own_app" ? "conn-setup" : s.auth === "none" ? "retry-inventory" : "conn-login";
    const label = t(action === "conn-login" ? "conn.relogin" : action === "retry-inventory" ? "onboarding.retry" : "conn.join");
    return tile({ ...base, status: true, lineHTML: shortStateHTML(state), why: stateReason(state, app?.error, label, action === "retry-inventory"),
      control: btn(esc(label), "sm", ` data-ob="${action}" data-service="${esc(s.id)}" aria-label="${esc(`${label} ${s.name}`)}" aria-describedby="ob-why-${esc(s.id)}"${v.waiting || v.server?.busy ? " disabled" : ""}`) });
  }
  const need = own ? t("store.needsOwnServer") : s.needs === "key" ? t("setup.needsKey") : s.needs === "own_app" ? t("setup.needsOwnApp") : "";
  if (need) {
    const act = own ? "server-open" : "conn-setup";
    return tile({ id: s.id, mark, name: s.name, line: need, control: btn(esc(t("conn.join")), "sm", ` data-ob="${act}" data-service="${esc(s.id)}" aria-label="${esc(`${t("conn.join")} ${s.name}`)}"${v.waiting || v.server?.busy ? " disabled" : ""}`) });
  }
  return (
    `<button type="button" class="btn ob-tile pick" data-item="${esc(s.id)}" data-ob="conn-login" data-id="${esc(s.id)}" data-service="${esc(s.id)}"` +
    ` aria-label="${esc(`${t("onboarding.connLogin")} ${s.name}`)}"${v.waiting ? " disabled" : ""}>` +
    `<span class="ob-ic">${mark}</span><span class="ob-tx"><span class="nm">${esc(s.name)}</span><span class="ds">${esc(summaryOf(s))}</span></span>` +
    `<span class="ob-ctl"><span class="btn sm ob-get" aria-hidden="true">${esc(t("onboarding.connLogin"))}</span></span></button>`
  );
}

function serverTile(s: StoreService, mark: string, own: NonNullable<ReturnType<typeof ownServerForm>>, entry: ServerEntry): string {
  const off = entry.busy ? " disabled" : "";
  const control =
    fieldHTML(own.urlHint, "", { label: `${s.name} ${t("conn.form.url")}`, id: "ob-server-url", invalid: entry.error !== null, disabled: entry.busy }) +
    fieldHTML(t("onboarding.serverToken"), "", { label: `${s.name} ${t("onboarding.serverToken")}`, id: "ob-server-token", type: "password", disabled: entry.busy }) +
    btn(esc(t("common.cancel")), "sm", ` data-ob="server-cancel"${off}`) +
    btn(esc(entry.busy ? t("conn.form.connecting") : t("providers.connect")), "sm", ` data-ob="server-add"${off}`) +
    (entry.error ? fieldError(entry.error) : "");
  return tile({ id: s.id, mark, name: s.name, line: t("store.leadOwnServer", { p0: s.name }), control, entry: true });
}

function composioTile(c: ComposioView): string {
  const entering = c.entering || c.busy || c.error !== null;
  const control = entering
    ? keyEntry({ id: "ob-composio-input", placeholder: "ak_…", label: t("plugins.keyPrompt"), busy: c.busy, invalid: c.error !== null, cancel: "composio-cancel", paste: "composio-paste" }) +
      (c.error ? fieldError(c.error) : "")
    : btn(esc(t("providers.connect")), "sm", ` data-ob="composio-open" aria-label="${esc(`${t("providers.connect")} Composio`)}"`);
  return (
    `<div class="ob-composio">` +
    tile({ id: "composio", mark: composioMark(), name: "Composio", line: t(entering ? "onboarding.composioKeyLine" : "onboarding.composioLine"), control, wide: true, entry: entering }) +
    `</div>`
  );
}

export function serviceTilesHTML(v: ServicesState): string {
  if (!Array.isArray(v.services)) return "";
  const shown = v.query?.trim()
    ? matchServices(v.services, v.query).slice(0, FOUND_SHOWN)
    : popularServices(v.services.filter((s) => !ownServerForm(s.id)));
  const editing = v.server && v.services.find(service => service.id === v.server!.id);
  if (editing && !shown.includes(editing)) shown.unshift(editing);
  return shown.length ? shown.map((s) => serviceTile(s, v)).join("") : `<p class="ob-state">${esc(t("onboarding.connNone"))}</p>`;
}

const servicesHeading = (v: ServicesState): string =>
  v.query?.trim() ? "" : `<h3 class="ob-section" data-ob-services-title>${esc(t(v.composio?.configured === false ? "onboarding.connBuiltin" : "onboarding.popular"))}</h3>`;

export function servicesHTML(v: ServicesState): string {
  let body: string;
  if (v.services === "loading") body = `<div class="ob-state"><span class="spin" role="status" aria-label="${esc(t("conn.loading"))}"></span></div>`;
  else if (v.services === "failed") body = alert(st("err", t("onboarding.connLoadFailed")) + btn(esc(t("onboarding.retry")), "sm", ' data-ob="conn-reload"'));
  else {
    body =
      `<div class="ob-find">${fieldHTML(t("conn.search"), v.query ?? "", { icon: "search", id: "ob-find" })}</div>` +
      (v.composio?.configured === false ? composioTile(v.composio) : "") +
      `<div data-ob-services-list>${servicesListHTML(v)}</div>`;
  }
  return head(t("onboarding.connTitle"), "services") + `<div class="ob-main" id="ob-conn">${body}</div>`;
}

export function servicesListHTML(v: ServicesState): string {
  return servicesHeading(v) + `<div class="ob-grid" data-ob-services>${serviceTilesHTML(v)}</div>` + (v.failed ? alert(st("err", v.failed)) : "");
}

export function abilitiesHTML(services: string): string {
  return head(t("onboarding.abilitiesTitle"), "abilities") + `<div class="ob-main" data-ob-abilities>${services}</div>`;
}
