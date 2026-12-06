import { emptyNavKeyState, reduceNavKey } from "./nav-input";
import { bindNavLayer } from "./nav-layers";
import { t } from "./i18n";

import * as api from "./api";
import { describeError } from "./format";
import { KeyRecorder, bindingClash, bindingLabels, keyLabel } from "./keys";
import type { DeviceSettings } from "./types";
import { esc, keys, toaster } from "./ui";

export type HotkeyField = "dictation_keys" | "agent_keys" | "tidy_keys" | "paste_last_keys";

export type ShortcutKeys = Partial<Pick<DeviceSettings, HotkeyField>>;

export const SHORTCUTS: ReadonlyArray<{ field: HotkeyField; name: () => string }> = [
  { field: "dictation_keys", name: () => t("home.020") },
  { field: "agent_keys", name: () => t("settings.agentKeys") },
  { field: "tidy_keys", name: () => t("settings.tidyKeys") },
  { field: "paste_last_keys", name: () => t("home.021") },
];

export const shortcutsFor = (device: Pick<DeviceSettings, "dictation">): typeof SHORTCUTS =>
  device.dictation === false ? SHORTCUTS.filter(({ field }) => field === "agent_keys") : SHORTCUTS;

export const speechInUse = (device: Partial<Pick<DeviceSettings, "dictation" | "agent_keys">>): boolean =>
  device.dictation !== false || (device.agent_keys?.length ?? 0) > 0;

export const shortcutCaps = (bindings: readonly string[]): string =>
  bindings.length > 0
    ? bindings.map((binding) => keys(bindingLabels(binding))).join(t("common.or"))
    : `<span class="val">${esc(t("home.noKeys"))}</span>`;

export function shortcutTakenBy(keys: ShortcutKeys, field: HotkeyField, binding: string): string | null {
  return bindingClash(binding, SHORTCUTS.filter((s) => s.field !== field).map((s) => [s.name(), keys[s.field] ?? []] as const));
}

export interface HotkeyRecording {
  start(field: HotkeyField, cell: HTMLElement): Promise<void>;
  active(): boolean;
  cancel(): Promise<void>;
}

export function createHotkeyRecording(recorded: (field: HotkeyField, codes: string[]) => void, ended: () => void): HotkeyRecording {
  let recording: { recorder: KeyRecorder; field: HotkeyField; cell: HTMLElement; finishing: boolean } | null = null;
  let nav = emptyNavKeyState();

  function navigates(e: KeyboardEvent): boolean {
    const result = reduceNavKey(nav, {
      code: e.code, type: e.type === "keyup" ? "keyup" : "keydown", repeat: e.repeat,
      altKey: e.altKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, metaKey: e.metaKey, handled: false,
    });
    nav = result.state;
    return result.step !== null;
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (!recording || !e.code || e.code === "Unidentified" || navigates(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (recording.finishing) return;
    const result = recording.recorder.keyDown(e.code, { altGraph: e.getModifierState("AltGraph") });
    if (result.type === "cancel") void end();
    else if (result.type === "progress") recording.cell.innerHTML = keys(result.codes.map(keyLabel));
  }

  function onKeyUp(e: KeyboardEvent): void {
    if (!recording) return;
    navigates(e);
    e.preventDefault();
    e.stopPropagation();
    if (recording.finishing) return;
    const result = recording.recorder.keyUp(e.code);
    if (result?.type === "done") void finish(result.codes);
  }

  const onBlur = (): void => void end();

  async function end(): Promise<void> {
    if (!recording) return;
    recording = null;
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("blur", onBlur);
    try {
      await api.hotkeysPause(false);
    } catch (err) {
      toaster.info(describeError(err));
    }
    ended();
  }

  async function finish(codes: string[]): Promise<void> {
    if (!recording || recording.finishing) return;
    recording.finishing = true;
    recorded(recording.field, codes);
    await end();
  }

  async function start(field: HotkeyField, cell: HTMLElement): Promise<void> {
    if (recording) return;
    try {
      await api.hotkeysPause(true);
    } catch (err) {
      toaster.info(describeError(err));
      return;
    }
    recording = { recorder: new KeyRecorder(), field, cell, finishing: false };
    nav = emptyNavKeyState();
    cell.innerHTML = t("settings.084");
    bindNavLayer(cell, () => void end(), {
      active: () => recording?.cell === cell,
      step(direction) {
        if (direction !== "forward" || !recording) return false;
        recording.recorder = new KeyRecorder();
        cell.innerHTML = t("settings.084");
        return true;
      },
    });
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
  }

  return { start, active: () => recording !== null, cancel: end };
}
