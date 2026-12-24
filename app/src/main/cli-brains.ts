import { visibilityGate } from "./window-visibility";
import { knownClis, rememberClis } from "./brain-lists";
import * as api from "./api";
import { getLocale, t } from "./i18n";
import { providerMark } from "./provider-marks";
import { confirmDelete, openDialog } from "./member-dialogs";
import type { CatalogModel, ChatGptStatus, CliBrain, CliBrainId, MainEvent } from "./types";
import { actionRow, btn, esc, iconButton } from "./ui";
import { CLIS } from "./cli-list";

export { CLIS };
export interface CliBrainsView {
  clis: readonly CliBrain[];
  state: "loading" | "ready" | "failed";
  busy: CliBrainId | null;
  error: boolean;
  chatgpt: ChatGptStatus | null;
  chatgptError: string;
}
export const emptyCliBrainsView = (): CliBrainsView => ({ clis: [], state: "loading", busy: null, error: false, chatgpt: null, chatgptError: "" });
export const CHATGPT_USAGE_URL = "https://chatgpt.com/settings/usage";
export const CLAUDE_USAGE_URL = "https://claude.ai/settings/usage";

const SIGN_IN_FAILURES = [
  [/declined/i, "brains.failDeclined"],
  [/timed out/i, "brains.failTimeout"],
  [/could not connect/i, "brains.failNetwork"],
  [/saved/i, "brains.failVault"],
  [/browser/i, "brains.failBrowser"],
  [/identity|registration|token response/i, "brains.failCheck"],
] as const;
export function signInFailure(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  if (/cancel/i.test(text)) return "";
  return t(SIGN_IN_FAILURES.find(([words]) => words.test(text))?.[1] ?? "brains.chatgptFailed");
}
export function cliBrainLine(ref: string): string {
  const cli = CLIS.find((c) => ref === `cli:${c.id}` || ref.startsWith(`cli:${c.id}:`));
  return cli ? `<span class="mb-brain">${providerMark(cli.mark)}<span>${esc(cli.name)} · ${esc(t("brains.subscription"))}</span></span>` : "";
}
export function cliModels(clis: readonly CliBrain[], availableOnly = true): CatalogModel[] {
  return clis.filter((c) => !availableOnly || c.available).flatMap((c) => {
    const known = CLIS.find((cli) => cli.id === c.id)!;
    const models = c.models.filter((m) => m.id !== `cli:${c.id}`).map((m) => ({ ...m, id: m.id.startsWith(`cli:${c.id}:`) ? m.id : `cli:${c.id}:${m.id}` }));
    return models.map((m) => ({
      ...m, provider: m.provider ?? known.maker,
      provider_id: `cli:${c.id}`, provider_name: `${known.name} ${t("brains.subscription")}`,
      input_per_mtok: null, output_per_mtok: null, per_minute: null, free: false, variable_price: false,
      context_length: m.context_length ?? null, created_at_ms: null, capabilities: {}, input_modalities: ["text"], roles: { answer: { usable: true, reason: null } },
    }));
  });
}
const disconnectButton = (name: string, attrs: string): string => iconButton("unplug", `${t("brains.disconnect")} ${name}`, attrs, "cli-disconnect", { danger: true });
const askDisconnect = (name: string): Promise<boolean> =>
  confirmDelete(name, { words: { title: t("confirm.disconnectTitle", { p0: name }), hint: t("brains.disconnectHint", { p0: name }), action: t("brains.disconnect") } });
const accountRow = (mark: string, name: string, status: string, action: string, directory: boolean, attrs = ""): string =>
  `<div class="${directory ? "pv-card" : "row row-open"} cli-card"${attrs}><span class="ic">${providerMark(mark)}</span>` +
  `<span class="tx lbl"><span class="nm t">${esc(name)}</span><span class="ds d">${esc(status)}</span></span>${action}</div>`;

export function chatgptDisconnect(v: CliBrainsView, k = ""): string {
  return v.state === "ready" && v.chatgpt?.signed_in && !v.chatgpt.signing_in ?
    disconnectButton("ChatGPT", ` data-chatgpt-disconnect data-k="${k}chatgpt-disconnect"`) : "";
}

function chatgptCardHTML(v: CliBrainsView, k = ""): string {
  const account = v.chatgpt;
  const signing = !!account?.signing_in;
  const disconnect = chatgptDisconnect(v, k);
  const status = v.state !== "ready" ? t(v.state === "loading" ? "common.loading" : "missing.cli") :
    signing ? t("brains.chatgptSigning") : !account?.signed_in ? t("brains.signedOut") :
    !account.plan_scope_granted ? t("brains.chatgptNoPlan") : [t("brains.usingPlan"), account.email].filter(Boolean).join(" · ");
  const signIn = btn(esc(t(k && disconnect ? "providers.connect" : "brains.chatgptSignIn")), "", ` data-chatgpt="sign-in" data-k="${k}chatgpt:sign-in"`);
  const action = v.state !== "ready" ? "" : signing ?
    btn(esc(t("common.cancel")), "", ` data-chatgpt="cancel" data-k="${k}chatgpt:cancel"`) : !disconnect ? signIn :
    account?.plan_scope_granted ? disconnect : actionRow({ secondary: signIn + disconnect });
  return accountRow("openai", "ChatGPT", status, action, !!k, " data-chatgpt-card");
}
const accountAlert = (v: CliBrainsView): string => v.chatgptError ? `<p class="note" role="alert">${esc(v.chatgptError)}</p>` : "";

export function cliBrainsHTML(v: CliBrainsView): string {
  return `<section class="sgroup cli-accounts"><h2>${esc(t("brains.accounts"))}</h2><div class="slist">` + cliCardsHTML(v) + `</div>${v.error ? `<p class="note" role="alert">${esc(t("missing.cli"))}</p>` : ""}${accountAlert(v)}</section>`;
}

const ROLE_SUBSCRIPTIONS: Record<string, readonly string[]> = { cleanup: ["chatgpt"], image: ["codex"], stt: [], video: [] };

export function cliDirectoryHTML(v: CliBrainsView, role = ""): string {
  const only = ROLE_SUBSCRIPTIONS[role];
  const cards = cliCardsHTML(v, "dir:", only);
  return cards ? `<section class="sgroup"><h3>${esc(t("brains.accounts"))}</h3><p class="note pv-group-note">${esc(t("providers.subscriptionsNote"))}</p><div class="pv-grid">` + cards + `</div>${!only || only.includes("chatgpt") ? accountAlert(v) : ""}</section>` : "";
}

function cliCardsHTML(v: CliBrainsView, k = "", only?: readonly string[]): string {
  return (!only || only.includes("chatgpt") ? chatgptCardHTML(v, k) : "") + CLIS.filter((known) => !only || only.includes(known.id)).map((known) => {
    const cli = v.clis.find((c) => c.id === known.id);
    const status = v.state !== "ready" ? t(v.state === "loading" ? "common.loading" : "missing.cli") :
      t(cli?.disconnected ? "brains.disconnected" : !cli?.installed ? "brains.missing" : cli.available ? "brains.ready" : "brains.signedOut");
    const version = cli?.available ? cli.version?.match(/\d+(?:\.\d+)+(?:[-+][\w.-]+)?/)?.[0] : null;
    const label = t(cli?.installed ? "brains.connect" : "brains.install");
    const action = v.state !== "ready" ? "" : cli?.available ?
      disconnectButton(known.name, ` data-cli-disconnect="${known.id}" data-k="${k}cli-disconnect:${known.id}"${v.busy ? " disabled" : ""}`) :
      btn(esc(label), "", ` data-cli="${known.id}" data-k="${k}cli:${known.id}" aria-label="${esc(label + " " + known.name)}"${v.busy ? " disabled" : ""}`);
    return accountRow(known.mark, known.name, version ? `${status} · v${version}` : status, action, !!k);
  }).join("");
}

export function createCliBrains(host: { visible(): boolean; redraw(): void }) {
  let value = emptyCliBrainsView();
  let generation = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  const poll = visibilityGate(() => void load(), () => timer !== null && host.visible());
  async function load(): Promise<void> {
    const mine = ++generation;
    try {
      const [{ clis }, chatgpt] = await Promise.all([api.brainsCli(), api.chatgptStatus().catch(() => null)]);
      if (mine !== generation) return;
      rememberClis(clis);
      value = { ...value, clis, chatgpt, state: "ready" };
    } catch {
      if (mine !== generation) return;
      value = { ...value, state: "failed" };
    }
    if (host.visible()) host.redraw();
  }
  async function disconnect(id: CliBrainId): Promise<void> {
    if (value.busy) return;
    value = { ...value, busy: id, error: false }; host.redraw();
    try { await api.brainsCliDisconnect(id); await load(); }
    catch { value = { ...value, error: true }; }
    finally { value = { ...value, busy: null }; if (host.visible()) host.redraw(); }
  }
  async function signIn(): Promise<void> {
    value = { ...value, chatgpt: { signed_in: false, ...value.chatgpt, signing_in: true }, chatgptError: "" }; host.redraw();
    try {
      const status = await api.chatgptSignIn(getLocale());
      const allowed = status?.signed_in && status.plan_scope_granted;
      if (allowed) await api.chatgptModels().catch(() => undefined);
      void api.mainWindowForward().catch(() => undefined);
      if (allowed && status.first_sign_in) welcome();
    } catch (error) {
      void api.mainWindowForward().catch(() => undefined);
      if (value.chatgpt?.signing_in) value = { ...value, chatgptError: signInFailure(error) };
    }
    await load();
  }
  function welcome(): void {
    const dialog = openDialog({
      title: t("brains.welcomeTitle"), cls: "mb-confirm", blockNavigation: true,
      body: `<p>${esc(t("brains.welcomeBody"))}</p>`,
      actions: { secondary: btn(esc(t("brains.manageUsage")), "", ' data-dlg="usage"'), primary: { label: esc(t("brains.welcomeDone")), attrs: ' data-dlg="close"' } },
      onAct: (act) => {
        if (act !== "usage") return;
        void api.openExternalUrl(CHATGPT_USAGE_URL).catch(() => undefined);
        dialog.close();
      },
    });
  }
  async function chatgptClick(button: HTMLButtonElement): Promise<void> {
    if (button.dataset.chatgptDisconnect !== undefined) {
      if (!await askDisconnect("ChatGPT")) return;
      const result = await api.chatgptSignOut().catch(() => null);
      const chatgptError = !result?.signed_out ? t("brains.chatgptDisconnectFailed") :
        !result.remote_revocation_confirmed && result.warning ? t("brains.chatgptUnconfirmed") : "";
      value = { ...value, chatgptError };
      await load();
    } else if (button.dataset.chatgpt === "cancel") {
      await api.chatgptCancel().catch(() => undefined);
      value = { ...value, chatgpt: value.chatgpt && { ...value.chatgpt, signing_in: false }, chatgptError: "" };
      host.redraw();
    } else if (button.dataset.chatgpt === "sign-in") {
      await signIn();
    }
  }
  return {
    view: () => (value.state === "ready" ? value : { ...value, clis: knownClis() }),
    load,
    start() {
      if (timer) clearInterval(timer);
      void load();
      timer = setInterval(() => { poll.run(); }, 120_000);
    },
    stop() { if (timer) clearInterval(timer); timer = null; generation++; },
    followEvent(event: MainEvent) { if (event.type === "BrainsChanged" && host.visible()) void load(); },
    async click(target: Element): Promise<boolean> {
      const account = target.closest<HTMLButtonElement>("button[data-chatgpt], button[data-chatgpt-disconnect]");
      if (account) { await chatgptClick(account); return true; }
      const button = target.closest<HTMLButtonElement>("button[data-cli], button[data-cli-disconnect]");
      const known = CLIS.find((c) => c.id === (button?.dataset.cli ?? button?.dataset.cliDisconnect));
      if (!known) return false;
      if (value.busy || value.state !== "ready") return true;
      const cli = value.clis.find((c) => c.id === known.id);
      if (button?.dataset.cliDisconnect) {
        if (cli?.available && await askDisconnect(known.name)) await disconnect(known.id);
        return true;
      }
      if (cli?.available) return true;
      value = { ...value, busy: known.id, error: false }; host.redraw();
      try {
        if (cli?.installed) { await api.brainsCliLogin(known.id); await load(); }
        else await api.openExternalUrl(known.install);
      } catch { value = { ...value, error: true }; }
      finally { value = { ...value, busy: null }; if (host.visible()) host.redraw(); }
      return true;
    },
  };
}
