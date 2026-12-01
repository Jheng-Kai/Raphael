import type { NavStep } from "./nav-history";
import { IS_MAC } from "../shared/platform";

const BACK_BUTTON = 3;
const FORWARD_BUTTON = 4;

export function stepOfButton(button: number): NavStep | null {
  if (button === BACK_BUTTON) return "back";
  return button === FORWARD_BUTTON ? "forward" : null;
}

export interface NavKeyInput {
  code: string;
  type: "keydown" | "keyup";
  repeat: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  handled: boolean;
}

export interface NavKeyState {
  altLeft: boolean;
  altRight: boolean;
  swallowAltUp: boolean;
}

export const emptyNavKeyState = (): NavKeyState => ({ altLeft: false, altRight: false, swallowAltUp: false });

export function reduceNavKey(previous: NavKeyState, event: NavKeyInput, mac = IS_MAC): {
  state: NavKeyState; step: NavStep | null; preventDefault: boolean;
} {
  const state = { ...previous };
  const down = event.type === "keydown";
  if (mac) {
    const bracket = event.code === "BracketLeft" || event.code === "BracketRight";
    if (!down || event.handled || !bracket || !event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return { state, step: null, preventDefault: false };
    return { state, step: event.repeat ? null : event.code === "BracketLeft" ? "back" : "forward", preventDefault: true };
  }
  if (!event.altKey) {
    state.altLeft = false;
    state.altRight = false;
  }
  let step: NavStep | null = null;
  let preventDefault = false;
  if (event.code === "AltLeft") {
    state.altLeft = down;
    if (!down && previous.swallowAltUp) preventDefault = true;
    state.swallowAltUp = false;
  } else if (event.code === "AltRight") {
    state.altRight = down;
  } else if (
    down && !event.handled && (event.code === "ArrowLeft" || event.code === "ArrowRight") &&
    state.altLeft && !state.altRight && !event.ctrlKey && !event.shiftKey && !event.metaKey
  ) {
    preventDefault = true;
    state.swallowAltUp = true;
    if (!event.repeat) step = event.code === "ArrowLeft" ? "back" : "forward";
  }
  return { state, step, preventDefault };
}

export const NAV_BACK_ATTR = "data-nav-back";

export function installNavNotes(target: EventTarget, choose: () => void): () => void {
  const press = (event: Event): void => {
    if (event instanceof MouseEvent && stepOfButton(event.button) !== null) return;
    if (event.target instanceof Element && event.target.closest(`[${NAV_BACK_ATTR}]`)) return;
    choose();
  };
  const events = ["click", "input", "change", "contextmenu", "drop"];
  for (const type of events) target.addEventListener(type, press, true);
  return () => { for (const type of events) target.removeEventListener(type, press, true); };
}

export function installNavInput(
  target: EventTarget, step: (direction: NavStep) => void, layerOwnsKeys: () => boolean = () => false
): () => void {
  let state = emptyNavKeyState();
  const mouse = (raw: Event): void => {
    const event = raw as MouseEvent;
    const direction = stepOfButton(event.button);
    if (direction === null) return;
    event.stopImmediatePropagation();
    if (event.type.startsWith("pointer")) return;
    event.preventDefault();
    if (event.type === "mousedown") step(direction);
  };
  const key = (raw: Event): void => {
    const event = raw as KeyboardEvent;
    if (event.isComposing || event.keyCode === 229) return;
    const result = reduceNavKey(state, {
      code: event.code, type: event.type as NavKeyInput["type"], repeat: event.repeat,
      altKey: event.altKey, ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, metaKey: event.metaKey,
      handled: event.defaultPrevented,
    });
    state = result.state;
    if (result.preventDefault) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    if (result.step) step(result.step);
  };
  const blur = (): void => {
    state = emptyNavKeyState();
  };
  const first = { capture: true };
  const buttonEvents = ["pointerdown", "pointerup", "mousedown", "mouseup", "auxclick"];
  const layerKey = (raw: Event): void => {
    const event = raw as KeyboardEvent;
    const alt = event.code === "AltLeft" || event.code === "AltRight";
    const chord = event.type === "keydown" && (event.altKey || event.metaKey)
      && ["ArrowLeft", "ArrowRight", "BracketLeft", "BracketRight"].includes(event.code);
    if ((alt || chord) && layerOwnsKeys()) key(raw);
  };
  const keyEvents = ["keydown", "keyup"];
  buttonEvents.forEach((type) => target.addEventListener(type, mouse, first));
  keyEvents.forEach(type => target.addEventListener(type, layerKey, first));
  keyEvents.forEach((type) => target.addEventListener(type, key));
  target.addEventListener("blur", blur);
  return () => {
    buttonEvents.forEach((type) => target.removeEventListener(type, mouse, first));
    keyEvents.forEach(type => target.removeEventListener(type, layerKey, first));
    keyEvents.forEach((type) => target.removeEventListener(type, key));
    target.removeEventListener("blur", blur);
  };
}
