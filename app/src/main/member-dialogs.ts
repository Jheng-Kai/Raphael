import { trapDialogTab } from "./dialog-focus";
import { pickSlime } from "./slime";
import { selectSlimeTab, slimeKeys, slimePickerHTML as slimeTabsPickerHTML } from "./slime-tabs";
import { onLocaleChange, t } from "./i18n";
import "./member-profile.css";
import { isTopLayer, registerDismissal } from "./dismissals";
import type { NavStep } from "./nav-history";
import { keepEditedField } from "./nav-layers";
import {
  GROUP_NAME_MAX,
  cleanName,
  parseSource,
  routineSentenceHTML,
  sourceLabel,
} from "./members";
import type { MemberGroup, MemberSource, RoutineOffer, WireAttachment } from "./types";
import { type ActionRowOptions, actionRow, btn, closeMenu, esc, ico, headerCloseButton, openPopover, toaster } from "./ui";

export interface Dialog {
  readonly el: HTMLElement;
  close(): void;
}

export interface DialogOptions {
  opener?: HTMLElement;
  title: string;
  body: string;
  describedByBody?: boolean;
  actions: ActionRowOptions;
  onAct(act: string, target: HTMLElement, dialog: Dialog): void;
  onEnter?(dialog: Dialog): void;
  canClose?(): boolean;
  onClosing?(): void;
  onDetach?(): void;
  onResume?(): void;
  onClose?(): void;
  cls?: string;
  noClose?: boolean;
  blockNavigation?: boolean;
  navigationRestore?(): () => void;
  navigationDirty?(): boolean;
  navigationSuspend?: boolean;
  tools?: string;
}

export function openDialog(o: DialogOptions): Dialog {
  closeMenu();
  const opener = o.opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const scrim = document.createElement("div");
  scrim.className = "mb-scrim";
  const id = `mb-dlg-${Math.random().toString(36).slice(2, 8)}`;
  scrim.innerHTML =
    `<div class="mb-dialog${o.cls ? ` ${o.cls}` : ""}" role="dialog" tabindex="-1" aria-modal="true" aria-labelledby="${id}"${o.describedByBody ? ` aria-describedby="${id}-body"` : ""}>` +
    `<div class="mb-dlg-head"><h2 id="${id}">${esc(o.title)}</h2>${o.tools ?? ""}${o.noClose ? "" : headerCloseButton(t("common.close"), ' data-dlg="close"')}</div>` +
    `<div class="mb-dlg-body" id="${id}-body">${o.body}</div>` +
    (o.actions.primary || o.actions.secondary || o.actions.destructive ? actionRow({ ...o.actions, cls: "mb-dlg-act" }) : "") +
    `</div>`;
  let open = true;
  const blocked = o.blockNavigation ?? o.noClose ?? false;
  const mayClose = (): boolean => !o.canClose || o.canClose();
  let stopOutside = (): void => {};
  let stopLocale = (): void => {};
  const dialog: Dialog = {
    el: scrim.querySelector<HTMLElement>(".mb-dialog")!,
    close() {
      if (!open) return;
      open = false;
      stopOutside();
      stopLocale();
      if (scrim.isConnected) closeMenu();
      const keepFocus = !scrim.isConnected ||
        document.activeElement instanceof HTMLElement &&
        document.activeElement !== document.body &&
        !scrim.contains(document.activeElement);
      o.onClosing?.();
      o.onDetach?.();
      scrim.remove();
      document.removeEventListener("keydown", onKey, true);
      if (!keepFocus) opener?.focus({ preventScroll: true });
      o.onClose?.();
    },
  };
  const onKey = (e: KeyboardEvent): void => {
    if (!isTopLayer(dialog.el)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (mayClose()) dialog.close();
    } else if (e.key === "Tab") {
      trapDialogTab(e, dialog.el);
    } else if (
      e.key === "Enter" &&
      !e.isComposing &&
      e.keyCode !== 229 &&
      !e.repeat &&
      e.target instanceof HTMLInputElement &&
      dialog.el.contains(e.target) &&
      o.onEnter
    ) {
      e.preventDefault();
      o.onEnter(dialog);
    }
  };
  scrim.addEventListener("click", (e) => {
    const target = (e.target as Element).closest<HTMLElement>("[data-dlg]");
    if (!target || (target as HTMLButtonElement).disabled) return;
    if (target.dataset.dlg === "close") {
      if (mayClose()) dialog.close();
    } else o.onAct(target.dataset.dlg ?? "", target, dialog);
  });
  let backFocus: HTMLElement | null = null;
  const detach = (): void => {
    o.onDetach?.();
    backFocus = dialog.el.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    stopOutside();
    stopLocale();
    scrim.remove();
    document.removeEventListener("keydown", onKey, true);
    opener?.focus({ preventScroll: true });
  };
  const canResume = o.navigationSuspend || !o.onClosing && !o.onClose;
  const navigation = {
    back: canResume && !o.navigationRestore ? detach : undefined,
    discard: canResume ? () => dialog.close() : undefined,
    step: (direction: NavStep): boolean => blocked || !mayClose() || direction === "back" && (
      !!o.navigationDirty?.() || keepEditedField(dialog.el, 'input:not([type="search"]), textarea, select')
    ),
    restore: () => {
      if (o.navigationRestore) return o.navigationRestore();
      if (canResume) return () => { if (open) { attach(backFocus); o.onResume?.(); } };
    },
  };
  function attach(focus: HTMLElement | null): void {
    document.body.append(scrim);
    document.addEventListener("keydown", onKey, true);
    stopLocale = onLocaleChange(() => { if (mayClose()) dialog.close(); });
    stopOutside = registerDismissal(dialog.el, () => dialog.close(), mayClose, undefined, navigation);
    const target = focus && dialog.el.contains(focus) && !focus.closest("[hidden], :disabled") ? focus : dialog.el;
    target.focus({ preventScroll: true });
  }
  attach(dialog.el.querySelector<HTMLElement>("input:not([type=file], [type=hidden], :disabled), textarea:not(:disabled), select:not(:disabled)")
    ?? dialog.el.querySelector<HTMLElement>('[data-dlg="cancel"]')
    ?? dialog.el.querySelector<HTMLElement>('.mb-dlg-act .btn:not(:disabled)'));
  return dialog;
}

export interface ConfirmWords { title: string; hint: string; action: string }

export interface ConfirmOptions { member?: boolean; words?: ConfirmWords; run?: () => Promise<unknown>; failed?: string }

export function confirmDelete(name: string, options: ConfirmOptions = {}): Promise<boolean> {
  return confirmIn(name, options, false);
}

export function confirmAsk(words: ConfirmWords): Promise<boolean> {
  return confirmIn("", { words }, true);
}

function confirmIn(name: string, options: ConfirmOptions, ask: boolean): Promise<boolean> {
  return new Promise((resolve) => {
    let answer = false;
    let running = false;
    const attempt = async (dialog: Dialog, red: HTMLButtonElement, run: () => Promise<unknown>): Promise<void> => {
      const buttons = [...dialog.el.querySelectorAll<HTMLButtonElement>(".mb-dlg-act button")];
      const hold = (on: boolean): void => {
        running = on;
        for (const button of buttons) button.disabled = on;
        if (on) red.setAttribute("aria-busy", "true");
        else red.removeAttribute("aria-busy");
      };
      dialog.el.querySelector(".dlg-failed")?.remove();
      hold(true);
      dialog.el.focus({ preventScroll: true });
      try {
        await run();
      } catch {
        hold(false);
        dialog.el.querySelector(".mb-dlg-body")!.insertAdjacentHTML("beforeend", `<p class="dlg-failed" role="alert">${esc(options.failed ?? "")}</p>`);
        red.focus({ preventScroll: true });
        return;
      }
      running = false;
      answer = true;
      dialog.close();
    };
    openDialog({
      title: options.words?.title ?? t("members.deleteConfirm", { p0: name }),
      body: `<p>${esc(options.words?.hint ?? t(options.member ? "members.deleteForever" : "members.deleteHint"))}</p>`,
      describedByBody: true,
      cls: ask ? "mb-confirm mb-delete mb-ask" : "mb-confirm mb-delete",
      noClose: true,
      actions: { secondary: btn(esc(t("common.cancel")), "", ' data-dlg="cancel"'), primary: { label: esc(options.words?.action ?? t("members.delete")), attrs: ' data-dlg="delete"' } },
      canClose: () => !running,
      onAct(act, target, dialog) {
        if (act === "delete" && options.run) {
          if (!running) void attempt(dialog, target as HTMLButtonElement, options.run);
          return;
        }
        answer = act === "delete";
        dialog.close();
      },
      onClose: () => resolve(answer),
    });
  });
}

export function offerRoutine(offer: RoutineOffer): Promise<boolean> {
  return new Promise((resolve) => {
    let answer = false;
    openDialog({
      title: t("members.offerTitle"),
      cls: "mb-confirm mb-offer",
      blockNavigation: true,
      body: `<div class="mb-offer-t"><b>${esc(offer.title)}</b>${routineSentenceHTML({schedule:offer.schedule})}</div>`,
      actions: { secondary: btn(esc(t("members.offerNo")), "", ' data-dlg="no"'), primary: { label: esc(t("members.offerYes")), attrs: ' data-dlg="yes"' } },
      onAct(act, _target, dialog) {
        answer = act === "yes";
        dialog.close();
      },
      onClose: () => resolve(answer),
    });
  });
}

export function askGroupName(title: string, current = "", label = t("members.groupName")): Promise<string | null> {
  return new Promise((resolve) => {
    let result: string | null = null;
    const save = (dialog: Dialog): void => {
      const input = dialog.el.querySelector<HTMLInputElement>("#mb-group-name")!;
      const name = cleanName(input.value);
      if (name === "") {
        toaster.info(t("members.nameEmpty"));
        input.focus();
        return;
      }
      result = name;
      dialog.close();
    };
    openDialog({
      title,
      body: field("mb-group-name", label, current, GROUP_NAME_MAX),
      actions: { secondary: btn(esc(t("common.cancel")), "", ' data-dlg="cancel"'), primary: { label: esc(current ? t("members.save") : t("members.create")), attrs: ' data-dlg="save"' } },
      onAct(act, _target, dialog) {
        if (act === "save") save(dialog);
        else dialog.close();
      },
      onEnter: save,
      navigationSuspend: true,
      onClose: () => resolve(result),
    });
  });
}

function field(id: string, label: string, value: string, max: number): string {
  return (
    `<label class="mp-label" for="${id}"><span>${esc(label)}</span>` +
    `<input id="${id}" class="mb-fin" type="text" maxlength="${max}" value="${esc(value)}" autocomplete="off" spellcheck="false"></label>`
  );
}

export function editSources(group: MemberGroup): Promise<MemberSource[] | null> {
  return new Promise((resolve) => {
    let sources = [...group.sources];
    let result: MemberSource[] | null = null;
    const chips = (): string =>
      sources
        .map(
          (source, i) =>
            `<span class="mb-chip">${esc(sourceLabel(source))}` +
            `<button type="button" class="chip-x" data-dlg="drop" data-i="${i}" aria-label="${esc(t("members.sourceRemove", { p0: sourceLabel(source) }))}">${ico("x")}</button></span>`,
        )
        .join("");
    const add = (dialog: Dialog): void => {
      const input = dialog.el.querySelector<HTMLInputElement>("#mb-source")!;
      const parsed = parseSource(input.value);
      if (!parsed) {
        if (input.value.trim() !== "") toaster.info(t("members.sourceBad"));
        return;
      }
      if (!sources.some((source) => source.kind === parsed.kind && source.ref === parsed.ref)) sources = [...sources, parsed];
      input.value = "";
      dialog.el.querySelector<HTMLElement>(".mb-chips")!.innerHTML = chips();
      input.focus();
    };
    openDialog({
      title: `${t("members.sources")}：${group.name}`,
      cls: "mb-sources",
      body:
        `<div class="mb-chips">${chips()}</div>` +
        `<div class="mb-addrow"><input id="mb-source" class="mb-fin" type="text" placeholder="${esc(t("members.sourceHint"))}" aria-label="${esc(t("members.sourceHint"))}" autocomplete="off" spellcheck="false">` +
        btn(esc(t("members.sourceAdd")), "", ' data-dlg="add"') +
        `</div>`,
      actions: { secondary: btn(esc(t("common.cancel")), "", ' data-dlg="cancel"'), primary: { label: esc(t("members.save")), attrs: ' data-dlg="save"' } },
      onAct(act, target, dialog) {
        if (act === "add") add(dialog);
        else if (act === "drop") {
          sources = sources.filter((_, i) => i !== Number(target.dataset.i));
          dialog.el.querySelector<HTMLElement>(".mb-chips")!.innerHTML = chips();
          dialog.el.querySelector<HTMLInputElement>("#mb-source")!.focus();
        } else if (act === "save") {
          result = sources;
          dialog.close();
        } else dialog.close();
      },
      onEnter: add,
      navigationSuspend: true,
      navigationDirty: () => sources.length !== group.sources.length || sources.some((source, i) => source !== group.sources[i]),
      onClose: () => resolve(result),
    });
  });
}

const PICTURE_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
export const PICTURE_ACCEPT = ".png,.jpg,.jpeg,.webp,.gif,image/png,image/jpeg,image/webp,image/gif";
export const PICTURE_MAX_BYTES = 10 * 1024 * 1024;

export function pictureType(file: { name: string; type: string }): string | null {
  const type = file.type.trim().toLowerCase().replace("image/jpg", "image/jpeg");
  if (Object.values(PICTURE_TYPES).includes(type)) return type;
  const extension = /\.([^.]+)$/.exec(file.name)?.[1]?.toLowerCase() ?? "";
  return type === "" || type === "application/octet-stream" ? (PICTURE_TYPES[extension] ?? null) : null;
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

export async function readPicture(file: File): Promise<WireAttachment | null> {
  const mime = pictureType(file);
  if (mime === null) {
    toaster.info(t("backend.avatarKind"));
    return null;
  }
  if (file.size <= 0 || file.size > PICTURE_MAX_BYTES) {
    toaster.info(t("agent.attachTooBig", { p0: file.name, p1: 10 }));
    return null;
  }
  try {
    return { name: file.name, mime, data: base64(new Uint8Array(await file.arrayBuffer())) };
  } catch {
    toaster.info(t("agent.attachUnreadable", { p0: file.name }));
    return null;
  }
}

let picker: HTMLInputElement | null = null;
let picked: ((file: File) => void) | null = null;

export function pickPicture(then: (file: File) => void): void {
  if (!picker?.isConnected) {
    picker = document.createElement("input");
    picker.type = "file";
    picker.accept = PICTURE_ACCEPT;
    picker.hidden = true;
    picker.className = "mb-picker";
    picker.addEventListener("change", () => {
      const file = picker?.files?.[0];
      if (file && picked) picked(file);
    });
  }
  const dialogs = document.querySelectorAll<HTMLElement>(".mb-dialog, .modal-scrim:not([hidden]) .modal");
  (dialogs[dialogs.length - 1] ?? document.body).append(picker);
  picked = then;
  picker.value = "";
  picker.click();
}

export interface AvatarPickerOptions {
  onSlime?(avatar: string): void;
  onComputer?(): void;
  more?: readonly { label: string; run(): void }[];
  slimes?: boolean;
  current?: string | null;
}

export function openAvatarPicker(anchor: HTMLElement, o: AvatarPickerOptions, tab?: string): void {
  const actions = [...(o.onComputer ? [{ label: t("members.fromPc"), run: o.onComputer }] : []), ...(o.more ?? [])];
  const slimes = (o.slimes ? slimeTabsPickerHTML(o.current, esc) : "") +
    actions
      .map((action, i) => `<button type="button" role="menuitem" tabindex="-1" class="menu-action" data-pick="${i}"><span class="mt">${esc(action.label)}</span></button>`)
      .join("");
  let el: HTMLElement;
  el = openPopover(anchor, slimes, {
    className: "menu mb-avpop", role: "menu", label: t("settings.avatar"), placement: "center", onKey: e => slimeKeys(el, e),
    navigation: { restore: () => {
      const selected = el.querySelector<HTMLElement>('[data-slime-tab][aria-selected="true"]')?.dataset.slimeTab;
      return () => { if (anchor.isConnected) openAvatarPicker(anchor, o, selected); };
    } },
  });
  if (tab) selectSlimeTab(el, tab);
  el.addEventListener("click", (e) => {
    const target = (e.target as Element).closest<HTMLElement>("button");
    if (!target) return;
    if (target.dataset.slimeTab) { selectSlimeTab(el, target.dataset.slimeTab); return; }
    if (target.dataset.chipStep) return;
    const slime = pickSlime(target);
    if (slime) { o.onSlime?.(slime); return; }
    closeMenu();
    actions[Number(target.dataset.pick)]?.run();
  });
  (el.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ?? el.querySelector<HTMLElement>("button"))?.focus();
}

export const groupValue = (id: number | null): string => (id === null ? "none" : String(id));
export const groupFromValue = (value: string): number | null => (value === "none" ? null : Number(value));

export const groupChoices = (groups: readonly MemberGroup[]): { value: string; label: string }[] => [
  { value: "none", label: t("members.ungrouped") },
  ...groups.map((group) => ({ value: String(group.id), label: group.name })),
];
