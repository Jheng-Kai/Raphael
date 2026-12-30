import { phoneControl } from "./api";
import { getLocale, t } from "./i18n";
import { confirmDelete } from "./member-dialogs";
import { btn, esc, row, settingsSection, tg } from "./ui";

export interface PhoneView {
  enabled: boolean;
  awake: boolean;
  phones: { key: string; name: string; seen: number }[];
  qr?: string;
  pending?: { key: string; name: string };
  busy?: boolean;
  failed?: boolean;
}

export function phoneHTML(view?: PhoneView): string {
  const disabled = !view || view.busy ? " disabled" : "";
  const action = (name: string, key = "") => ` data-phone="${name}" data-device="${esc(key)}"${disabled}`;
  const enabled = !!view?.enabled;
  const rows = [row(t("phone.enable"), "", tg(enabled, t("phone.enable"), action(enabled ? "disable" : "enable")))];
  if (view?.failed) rows.push(row(t("cards.failed"), "", btn(t("cards.retry"), "", action("status"))));
  if (enabled && view) {
    if (view.pending) {
      const { name, key } = view.pending;
      rows.push(row(esc(name), "", btn(t("cards.pairDeny"), "", action("deny", key)) + btn(t("cards.pairAllow"), "pri", action("allow", key))));
    } else if (view.qr) {
      rows.push(row(`<img width="240" height="240" alt="${esc(t("phone.pair"))}" src="data:image/svg+xml,${encodeURIComponent(view.qr)}">`, "", btn(t("common.cancel"), "", action("cancel"))));
    } else {
      rows.push(row("", "", btn(t("phone.pair"), "pri", action("pair"))));
    }
    rows.push(row(t("phone.awake"), "", tg(view.awake, t("phone.awake"), action(view.awake ? "sleep" : "awake"))));
  }
  for (const device of view?.phones ?? []) {
    const seen = new Date(device.seen).toLocaleString(getLocale(), { dateStyle: "medium", timeStyle: "short" });
    rows.push(row(esc(device.name), esc(t("phone.seen", { p0: seen })), btn(t("account.remove"), "danger", action("remove", device.key))));
  }
  return settingsSection("", rows);
}

export function createPhoneSettings(root: HTMLElement, redraw: () => void) {
  let view: PhoneView | undefined;
  let active = false;
  let generation = 0;
  async function run(action = "status", key = "") {
    if (!active) return;
    const mine = ++generation;
    if (view && action !== "status") { view.busy = true; redraw(); }
    try {
      const next = await phoneControl(action, key);
      if (mine === generation) view = next;
    } catch {
      if (mine === generation) view = { enabled: false, awake: false, phones: [], ...view, failed: true, busy: false };
    }
    if (mine === generation) redraw();
  }
  root.addEventListener("click", async event => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-phone]");
    if (!active || !button || button.disabled || view?.busy) return;
    const { phone, device } = button.dataset;
    if (phone === "remove") {
      const item = view?.phones.find(item => item.key === device);
      if (!item || !await confirmDelete(item.name, { words: {
        title: t("confirm.removeTitle", { p0: item.name }), hint: "", action: t("account.remove"),
      } })) return;
    }
    void run(phone, device);
  });
  function show(open: boolean) {
    if (open === active) return;
    active = open;
    if (open) void run();
    else {
      ++generation;
      view = undefined;
      void phoneControl("cancel").catch(() => {});
    }
  }
  window.addEventListener("pagehide", () => show(false));
  return { show, refresh: () => void run(), view: () => view };
}
