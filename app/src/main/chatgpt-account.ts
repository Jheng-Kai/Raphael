import * as api from "./api";
import { accountRow, CHATGPT_USAGE_URL, disconnectButton } from "./cli-brains";
import { t } from "./i18n";
import { openDialog } from "./member-dialogs";
import { providerMark } from "./provider-marks";
import type { ProvidersView } from "./providers";
import type { ChatGptStatus } from "./types";
import { btn, esc } from "./ui";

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

export function welcome(): void {
  const dialog = openDialog({
    title: t("brains.welcomeTitle"), cls: "mb-confirm", blockNavigation: true,
    body: `<p>${esc(t("brains.welcomeBody"))}</p>`,
    actions: { secondary: btn(esc(t("brains.manageUsage")), "", ' data-dlg="usage"'), primary: { label: esc(t("brains.welcomeDone")), attrs: ' data-dlg="close"' } },
    onAct: (act) => {
      if (act !== "usage") return;
      manageUsage();
      dialog.close();
    },
  });
}

export function manageUsage(): void {
  void api.openExternalUrl(CHATGPT_USAGE_URL).catch(() => undefined);
}

export const offersPlan = (kind: string, role = ""): boolean => kind === "openai" && !["stt", "image", "video"].includes(role);
export const planLine = (account?: ChatGptStatus | null): string => account?.plan_scope_granted
  ? [t("brains.usingPlan"), account.email].filter(Boolean).join(" · ") : t("brains.chatgptNoPlan");

export const chatgptDisconnect = (v: ProvidersView): string => v.chatgpt?.signing_in ? "" :
  disconnectButton("ChatGPT", ` data-chatgpt-disconnect data-k="chatgpt-disconnect"${v.busy ? " disabled" : ""}`);

const signIn = (v: ProvidersView, full = false): string => {
  const signing = v.chatgpt?.signing_in;
  const label = signing ? t("common.cancel") : t("brains.chatgptSignIn");
  return btn((full && !signing ? providerMark("openai") : "") + esc(label), full ? "pv-signin" : "sm",
    ` data-chatgpt="${signing ? "cancel" : "sign-in"}" data-k="chatgpt-action"${v.busy ? " disabled" : ""}`);
};

const failure = (v: ProvidersView): string => v.chatgptError ? `<p class="pv-test-status note is-error" role="alert">${esc(v.chatgptError)}</p>` : "";

export function planSetupHTML(v: ProvidersView): string {
  const account = v.chatgpt;
  const way = account?.signing_in ? `<div class="pv-plan note" role="status">${esc(t("brains.chatgptSigning"))}${signIn(v)}</div>` :
    account?.signed_in ? accountRow("openai", "ChatGPT", planLine(account), (account.plan_scope_granted ? "" : signIn(v)) + chatgptDisconnect(v), true, "", " data-chatgpt-card") :
    signIn(v, true) + `<span class="pv-label">${esc(t("providers.planNote"))}</span>`;
  return `<div class="pv-way">${way}${failure(v)}</div><div class="pv-or pv-label">${esc(t("providers.or"))}</div>`;
}

export function planFeedbackHTML(v: ProvidersView): string {
  const lost = v.result?.kind === "auth";
  const signing = v.chatgpt?.signing_in;
  const text = signing ? t("brains.chatgptSigning") : lost ? t("brains.signinLost", { p0: "ChatGPT" }) : planLine(v.chatgpt);
  const action = signing || lost || !v.chatgpt?.plan_scope_granted ? signIn(v) :
    btn(esc(t("brains.manageUsage")), "sm", ' data-chatgpt="usage" data-k="chatgpt-usage"');
  return `<p class="pv-plan pv-test-status note${lost && !signing ? " is-error" : ""}" role="status"><span>${esc(text)}</span>${action}</p>` + failure(v);
}
