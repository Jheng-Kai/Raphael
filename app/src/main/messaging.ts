import { visibilityGate } from "./window-visibility";

import * as api from "./api";
import { describeError } from "./format";
import { t } from "./i18n";
import type { MessageKey } from "./i18n/zh-TW";
import { confirmDelete } from "./member-dialogs";
import { monogram, serviceIconSVG } from "./service-icons";
import { iconHTML } from "./service-mark";
import { actionRow, btn, copyButton, esc, fieldHTML, ico, iconButton, note, row, st, tg, toaster } from "./ui";

const POLL_MS = 3000;
export const BOTFATHER_URL = "https://t.me/BotFather";
const SETUP_URLS = { telegram: BOTFATHER_URL, slack: "https://api.slack.com/apps", discord: "https://discord.com/developers/applications" };

export interface TelegramStatus {
  connected: boolean;
  enabled: boolean;
  running: boolean;
  error: string | null;
  bot: { username: string | null } | null;
  allowed: { user_id: string; name: string }[];
  pending: { code: string; name: string; expires_in_s: number }[];
}

export type MessagingKind = "telegram" | "slack" | "discord";
const title = (kind: MessagingKind): string => ({ telegram: "Telegram", slack: "Slack", discord: "Discord" })[kind];
const words = (key: MessageKey, kind: MessagingKind): string => tr(key).split("Telegram").join(title(kind));

export interface MessagingView {
  kind?: MessagingKind;
  tokenId?: string;
  channels?: Partial<Record<MessagingKind, MessagingView>>;
  status: TelegramStatus | "loading" | "failed";
  token: string;
  connecting: boolean;
  tokenError: MessageKey | null;
  busy: boolean;
  expanded: boolean | null;
}

export const emptyMessagingView = (): MessagingView => ({
  status: "loading", token: "", connecting: false, tokenError: null, busy: false, expanded: null,
});

const tr = t as unknown as (key: MessageKey) => string;

export const isExpanded = (v: MessagingView, s: TelegramStatus): boolean => v.expanded ?? (s.pending.length > 0 || s.allowed.length === 0);

function state(s: TelegramStatus, kind: MessagingKind): { dot: "ok" | "warn" | "err" | "idle"; label: string; fault: boolean } {
  if (!s.enabled) return { dot: "idle", label: t("msg.tg.off"), fault: false };
  if (s.error === "unauthorized") return { dot: "err", label: words("msg.tg.revoked", kind), fault: true };
  if (s.error === "conflict") return { dot: "warn", label: t("msg.tg.conflict"), fault: true };
  if (s.error) return { dot: "warn", label: t("msg.tg.offline"), fault: true };
  return { dot: "ok", label: t("msg.tg.on"), fault: false };
}

const mark = (kind: MessagingKind): string => kind === "telegram" ? `<span class="mono md logo-mono msg-mark" aria-hidden="true">${serviceIconSVG(kind)}</span>` : iconHTML(title(kind), kind, "md");
const dotHTML = (dot: string, label: string): string => `<span class="dot ${dot}" role="img" aria-label="${esc(label)}" title="${esc(label)}"></span>`;

const headName = (name: string, dot: string, kind: MessagingKind): string => `<span class="msg-name">${mark(kind)}<span class="msg-bot">${esc(name)}</span>${dot}</span>`;

function setupRows(v: MessagingView, kind: MessagingKind): string[] {
  const field = fieldHTML(t("msg.tg.tokenHint"), v.token, {
    id: v.tokenId ?? (kind === "telegram" ? "msg-token" : `msg-token-${kind}`),
    type: "password",
    label: t("msg.tg.token"),
    invalid: v.tokenError !== null,
    disabled: v.connecting,
  });
  const tokenRow = actionRow({ cls: "msg-token", secondary: field, primary: { label: esc(v.connecting ? t("msg.tg.checking") : t("msg.tg.connect")), attrs: ` data-msg="connect"${v.connecting ? " disabled" : ""}` } });
  const botfather = btn(`${ico("bot")}<span>BotFather</span>${ico("link")}`, "", ` data-msg="botfather" title="${esc(t("msg.tg.step1"))}"`);
  const setupLink = btn(`<span>${esc(t("msg.createBot"))}</span>${ico("link")}`, "", ' data-msg="setup-link"');
  return [
    row(headName(title(kind), dotHTML("idle", t("msg.tg.notSet")), kind), "", kind === "telegram" ? botfather : setupLink, { cls: "msg-head" }),
    note(esc(kind === "telegram" ? t("msg.tg.step1") : kind === "slack" ? t("msg.slack.setup") : t("msg.discord.setup")).replace(/im:read|im:history|chat:write|files:read|files:write/g, scope => `<code>${scope}</code>`)),
    row(esc(t("msg.tg.token")), "", tokenRow, { cls: "msg-token-row" }),
    ...(v.tokenError ? [note(st("err", words(v.tokenError, kind)), ' role="alert"')] : []),
  ];
}

const telegramDisconnect = (busy: boolean): string =>
  iconButton("unplug", t("msg.tg.disconnectTitle"), ` data-msg="disconnect"${busy ? " disabled" : ""}`, "", { danger: true });

function detailRows(v: MessagingView, s: TelegramStatus, kind: MessagingKind): string[] {
  const off = v.busy ? " disabled" : "";
  const pending = s.pending.map((p) => {
    const who = p.name || t("msg.tg.someone");
    const minutes = Math.max(1, Math.ceil(p.expires_in_s / 60));
    const codeData = ` data-code="${esc(p.code)}"`;
    const copy = kind === "telegram" ? "" : iconButton("copy", t("setup.copy"), ` data-msg="copy-code"${codeData}`);
    return row(
      `<span class="msg-pair"><span class="code msg-code">${esc(p.code)}</span><span class="msg-who">${esc(who)}</span>` +
        `<span class="msg-mins num" title="${esc(t("msg.tg.pendingLead", { p0: who, p1: minutes }))}">${ico("clock")}${esc(t("msg.tg.minutes", { p0: minutes }))}</span></span>`,
      "",
      copy + iconButton("x", t("msg.tg.rejectCode", { p0: p.code }), ` data-msg="reject"${codeData}${off}`) +
        iconButton("check", t("msg.tg.approveCode", { p0: p.code }), ` data-msg="approve"${codeData}${off}`, "pri"),
      { cls: kind === "telegram" ? "msg-sub" : "msg-sub msg-pending" },
    );
  });
  const people = s.allowed.map((u, index) => {
    const name = u.name || String(u.user_id);
    return row(
      `<span class="msg-pair"><span class="msg-avatar" aria-hidden="true">${monogram(name)}</span><span class="msg-who" title="${esc(String(u.user_id))}">${esc(name)}</span></span>`,
      "",
      kind === "telegram"
        ? (index === s.allowed.length - 1 ? telegramDisconnect(v.busy) : "")
        : iconButton("trash", t("msg.tg.removeUser", { p0: name }), ` data-msg="user-remove" data-user="${u.user_id}"${off}`, "", { danger: true }),
      { cls: "msg-sub msg-person" },
    );
  });
  return [...pending, ...people];
}

export function messagingHTML(v: MessagingView): string {
  const kind = v.kind ?? "telegram";
  if (v.channels) return messagingHTML({ ...v, channels: undefined }) + (["slack", "discord"] as const).map(name => messagingHTML({ ...(v.channels?.[name] ?? emptyMessagingView()), kind: name })).join("");
  const group = (rows: string[], after = ""): string =>
    `<section class="sgroup msg" data-msg-section data-msg-kind="${kind}" aria-label="${title(kind)}"><div class="slist">${rows.join("")}</div>${after}</section>`;
  if (v.status === "loading") {
    return group([row(headName(title(kind), "", kind), "", `<span class="spin" role="status" aria-label="${esc(t("conn.loading"))}"></span>`, { cls: "msg-head" })]);
  }
  if (v.status === "failed") {
    const retry = btn(esc(t("members.profile.retry")), "sm", ` data-msg="retry" data-k="msg-retry:${kind}" aria-label="${esc(t("members.profile.retry"))} ${title(kind)}"`);
    return group([row(headName(title(kind), "", kind), "", retry, { cls: "msg-head" }),
      note(esc(t("msg.loadFailed", {p0: title(kind)})), ' role="alert"')]);
  }
  if (!v.status.connected) return group(setupRows(v, kind));
  const s = v.status;
  const { dot, label, fault } = state(s, kind);
  const telegram = kind === "telegram";
  const open = telegram || isExpanded(v, s);
  const bot = s.bot?.username ? `@${s.bot.username}` : words("msg.tg.bot", kind);
  const badge = s.pending.length ? `<span class="msg-badge num" title="${esc(t("msg.tg.pairing"))}">${s.pending.length}</span>` : "";
  const name = headName(bot, dotHTML(dot, label) + badge, kind);
  const toggle = tg(s.enabled, words("msg.tg.switch", kind), ` data-msg="enable"${v.busy ? " disabled" : ""}`);
  const head = row(
    telegram ? name : `<button type="button" class="btn msg-open" data-msg="expand" aria-expanded="${open}">${name}</button>`,
    "",
    (telegram && !s.allowed.length ? telegramDisconnect(v.busy) : "") + toggle,
    { cls: "msg-head" },
  );
  const disconnect = telegram ? [] : [row(
    esc(words("msg.tg.disconnectTitle", kind)),
    esc(t("msg.tg.disconnectAbout")),
    actionRow({ destructive: { label: esc(t("msg.tg.disconnect")), kind: "sm", attrs: ` data-msg="disconnect"${v.busy ? " disabled" : ""}` } }),
    {},
  )];
  const rows = [head, ...(fault ? [note(st(dot === "err" ? "err" : "warn", label), ' role="alert"')] : []), ...(open ? [...detailRows(v, s, kind), ...disconnect] : [])];
  const waiting = open && !s.pending.length && !s.allowed.length ? `<p class="foot">${esc(t("msg.tg.waitingLead", { p0: bot }).split("Telegram").join(title(kind)))}</p>` : "";
  return group(rows, waiting);
}

export const busySetupButton = (label: string, attrs: string, busy: boolean): string =>
  btn((busy ? `<span class="spin" aria-hidden="true"></span>` : "") + esc(label), "sm", attrs + (busy ? ' disabled aria-busy="true"' : ""));

export function chatChannelsHTML(views: readonly (readonly [MessagingKind, MessagingView])[], busy: (intent: `setup-${MessagingKind}`) => boolean = () => false): string {
  const separate = ([, v]: readonly [MessagingKind, MessagingView]): boolean =>
    v.status === "failed" || typeof v.status === "object" && v.status.connected;
  const channels = views.filter(separate).map(([kind, v]) => messagingHTML({ ...v, kind })).join("");
  const rows = views.filter(entry => !separate(entry)).map(([kind, v]) =>
    row(headName(title(kind), "", kind), "", v.status === "loading" ? `<span class="spin" role="status" aria-label="${esc(t("conn.loading"))}"></span>` : busySetupButton(t("members.setUp"), ` data-det="setup" data-intent="setup-${kind}" data-k="det-setup:${kind}" aria-label="${esc(`${t("members.setUp")} ${title(kind)}`)}"`, busy(`setup-${kind}`)), { cls: "msg-head", attrs: ` data-msg-kind="${kind}"` }));
  return channels + (rows.length ? `<section class="sgroup msg msg-chat-setup"><div class="slist">${rows.join("")}</div></section>` : "");
}

export interface MessagingHost {
  visible(): boolean;
  redraw(): void;
}

export interface Messaging {
  view(): MessagingView;
  load(): Promise<void>;
  click(target: Element): boolean;
  input(input: HTMLInputElement): boolean;
  key(e: KeyboardEvent): boolean;
  reset(): void;
}

export function createMessaging(host: MessagingHost): Messaging {
  const channels = Object.fromEntries((["telegram", "slack", "discord"] as const).map(kind => [kind, createChannelMessaging(host, kind)])) as Record<MessagingKind, Messaging>;
  const chosen = (el: Element | null): Messaging => channels[(el?.closest?.<HTMLElement>("[data-msg-kind]")?.dataset.msgKind ?? "telegram") as MessagingKind] ?? channels.telegram;
  return {
    view: () => ({ ...channels.telegram.view(), channels: { slack: channels.slack.view(), discord: channels.discord.view() } }),
    load: async () => { await Promise.all(Object.values(channels).map(channel => channel.load())); },
    click: el => chosen(el).click(el), input: el => chosen(el).input(el), key: event => chosen(event.target as Element | null).key(event),
    reset: () => Object.values(channels).forEach(channel => channel.reset()),
  };
}

type ConnectReply = Awaited<ReturnType<typeof api.telegramConnect>>;
interface ChannelOps {
  status(): Promise<TelegramStatus>;
  connect(token: string): Promise<ConnectReply>;
  setEnabled(on: boolean): Promise<TelegramStatus>;
  approve(code: string): Promise<{ approved: boolean; status: TelegramStatus }>;
  reject(code: string): Promise<TelegramStatus>;
  removeUser(userId: string): Promise<TelegramStatus>;
  disconnect(): Promise<TelegramStatus>;
}

function raphaelOps(kind: MessagingKind): ChannelOps {
  if (kind === "telegram") return {
    status: () => api.telegramStatus(), connect: (token) => api.telegramConnect(token), setEnabled: (on) => api.telegramSetEnabled(on),
    approve: (code) => api.telegramApprove(code), reject: (code) => api.telegramReject(code), removeUser: (user) => api.telegramRemoveUser(user),
    disconnect: () => api.telegramDisconnect(),
  };
  const call = <T>(method: string, params?: object): Promise<T> => api.messagingCall<T>(kind, method, params);
  return {
    status: () => call("status"), connect: (token) => call("connect", { token }), setEnabled: (enabled) => call("set_enabled", { enabled }),
    approve: (code) => call("approve", { code }), reject: (code) => call("reject", { code }), removeUser: (user_id) => call("remove_user", { user_id }),
    disconnect: () => call("disconnect"),
  };
}

export function createMemberChannel(host: MessagingHost, memberId: () => number, kind: MessagingKind = "telegram"): Messaging {
  const on = kind === "telegram" ? undefined : kind;
  return createChannelMessaging(host, kind, {
    status: () => api.memberMessagingStatus(memberId(), on), connect: (token) => api.memberMessagingConnect(memberId(), token, on),
    setEnabled: (enabled) => api.memberMessagingSetEnabled(memberId(), enabled, on), approve: (code) => api.memberMessagingApprove(memberId(), code, on),
    reject: (code) => api.memberMessagingReject(memberId(), code, on), removeUser: (user) => api.memberMessagingRemoveUser(memberId(), user, on),
    disconnect: () => api.memberMessagingDisconnect(memberId(), on),
  }, kind === "telegram" ? "msg-token-member" : `msg-token-member-${kind}`);
}
export const createMemberTelegram = (host: MessagingHost, memberId: () => number): Messaging => createMemberChannel(host, memberId, "telegram");

export const createRaphaelChannel = (host: MessagingHost, kind: MessagingKind): Messaging => createChannelMessaging(host, kind);

function createChannelMessaging(host: MessagingHost, kind: MessagingKind, ops: ChannelOps = raphaelOps(kind), ownTokenId?: string): Messaging {
  const tokenId = ownTokenId ?? (kind === "telegram" ? "msg-token" : `msg-token-${kind}`);
  let status: MessagingView["status"] = "loading";
  let token = "";
  let connecting = false;
  let tokenError: MessageKey | null = null;
  let busy = false;
  let expanded: boolean | null = null;
  let poller: ReturnType<typeof setInterval> | undefined;
  let loads = 0;

  const redraw = (): void => {
    if (host.visible()) host.redraw();
  };
  const view = (): MessagingView => ({ status, token, connecting, tokenError, busy, expanded, ...(ownTokenId ? { tokenId } : {}) });

  let poll: ReturnType<typeof visibilityGate> | undefined;

  function schedule(): void {
    clearInterval(poller);
    poller = undefined;
    if (typeof status === "object" && status.connected && status.enabled) {
      poll ??= visibilityGate(() => void load(), () => poller !== undefined && host.visible());
      poller = setInterval(poll.run, POLL_MS);
    }
  }

  function take(next: TelegramStatus): void {
    const shape = (s: TelegramStatus): string => JSON.stringify({ ...s, pending: s.pending.map((p) => [p.code, p.name]) });
    const same = typeof status === "object" && shape(status) === shape(next);
    status = next;
    schedule();
    if (!same) redraw();
  }

  async function load(): Promise<void> {
    if (!host.visible() || busy || connecting) return;
    const mine = ++loads;
    try {
      const next = await ops.status();
      if (mine !== loads || busy || connecting) return;
      if (typeof next?.connected !== "boolean") throw new Error("no status");
      take(next);
    } catch {
      if (mine !== loads || busy || connecting) return;
      status = "failed";
      schedule();
      redraw();
    }
  }

  async function connect(): Promise<void> {
    if (connecting || !token.trim()) {
      if (!token.trim()) {
        tokenError = "msg.tg.needToken";
        redraw();
      }
      return;
    }
    const mine = ++loads;
    connecting = true;
    tokenError = null;
    redraw();
    try {
      const reply = await ops.connect(token.trim());
      if (mine !== loads) return;
      if (reply.ok) {
        token = "";
        status = reply.status;
        schedule();
      } else {
        tokenError = reply.reason === "network" ? "msg.tg.networkError" : "msg.tg.badToken";
      }
    } catch (err) {
      if (mine !== loads) return;
      toaster.info(describeError(err));
    }
    connecting = false;
    redraw();
  }

  async function act(work: () => Promise<TelegramStatus | null>): Promise<void> {
    if (busy || connecting) return;
    const mine = ++loads;
    busy = true;
    redraw();
    try {
      const next = await work();
      if (mine !== loads) return;
      if (next) {
        status = next;
        schedule();
      }
    } catch (err) {
      if (mine !== loads) return;
      toaster.info(describeError(err));
    }
    busy = false;
    redraw();
  }

  function click(target: Element): boolean {
    const button = target.closest<HTMLElement>("[data-msg]");
    if (!button) return false;
    switch (button.dataset.msg) {
      case "retry":
        if (status === "failed") {
          status = "loading";
          redraw();
          void load();
        }
        return true;
      case "setup-link":
        void api.openLink(SETUP_URLS[kind]).catch((err) => toaster.info(describeError(err)));
        return true;
      case "botfather":
        void api.openLink(BOTFATHER_URL).catch((err) => toaster.info(describeError(err)));
        return true;
      case "connect":
        void connect();
        return true;
      case "expand":
        if (typeof status === "object") {
          expanded = !isExpanded(view(), status);
          redraw();
        }
        return true;
      case "enable":
        if (typeof status === "object") {
          const on = !status.enabled;
          void act(() => ops.setEnabled(on));
        }
        return true;
      case "copy-code":
        if (button.dataset.code) void copyButton(button, button.dataset.code);
        return true;
      case "approve": {
        const code = button.dataset.code ?? "";
        void act(async () => {
          const reply = await ops.approve(code);
          if (!reply.approved) toaster.info(t("msg.tg.codeGone"));
          return reply.status;
        });
        return true;
      }
      case "reject":
        void act(() => ops.reject(button.dataset.code ?? ""));
        return true;
      case "user-remove": {
        const user = button.dataset.user ?? "";
        const name = (typeof status === "object" ? status.allowed.find((u) => String(u.user_id) === user)?.name : "") || user;
        void confirmDelete(name, { words: { title: t("confirm.removeTitle", { p0: name }), hint: t("members.deleteHint"), action: t("account.remove") } }).then(yes => { if (yes) void act(() => ops.removeUser(user)); });
        return true;
      }
      case "disconnect":
        void confirmDelete(title(kind), { words: { title: t("confirm.disconnectTitle", { p0: title(kind) }), hint: words("msg.tg.disconnectHint", kind), action: t("msg.tg.disconnect") } })
          .then(yes => { if (yes) void act(() => ops.disconnect()); });
        return true;
    }
    return false;
  }

  function input(el: HTMLInputElement): boolean {
    if (el.id !== tokenId) return false;
    token = el.value;
    if (tokenError) {
      tokenError = null;
      el.closest(".msg")?.querySelectorAll(".note[role=alert]").forEach((n) => n.remove());
      el.closest("label")?.removeAttribute("data-invalid");
    }
    return true;
  }

  function key(e: KeyboardEvent): boolean {
    const el = e.target as HTMLElement | null;
    if (e.key !== "Enter" || el?.id !== tokenId) return false;
    e.preventDefault();
    void connect();
    return true;
  }

  function reset(): void {
    clearInterval(poller);
    poller = undefined;
    poll?.stop();
    poll = undefined;
    status = "loading";
    busy = connecting = false;
    token = "";
    tokenError = null;
    expanded = null;
    loads++;
  }

  return { view, load, click, input, key, reset };
}
