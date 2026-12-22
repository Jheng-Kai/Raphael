import { restoreLayerForward, type NavStep } from "./nav-history";
import { closeLayerBack, frameStep, inlineLayer, type LayerNavigation } from "./nav-layers";

interface Layer extends LayerNavigation {
  panel(): HTMLElement | null;
  close(): void;
  canClose(): boolean;
  anchor?: HTMLElement;
  opener?: Opener;
}
interface Opener { el: Element; key: string }
const layers: Layer[] = [];

const CONTROL = 'button, a[href], summary, select, input[type="button"], input[type="submit"], input[type="checkbox"], input[type="radio"], [role="button"], [role="menuitem"], [role="menuitemradio"], [role="tab"], [role="option"], [role="switch"], [role="checkbox"], [role="radio"], [tabindex="0"]';
export const TEXT_ENTRY = 'textarea, [contenteditable]:not([contenteditable="false"]), input:not([type="button"]):not([type="submit"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="file"]):not([type="color"])';
const ACTIVATION_MS = 10_000;
let activation: { opener: Opener; via?: Opener; at: number } | null = null;

function keyOf(el: Element): string {
  const data = el.getAttributeNames().filter(name => name.startsWith("data-") && name !== "data-tooltip").sort();
  const label = el.getAttribute("aria-label");
  const parts = [el.localName, el.id, el.getAttribute("role") ?? "", ...data.map(name => `${name}=${el.getAttribute(name)}`), label ?? ""];
  if (!el.id && !data.length && !label) {
    const parent = el.parentElement;
    parts.push((el.textContent ?? "").trim().slice(0, 40), [...el.classList].join("."), parent ? `${parent.localName}.${parent.className}:${[...parent.children].indexOf(el)}` : "");
  }
  return parts.join("|");
}

function isOpener(opener: Opener | undefined, target: EventTarget | null): boolean {
  if (!opener || !(target instanceof Element)) return false;
  if (opener.el.isConnected) return opener.el.contains(target);
  const control = target.closest(CONTROL);
  return !!control && keyOf(control) === opener.key;
}
const pressesOpener = (layer: Layer, down: EventTarget | null, up: EventTarget | null): boolean => isOpener(layer.opener, down) && isOpener(layer.opener, up);

let unopened = false;
export function pressWithoutOpener(press: () => void): void {
  unopened = true;
  try { press(); } finally { unopened = false; }
}

function noteActivation(event: MouseEvent): void {
  if (unopened) { activation = null; return; }
  const target = event.target instanceof Element ? event.target : null;
  const control = target?.closest(CONTROL);
  if (!target || !control || target.closest(TEXT_ENTRY)) { activation = null; return; }
  const menu = [...layers].reverse().find(layer => layer.anchor && layer.panel()?.contains(target));
  activation = { opener: { el: control, key: keyOf(control) }, via: menu?.opener, at: performance.now() };
}
function openerNow(): Opener | undefined {
  if (!activation || performance.now() - activation.at > ACTIVATION_MS) return undefined;
  return activation.opener.el.isConnected ? activation.opener : activation.via ?? activation.opener;
}
let listening = false;
interface Gesture {
  pointer: number;
  top: Layer;
  down: EventTarget | null;
  swallow: boolean;
  void: boolean;
}
let gesture: Gesture | null = null;
let held: EventTarget | null = null;
let passing = false;
let delivering = false;

function top(visibleOnly = false): { layer: Layer; panel: HTMLElement } | null {
  for (let i = layers.length - 1; i >= 0; i--) {
    const panel = layers[i].panel();
    if (panel?.isConnected && !(visibleOnly && panel.closest("[hidden], [inert]"))) return { layer: layers[i], panel };
  }
  return null;
}
const inside = (layer: Layer, panel: HTMLElement, target: EventTarget | null): boolean =>
  target instanceof Node && ((target instanceof Element && !!target.closest("#window-chrome")) || panel.contains(target) || !!layer.anchor?.contains(target));

function outsideOf(down: EventTarget | null, up: EventTarget | null): { found: { layer: Layer; panel: HTMLElement }[]; stop: { layer: Layer; panel: HTMLElement } | null } {
  const found: { layer: Layer; panel: HTMLElement }[] = [];
  for (let i = layers.length - 1; i >= 0; i--) {
    const panel = layers[i].panel();
    if (!panel?.isConnected) continue;
    if (inside(layers[i], panel, down) || inside(layers[i], panel, up)) return { found, stop: { layer: layers[i], panel } };
    found.push({ layer: layers[i], panel });
  }
  return { found, stop: null };
}

interface Plan {
  close: { layer: Layer; panel: HTMLElement }[];
  scrim: HTMLElement | null;
  onOpener: boolean;
}

function planOf(down: EventTarget | null, up: EventTarget | null, activating = true): Plan {
  const { found: stack, stop } = outsideOf(down, up);
  const modal = stack.findIndex(({ panel }) => isBackdrop(up, panel));
  if (modal === -1) {
    const caption = (target: EventTarget | null): boolean => target instanceof Element && !!target.closest("#window-chrome");
    const toggled = activating && stop && !caption(down) && !caption(up) && !stop.panel.contains(down as Node) && !stop.panel.contains(up as Node) && pressesOpener(stop.layer, down, up) ? [stop] : [];
    const close = [...stack, ...toggled];
    return { close, scrim: null, onOpener: close.some(({ layer }) => pressesOpener(layer, down, up)) };
  }
  return { close: stack.slice(0, Math.max(1, modal)), scrim: up as HTMLElement, onOpener: false };
}

const isBackdrop = (target: EventTarget | null, panel: HTMLElement): target is HTMLElement =>
  target instanceof HTMLElement && target !== document.body && target !== document.documentElement && target.contains(panel);

function elementBeneath(backdrop: HTMLElement, x: number, y: number): Element | null {
  const value = backdrop.style.getPropertyValue("pointer-events"), priority = backdrop.style.getPropertyPriority("pointer-events");
  backdrop.style.setProperty("pointer-events", "none", "important");
  try {
    return typeof document.elementFromPoint === "function" ? document.elementFromPoint(x, y) : null;
  } finally {
    if (value) backdrop.style.setProperty("pointer-events", value, priority); else backdrop.style.removeProperty("pointer-events");
  }
}

const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable=""], [contenteditable="true"]';

function deliverBeneath(backdrop: HTMLElement, x: number, y: number, type: "click" | "contextmenu" = "click", closed: readonly (Opener | undefined)[] = []): boolean {
  if (delivering) return false;
  const below = elementBeneath(backdrop, x, y);
  if (!below || below === document.body || below === document.documentElement || below.closest("[inert]")) return false;
  if (type === "click" && closed.some(opener => isOpener(opener, below))) return false;
  delivering = true;
  try {
    if (type === "click") {
      const focusable = below.closest<HTMLElement>(FOCUSABLE);
      if (focusable && !(focusable as HTMLButtonElement).disabled) focusable.focus({ preventScroll: true });
    }
    below.dispatchEvent(new MouseEvent(type, {
      bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y,
      button: type === "click" ? 0 : 2, detail: type === "click" ? 1 : 0,
    }));
  } finally {
    delivering = false;
  }
  return true;
}

export function closeAndPress(event: MouseEvent, backdrop: HTMLElement, close: () => void, opener?: Element | null): void {
  if (delivering) return;
  passing = true;
  try { close(); } finally { passing = false; }
  if (event.target === backdrop && event.detail !== 0) deliverBeneath(backdrop, event.clientX, event.clientY, "click", [opener ? { el: opener, key: keyOf(opener) } : undefined]);
}

export const pressWentThrough = (): boolean => passing;

function closeAll(stack: { layer: Layer }[]): boolean {
  for (const { layer } of stack) {
    if (!layers.includes(layer)) continue;
    if (!layer.canClose()) return false;
    layer.close();
  }
  return true;
}

function pressedIntoFrame(): void {
  const frame = document.activeElement;
  if (!(frame instanceof HTMLIFrameElement) || !top()) return;
  let under = false;
  try { under = frame.matches(":hover"); } catch { }
  if (!under) return;
  const { found } = outsideOf(frame, frame);
  if (!found.length) return;
  passing = true;
  try { closeAll(found); } finally { passing = false; }
}

function listen(): void {
  if (listening) return;
  listening = true;
  document.addEventListener("pointerdown", (event) => {
    const current = top();
    gesture = event.button === 0 && event.isPrimary !== false && current ? {
      pointer: event.pointerId, top: current.layer, down: event.target, swallow: false, void: false,
    } : null;
    if (!gesture || !current) return;
    const plan = planOf(event.target, event.target);
    if (plan.close.length && (plan.scrim || !plan.close.every(({ layer }) => layer.canClose()))) event.preventDefault();
  }, true);
  document.addEventListener("pointerup", (event) => {
    const press = gesture;
    if (!press || press.void) return;
    if (event.button !== 0 || event.pointerId !== press.pointer) { press.void = true; return; }
    const current = top();
    if (!current || current.layer !== press.top) return;
    const plan = planOf(press.down, event.target);
    if (!plan.close.length) return;
    passing = !plan.scrim;
    let closed: boolean;
    try { closed = closeAll(plan.close); } finally { passing = false; }
    if (!closed || plan.scrim) {
      press.swallow = true;
      event.preventDefault();
      event.stopImmediatePropagation();
    } else if (plan.onOpener) {
      press.swallow = true;
    }
  }, true);
  const cancel = (): void => { if (gesture) gesture.void = true; };
  document.addEventListener("pointercancel", cancel, true);
  window.addEventListener("blur", () => { cancel(); setTimeout(pressedIntoFrame); });
  document.addEventListener("pointerdown", () => { activation = null; held = null; }, true);
  document.addEventListener("keydown", (event) => {
    gesture = null;
    if (!event.repeat) held = null;
    if (event.key !== "Enter" && event.key !== " ") { activation = null; held = null; return; }
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    const plan = planOf(event.target, event.target);
    if (plan.onOpener && !plan.scrim) {
      held = event.target;
      closeAll(plan.close);
    }
  }, true);
  document.addEventListener("keyup", () => setTimeout(() => { held = null; }), true);
  document.addEventListener("click", (event) => {
    if (delivering) { noteActivation(event); return; }
    const press = gesture;
    gesture = null;
    if (event.button !== 0) return;
    if (event.detail !== 0) {
      if (press?.swallow) { event.preventDefault(); event.stopImmediatePropagation(); activation = null; return; }
      noteActivation(event);
      return;
    }
    if (held && event.target instanceof Node && held instanceof Node && held.contains(event.target)) {
      event.preventDefault(); event.stopImmediatePropagation(); activation = null;
      return;
    }
    const plan = planOf(event.target, event.target);
    if (plan.close.length) {
      if (!closeAll(plan.close) || plan.onOpener) { event.preventDefault(); event.stopImmediatePropagation(); activation = null; return; }
    }
    noteActivation(event);
  }, true);
  document.addEventListener("contextmenu", (event) => {
    if (delivering || event.button !== 2) return;
    const plan = planOf(event.target, event.target, false);
    if (!plan.close.length) return;
    passing = !plan.scrim;
    let closed: boolean;
    try { closed = closeAll(plan.close); } finally { passing = false; }
    if (closed && !plan.scrim) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
}

export function registerDismissal(
  panel: HTMLElement | (() => HTMLElement | null), close: () => void,
  canClose: () => boolean = () => true, anchor?: HTMLElement, navigation: LayerNavigation = {},
): () => void {
  listen();
  const layer: Layer = { panel: typeof panel === "function" ? panel : () => panel, close, canClose, anchor, ...navigation, opener: openerNow() };
  layers.push(layer);
  return () => {
    const index = layers.indexOf(layer);
    if (index !== -1) layers.splice(index, 1);
  };
}

export function frameNavigation(event: MessageEvent): NavStep | undefined {
  return frameStep(event, top(true)?.panel ?? document);
}

export const hasOpenLayer = (): boolean => !!top(true) || !!inlineLayer(document);

export function stepOpenLayer(direction: NavStep, since?: number): boolean {
  const current = top(true);
  const inside = inlineLayer(current?.panel ?? document);
  if (!current && inside && since !== undefined && inside.order <= since) return false;
  const layer = inside ?? current?.layer;
  if (layer?.step?.(direction) || !inside && current && !current.layer.canClose()) return true;
  if (direction === "forward") return restoreLayerForward() || !!layer;
  if (inside) closeLayerBack(inside.back, inside);
  else if (current) closeLayerBack(current.layer.back ?? current.layer.close, current.layer);
  return !!layer;
}

if (typeof document !== "undefined") listen();

export const isTopLayer = (panel: HTMLElement | null): boolean => !!panel && top()?.panel === panel;
