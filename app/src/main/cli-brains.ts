import { visibilityGate } from "./window-visibility";
import { knownClis, rememberClis } from "./brain-lists";
import * as api from "./api";
import { getLocale, t } from "./i18n";
import { providerMark } from "./provider-marks";
import { confirmDelete, openDialog } from "./member-dialogs";
import type { CatalogModel, ChatGptStatus, CliBrain, CliBrainId, MainEvent } from "./types";
import { actionRow, btn, dotted, esc, iconButton, unreadCardHTML } from "./ui";
import { CLIS } from "./cli-list";

export { CLIS };
export interface CliBrainsView {
  clis: readonly CliBrain[];
  state: "loading" | "ready" | "failed";
  busy: CliBrainId | null;
  failed: CliBrainId | null;
  failedIn: string;
  chatgpt: ChatGptStatus | null;
  chatgptError: string;
}
export const emptyCliBrainsView = (): CliBrainsView => ({ clis: [], state: "loading", busy: null, failed: null, failedIn: "", chatgpt: null, chatgptError: "" });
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
const cliId = (ref: string): string | undefined => ref.startsWith("cli:") ? ref.split(/[:?]/, 2)[1] : undefined;
export function cliBilling(ref: string, clis: readonly CliBrain[] = knownClis()): string {
  const cli = clis.find(c => cliId(ref) === c.id);
  return t(cli?.pay_per_use ? "providers.apiKey" : "brains.subscription");
}
export function cliStatus(cli?: CliBrain): string {
  if (!cli?.installed) return t("brains.missing");
  if (cli.pay_per_use) return [cli.disconnected && t("brains.disconnected"), t("brains.payPerUse")].filter(Boolean).join(" · ");
  return t(cli.disconnected ? "brains.disconnected" : cli.available ? "brains.ready" : cli.logged_in === null ? "brains.statusUnknown" : "brains.signedOut");
}
export function cliBrainLine(ref: string): string {
  const cli = CLIS.find((c) => cliId(ref) === c.id);
  return cli ? `<span class="mb-brain">${providerMark(cli.mark)}<span>${esc(cli.name)} · ${esc(cliBilling(ref))}</span></span>` : "";
}
export function cliModels(clis: readonly CliBrain[], availableOnly = true): CatalogModel[] {
  return clis.filter((c) => !availableOnly || c.available).flatMap((c) => {
    const known = CLIS.find((cli) => cli.id === c.id)!;
    const models = c.models.filter((m) => m.id !== `cli:${c.id}`).map((m) => ({ ...m, id: m.id.startsWith(`cli:${c.id}:`) ? m.id : `cli:${c.id}:${m.id}` }));
    return models.map((m) => ({
      ...m, provider: m.provider ?? known.maker,
      provider_id: `cli:${c.id}`, provider_name: `${known.name} ${t(c.pay_per_use ? "providers.apiKey" : "brains.subscription")}`,
      ...(c.pay_per_use ? { billing_source: "api_key" } : {}),
      input_per_mtok: null, output_per_mtok: null, per_minute: null, free: false, variable_price: false,
      context_length: m.context_length ?? null, created_at_ms: null, capabilities: {}, input_modalities: ["text"], roles: { answer: { usable: true, reason: null } },
    }));
  });
}
const disconnectButton = (name: string, attrs: string): string => iconButton("unplug", `${t("brains.disconnect")} ${name}`, attrs, "cli-disconnect", { danger: true });
const askDisconnect = (name: string, run: () => Promise<unknown>): Promise<boolean> =>
  confirmDelete(name, { words: { title: t("confirm.disconnectTitle", { p0: name }), hint: t("brains.disconnectHint", { p0: name }), action: t("brains.disconnect") }, run, failed: t("brains.disconnectFailed") });
const accountRow = (mark: string, name: string, status: string, action: string, directory: boolean, failure: string, attrs = ""): string =>
  `<div class="${directory ? "pv-card" : "row row-open"} cli-card"${attrs}><span class="ic">${providerMark(mark)}</span>` +
  `<span class="tx lbl"><span class="nm t">${esc(name)}</span>${failure ? `<span class="ds d is-failed" role="alert">${esc(failure)}</span>` : `<span class="ds d">${esc(dotted(status))}</span>`}</span>${action}</div>`;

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
  return accountRow("openai", "ChatGPT", status, action, !!k, v.failedIn === k || v.chatgptError === t("brains.chatgptUnconfirmed") ? v.chatgptError : "", " data-chatgpt-card");
}

export function cliBrainsHTML(v: CliBrainsView): string {
  return `<section class="sgroup cli-accounts"><h2>${esc(t("brains.accounts"))}</h2>` + (v.state === "failed" ? unreadCard() : `<div class="slist">${cliCardsHTML(v)}</div>`) + `</section>`;
}

const unreadCard = (k = ""): string => unreadCardHTML(t("brains.unread"), ` data-cli-retry data-k="${k}cli-retry"`);

const ROLE_SUBSCRIPTIONS: Record<string, readonly string[]> = { cleanup: ["chatgpt"], image: ["codex"], stt: [], video: [] };

export function cliDirectoryHTML(v: CliBrainsView, role = ""): string {
  const only = ROLE_SUBSCRIPTIONS[role];
  const cards = cliCardsHTML(v, "dir:", only);
  if (!cards) return "";
  const note = v.clis.some(c => c.pay_per_use && (!only || only.includes(c.id))) ? "" :
    `<p class="note pv-group-note">${esc(t("providers.subscriptionsNote"))}</p>`;
  return `<section class="sgroup"><h3>${esc(t("brains.accounts"))}</h3>` + (v.state === "failed" ? unreadCard("dir:") :
    `${note}<div class="pv-grid">${cards}</div>`) + `</section>`;
}

function cliCardsHTML(v: CliBrainsView, k = "", only?: readonly string[]): string {
  return (!only || only.includes("chatgpt") ? chatgptCardHTML(v, k) : "") + CLIS.filter((known) => !only || only.includes(known.id)).map((known) => {
    const cli = v.clis.find((c) => c.id === known.id);
    const status = v.state !== "ready" ? t("common.loading") : cliStatus(cli);
    const version = cli?.available ? cli.version?.match(/\d+(?:\.\d+)+(?:[-+][\w.-]+)?/)?.[0] : null;
    const label = t(cli?.installed ? "brains.connect" : "brains.install");
    const action = v.state !== "ready" ? "" : cli?.available ?
      disconnectButton(known.name, ` data-cli-disconnect="${known.id}" data-k="${k}cli-disconnect:${known.id}"${v.busy ? " disabled" : ""}`) :
      btn(esc(label), "", ` data-cli="${known.id}" data-k="${k}cli:${known.id}" aria-label="${esc(label + " " + known.name)}"${v.busy ? " disabled" : ""}`);
    return accountRow(known.mark, known.name, version ? `${status} · v${version}` : status, action, !!k, v.failed === known.id && v.failedIn === k ? t("brains.rowFailed") : "");
  }).join("");
}

export function createCliBrains(host: { visible(): boolean; redraw(): void }) {
  let value = emptyCliBrainsView();
  let generation = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  const poll = visibilityGate(() => void load(), () => timer !== null && host.visible());
  async function load(refresh = false): Promise<void> {
    const mine = ++generation;
    try {
      const [{ clis }, chatgpt] = await Promise.all([api.brainsCli(refresh), api.chatgptStatus().catch(() => null)]);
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
    if (value.busy) throw new Error("busy");
    value = { ...value, busy: id }; host.redraw();
    try { await api.brainsCliDisconnect(id); await load(); }
    finally { value = { ...value, busy: null }; if (host.visible()) host.redraw(); }
  }
  function forget(): void {
    if (!value.failed && !value.chatgptError) return;
    value = { ...value, failed: null, chatgptError: "" };
    host.redraw();
  }
  function keepPlace(button: HTMLButtonElement): void {
    const document = button.ownerDocument;
    if (document.activeElement !== document.body) return;
    document.querySelector<HTMLElement>(`[data-k="${button.dataset.k}"], .cli-accounts button:not(:disabled)`)?.focus({ preventScroll: true });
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
  async function retry(button: HTMLButtonElement): Promise<void> {
    const held = button.ownerDocument.activeElement === button;
    await load(true);
    if (held) keepPlace(button);
  }
  async function chatgptClick(button: HTMLButtonElement): Promise<void> {
    if (button.dataset.chatgptDisconnect !== undefined) {
      await askDisconnect("ChatGPT", async () => {
        const result = await api.chatgptSignOut();
        const chatgptError = !result?.signed_out ? t("brains.chatgptDisconnectFailed") :
          !result.remote_revocation_confirmed && result.warning ? t("brains.chatgptUnconfirmed") : "";
        value = { ...value, chatgptError, failedIn: button.dataset.k?.startsWith("dir:") ? "dir:" : "" };
        await load();
      });
      keepPlace(button);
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
      value = { ...value, failed: null, chatgptError: "" };
      void load();
      timer = setInterval(() => { poll.run(); }, 120_000);
    },
    stop() { if (timer) clearInterval(timer); timer = null; generation++; },
    followEvent(event: MainEvent) { if (event.type === "BrainsChanged" && host.visible()) void load(); },
    async click(target: Element): Promise<boolean> {
      const again = target.closest<HTMLButtonElement>("button[data-cli-retry]");
      if (again) { await retry(again); return true; }
      const account = target.closest<HTMLButtonElement>("button[data-chatgpt], button[data-chatgpt-disconnect]");
      if (account) {
        forget();
        value = { ...value, failedIn: account.dataset.k?.startsWith("dir:") ? "dir:" : "" };
        await chatgptClick(account);
        return true;
      }
      const button = target.closest<HTMLButtonElement>("button[data-cli], button[data-cli-disconnect]");
      const known = CLIS.find((c) => c.id === (button?.dataset.cli ?? button?.dataset.cliDisconnect));
      if (!known) return false;
      if (value.busy || value.state !== "ready") return true;
      forget();
      value = { ...value, failedIn: button?.dataset.k?.startsWith("dir:") ? "dir:" : "" };
      const cli = value.clis.find((c) => c.id === known.id);
      if (button?.dataset.cliDisconnect) {
        if (cli?.available) {
          await askDisconnect(known.name, () => disconnect(known.id));
          keepPlace(button);
        }
        return true;
      }
      if (cli?.available) return true;
      value = { ...value, busy: known.id }; host.redraw();
      try {
        if (cli?.installed) { await api.brainsCliLogin(known.id); await load(); }
        else await api.openExternalUrl(known.install);
      } catch { value = { ...value, failed: known.id }; }
      finally { value = { ...value, busy: null }; if (host.visible()) host.redraw(); }
      return true;
    },
  };
}
