import { invoke } from "@tauri-apps/api/core";
import { canonicalKey } from "./keys";
import { IS_MAC } from "../shared/platform";

export type WindowHotkey = "dictation_down" | "dictation_up" | "dictation_prefix_down" | "dictation_prefix_up" |
  "dictation_blur" | "paste_last" | "tidy" | "cancel" | "cancel_key" | "agent_down" | "agent_up";
interface Bindings { dictation?: boolean; dictation_keys: string[]; paste_last_keys: string[]; agent_keys?: string[]; tidy_keys?: string[] }
export interface KeyInput {
  code: string;
  type: "keydown" | "keyup";
  repeat: boolean;
  altGraph: boolean;
}
interface HotkeyState {
  held: string[];
  swallowed: string[];
  dictation: string[];
  dictationPrefix: boolean;
  agent: string[];
}

const MODIFIERS = new Set([
  "altleft", "altright", "controlleft", "controlright",
  "shiftleft", "shiftright", "metaleft", "metaright",
]);

export const emptyHotkeyState = (): HotkeyState => ({ held: [], swallowed: [], dictation: [], dictationPrefix: false, agent: [] });

const codeName = canonicalKey;

function windowsAgentBindings(bindings: string[]): string[] {
  return bindings.flatMap((binding) => {
    const parts = binding.split("+").map(codeName);
    if (!parts.includes("space")) return [binding];
    const normalized = parts.map((part) => {
      if (/^(opt|option)$/.test(part)) return "alt";
      if (/^(?:(?:alt|opt|option)_?left|l(?:alt|opt|option))$/.test(part)) return "altleft";
      if (/^(?:(?:alt|opt|option)_?right|r(?:alt|opt|option)|altgr)$/.test(part)) return "altright";
      return part;
    });
    if (!normalized.includes("alt")) return [normalized.join("+")];
    return ["altleft", "altright"].map((side) => normalized.map((part) => part === "alt" ? side : part).join("+"));
  });
}

function matchBinding(bindings: string[], held: string[], code: string): string[] | undefined {
  return bindings.map((binding) => binding.split("+").map(codeName)).find((parts) =>
    parts.includes(code) && parts.every((part) => held.includes(part)) &&
    held.filter((part) => MODIFIERS.has(part)).every((part) => parts.includes(part)),
  );
}

export function reduceHotkey(previous: HotkeyState, event: KeyInput, bindings: Bindings, paused = false, mac = IS_MAC): {
  state: HotkeyState; actions: WindowHotkey[]; preventDefault: boolean;
} {
  if (paused) return { state: emptyHotkeyState(), actions: [], preventDefault: false };
  const code = codeName(event.code);
  const enabled = bindings.dictation !== false;
  const state: HotkeyState = {
    held: previous.held.filter((part) => part !== code),
    swallowed: [...previous.swallowed],
    dictation: enabled ? [...previous.dictation] : [],
    dictationPrefix: enabled && previous.dictationPrefix,
    agent: [...previous.agent],
  };
  const actions: WindowHotkey[] = [];
  let preventDefault = state.swallowed.includes(code);
  if (event.type === "keyup") {
    if (mac && (code === "metaleft" || code === "metaright")) state.held = state.held.filter((part) => MODIFIERS.has(part));
    if (state.dictation.includes(code)) {
      actions.push(state.dictationPrefix ? "dictation_prefix_up" : "dictation_up");
      state.dictation = [];
      state.dictationPrefix = false;
    }
    if (state.agent.includes(code)) {
      actions.push("agent_up");
      state.agent = [];
    }
    state.swallowed = state.swallowed.filter((part) => part !== code);
  } else {
    state.held.push(code);
    const agentBindings = mac ? bindings.agent_keys ?? [] : windowsAgentBindings(bindings.agent_keys ?? []);
    if (event.altGraph && state.held.includes("altright")) {
      state.held = state.held.filter((part) => part !== "controlleft");
    }
    const dictationBindings = enabled ? [...bindings.dictation_keys, ...bindings.paste_last_keys, ...(bindings.tidy_keys ?? [])] : [];
    if ((code === "altright" || code === "altleft") &&
      [...dictationBindings, ...agentBindings].some((binding) =>
        binding.split("+").map(codeName).includes(code))) {
      if (!state.swallowed.includes(code)) state.swallowed.push(code);
      preventDefault = true;
    }
    if (!event.repeat && !previous.held.includes(code)) {
      if (code === "escape") {
        actions.push("cancel");
      } else {
        const dictation = enabled && matchBinding(bindings.dictation_keys, state.held, code);
        const paste = enabled && matchBinding(bindings.paste_last_keys, state.held, code);
        const agent = matchBinding(agentBindings, state.held, code);
        const tidy = enabled && matchBinding(bindings.tidy_keys ?? [], state.held, code);
        if (dictation && state.dictation.length === 0) {
          state.dictation = dictation;
          state.dictationPrefix = dictation.every(part => MODIFIERS.has(part)) &&
            agentBindings.some(binding => {
              const parts = binding.split("+").map(codeName);
              return parts.length === dictation.length + 1 &&
                parts.some(part => !MODIFIERS.has(part)) && dictation.every(part => parts.includes(part));
            });
          actions.push(state.dictationPrefix ? "dictation_prefix_down" : "dictation_down");
        }
        if (paste) actions.push("paste_last");
        if (tidy) actions.push("tidy");
        if (agent && state.agent.length === 0) {
          state.agent = agent;
          actions.push("agent_down");
        }
        if (dictation || paste || agent || tidy) {
          state.swallowed.push(code);
          preventDefault = true;
        }
      }
    }
  }
  return { state, actions, preventDefault };
}

let recorderPaused = false;
let pauseGeneration = 0;
let voiceCapture = false;

export function followDictation(phase: string, agent: boolean): void {
  voiceCapture = phase === "listening" || (phase === "processing" && !agent);
}

export function setWindowHotkeysPaused(paused: boolean): boolean {
  const previous = recorderPaused;
  recorderPaused = paused;
  pauseGeneration++;
  return previous;
}

export async function withWindowHotkeyPause(paused: boolean, update: () => Promise<void>): Promise<void> {
  const previous = setWindowHotkeysPaused(true);
  try {
    await update();
  } catch (err) {
    setWindowHotkeysPaused(previous);
    throw err;
  }
  setWindowHotkeysPaused(paused);
}

export function installWindowHotkeys(
  bindings: () => Bindings,
  target: EventTarget = window,
  send: (kind: WindowHotkey) => Promise<unknown> = (kind) => invoke("window_hotkey", { kind }),
): () => void {
  let state = emptyHotkeyState();
  let generation = pauseGeneration;
  const forward = (action: WindowHotkey): void => {
    void send(action).catch((err) => console.warn("window hotkey could not be forwarded", err));
  };
  const handle = (raw: Event): void => {
    const event = raw as KeyboardEvent;
    if (event.code === "Escape" && event.type === "keydown" && !event.repeat && voiceCapture && !recorderPaused) {
      voiceCapture = false;
      event.preventDefault();
      event.stopImmediatePropagation();
      forward("cancel_key");
      return;
    }
    if (generation !== pauseGeneration) {
      state = emptyHotkeyState();
      generation = pauseGeneration;
    }
    const result = reduceHotkey(state, {
      code: event.code, type: event.type as KeyInput["type"], repeat: event.repeat,
      altGraph: event.getModifierState("AltGraph"),
    }, bindings(), recorderPaused);
    state = result.state;
    if (result.preventDefault && !result.actions.includes("cancel")) event.preventDefault();
    result.actions.filter(action => action !== "cancel").forEach(forward);
  };
  const blur = (): void => {
    if (!recorderPaused && bindings().dictation !== false && state.dictation.length > 0) forward(state.dictationPrefix ? "dictation_blur" : "dictation_up");
    if (!recorderPaused && state.agent.length > 0) forward("agent_up");
    state = emptyHotkeyState();
  };
  const capture = { capture: true };
  target.addEventListener("keydown", handle, capture);
  target.addEventListener("keyup", handle, capture);
  target.addEventListener("blur", blur);
  return () => {
    target.removeEventListener("keydown", handle, capture);
    target.removeEventListener("keyup", handle, capture);
    target.removeEventListener("blur", blur);
  };
}
