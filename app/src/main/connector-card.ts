import { cardCloseHTML, cardDisclosureHTML, cardHTML, cardPromptText, stoppedTurn, waitingCloseHTML, waitingOwnerQuestion } from "./card";
import { NAME, eventLineHTML } from "./event-line";
import { asksGoogleClient, googleSetupHTML } from "./google-card";
import { getLocale, t } from "./i18n";
import type { MessageKey } from "./i18n/zh-TW";
import { linkedText } from "./message-content";
import { entryIcon } from "./service-mark";
import type { AgentTurn, ConnectorCard, OwnerQuestion } from "./types";
import { btn, esc } from "./ui";
import { missingHTML, missingRepairHTML, missingText } from "./missing";

const FAILURES: Record<string, MessageKey> = {
  busy: "card.cause.busy",
  vault: "card.cause.vault",
  browser: "card.cause.browser",
  network: "card.cause.network",
  no_answer: "card.cause.no_answer",
  service_down: "card.cause.service_down",
  rate_limit: "card.cause.rate_limit",
  refused: "card.cause.refusedBare",
  invalid_request: "conn.err.invalid_request",
  not_found: "card.cause.not_found",
  bad_response: "card.cause.bad_response",
  address: "card.cause.address",
  not_allowed: "card.cause.not_allowed",
  denied: "card.denied",
  timeout: "card.timeout",
  scope: "card.scope",
  state: "card.state",
  signin_failed: "card.cause.signin_failed",
  signin_expired: "card.cause.signin_expired",
  no_refresh: "card.cause.no_refresh",
  api_disabled: "card.cause.api_disabled",
  not_configured: "card.notConfigured",
  needs_composio_key: "card.needsComposioKey",
  key_refused: "card.cause.key_refused",
  needs_key: "card.needsKey",
  needs_own_app: "card.needsOwnApp",
  key_rejected: "card.keyRejected",
  needs_own_google: "card.cause.needs_own_google",
  client_rejected: "card.cause.client_rejected",
  needs_server_fields: "store.needsOwnServer",
  server_address: "card.cause.server_address",
  server_auth: "card.cause.server_auth",
  server_unreachable: "card.cause.server_unreachable",
  interrupted: "card.interrupted",
  mcp_unavailable: "missing.installation",
  unknown: "card.cause.unknown",
};

const asksMore = (card: ConnectorCard): boolean => card.needs === "key" || card.needs === "own_app" || card.needs === "own_server";

const fixOf = (card: ConnectorCard): "settings" | "form" | null =>
  card.fix !== undefined ? card.fix : card.error === "not_configured" || card.error === "needs_composio_key" ? "settings" : null;
const retryOf = (card: ConnectorCard): boolean => card.retry ?? true;

const setupSlotHTML = (card: ConnectorCard): string =>
  `<div data-inline-setup="${esc(card.id)}" data-toolkit="${esc(card.toolkit ?? card.app)}" data-needs="${esc(card.needs ?? "key")}" data-name="${esc(card.name)}"` +
  (card.needs === "own_server" ? ` data-server-fields="${esc(JSON.stringify(card.fields ?? []))}"` : "") +
  (card.guide ? ` data-guide="${esc(JSON.stringify(card.guide))}"` : "") + `></div>`;

const plain = (key: MessageKey): string => (t as (key: MessageKey) => string)(key);

export function clausesHTML(text: string): string {
  if (!["zh-TW", "zh-CN", "ja"].includes(getLocale())) return esc(text);
  return text.split(/(?<=[，、])/u).map(clause => `<span class="cc-clause">${esc(clause)}</span>`).join("");
}

export function appMarkHTML(app: string, logo?: string, icon?: string): string {
  return entryIcon({ name: app, logo, icon }, "md");
}

export function cardStateText(card: ConnectorCard): string {
  switch (card.state) {
    case "pending": return card.reconnect ? plain("card.expiredAuth") : card.needs === "key" ? plain("card.needsKey") : card.needs === "own_server" ? plain("store.needsOwnServer") : card.needs === "own_app" ? plain("card.needsOwnApp") : card.needs === "own_google" ? plain("card.googleLead") : "";
    case "authorizing": return plain("card.authorizing");
    case "connected": return card.needs === "own_google" && card.account ? t(card.tool_count === 1 ? "card.googleConnectedAsOne" : "card.googleConnectedAs", { p0: card.account, p1: card.tool_count ?? 0 })
      : t(card.tool_count === 1 ? (card.reconnect ? "card.reconnectedOne" : "card.connectedOne") : card.reconnect ? "card.reconnected" : "card.connected", { p0: card.tool_count ?? 0 });
    case "cancelled": return plain("card.cancelled");
    case "expired": return plain("card.expired");
    default:
      if (card.error === "refused" && card.detail) return t("card.cause.refused", { p0: card.detail });
      return plain(FAILURES[card.error ?? ""] ?? "card.error");
  }
}

function actionHTML(card: ConnectorCard): string {
  if (card.error === "mcp_unavailable" || card.missing) return "";
  const on = (act: string): string => ` data-act="${act}" data-card="${esc(card.id)}"`;
  const form = (): string => btn(esc(plain(card.needs === "own_app" ? "card.setupApp" : "card.enterKey")), "sm pri",
    `${on("card-setup")} data-toolkit="${esc(card.toolkit ?? card.app)}" data-needs="${esc(card.needs ?? "key")}" data-name="${esc(card.name)}"`);
  const connect = (label: MessageKey): string => asksMore(card) ? form() : btn(esc(plain(label)), "sm pri", on("card-connect"));
  if (card.needs === "own_google") {
    if (asksGoogleClient(card)) return "";
    if (card.state === "pending" || card.state === "failed") {
      return card.state === "failed" && !retryOf(card) ? "" : btn(esc(plain(card.reconnect ? "card.googleReconnect" : "card.googleConnect")), "sm pri", on("card-connect"));
    }
  }
  switch (card.state) {
    case "pending": return connect(card.reconnect ? "card.reconnect" : "card.connect");
    case "failed":
      if (fixOf(card) === "settings") return btn(esc(plain("card.openConnections")), "sm", on("card-settings"));
      return fixOf(card) === "form" || retryOf(card) ? connect("card.retry") : "";
    default: return "";
  }
}

export function connectorCardHTML(card: ConnectorCard, waiting?: OwnerQuestion, stopped = false): string {
  const state = cardStateText(card);
  const connected = card.state === "connected";
  const closed = card.state === "cancelled";
  const note = card.missing ? (missingText(card.missing).trim() === state.trim() ? missingRepairHTML(card.missing) : missingHTML(card.missing)) : "";
  const reason = card.state === "failed" && card.error === "unknown" && card.detail
    ? cardDisclosureHTML(`reason-${card.id}`, `<p class="card-body">${linkedText(card.detail)}</p>`, t("card.details"), t("card.details")) : "";
  const google = card.needs === "own_google";
  const asking = asksMore(card) || google;
  const offered = !!card.suggested && card.state === "pending";
  return cardHTML({
    title: asking && ["pending", "failed", "cancelled"].includes(card.state) ? t("cards.connect", { p0: card.name }) : card.name, mark: google ? appMarkHTML("Google", undefined, "google") : appMarkHTML(card.app, card.logo),
    status: connected ? "done" : card.state === "failed" ? "failed" : card.state === "expired" || card.state === "cancelled" ? "ready" : "waiting",
    statusText: connected ? t("cards.connected") : card.state === "authorizing" ? t("card.authorizing") : offered ? t("proactive.suggest") : asking && card.state === "pending" ? cardPromptText("key") : card.state === "pending" ? cardPromptText("connect") : card.state === "expired" ? t("cards.expired") : card.state === "cancelled" ? t(card.suggested ? "proactive.notNow" : card.error === "skipped" ? "ownerQuestion.left" : "cards.cancelled") : undefined,
    failure: card.state === "failed" ? state : undefined,
    body: closed || card.state === "authorizing" || card.state === "failed" ? undefined : state || t("cards.connectWhy"),
    content: closed ? "" : note + reason + (asksGoogleClient(card) ? googleSetupHTML(card) : asksMore(card) && ["pending", "failed"].includes(card.state) ? setupSlotHTML(card) : ""),
    actions: connected || closed ? "" : actionHTML(card),
    ...(waiting || ["pending", "failed", "authorizing"].includes(card.state)
      ? { close: offered ? waitingCloseHTML(` data-card-close="${esc(card.id)}"`, t("proactive.notNow")) : cardCloseHTML(card.id), statusInHeading: true } : {}),
    ...(stopped && closed ? { hideStatus: true } : {}),
    cls: "service-card", attrs: ` data-connector="${esc(card.id)}" data-card-state="${esc(card.state)}"${card.suggested ? " data-suggested" : ""}`,
  });
}

export function connectorCardsHTML(turn: AgentTurn): string {
  const cards = (turn.connectors ?? []).map(card => connectorCardHTML(card, waitingOwnerQuestion(turn, card.id), stoppedTurn(turn))).join("");
  return cards + (cards && turn.setup ? `<p class="setup-note" data-setup-note>${esc(t("cards.connectYes"))}</p>` : "");
}

const APP_NAMES: Record<string, string> = { gmail: "Gmail", googlecalendar: "Google Calendar" };

export function resumedLineHTML(turn: AgentTurn): string {
  const apps = turn.resumed_apps ?? [];
  if (!apps.length) return "";
  const names = apps.map((app, index) => turn.resumed_app_names?.[index] ?? APP_NAMES[app] ?? app).join(["zh-TW", "zh-CN", "ja"].includes(getLocale()) ? "、" : ", ");
  return `<div class="conversation-event-line" data-resumed="${esc(turn.id)}">` +
    eventLineHTML(t("card.resumed", { p0: NAME }), appMarkHTML(apps[0], turn.resumed_app_logos?.[0]), names) + `</div>`;
}
