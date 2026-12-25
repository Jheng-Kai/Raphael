import { t } from "./i18n";
import { describeError } from "./format";
import { type HotkeyField, type ShortcutKeys, SHORTCUTS, createHotkeyRecording, shortcutCaps, shortcutsFor, shortcutTakenBy } from "./hotkey-recording";
import { bindingFromCodes, validateCodes } from "./keys";
import { type Dialog, openDialog } from "./member-dialogs";
import type { AppContext, DeviceSettings } from "./types";
import { btn, esc, iconBtn, row } from "./ui";
import "./shortcut-editor.css";

const keyRow = (name: string, bindings: readonly string[], field?: HotkeyField): string =>
  row(esc(name), "", `<span class="caps">${shortcutCaps(bindings)}</span>` +
    (field ? iconBtn("pencil", t("keys.change", { p0: name }), ` data-dlg="record" data-field="${field}"`) : ""),
  { cls: `row-shortcut kd-row${field ? "" : " kd-fixed"}`, attrs: field ? ` data-kd-row="${field}"` : "" });

export function shortcutEditorHTML(draft: ShortcutKeys, device: Pick<DeviceSettings, "dictation"> = {}): string {
  const rows = shortcutsFor(device).map(({ field, name }) => keyRow(name(), draft[field] ?? [], field)).join("");
  return `<div class="kd-list">${rows}${keyRow(t("common.cancel"), ["Escape"])}</div><p class="kd-error" role="alert" hidden></p>`;
}

export function changedKeys(draft: ShortcutKeys, device: DeviceSettings): ShortcutKeys {
  const patch: ShortcutKeys = {};
  for (const { field } of SHORTCUTS) {
    const now = draft[field] ?? [], was = device[field] ?? [];
    if (now.length !== was.length || now.some((binding, at) => binding !== was[at])) patch[field] = [...now];
  }
  return patch;
}

export function openShortcutEditor(app: Pick<AppContext, "device" | "setDevice">, saved: () => void): Dialog {
  const device = app.device();
  const draft: ShortcutKeys = Object.fromEntries(SHORTCUTS.map(({ field }) => [field, [...(device[field] ?? [])]]));
  let busy = false;
  let recordingField: HotkeyField | null = null;
  const recording = createHotkeyRecording((field, codes) => take(field, codes), () => paintRow(recordingField));
  const dialog = openDialog({
    title: t("keys.editTitle"),
    cls: "mb-confirm kd-dialog", noClose: true, blockNavigation: false,
    body: shortcutEditorHTML(draft, device),
    actions: { secondary: btn(esc(t("common.cancel")), "", ' data-dlg="cancel"'), primary: { label: esc(t("keys.save")), attrs: ' data-dlg="save"' } },
    onAct(act, target) {
      if (act === "cancel") { if (!busy && !recording.active()) dialog.close(); }
      else if (act === "save") void save();
      else if (act === "record") record(target.dataset.field as HotkeyField);
    },
    canClose: () => !busy && !recording.active(),
    onClosing: () => { void recording.cancel(); },
    navigationSuspend: true,
    navigationDirty: () => Object.keys(changedKeys(draft, app.device())).length > 0,
  });
  const error = dialog.el.querySelector<HTMLElement>(".kd-error")!;
  const say = (text: string): void => { error.textContent = text; error.hidden = !text; };

  const rowOf = (field: HotkeyField): HTMLElement | null => dialog.el.querySelector<HTMLElement>(`[data-kd-row="${field}"]`);

  function paintRow(field: HotkeyField | null): void {
    if (!field) return;
    const line = rowOf(field);
    line?.removeAttribute("data-recording");
    const caps = line?.querySelector<HTMLElement>(".caps");
    if (caps) caps.innerHTML = shortcutCaps(draft[field] ?? []);
    recordingField = null;
  }

  function record(field: HotkeyField): void {
    const line = rowOf(field);
    if (busy || recording.active() || !line) return;
    say("");
    recordingField = field;
    line.setAttribute("data-recording", "");
    void recording.start(field, line.querySelector<HTMLElement>(".caps")!).then(() => {
      if (!recording.active() && recordingField === field) paintRow(field);
    });
  }

  function take(field: HotkeyField, codes: string[]): void {
    const problem = validateCodes(codes);
    if (problem) { say(problem); return; }
    const binding = bindingFromCodes(codes);
    const taken = shortcutTakenBy(draft, field, binding);
    if (taken) { say(t("settings.keyTaken", { p0: taken })); return; }
    draft[field] = [binding];
  }

  async function save(): Promise<void> {
    if (busy || recording.active()) return;
    const patch = changedKeys(draft, app.device());
    if (!Object.keys(patch).length) { dialog.close(); return; }
    busy = true;
    const buttons = [...dialog.el.querySelectorAll<HTMLButtonElement>("button")];
    for (const button of buttons) button.disabled = true;
    say("");
    try {
      await app.setDevice(patch);
      busy = false;
      dialog.close();
      saved();
    } catch (err) {
      say(describeError(err));
    } finally {
      busy = false;
      if (dialog.el.isConnected) for (const button of buttons) button.disabled = false;
    }
  }

  return dialog;
}
