import { t } from "./i18n";
import { IS_MAC } from "../shared/platform";

const LABELS: Record<string, string> = {
  get AltRight() { return t("keys.001"); },
  get AltLeft() { return t("keys.002"); },
  ControlLeft: IS_MAC ? "Control" : "Ctrl",
  ControlRight: IS_MAC ? "Control" : "Ctrl",
  ShiftLeft: "Shift",
  ShiftRight: "Shift",
  MetaLeft: IS_MAC ? "Command" : "Win",
  MetaRight: IS_MAC ? "Command" : "Win",
  get Space() { return t("keys.space"); },
  Escape: "Esc",
  Enter: IS_MAC ? "Return" : "Enter",
  Tab: "Tab",
  Backspace: "Backspace",
  Delete: "Delete",
  Insert: "Insert",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
};

export function keyLabel(part: string): string {
  const known = LABELS[part];
  if (known !== undefined) return known;
  const letter = /^Key([A-Z])$/.exec(part);
  if (letter) return letter[1];
  const digit = /^Digit(\d)$/.exec(part);
  if (digit) return digit[1];
  const pad = /^Numpad(.+)$/.exec(part);
  if (pad) return `Num ${pad[1]}`;
  if (part.length === 1) return part.toUpperCase();
  return part;
}

const SHORTCUT_PARTS: Record<"mac" | "windows", Record<string, string>> = {
  mac: { Primary: "⌘", Shift: "⇧", Alt: "⌥", Control: "⌃" },
  windows: { Primary: "Ctrl", Shift: "Shift", Alt: "Alt", Control: "Ctrl" },
};

export function shortcutText(parts: string[], mac = IS_MAC): string {
  const names = SHORTCUT_PARTS[mac ? "mac" : "windows"];
  if (!mac) return parts.map(part => names[part] ?? part).join("+");
  const order = ["Control", "Alt", "Shift", "Primary"];
  const modifiers = order.filter(part => parts.includes(part)).map(part => names[part]);
  return modifiers.join("") + parts.filter(part => !order.includes(part)).join("");
}

export function bindingLabels(binding: string): string[] {
  return binding.split("+").map((part) => keyLabel(part.trim()));
}

export function canonicalKey(part: string): string {
  const name = part.trim().toLowerCase();
  if (/^[a-z]$/.test(name)) return `key${name}`;
  if (/^\d$/.test(name)) return `digit${name}`;
  return name.replace(/^ctrl(left|right)$/, "control$1").replace(/^cmd(left|right)$/, "meta$1");
}

export function sameBinding(a: string, b: string): boolean {
  const canonical = (binding: string): string => binding.split("+").map(canonicalKey).sort().join("+");
  return canonical(a) === canonical(b);
}

export function bindingClash(binding: string, taken: ReadonlyArray<readonly [name: string, bindings: readonly string[]]>): string | null {
  for (const [name, bindings] of taken) if (bindings.some((other) => sameBinding(binding, other))) return name;
  return null;
}

const MODIFIERS = new Set([
  "AltLeft",
  "AltRight",
  "ControlLeft",
  "ControlRight",
  "ShiftLeft",
  "ShiftRight",
  "MetaLeft",
  "MetaRight",
]);
const SHIFT = new Set(["ShiftLeft", "ShiftRight"]);
const FUNCTION_KEY = /^F([1-9]|1\d|2[0-4])$/;

export function validateCodes(codes: string[]): string | null {
  const modifiers = codes.filter((code) => MODIFIERS.has(code));
  const keys = codes.filter((code) => !MODIFIERS.has(code));
  if (keys.length > 1) return t("keys.003");
  if (keys[0] === "Escape") return t("keys.004");
  if (keys.length === 0) {
    const aloneRightAlt = modifiers.length === 1 && modifiers[0] === "AltRight";
    return aloneRightAlt ? null : t("keys.005");
  }
  if (FUNCTION_KEY.test(keys[0])) return null;
  if (modifiers.some((code) => !SHIFT.has(code))) return null;
  return t("keys.006");
}

export function bindingFromCodes(codes: string[]): string {
  const modifiers = codes.filter((code) => MODIFIERS.has(code));
  const keys = codes.filter((code) => !MODIFIERS.has(code));
  return [...modifiers, ...keys].join("+");
}

export type RecorderResult =
  | { type: "progress"; codes: string[] }
  | { type: "done"; codes: string[] }
  | { type: "cancel" };

const MODIFIER_CODES = new Set(["AltLeft", "AltRight", "ControlLeft", "ControlRight", "ShiftLeft", "ShiftRight", "MetaLeft", "MetaRight"]);

export class KeyRecorder {
  private recorded: string[] = [];
  private held = new Set<string>();

  constructor(private readonly mac = IS_MAC) {}

  keyDown(code: string, options: { altGraph?: boolean } = {}): RecorderResult {
    if (code === "Escape" && this.held.size === 0 && this.recorded.length === 0) {
      return { type: "cancel" };
    }
    if (code === "AltRight" && options.altGraph) {
      this.recorded = this.recorded.filter((known) => known !== "ControlLeft");
      this.held.delete("ControlLeft");
    }
    this.held.add(code);
    if (!this.recorded.includes(code)) this.recorded.push(code);
    return { type: "progress", codes: [...this.recorded] };
  }

  keyUp(code: string): RecorderResult | null {
    if (!this.held.delete(code)) return null;
    if (this.mac && (code === "MetaLeft" || code === "MetaRight")) {
      for (const held of this.held) if (!MODIFIER_CODES.has(held)) this.held.delete(held);
    }
    if (this.held.size > 0) return { type: "progress", codes: [...this.recorded] };
    return { type: "done", codes: [...this.recorded] };
  }
}
