import { phoneControl } from "./api";
import { getLocale, t } from "./i18n";
import { confirmDelete } from "./member-dialogs";
import { enter } from "./phone-motion";
import { openPairing, type Pairing } from "./phone-pairing";
import "./phone.css";
import { btn, closeMenu, closeMenuAndFocus, esc, ico, iconButton, menuIsOpenFor, openMenu, row, settingsSection, tg } from "./ui";

export interface PhoneView {
  enabled: boolean;
  awake: boolean;
  phones: { key: string; name: string; seen: number; online?: boolean }[];
  qr?: string;
  code?: string;
  expires?: number;
  pending?: { key: string; name: string };
  busy?: boolean;
  failed?: boolean;
}

export function phoneHTML(view?: PhoneView): string {
  const disabled = !view || view.busy ? " disabled" : "";
  const action = (name: string) => ` data-phone="${name}"${disabled}`;
  const enabled = !!view?.enabled;
  const rows = [row(t("phone.enable"), "", tg(enabled, t("phone.enable"), action(enabled ? "disable" : "enable") + ' data-k="phone-enable"'))];
  if (enabled) rows.push(row(t("phone.awake"), "", tg(view!.awake, t("phone.awake"), action(view!.awake ? "sleep" : "awake") + ' data-k="phone-awake"')));
  if (view?.failed) rows.push(row(t("cards.failed"), "", btn(t("cards.retry"), "", action("status"))));
  return settingsSection("", rows) + (enabled ? phonesHTML(view!, action("pair") + ' data-k="phone-pair"') : "");
}

function phonesHTML(view: PhoneView, pair: string): string {
  const lead = ico("phone");
  const rows = view.phones.map(device => {
    const seen = new Date(device.seen).toLocaleString(getLocale(), { dateStyle: "medium", timeStyle: "short" });
    const status = device.online
      ? `<span class="phone-on"><span class="dot ok"></span>${esc(t("phone.connected"))}</span>`
      : esc(t("phone.seen", { p0: seen }));
    const more = iconButton("more", t("members.more", { p0: device.name }),
      ` data-phone-more="${esc(device.key)}" data-k="phone-more:${esc(device.key)}" aria-haspopup="menu" aria-expanded="false"${view.busy ? " disabled" : ""}`);
    return row(esc(device.name), status, more, { cls: "phone-row", attrs: ` data-phone-row="${esc(device.key)}"`, lead });
  });
  if (!rows.length) rows.push(row(t("phone.none"), "", btn(t("phone.pair"), "pri", pair), { cls: "phone-row", lead }));
  const add = view.phones.length ? `<span class="phone-add">${iconButton("plus", t("phone.pair"), pair)}</span>` : "";
  return settingsSection(t("phone.paired"), rows, "", " data-phone-section", add);
}

export function createPhoneSettings(root: HTMLElement, redraw: () => void) {
  let view: PhoneView | undefined;
  let active = false;
  let generation = 0;
  let pairing: Pairing | null = null;
  const arrived = new Set<string>();

  const marked = (name: "data-phone-more" | "data-phone-row", key: string): HTMLElement | undefined =>
    [...root.querySelectorAll<HTMLElement>(`[${name}]`)].find(el => el.getAttribute(name) === key);

  function enterArrived(): void {
    for (const key of arrived) enter(marked("data-phone-row", key), "translateY(-10px)", 260);
    arrived.clear();
  }

  function paint(): void {
    const open = [...root.querySelectorAll<HTMLElement>("[data-phone-more]")].find(menuIsOpenFor)?.dataset.phoneMore;
    redraw();
    if (open === undefined) return;
    const again = marked("data-phone-more", open);
    if (again) showMenu(again);
    else closeMenu();
  }

  function adopt(next: PhoneView): void {
    const before = view;
    if (before?.enabled && next.enabled) {
      for (const device of next.phones) if (!before.phones.some(old => old.key === device.key)) arrived.add(device.key);
    }
    view = next;
    paint();
    if (before && !before.enabled && next.enabled) enter(root.querySelector("[data-phone-section]"), "translateY(6px)", 160);
    if (!pairing) enterArrived();
    pairing?.update(next);
  }

  async function ask(action: string, key = ""): Promise<PhoneView> {
    const mine = ++generation;
    const next = await phoneControl(action, key);
    if (mine === generation && active) adopt(next);
    return next;
  }

  async function run(action = "status", key = "") {
    if (!active) return;
    if (view && action !== "status") { view.busy = true; paint(); }
    const mine = generation + 1;
    try {
      await ask(action, key);
    } catch {
      if (mine !== generation || !active) return;
      view = { enabled: false, awake: false, phones: [], ...view, failed: true, busy: false };
      paint();
    }
  }

  async function remove(key: string): Promise<void> {
    const item = view?.phones.find(item => item.key === key);
    if (!item || !await confirmDelete(item.name, { words: {
      title: t("confirm.removeTitle", { p0: item.name }), hint: "", action: t("account.remove"),
    } })) return;
    await run("remove", key);
    if (active && !view?.phones.some(item => item.key === key)) root.querySelector<HTMLElement>('[data-k="phone-pair"]')?.focus({ preventScroll: true });
  }

  function showMenu(button: HTMLElement): void {
    const key = button.dataset.phoneMore!;
    openMenu(button, [], "", () => {}, undefined, [{
      label: t("account.remove"), danger: true,
      run: () => { closeMenuAndFocus(button); void remove(key); },
    }]);
  }

  function pair(opener: HTMLElement): void {
    pairing = openPairing({
      opener, ask,
      closed(allowed) {
        pairing = null;
        if (!active) return;
        enterArrived();
        const row = allowed === null ? undefined : marked("data-phone-more", allowed);
        if (row) row.focus({ preventScroll: true });
        else if (!opener.isConnected) root.querySelector<HTMLElement>('[data-k="phone-pair"]')?.focus({ preventScroll: true });
      },
    });
  }

  root.addEventListener("click", event => {
    const target = event.target as HTMLElement;
    const more = target.closest<HTMLButtonElement>("[data-phone-more]");
    if (active && more && !more.disabled) {
      if (menuIsOpenFor(more)) closeMenu();
      else showMenu(more);
      return;
    }
    const button = target.closest<HTMLButtonElement>("[data-phone]");
    if (!active || !button || button.disabled || view?.busy) return;
    if (button.dataset.phone === "pair") pair(button);
    else void run(button.dataset.phone);
  });
  function show(open: boolean) {
    if (open === active) return;
    active = open;
    if (open) void run();
    else {
      ++generation;
      view = undefined;
      arrived.clear();
      closePairing();
      void phoneControl("cancel").catch(() => {});
    }
  }
  function closePairing(): void {
    pairing?.close();
  }
  window.addEventListener("pagehide", () => show(false));
  return { show, closePairing, refresh: () => void run(), view: () => view };
}
