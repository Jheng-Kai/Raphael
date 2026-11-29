import { visibilityGate } from "./window-visibility";
// Subscription metadata only; authentication is handled by each CLI's own terminal.
import { knownClis, rememberClis } from "./brain-lists";
import * as api from "./api";
import { getLocale, t } from "./i18n";
import { providerMark } from "./provider-marks";
import { confirmDelete, openDialog } from "./member-dialogs";
import type { CatalogModel, ChatGptStatus, CliBrain, CliBrainId, MainEvent } from "./types";
import { btn, esc, iconButton } from "./ui";

export const CLIS = [
  { id: "claude", name: "Claude Code", mark: "anthropic", install: "https://code.claude.com/docs/en/setup" },
  { id: "codex", name: "Codex", mark: "openai", install: "https://developers.openai.com/codex/cli/" },
  { id: "gemini", name: "Antigravity", mark: "google", install: "https://antigravity.google/download" },
] as const;
export interface CliBrainsView {
  clis: readonly CliBrain[];
  state: "loading" | "ready" | "failed";
  busy: CliBrainId | null;
  error: boolean;
  chatgpt: ChatGptStatus | null;
  /** What stopped the last sign-in, in the owner's words: empty when nothing did. */
  chatgptError: string;
}
export const emptyCliBrainsView = (): CliBrainsView => ({ clis: [], state: "loading", busy: null, error: false, chatgpt: null, chatgptError: "" });
export const CHATGPT_USAGE_URL = "https://chatgpt.com/settings/usage";

/** The core's reason for a sign-in that stopped, as something to do about it. Its messages are its own and carry no one's words. */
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
    const models = c.models.filter((m) => m.id !== `cli:${c.id}`).map((m) => ({ ...m, id: m.id.startsWith(`cli:${c.id}:`) ? m.id : `cli:${c.id}:${m.id}` }));
    return models.map((m) => ({
      ...m, provider: m.provider ?? { claude: "Anthropic", codex: "OpenAI", gemini: "Google" }[c.id],
      provider_id: `cli:${c.id}`, provider_name: `${CLIS.find((known) => known.id === c.id)!.name} ${t("brains.subscription")}`,
      input_per_mtok: null, output_per_mtok: null, per_minute: null, free: false, variable_price: false,
      context_length: null, created_at_ms: null, capabilities: {}, input_modalities: ["text"], roles: { answer: { usable: true, reason: null } },
    }));
  });
}
/**
 * A connected account's one action, at its card's right: the unplugged plug, never a ⋯ and never a trash, since disconnecting
 * deletes nothing (the CLI keeps its own login; ChatGPT signs in again). It is red, as every disconnect is (R-UI-184), and asks first.
 */
const disconnectButton = (name: string, attrs: string): string => iconButton("unplug", `${t("brains.disconnect")} ${name}`, attrs, "cli-disconnect", { danger: true });
/** Asks before disconnecting an account and resolves true on confirmation. */
const askDisconnect = (name: string): Promise<boolean> =>
  confirmDelete(name, { words: { title: t("confirm.disconnectTitle", { p0: name }), hint: t("brains.disconnectHint", { p0: name }), action: t("brains.disconnect") } });
const accountRow = (mark: string, name: string, status: string, action: string, directory: boolean, attrs = ""): string =>
  `<div class="${directory ? "pv-card" : "row row-open"} cli-card"${attrs}><span class="ic">${providerMark(mark)}</span>` +
  `<span class="tx lbl"><span class="nm t">${esc(name)}</span><span class="ds d">${esc(status)}</span></span>${action}</div>`;

function chatgptCardHTML(v: CliBrainsView, k = ""): string {
  const account = v.chatgpt;
  const signing = !!account?.signing_in;
  const signedIn = !!account?.signed_in && !signing;
  const status = v.state !== "ready" ? t(v.state === "loading" ? "common.loading" : "missing.cli") :
    signing ? t("brains.chatgptSigning") : !signedIn ? t("brains.signedOut") :
    account?.plan_scope_granted === false ? t("brains.chatgptNoPlan") : [t("brains.usingPlan"), account?.email].filter(Boolean).join(" · ");
  const action = v.state !== "ready" ? "" : signing ?
    btn(esc(t("common.cancel")), "", ` data-chatgpt="cancel" data-k="${k}chatgpt:cancel"`) : signedIn && account?.plan_scope_granted !== false ?
    disconnectButton("ChatGPT", ` data-chatgpt-disconnect data-k="${k}chatgpt-disconnect"`) :
    btn(esc(t("brains.chatgptSignIn")), "", ` data-chatgpt="sign-in" data-k="${k}chatgpt:sign-in"`);
  return accountRow("openai", "ChatGPT", status, action, !!k, " data-chatgpt-card");
}
export function cliBrainsHTML(v: CliBrainsView): string {
  return `<section class="sgroup cli-accounts"><h2>${esc(t("brains.accounts"))}</h2><div class="slist">` + cliCardsHTML(v) + `</div>${v.error ? `<p class="note" role="alert">${esc(t("missing.cli"))}</p>` : ""}${v.chatgptError ? `<p class="note" role="alert">${esc(v.chatgptError)}</p>` : ""}</section>`;
}

/** Which subscriptions can serve a feature: ChatGPT's plan tidies text, Codex draws; none hears speech or makes video. */
const ROLE_SUBSCRIPTIONS: Record<string, readonly string[]> = { cleanup: ["chatgpt"], image: ["codex"], stt: [], video: [] };

/** The subscriptions at the head of the providers to connect: the same cards, with keys of their own (`k`), only those
 *  that can serve the feature the directory is for (`role`). */
export function cliDirectoryHTML(v: CliBrainsView, role = ""): string {
  const only = ROLE_SUBSCRIPTIONS[role];
  const cards = cliCardsHTML(v, "dir:", only);
  return cards ? `<section class="sgroup"><h3>${esc(t("brains.accounts"))}</h3><p class="note pv-group-note">${esc(t("providers.subscriptionsNote"))}</p><div class="pv-grid">` + cards + `</div></section>` : "";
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
      // The plan's models join the picker as soon as the owner is signed in.
      await api.chatgptModels().catch(() => undefined);
      void api.mainWindowForward().catch(() => undefined);
      if (status?.first_sign_in) welcome();
    } catch (error) {
      void api.mainWindowForward().catch(() => undefined);
      if (value.chatgpt?.signing_in) value = { ...value, chatgptError: signInFailure(error) };
    }
    await load();
  }
  /** OpenAI's own requirement: said once, the first time. */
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
      if (await askDisconnect("ChatGPT")) await api.chatgptSignOut().catch(() => undefined).then(load);
    } else if (button.dataset.chatgpt === "cancel") {
      await api.chatgptCancel().catch(() => undefined);
      value = { ...value, chatgpt: value.chatgpt && { ...value.chatgpt, signing_in: false }, chatgptError: "" };
      host.redraw();
    } else if (button.dataset.chatgpt === "sign-in") {
      await signIn();
    }
  }
  return {
    // Before its own first read, what another reader was told: a model is never shown by its bare id for a moment.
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
