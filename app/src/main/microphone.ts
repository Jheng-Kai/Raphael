import { t } from "./i18n";
import type { AudioDevices } from "./types";
import type { Choice } from "./ui";

const PLAIN_MICROPHONE = /^(?:microphone|麥克風|麦克风|マイク|마이크)$/i;

export function shortMicrophoneName(name: string): string {
  const whole = name.trimEnd();
  const open = whole.indexOf(" (");
  if (open <= 0) return name;
  let depth = 0;
  let close = -1;
  for (let i = open + 1; i < whole.length && close < 0; i++) {
    if (whole[i] === "(") depth++;
    else if (whole[i] === ")" && --depth === 0) close = i;
  }
  if (close >= 0 && close !== whole.length - 1) return name;
  const kind = whole.slice(0, open).trim();
  if (!PLAIN_MICROPHONE.test(kind)) return kind;
  const device = whole.slice(open + 2, close >= 0 ? close : undefined).replace(/^\d+-\s*/, "").trim();
  if (!device) return name;
  return close >= 0 ? device : `${device}…`;
}

const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/;
const columns = (text: string): number => Array.from(text).reduce((n, c) => n + (WIDE.test(c) ? 2 : 1), 0);

export function cutToFit(text: string, room: number): string {
  if (columns(text) <= room) return text;
  const fits = (s: string): boolean => columns(s) <= room - 1;
  let kept = "";
  for (const word of text.replace(/…$/, "").split(" ")) {
    const next = kept ? `${kept} ${word}` : word;
    if (!fits(next)) break;
    kept = next;
  }
  if (!kept) {
    for (const c of Array.from(text)) {
      if (!fits(kept + c)) break;
      kept += c;
    }
  }
  return `${kept}…`;
}

export const DROPDOWN_ROOM = 26;
export const MENU_ROOM = 44;

type MicrophoneKey = "mic.automaticCurrent" | "mic.automaticShort" | "mic.disconnected";

export function microphoneText(key: MicrophoneKey, name: string, room?: number): string {
  if (room === undefined) return t(key, { p0: name });
  return t(key, { p0: cutToFit(shortMicrophoneName(name), room - columns(t(key, { p0: "" }))) });
}

export function automaticMicrophoneLabel(devices: AudioDevices | null, room?: number): string {
  return devices?.automatic_device ? microphoneText("mic.automaticCurrent", devices.automatic_device, room) : t("mic.autoDetect");
}

export function automaticMicrophoneShort(devices: AudioDevices | null): string {
  return devices?.automatic_device ? microphoneText("mic.automaticShort", devices.automatic_device, DROPDOWN_ROOM) : t("mic.autoDetect");
}

export const AUTO_MICROPHONE = "";

export function microphoneChoices(devices: AudioDevices | null, saved: string | null, fit = false): Choice[] {
  const found = devices?.devices ?? [];
  const choices: Choice[] = fit
    ? [
        {
          value: AUTO_MICROPHONE,
          get label() { return automaticMicrophoneLabel(devices, MENU_ROOM); },
          get short() { return automaticMicrophoneShort(devices); },
          get title() { return automaticMicrophoneLabel(devices); },
        },
        ...found.map((d) => ({ value: d.name, label: d.name, short: cutToFit(shortMicrophoneName(d.name), DROPDOWN_ROOM) })),
      ]
    : [
        { value: AUTO_MICROPHONE, get label() { return automaticMicrophoneLabel(devices); } },
        ...found.map((d) => ({ value: d.name, label: d.name })),
      ];
  if (saved === null || choices.some((c) => c.value === saved)) return choices;
  const gone: Choice = fit
    ? { value: saved, label: t("mic.disconnected", { p0: saved }), short: microphoneText("mic.disconnected", saved, DROPDOWN_ROOM) }
    : { value: saved, get label() { return t("mic.disconnected", { p0: saved }); } };
  return [...choices, gone];
}
