import * as api from "./api";
import { describeError } from "./format";
import { t } from "./i18n";
import { type Dialog, openDialog } from "./member-dialogs";
import type { MainEvent } from "./types";
import { btn, copyButton, esc, toaster } from "./ui";
import "./device-login.css";

type CodeEvent = Extract<MainEvent, { type: "DeviceCode" }>;

let shown: { dialog: Dialog; code: CodeEvent } | null = null;

export function deviceCodeHTML(code: Pick<CodeEvent, "user_code">): string {
  const caps = [...code.user_code].map((ch) => (ch === "-" ? '<span class="dl-dash">-</span>' : `<span class="dl-cap">${esc(ch)}</span>`)).join("");
  return `<p class="dl-hint dlg-sub">${esc(t("conn.device.hint"))}</p><div class="dl-code" aria-label="${esc(code.user_code)}">${caps}</div>`;
}

function takeDown(): void {
  const was = shown;
  shown = null;
  was?.dialog.close();
}

function show(code: CodeEvent): void {
  takeDown();
  const dialog = openDialog({
    title: t("conn.connectAria", { p0: code.name }),
    body: deviceCodeHTML(code),
    describedByBody: true,
    cls: "mb-confirm dl-dialog",
    noClose: true,
    actions: {
      secondary: btn(esc(t("conn.cancel")), "", ' data-dlg="cancel"'),
      primary: { label: esc(t("conn.device.open", { p0: code.name })), attrs: ' data-dlg="open"' },
    },
    onAct(act, target, self) {
      if (act === "open") void openPage(target, code);
      else self.close();
    },
    onClose() {
      if (shown?.dialog !== dialog) return;
      shown = null;
      api.integrationsConnectCancel().catch((err) => toaster.info(describeError(err)));
    },
  });
  shown = { dialog, code };
  dialog.el.querySelector<HTMLElement>('[data-dlg="open"]')?.focus();
}

async function openPage(button: HTMLElement, code: CodeEvent): Promise<void> {
  try {
    if (!await copyButton(button, code.user_code)) return;
    await api.openLink(code.verification_uri);
  } catch (err) {
    toaster.info(describeError(err));
  }
}

export function followDeviceLogin(event: MainEvent): void {
  if (event.type === "DeviceCode") show(event);
  else if ((event.type === "DeviceDone" && shown?.code.catalog_id === event.catalog_id) || (event.type === "CoreReady" && shown)) takeDown();
}
