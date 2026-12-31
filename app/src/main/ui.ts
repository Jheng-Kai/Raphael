import { pointerMoved } from "./focus-keys";
import { composerEdge, heldWithin } from "./composer-edge";
import { dialogStops } from "./dialog-focus";
import { onLocaleChange, t, translatedMessage } from "./i18n";
import type { LayerNavigation } from "./nav-layers";
import { pressWentThrough, pressWithoutOpener, registerDismissal } from "./dismissals";

import { type Notifier, UNDO_MS } from "./undo";
import { ICON } from "./icon-set";
import { prepareName, prepareQuery, scorePreparedQuery, type PreparedName } from "./find-match";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => ESCAPES[c]);

function faceIdentity(surface: Element): string {
  return surface.querySelector("svg.slime")?.getAttribute("data-slime-member") ?? surface.getAttribute("data-slime-still") ?? "";
}

export function patchHTML(root: Element, html: string): void {
  const triggers = new Map<Element, MenuState>();
  for (let level = menu; level; level = level.parent) {
    if (root.contains(level.anchor)) triggers.set(level.anchor, level);
    if (level.invoker?.matches('[data-k], [aria-haspopup="menu"]') && root.contains(level.invoker)) triggers.set(level.invoker, level);
  }
  const faces = new Map<string, Element[]>(), retained: Element[] = [];
  for (const surface of root.querySelectorAll('.slime-surface[data-slime-reuse]')) {
    const id=`${surface.getAttribute('data-slime-reuse')}|${surface.getAttribute('data-state')}`;
    const matches=faces.get(id) ?? [];matches.push(surface);faces.set(id,matches);
  }
  const starts=/<span class="slime-surface"[^>]*data-slime-reuse="([^"]+)"[^>]*>/g;
  const spans=/<\/?span\b[^>]*>/g;
  let match: RegExpExecArray | null, end=0, compact='';
  while ((match=starts.exec(html))) {
    const id=`${match[1]}|${match[0].match(/data-state="([^"]+)"/)?.[1]}`;
    const surface=faces.get(id)?.shift();if(!surface)continue;
    spans.lastIndex=starts.lastIndex;
    let depth=1, tag:RegExpExecArray|null;
    while(depth && (tag=spans.exec(html)))depth+=tag[0].startsWith('</')?-1:1;
    if(depth)continue;
    compact+=html.slice(end,match.index)+`<span data-patch-slime="${retained.length}"></span>`;
    retained.push(surface);end=spans.lastIndex;starts.lastIndex=end;
  }
  const template = document.createElement("template");
  template.innerHTML = compact+html.slice(end);
  const key = (node: Node): string | null => node instanceof Element
    ? ["data-k", "data-member-item", "data-group", "data-room"].map(name => node.hasAttribute(name) ? `${name}:${node.getAttribute(name)}` : "").find(Boolean) ?? null : null;
  const face = (element: Element): Element | null => element.matches("svg.slime") ? element : element.matches(".slime-surface") ? element.querySelector("svg.slime") : null;
  const walk = (live: Node, next: Node, motion = false): void => {
    const keyed = new Map([...live.childNodes].flatMap(node => key(node) ? [[key(node)!, node] as const] : []));
    let at = live.firstChild;
    for (const fresh of [...next.childNodes]) {
      if (fresh instanceof Element && fresh.hasAttribute('data-patch-slime')) {
        const node=retained[Number(fresh.getAttribute('data-patch-slime'))]!;
        if(node!==at)live.insertBefore(node,at);
        at=node.nextSibling;continue;
      }
      const id = key(fresh);
      let node: Node | null = id ? keyed.get(id) ?? null : at && !key(at) ? at : null;
      if (!node || node.nodeType !== fresh.nodeType || (node instanceof Element && fresh instanceof Element && (node.tagName !== fresh.tagName || node.namespaceURI !== fresh.namespaceURI))) {
        node = fresh;
        if(node instanceof Element)for(const placeholder of node.querySelectorAll('[data-patch-slime]'))placeholder.replaceWith(retained[Number(placeholder.getAttribute('data-patch-slime'))]!);
        live.insertBefore(node, at);
      } else {
        if (node !== at) live.insertBefore(node, at);
        if (node instanceof Element && fresh instanceof Element && node.matches(".slime-surface") && fresh.matches(".slime-surface") && faceIdentity(node) !== faceIdentity(fresh)) {
          live.replaceChild(fresh, node);
          at = fresh.nextSibling;
          continue;
        }
        if (node instanceof Element && fresh instanceof Element) {
          const oldFace = face(node), nextFace = face(fresh);
          const sameDrawing = node.matches('.slime-surface[data-slime-drawing]') && node.getAttribute('data-slime-drawing') === fresh.getAttribute('data-slime-drawing') && (oldFace as SVGElement | null)?.style.getPropertyValue('--slime-color') === (nextFace as SVGElement | null)?.style.getPropertyValue('--slime-color');
          const keepMotion = oldFace && nextFace ? oldFace.getAttribute("data-slime-member") === nextFace.getAttribute("data-slime-member") && oldFace.getAttribute("data-state") === nextFace.getAttribute("data-state") : motion;
          if (keepMotion) {
            if (oldFace && nextFace) {
              const before = (node as HTMLElement | SVGElement).style, after = (fresh as HTMLElement | SVGElement).style;
              for (const name of ["--slime-delay", "--slime-since"]) {
                const value = before.getPropertyValue(name);
                if (value) after.setProperty(name, value); else after.removeProperty(name);
              }
              if (before.cssText === after.cssText && node.hasAttribute("style")) fresh.setAttribute("style", node.getAttribute("style")!);
            }
            for (const name of ["is-delighted", "slime-in-between"]) if (node.classList.contains(name)) fresh.classList.add(name);
            if (node.hasAttribute("data-moved")) fresh.setAttribute("data-moved", node.getAttribute("data-moved")!);
            if (node.getAttribute("style") === "" && !fresh.hasAttribute("style")) fresh.setAttribute("style", "");
          }
          const level = triggers.get(node);
          if (level && node.getAttribute("aria-controls") === level.el.id) {
            fresh.setAttribute("aria-expanded", "true");
            fresh.setAttribute("aria-controls", level.el.id);
          }
          for (const attr of [...node.attributes]) if (!fresh.hasAttribute(attr.name)) node.removeAttribute(attr.name);
          for (const attr of [...fresh.attributes]) if (node.getAttribute(attr.name) !== attr.value) node.setAttribute(attr.name, attr.value);
          if (!(keepMotion && sameDrawing)) walk(node, fresh, !!keepMotion);
        } else if (node.nodeValue !== fresh.nodeValue) node.nodeValue = fresh.nodeValue;
      }
      at = node.nextSibling;
    }
    while (at) { const next = at.nextSibling; live.removeChild(at); at = next; }
  };
  walk(root, template.content);
  for (const [trigger, level] of triggers) {
    if (root.contains(trigger)) continue;
    const id = trigger.getAttribute("data-k");
    const next = id && root.querySelector<HTMLElement>(`[data-k="${CSS.escape(id)}"]`);
    if (!next) { closeMenu(); break; }
    if (level.anchor === trigger) level.anchor = next;
    if (level.invoker === trigger) level.invoker = next;
    if (level.at?.invoker === trigger) level.at.invoker = next;
    if (trigger.getAttribute("aria-controls") === level.el.id) {
      next.setAttribute("aria-expanded", "true");
      next.setAttribute("aria-controls", level.el.id);
    }
  }
}

export type IconName = keyof typeof ICON;

export const ico = (name: IconName): string =>
  `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICON[name]}</svg>`;

export const dotted = (text: string): string => text.replace(/ · /g, " ·\u00a0");

export function row(t: string, d = "", ctl = "", o: { cls?: string; attrs?: string; lead?: string } = {}): string {
  return (
    `<div class="row${o.cls ? " " + o.cls : ""}"${o.attrs ?? ""}>` +
    (o.lead ?? "") +
    `<div class="lbl"><div class="t">${t}</div>${d ? `<div class="d">${dotted(d)}</div>` : ""}</div>` +
    (ctl ? `<div class="ctl">${ctl}</div>` : "") +
    `</div>`
  );
}

const sectionHead = (title: string, tool: string): string => {
  const heading = title ? `<h2>${esc(title)}</h2>` : "";
  return tool ? `<div class="sgroup-head">${heading}${tool}</div>` : heading;
};

export const settingsSection = (title: string, rows: string[], foot = "", attrs = "", tool = ""): string =>
  `<section class="sgroup"${attrs}>${sectionHead(title, tool)}<div class="slist">${rows.join("")}</div>` +
  (foot ? `<p class="foot">${foot}</p>` : "") +
  `</section>`;

export const note = (html: string, attrs = ""): string => `<div class="note"${attrs}>${html}</div>`;

export function group(rows: string[], foot = ""): string {
  return `<section class="group"><div class="list">${rows.join("")}</div>${foot ? `<p class="foot">${foot}</p>` : ""}</section>`;
}

export const tg = (on: boolean, label: string, attrs = ""): string =>
  `<button type="button" class="tg" role="switch" aria-checked="${on}" aria-label="${esc(label)}"${attrs}></button>`;

export interface Choice {
  value: string;
  label: string;
  group?: string;
  source?: string;
  aliases?: readonly string[];
  short?: string;
  title?: string;
  detail?: string;
  desc?: string;
  tag?: string;
  trail?: string;
  lead?: string;
  ownerData?: boolean;
  secondary?: { label: string; icon: IconName; run(): void };
}

export const selText = (choice: Choice | undefined, current: string): { shown: string; full: string } => ({
  shown: choice?.short ?? choice?.label ?? current,
  full: choice?.title ?? choice?.label ?? current,
});

export function setSelection(button: HTMLElement, options: Choice[], current: string, label = button.getAttribute("aria-label")): void {
  const { shown, full } = selText(options.find(option => option.value === current), current);
  button.querySelector("span")!.textContent = shown;
  button.title = full;
  if (label !== null) button.setAttribute("aria-label", label);
}

export function sel(options: Choice[], current: string, label: string, attrs = ""): string {
  const { shown, full } = selText(options.find((o) => o.value === current), current);
  return (
    `<button type="button" class="sel" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(label)}" title="${esc(full)}"${attrs}>` +
    `<span>${esc(shown)}</span>${ico("down")}</button>`
  );
}

export function tabTarget(event: KeyboardEvent, root: HTMLElement): HTMLElement | undefined {
  if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
  const items = [...root.querySelectorAll<HTMLElement>('[role="tab"]')], at = items.indexOf(event.target as HTMLElement);
  if (at < 0) return;
  const next = { ArrowRight: (at + 1) % items.length, ArrowLeft: (at + items.length - 1) % items.length, Home: 0, End: items.length - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  event.stopPropagation();
  return items[next];
}

export interface TabItem {
  id: string;
  label: string;
  count?: number | string;
  attrs?: string;
}

export function tabs(items: TabItem[], selected: string, o: { label: string; kind: "nav" | "filter"; fill?: boolean; plain?: boolean; className?: string; attrs?: string }): string {
  const nav = o.kind === "nav";
  const one = (it: TabItem): string => {
    const on = it.id === selected;
    const state = nav ? `role="tab" aria-selected="${on}"` : `aria-pressed="${on}"`;
    const shown = typeof it.count === "string" ? it.count !== "" : it.count !== undefined && (it.count > 0 || o.plain);
    const n = shown ? `<span class="n">${esc(it.count)}</span>` : "";
    const label = nav ? esc(it.label) : `<span class="tab-label" data-label="${esc(it.label)}"><span>${esc(it.label)}</span></span>`;
    return `<button type="button" class="tab" ${state}${it.attrs ?? ""}>${label}${n}</button>`;
  };
  const cls = nav ? `tabs ${o.plain ? "plain" : "switch"}${o.fill ? " fill" : ""}` : "tabs seg";
  return `<div class="${cls}${o.className ? ` ${o.className}` : ""}" role="${nav ? "tablist" : "group"}" aria-label="${esc(o.label)}"${o.attrs ?? ""}>${items.map(one).join("")}</div>`;
}

export function centrePlaceholder(input: HTMLInputElement): void {
  const style = getComputedStyle(input);
  const probe = document.createElement("span");
  probe.textContent = input.placeholder;
  probe.style.cssText = "position:absolute;visibility:hidden;white-space:pre";
  probe.style.font = style.font;
  probe.style.letterSpacing = style.letterSpacing;
  document.body.append(probe);
  input.style.setProperty("--ph-half", `${probe.getBoundingClientRect().width / 2}px`);
  probe.remove();
  input.classList.add("field-centred");
}

export const btn = (label: string, kind = "", attrs = ""): string =>
  `<button type="button" class="btn${kind ? " " + kind : ""}"${attrs}>${label}</button>`;

interface ActionButton {
  label: string;
  attrs?: string;
  kind?: "sm";
  danger?: boolean;
}

export interface ActionRowOptions {
  primary?: ActionButton;
  secondary?: string;
  destructive?: ActionButton;
  cls?: string;
  sticky?: boolean;
}

export function actionRow(o: ActionRowOptions): string {
  const button = (b: ActionButton, kind = ""): string => btn(b.label, [kind, b.kind, b.danger ? "danger" : ""].filter(Boolean).join(" "), b.attrs);
  return `<div class="action-row${o.cls ? ` ${o.cls}` : ""}${o.sticky ? " is-sticky" : ""}">` +
    (o.destructive ? `<span class="action-destructive">${button({ ...o.destructive, danger: true })}</span>` : "") +
    (o.secondary ?? "") + (o.primary ? button(o.primary, "pri") : "") + `</div>`;
}

export const iconButton = (name: IconName, label: string, attrs = "", cls = "", options: { danger?: boolean } = {}): string =>
  `<button type="button" class="btn icon${options.danger ? " danger" : ""}${cls ? " " + cls : ""}" aria-label="${esc(label)}" title="${esc(label)}"${attrs}${name === "more" ? " data-overflow" : ""}>${ico(name)}</button>`;

export const revealButton = (disabled = false): string => iconButton("eye", t("vault.showValue"), ` data-reveal aria-pressed="false"${disabled ? " disabled" : ""}`, "field-eye");

export function setFieldDisabled(input: HTMLInputElement, disabled: boolean): void {
  input.disabled = disabled;
  const reveal = input.parentElement?.querySelector<HTMLButtonElement>("[data-reveal]");
  if (reveal) reveal.disabled = disabled;
}

if (typeof document !== "undefined") document.addEventListener("mousedown", event => {
  if (event.target instanceof Element && event.target.closest("[data-reveal]")) event.preventDefault();
});

if (typeof document !== "undefined") document.addEventListener("click", event => {
  const button = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-reveal]") : null;
  const input = button?.parentElement?.querySelector("input");
  if (!button || !input || input.disabled || button.matches(":disabled")) return;
  const shown = input.type === "password", label = t(shown ? "vault.hideValue" : "vault.showValue");
  input.type = shown ? "text" : "password";
  button.setAttribute("aria-pressed", String(shown));
  button.setAttribute("aria-label", label); button.setAttribute("title", label);
  button.innerHTML = ico(shown ? "eyeOff" : "eye");
});

export const backButton = (label: string, attrs = "", cls = ""): string =>
  iconButton("left", label, ' data-nav-back' + attrs, "back-button" + (cls ? " " + cls : ""));

export const headerCloseButton = (label: string, attrs = "", cls = ""): string =>
  iconButton("x", label, attrs, "close-button" + (cls ? " " + cls : ""));

export const pageBar = (back: string, title: string, actions = "", attrs = ""): string =>
  `<header class="page-bar"${attrs}>${back}<div class="page-bar-t">${title}</div>` +
  `${actions ? `<div class="page-bar-act">${actions}</div>` : ""}</header>`;

export const sendGlyph = (): string => `<svg class="cmp-plane" viewBox="-2 0 24 24" aria-hidden="true"><path d="M3.4 20.4 20.85 12.92a1 1 0 0 0 0-1.84L3.4 3.6a1 1 0 0 0-1.39.91L2 9.12c0 .5.37.93.87.99L17 12 2.87 13.88c-.5.07-.87.5-.87 1l.01 4.61c0 .71.73 1.2 1.39.91Z"/></svg>`;

export const iconBtn = (name: IconName, label: string, attrs = "", cls = "", options: { danger?: boolean } = {}): string => iconButton(name, label, attrs, `row${cls ? " " + cls : ""}`, options);

export const keys = (labels: string[]): string =>
  `<span class="keys">${labels.map((k) => `<kbd>${esc(k)}</kbd>`).join("<span>+</span>")}</span>`;

export const st = (kind: "ok" | "warn" | "err" | "idle", text: string): string =>
  `<span class="st${kind === "warn" || kind === "err" ? " " + kind : ""}"><span class="dot ${kind}"></span>${esc(text)}</span>`;

const METER_SEGMENTS = 14;

export const meter = (segments = METER_SEGMENTS): string =>
  `<span class="meter" aria-hidden="true">${"<i></i>".repeat(segments)}</span>`;

export function setMeter(el: Element | null, level: number): void {
  if (!el) return;
  const segments = el.querySelectorAll("i");
  const lit = Math.round(Math.max(0, Math.min(1, level * 1.05)) * segments.length);
  segments.forEach((segment, k) => segment.classList.toggle("on", k < lit));
}

export interface FieldOptions {
  w?: number;
  icon?: IconName;
  pre?: string;
  id?: string;
  label?: string;
  num?: boolean;
  type?: "text" | "password";
  invalid?: boolean;
  disabled?: boolean;
  max?: number;
  end?: string;
}

export function clearFieldError(field: HTMLElement, notice?: Element | null | string): void {
  if (typeof notice === "string") {
    const next = field.closest(notice)?.nextElementSibling;
    notice = next?.matches(".note[role=alert]") ? next : null;
  }
  field.removeAttribute("aria-invalid");
  field.closest(".field")?.removeAttribute("data-invalid");
  if (notice?.id) describeTip(field, notice.id, false);
  notice?.remove();
}

export function fieldHTML(placeholder: string, value = "", o: FieldOptions = {}): string {
  return (
    `<label class="field${o.icon === "search" ? " search" : ""}"${o.w ? ` style="width:${o.w}px"` : ""}${o.invalid ? " data-invalid" : ""}>` +
    (o.icon ? ico(o.icon) : "") +
    (o.pre ? `<span class="pre">${esc(o.pre)}</span>` : "") +
    `<input ${o.id ? `id="${o.id}" ` : ""}type="${o.type ?? "text"}" value="${esc(value)}" placeholder="${esc(placeholder)}" ` +
    `aria-label="${esc(o.label ?? placeholder)}"${o.num ? ' inputmode="decimal"' : ""}${o.invalid ? ' aria-invalid="true"' : ""} ` +
    `autocomplete="off" spellcheck="false"${o.max ? ` maxlength="${o.max}"` : ""}${o.disabled ? " disabled" : ""}>${o.type === "password" ? revealButton(o.disabled) : ""}${o.end ?? ""}</label>`
  );
}

export const line = (text: string): string => `<div class="line"><div class="sub-line">${esc(text)}</div></div>`;

export const reducedMotion = (): boolean =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

export function leave(el: HTMLElement | null, ms: number, done: () => void): () => void {
  if (!el || reducedMotion()) {
    done();
    return () => {};
  }
  el.classList.add("leaving");
  const timer = setTimeout(() => {
    el.classList.remove("leaving");
    done();
  }, ms);
  return () => {
    clearTimeout(timer);
    el.classList.remove("leaving");
  };
}

export function replay(el: HTMLElement, cls: string): void {
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}

const coveredLists = new WeakMap<HTMLElement, Set<string>>();

export function swapHTML(host: HTMLElement, html: string): void {
  const keys = (attr: string): Set<string> =>
    new Set(Array.from(host.querySelectorAll<HTMLElement>(`[${attr}]`), (node) => node.getAttribute(attr) ?? ""));
  const shown = keys("data-stagger");
  const lists = new Set([...shown, ...(coveredLists.get(host) ?? [])]);
  const dialogs = keys("data-dialog");
  const switches = new Map(Array.from(host.querySelectorAll<HTMLElement>(".tg"), (s) => [s.getAttribute("aria-label") ?? "", s.getAttribute("aria-checked")]));
  host.innerHTML = html;
  if (host.querySelector("[data-tab-page]")) coveredLists.set(host, lists);
  else coveredLists.delete(host);
  for (const [attr, seen] of [["data-stagger", lists], ["data-dialog", dialogs]] as const) {
    host.querySelectorAll<HTMLElement>(`[${attr}]`).forEach((node) => {
      if (seen.has(node.getAttribute(attr) ?? "")) node.classList.add("again");
    });
  }
  host.querySelectorAll<HTMLElement>(".tg").forEach((s) => {
    const before = switches.get(s.getAttribute("aria-label") ?? "");
    if (before === undefined || before === s.getAttribute("aria-checked")) return;
    s.classList.add("flip");
    s.closest(".row, .cs-item")?.classList.add("tinted");
  });
}

interface MenuState {
  el: HTMLElement; anchor: HTMLElement; rect: DOMRect; stopOutside(): void;
  onKey?: (e: KeyboardEvent) => boolean; onClose?: () => void;
  parent: MenuState | null; placement?: "beside" | "start" | "below" | "pointer" | "above" | "center" | "right" | "middle"; anchorRect?: () => DOMRect;
  at?: PointerAt;
  invoker?: HTMLElement;
  stopHover?: () => void;
  refreshHover?: () => void;
  completion?: (choices: Choice[], pick: (value: string) => void, anchorRect?: () => DOMRect) => void;
  completionRect?: DOMRect;
}
let menu: MenuState | null = null;
let menuListening = false;
let heldMenu: MenuState | null = null;
let activeTip: (() => void) | null = null;

export function dismissTip(): void {
  activeTip?.();
}

export function claimTip(hide: () => void, owner: Element | null = null, replace = true): boolean {
  if ((!replace && activeTip) || toaster.visible || (menu?.el.isConnected && !insideMenus(owner))) return false;
  if (activeTip !== hide) { dismissTip(); activeTip = hide; }
  return true;
}

export function describeTip(owner: Element, id: string, visible: boolean): void {
  const names = new Set(owner.getAttribute("aria-describedby")?.match(/\S+/g));
  if (visible) names.add(id);
  else names.delete(id);
  if (names.size) owner.setAttribute("aria-describedby", [...names].join(" "));
  else owner.removeAttribute("aria-describedby");
}

export function releaseTip(hide: () => void): void {
  if (activeTip === hide) activeTip = null;
}

interface PointerAt { x: number; y: number; until: number; invoker?: HTMLElement; returnTo?: () => HTMLElement | undefined }
const pointedAt = new WeakMap<HTMLElement, PointerAt>();
const POINTED_GRACE_MS = 1500;

export function pointMenu(anchor: HTMLElement, at?: Omit<PointerAt, "until">): void {
  if (at) pointedAt.set(anchor, { ...at, until: performance.now() + POINTED_GRACE_MS });
  else pointedAt.delete(anchor);
}

let overflowInvoker: HTMLElement | undefined;
export function pressOverflow(button: HTMLElement, at?: { x: number; y: number }, invoker?: HTMLElement): void {
  if (!menu?.el.contains(button)) closeMenu();
  pointMenu(button, at && { ...at, invoker });
  overflowInvoker = invoker;
  try { pressWithoutOpener(() => button.click()); }
  finally { overflowInvoker = undefined; }
}

export function closeMenu(): void {
  if (heldMenu) return;
  while (menu) closeMenuLevel();
}

export function holdMenuOpen(): () => void {
  heldMenu = menu;
  return () => { heldMenu = null; };
}

export function closeSubmenus(): void {
  while (menu?.parent) closeMenuLevel();
}
onLocaleChange(closeMenu);

function closeMenuLevel(): void {
  if (!menu) return;
  dismissTip();
  const closing = menu;
  menu = closing.parent;
  closing.stopOutside();
  closing.stopHover?.();
  closing.anchor.setAttribute("aria-expanded", "false");
  closing.anchor.removeAttribute("aria-controls");
  if (closing.invoker?.getAttribute("aria-haspopup") === "menu") {
    closing.invoker.setAttribute("aria-expanded", "false");
    closing.invoker.removeAttribute("aria-controls");
  }
  closing.el.remove();
  if (closing.at) closing.at.until = performance.now() + POINTED_GRACE_MS;
  closing.onClose?.();
}

const menuItems = (el: HTMLElement): HTMLButtonElement[] =>
  Array.from(el.querySelectorAll<HTMLButtonElement>("button")).filter((b) => !b.disabled && b.offsetParent !== null && !b.closest("[inert]"));

const MENU_LEAVE_MS = 700;

function insideMenus(target: EventTarget | null): boolean {
  if (target instanceof Node) {
    for (let current = menu; current; current = current.parent) if (current.el.contains(target)) return true;
  }
  return false;
}

function listenForMenuEvents(): void {
  if (menuListening) return;
  menuListening = true;
  document.addEventListener("keydown", (e) => {
    if (!menu || heldMenu || e.isComposing || e.keyCode === 229) return;
    const target = e.target === document ? document.activeElement : e.target;
    if (["PageDown", "PageUp", "Home", "End", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", " "].includes(e.key) && !insideMenus(target) &&
      !(target instanceof Element && target.closest('input, textarea, [contenteditable="true"]'))) {
      closeMenu();
      return;
    }
    if ((e.key === "Home" || e.key === "End") && target instanceof Element &&
        target.closest('input, textarea, [contenteditable="true"]')) return;
    if (target instanceof Element && target.tagName === "INPUT" && target.getAttribute("type") === "range" &&
        ["ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp", "Home", "End", "PageUp", "PageDown"].includes(e.key)) return;
    if (menu.onKey?.(e)) {
      e.preventDefault();
      return;
    }
    if (menu.parent && (e.key === "Escape" || e.key === "ArrowLeft")) {
      e.preventDefault();
      const anchor = menu.anchor;
      closeMenuLevel(); anchor.focus({ preventScroll: true });
      return;
    }
    if (e.key === "Tab" && menu.el.getAttribute("role") === "dialog") {
      const stops = dialogStops(menu.el);
      const at = stops.indexOf(document.activeElement as HTMLElement), next = at + (e.shiftKey ? -1 : 1);
      if (at !== -1 && next >= 0 && next < stops.length) return;
    }
    if (e.key === "Escape" || e.key === "Tab") {
      if (e.key === "Escape") e.preventDefault();
      const anchor = menuRootAnchor() ?? menu.anchor;
      closeMenu();
      anchor.focus({ preventScroll: true });
      return;
    }
    if (e.key === "ArrowRight" && (document.activeElement as HTMLElement | null)?.getAttribute("aria-haspopup") === "menu") {
      e.preventDefault(); (document.activeElement as HTMLElement).click(); return;
    }
    if (!e.defaultPrevented && !e.ctrlKey && !e.metaKey && !e.altKey && /^\p{L}$/u.test(e.key) &&
        menu.el.getAttribute("role") === "menu" && insideMenus(target) &&
        !menu.el.querySelector('input, textarea, [contenteditable="true"]')) {
      const items = menuItems(menu.el), start = items.indexOf(document.activeElement as HTMLButtonElement);
      const letter = e.key.toLocaleLowerCase();
      for (let step = 1; step <= items.length; step++) {
        const item = items[(start + step) % items.length];
        if (item.getAttribute("aria-disabled") === "true") continue;
        const name = item.querySelector(".mt")?.textContent || item.getAttribute("aria-label") || item.textContent;
        if (name?.trimStart().toLocaleLowerCase().startsWith(letter)) {
          e.preventDefault();
          item.focus();
          return;
        }
      }
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const items = menuItems(menu.el);
    if (items.length === 0) return;
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      items[(i + 1) % items.length].focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      items[i < 0 ? items.length - 1 : (i - 1 + items.length) % items.length].focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      items[0].focus();
    } else if (e.key === "End") {
      e.preventDefault();
      items[items.length - 1].focus();
    }
  });
  let leaving: ReturnType<typeof setTimeout> | undefined;
  window.addEventListener("blur", () => {
    clearTimeout(leaving);
    leaving = setTimeout(() => { if (!document.hasFocus()) closeMenu(); }, MENU_LEAVE_MS);
  });
  window.addEventListener("resize", closeMenu);
  document.addEventListener("click", (e) => {
    if (e.isTrusted && e.target instanceof Element) { const more = e.target.closest<HTMLElement>("[data-overflow]"); if (more) pointedAt.delete(more); }
  }, true);
  for (const type of ["wheel", "touchmove"]) document.addEventListener(type, e => {
    if (menu && !insideMenus(e.target)) closeMenu();
  }, { capture: true, passive: true });
  document.addEventListener(
    "scroll",
    (e) => {
      if (menu?.anchorRect && !menu.at && !insideMenus(e.target)) placeMenu();
    },
    true,
  );
}

export function menuIsOpenFor(anchor: HTMLElement): boolean {
  for (let level = menu; level; level = level.parent) if (level.anchor === anchor) return true;
  return false;
}

export function openMenuOnArrow(e: KeyboardEvent): boolean {
  if (e.defaultPrevented || (e.key !== "ArrowDown" && e.key !== "ArrowUp") || !(e.target instanceof Element)) return false;
  const anchor = e.target.closest<HTMLButtonElement>(".sel");
  if (!anchor || anchor.disabled || menuIsOpenFor(anchor)) return false;
  e.preventDefault();
  e.stopImmediatePropagation();
  anchor.click();
  if (menu?.anchor === anchor) {
    const items = menuItems(menu.el);
    (e.key === "ArrowUp" ? items[items.length - 1] : items[0])?.focus();
  }
  return true;
}

const pointRect = (at: PointerAt): DOMRect => new DOMRect(at.x, at.y, 0, 0);

export function menuPlacement(
  anchor: Pick<DOMRect, "top" | "bottom" | "right"> & Partial<Pick<DOMRect, "left">>,
  size: { width: number; height: number },
  viewport: { width: number; height: number; headerBottom: number },
  alignment: "end" | "start" | "below" | "pointer" | "above" | "center" | "right" | "middle" = "end",
): { left: number; top: number; maxHeight: number } {
  const upper = viewport.headerBottom + 8;
  const lower = Math.max(upper, viewport.height - 8);
  if (alignment === "middle") {
    const room = Math.max(0, lower - upper), height = Math.min(size.height, room);
    return { left: Math.max(8, Math.min((viewport.width - size.width) / 2, viewport.width - size.width - 8)), top: Math.max(upper, Math.min((viewport.height - height) / 2, lower - height)), maxHeight: room };
  }
  if (alignment === "pointer") {
    const floor = Math.max(upper, viewport.height - 12), room = floor - upper;
    return { left: Math.max(8, Math.min((anchor.left ?? anchor.right) + 2, viewport.width - size.width - 8)), top: Math.max(upper, Math.min(anchor.top - 4, floor - Math.min(size.height, room))), maxHeight: room };
  }
  if (alignment === "right") {
    const room = Math.max(0, lower - upper), height = Math.min(size.height, room);
    return { left: Math.max(8, Math.min(anchor.right + 8, viewport.width - size.width - 8)), top: Math.max(upper, Math.min(anchor.bottom - height, lower - height)), maxHeight: room };
  }
  const belowTop = Math.max(upper, Math.min(anchor.bottom + 4, lower));
  const aboveBottom = Math.min(lower, Math.max(upper, anchor.top - 4));
  const below = lower - belowTop;
  const above = aboveBottom - upper;
  const useBelow = alignment === "start" || alignment === "above"
    ? !(size.height <= above || (size.height > below && above >= below))
    : size.height <= below || (size.height > above && below >= above);
  const maxHeight = useBelow ? below : above;
  return {
    left: Math.max(8, Math.min(alignment === "center" ? ((anchor.left ?? anchor.right) + anchor.right - size.width) / 2 : alignment === "end" || alignment === "above" ? anchor.right - size.width : anchor.left ?? anchor.right, viewport.width - size.width - 8)),
    top: useBelow ? belowTop : aboveBottom - Math.min(size.height, maxHeight),
    maxHeight,
  };
}

export function submenuPlacement(
  anchor: Pick<DOMRect, "top" | "left" | "right">,
  size: { width: number; height: number },
  viewport: { width: number; height: number; headerBottom: number },
): { left: number; top: number; maxHeight: number } {
  const upper = viewport.headerBottom + 8, lower = Math.max(upper, viewport.height - 12);
  const right = anchor.right + 4;
  return {
    left: Math.max(8, Math.min(right + size.width <= viewport.width - 8 ? right : anchor.left - 4 - size.width, viewport.width - size.width - 8)),
    top: Math.max(upper, Math.min(anchor.top, lower - Math.min(size.height, lower - upper))),
    maxHeight: lower - upper,
  };
}

export function placeMenu(reuseCompletionAnchor = false): void {
  if (!menu) return;
  const { el, anchor } = menu;
  const r = (reuseCompletionAnchor ? menu.completionRect : undefined) ?? menu.anchorRect?.() ?? menu.rect;
  const edge = el.clientLeft || 0;
  if (menu.completion) {
    menu.completionRect = r;
    const style = getComputedStyle(el);
    const token = (name: string, fallback: number): number => parseFloat(style.getPropertyValue(name)) || fallback;
    const headerBottom = token("--window-controls-height", 32);
    const pad = token("--menu-pad", 6), gap = token("--menu-gap", 2), row = token("--h-menu", 32);
    const cap = el.classList.contains("described") ? pad * 2 + (token("--h-row", 48) + gap) * 7 - gap : pad + (row + gap) * 7 + row / 2;
    const height = Math.min(cap, el.scrollHeight) + edge * 2;
    const box = menuPlacement(r, { width: el.offsetWidth, height }, { width: innerWidth, height: innerHeight, headerBottom }, menu.placement === "start" ? "start" : "end");
    el.style.maxHeight = `${Math.min(cap + edge * 2, box.maxHeight)}px`;
    el.style.left = `${box.left}px`;
    el.style.top = `${box.top}px`;
    return;
  }
  const headerBottom = document.getElementById("window-chrome")?.getBoundingClientRect().bottom ?? 0;
  if (anchor.classList?.contains("sel")) el.style.setProperty("--menu-from", `${Math.round(r.width)}px`);
  const room = Math.max(0, innerHeight - headerBottom - 16);
  el.style.maxHeight = "";
  const cap = el.classList?.contains("menu-scroll") ? Math.min(room, parseFloat(getComputedStyle(el).maxHeight) || room) : room;
  el.style.maxHeight = `${cap}px`;
  const drawn = typeof getComputedStyle === "function" ? parseFloat(getComputedStyle(el).width) : 0;
  const size = { width: (drawn || el.offsetWidth) - edge * 2, height: el.offsetHeight - edge * 2 }, viewport = { width: innerWidth, height: innerHeight, headerBottom };
  const first = menu.placement === "beside" ? el.querySelector<HTMLElement>("button, [data-menu-row]") : null;
  const inset = first ? first.getBoundingClientRect().top - el.getBoundingClientRect().top - edge : 0;
  const placement = menu.placement === "beside" ? submenuPlacement({ left: r.left + edge, right: r.right - edge, top: r.top - inset }, size, viewport) : menuPlacement(r, size, viewport, menu.placement === "start" || menu.placement === "below" || menu.placement === "pointer" || menu.placement === "above" || menu.placement === "center" || menu.placement === "right" || menu.placement === "middle" ? menu.placement : "end");
  if (cap < room) placement.maxHeight = Math.min(placement.maxHeight, cap - edge * 2);
  el.style.maxHeight = `${placement.maxHeight + edge * 2}px`;
  const left = placement.left - edge;
  el.style.left = `${menu.placement === "beside" || menu.placement === "pointer" ? left : heldWithin(anchor, left, size.width + 2 * edge)}px`;
  el.style.top = `${placement.top - edge}px`;
  if (el.querySelector(".lang-variant-sel")) {
    const width = Math.min(parseFloat(getComputedStyle(el).getPropertyValue("--variants-w")) || 0, viewport.width - 24);
    const opened = submenuPlacement({ left: placement.left, right: placement.left + size.width, top: placement.top }, { width, height: 0 }, viewport);
    el.dataset.opens = opened.left >= placement.left + size.width ? "right" : "left";
  }
}

interface MenuPoint { x: number; y: number }

export function submenuCorridor(origin: MenuPoint, point: MenuPoint, box: Pick<DOMRect, "left" | "right" | "top" | "bottom">): boolean {
  const edge = origin.x < box.left ? box.left : box.right;
  const ratio = (point.x - origin.x) / (edge - origin.x);
  return ratio > 0 && ratio <= 1 && point.y >= origin.y + (box.top - 8 - origin.y) * ratio &&
    point.y <= origin.y + (box.bottom + 8 - origin.y) * ratio;
}

export function refreshSubmenuHover(root: HTMLElement): void {
  if (menu?.el === root) menu.refreshHover?.();
}

function listenForSubmenus(state: MenuState): void {
  if (state.el.getAttribute("role") !== "menu" && !state.el.querySelector('[aria-haspopup="menu"]')) return;
  let timer: ReturnType<typeof setTimeout> | undefined, pending: HTMLElement | null = null;
  let origin: MenuPoint | undefined;
  const cancel = (): void => { clearTimeout(timer); timer = undefined; pending = null; };
  const childOf = (): MenuState | null => {
    let child = menu;
    while (child && child.parent !== state) child = child.parent;
    return child;
  };
  const closeChild = (): void => { while (!heldMenu && menu && menu !== state && childOf()) closeMenuLevel(); };
  const hover = (target: Element, point: MenuPoint): void => {
    if (heldMenu || !state.el.isConnected) return;
    const child = childOf(), inChild = child && child.el.contains(target);
    const row = target.closest<HTMLElement>('button[role="menuitem"], button[role="menuitemradio"]');
    if (inChild) { cancel(); return; }
    if (row && state.el.contains(row)) {
      if (child?.anchor === row) { cancel(); origin = point; return; }
      if (child && origin && submenuCorridor(origin, point, child.el.getBoundingClientRect())) return;
      if (pending === row) return;
      cancel();
      const switching = !!child;
      closeChild();
      if (row.getAttribute("aria-haspopup") !== "menu") return;
      origin = point; pending = row;
      const open = (): void => {
        pending = null; timer = undefined;
        if (heldMenu || !row.isConnected || !state.el.isConnected || childOf()?.anchor === row) return;
        const focus = document.activeElement as HTMLElement | null;
        row.click();
        focus?.focus({ preventScroll: true });
      };
      if (switching) open(); else timer = setTimeout(open, 120);
      return;
    }
    if (state.el.contains(target)) { cancel(); return; }
    if (timer && pending === null) return;
    cancel();
    if (child) timer = setTimeout(() => { closeChild(); cancel(); }, 250);
  };
  const clear = (): void => { state.refreshHover = undefined; cancel(); };
  const move = (event: PointerEvent): void => {
    const target = event.target;
    if (!(target instanceof Element) || event.pointerType === "touch") { clear(); return; }
    const point = { x: event.clientX, y: event.clientY };
    state.refreshHover = state.el.contains(target) ? () => hover(target, point) : undefined;
    hover(target, point);
  };
  const scroll = (event: Event): void => {
    clear();
    const child = childOf();
    if (!child || !(event.target instanceof Element) || !event.target.contains(child.anchor)) return;
    const restore = !state.el.contains(document.activeElement) && insideMenus(document.activeElement);
    closeChild();
    if (restore) child.anchor.focus({ preventScroll: true });
  };
  const lifetime = new AbortController(), { signal } = lifetime;
  state.el.addEventListener("scroll", scroll, { capture: true, signal });
  state.el.addEventListener("pointerleave", clear, { signal });
  document.addEventListener("keydown", clear, { capture: true, signal });
  document.addEventListener("pointermove", move, { signal });
  state.stopHover = () => { clear(); lifetime.abort(); };
}

export interface PopoverOptions {
  navigation?: LayerNavigation;
  placement?: "beside" | "start" | "below" | "above" | "center" | "right" | "middle";
  anchorRect?: () => DOMRect;
  onClose?: () => void;
  deferPlacement?: boolean;
  className: string;
  role: string;
  label?: string;
  onKey?: (e: KeyboardEvent) => boolean;
}

export function openPopover(anchor: HTMLElement, html: string, o: PopoverOptions): HTMLElement {
  listenForMenuEvents();
  const pointed = o.anchorRect || o.placement === "beside" || o.placement === "middle" ? undefined : pointedAt.get(anchor);
  const at = pointed && pointed.until > performance.now() ? pointed : undefined;
  let parent: MenuState | null = null;
  if (o.placement === "beside") for (let current = menu; current; current = current.parent) if (current.el.contains(anchor)) { parent = current; break; }
  const rowRect = anchor.getBoundingClientRect();
  const parentRect = parent?.el.getBoundingClientRect();
  const sameAnchor = menu && (menu.anchor === anchor || (!menu.anchor.isConnected && anchor.dataset.k && menu.anchor.dataset.k === anchor.dataset.k));
  const previous = !parent && sameAnchor && !menu!.at && !o.anchorRect ? menu!.rect : undefined;
  const rect = at ? pointRect(at) : (parentRect ? { top: rowRect.top, bottom: rowRect.bottom, height: rowRect.height,
    left: parentRect.left, right: parentRect.right, width: parentRect.width } as DOMRect : previous ?? rowRect);
  if (parent) {
    while (menu && menu !== parent) closeMenuLevel();
  }
  if (!parent) closeMenu();
  dismissTip();
  const el = document.createElement("div");
  el.className = o.className;
  el.id = parent ? "app-submenu" : "app-popover";
  el.tabIndex = -1;
  el.setAttribute("role", o.role);
  if (o.label) el.setAttribute("aria-label", o.label);
  el.innerHTML = html;
  document.body.append(el);
  el.addEventListener("pointermove", event => {
    if (pointerMoved(event) && (event.target as Element).closest("button")) el.dataset.pointed = "";
  });
  if (at) at.until = Infinity;
  const dismiss = parent
    ? () => {
      const focused = el.contains(document.activeElement);
      while (menu && menu !== parent) closeMenuLevel();
      if (focused && !pressWentThrough()) anchor.focus({ preventScroll: true });
    }
    : () => { const root = menuRootAnchor(); closeMenu(); if (!pressWentThrough()) root?.focus({ preventScroll: true }); };
  const invoker = at?.invoker ?? overflowInvoker;
  menu = { el, anchor, rect, parent, invoker, placement: at ? "pointer" : o.placement, anchorRect: at ? () => pointRect(at) : o.anchorRect, at,
    stopOutside: registerDismissal(el, dismiss, undefined, parent?.el ?? anchor,
      o.navigation ?? { step: direction => direction === "forward" }), onKey: o.onKey, onClose: o.onClose };
  anchor.setAttribute("aria-expanded", "true");
  anchor.setAttribute("aria-controls", el.id);
  if (invoker?.getAttribute("aria-haspopup") === "menu") {
    invoker.setAttribute("aria-expanded", "true");
    invoker.setAttribute("aria-controls", el.id);
  }
  toaster.sync();
  if (!o.deferPlacement) placeMenu();
  listenForSubmenus(menu);
  return el;
}

function menuRootAnchor(): HTMLElement | undefined {
  let root = menu;
  while (root?.parent) root = root.parent;
  return root?.invoker?.isConnected ? root.invoker : root?.at?.returnTo?.() ?? root?.anchor;
}

export function closeMenuAndFocus(anchor: HTMLElement): void {
  const target = menuRootAnchor() ?? anchor;
  closeMenu();
  target.focus({ preventScroll: true });
}

export interface MenuAction {
  label: string;
  desc?: string;
  detail?: string;
  ownerData?: boolean;
  icon?: IconName;
  mark?: string;
  submenu?: boolean;
  danger?: boolean;
  busy?: boolean;
  run(anchor: HTMLElement): void;
}

type MenuPlacement = Pick<PopoverOptions, "placement" | "anchorRect"> & {
  selectionIndicator?: boolean;
  focus?: boolean;
  completion?: boolean;
  className?: string;
  scroll?: boolean;
  scrollGroup?: string;
};

function choiceBody(o: Choice, indicator: string): string {
  return (o.lead ? `<span class="mlead" aria-hidden="true">${o.lead}</span>` : "") +
    (o.desc
      ? `<span class="mtd"><span class="mt">${esc(o.label)}</span><span class="mdesc">${esc(o.desc)}</span>${o.source ? `<small class="msource">${esc(o.source)}</small>` : ""}</span>`
      : `<span class="mt">${esc(o.label)}</span>`) +
    (!o.desc && o.source ? `<small class="msource">${esc(o.source)}</small>` : "") +
    (o.tag ? `<span class="mtag">${esc(o.tag)}</span>` : "") +
    (o.trail ? `<span class="mtrail">${esc(o.trail)}</span>` : "") +
    (o.detail ? `<span class="md num">${esc(o.detail)}</span>` : "") + indicator;
}

const menuHeading = (text: string): string => `<div class="menu-head" aria-hidden="true">${esc(text)}</div>`;

function openCompletion(anchor: HTMLElement, choices: Choice[], pick: (value: string) => void, placement: MenuPlacement): void {
  if (menu?.anchor === anchor && menu.completion && (!placement.className || menu.el.classList.contains(placement.className))) {
    menu.completion(choices, pick, placement.anchorRect);
    return;
  }
  let options: Choice[] = [], onPick = pick, selected = 0, lastPoint = "";
  let rows = new Map<Choice, HTMLButtonElement>(), headings = new Map<string, HTMLElement>();
  let active: HTMLButtonElement | undefined;
  let offsets: number[] = [], ends: number[] = [];
  let firstMounted = 0, lastMounted = 0;
  const template = document.createElement("template");
  const leading = document.createElement("div"), trailing = document.createElement("div");
  for (const spacer of [leading, trailing]) spacer.setAttribute("aria-hidden", "true");
  const isSlash = placement.className === "slash-menu";
  const el = openPopover(anchor, "", {
    ...placement, className: `menu menu-scroll completion-menu ${placement.className ?? ""}`, role: "listbox",
    label: anchor.getAttribute("aria-label") ?? undefined, deferPlacement: true,
    onClose: () => { anchor.removeEventListener("keydown", keydown, true); anchor.removeAttribute("aria-activedescendant"); resize?.disconnect(); },
  });
  const state = menu!;
  const composer = anchor.closest?.(".composer");
  const fitWidth = (): void => {
    if (!composer && !isSlash) return;
    const width = `${Math.min(360, composerEdge(anchor).width, innerWidth - 16)}px`;
    if (isSlash) el.style.minWidth = width;
    if (composer) el.style.maxWidth = width;
  };
  fitWidth();
  if (placement.className === "team-mentions-menu") el.dataset.teamMentions = "true";
  const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => {
    if (menu !== state) return;
    fitWidth();
    placeMenu();
  });
  resize?.observe(anchor, { box: "border-box" });
  if (composer) resize?.observe(composer, { box: "border-box" });

  function measureRows(): void {
    offsets = []; ends = [];
    if (options.length <= 64) return;
    const style = getComputedStyle(el), token = (name: string, fallback: number) => parseFloat(style.getPropertyValue(name)) || fallback;
    const row = token("--h-menu", 32), described = token("--h-row", 48), gap = token("--menu-gap", 2), headGap = token("--menu-head-gap", 10);
    let offset = 0;
    options.forEach((option, index) => {
      const heads = !!option.group && option.group !== options[index - 1]?.group;
      if (index) offset += heads ? headGap : gap;
      offsets.push(offset);
      if (heads) offset += 26;
      offset += option.desc ? described + (option.source ? 18 : 0) : row;
      ends.push(offset);
    });
  }

  function highlight(): void {
    const next = rows.get(options[selected]!);
    if (active === next) return;
    active?.classList.remove("is-active");
    active?.setAttribute("aria-selected", "false");
    active = next;
    if (!active) { anchor.removeAttribute("aria-activedescendant"); return; }
    active.classList.add("is-active");
    active.setAttribute("aria-selected", "true");
    anchor.setAttribute("aria-activedescendant", active.id);
  }

  function draw(top = 0, height = 400): void {
    const virtual = offsets.length > 0;
    const firstVisible = ends.findIndex(end => end > top);
    const first = virtual ? Math.max(0, (firstVisible < 0 ? ends.length - 1 : firstVisible) - 4) : 0;
    let last = first;
    while (last < options.length && (!virtual || offsets[last]! < top + height + 240)) last++;
    firstMounted = first; lastMounted = last;
    const nextRows = new Map<Choice, HTMLButtonElement>(), nextHeadings = new Map<string, HTMLElement>(), children: HTMLElement[] = [];
    if (virtual) {
      const height = `${offsets[first]}px`;
      if (leading.style.height !== height) leading.style.height = height;
      children.push(leading);
    }
    for (let index = first; index < last; ++index) {
      const option = options[index]!, group = option.group;
      if (group && group !== options[index - 1]?.group) {
        let heading = headings.get(group);
        if (!heading) { template.innerHTML = menuHeading(group); heading = template.content.firstElementChild as HTMLElement; }
        nextHeadings.set(group, heading);
        children.push(heading);
      }
      let row = rows.get(option);
      if (!row) {
        template.innerHTML = `<button type="button" class="menu-choice" role="option" tabindex="-1" data-value="${esc(option.value)}" aria-selected="false"${option.title ? ` title="${esc(option.title)}"` : ""}>${choiceBody(option, "")}</button>`;
        row = template.content.firstElementChild as HTMLButtonElement;
      }
      const id = `completion-${index}`, position = String(index + 1), count = String(options.length);
      if (row.id !== id) row.id = id;
      if (row.getAttribute("aria-posinset") !== position) row.setAttribute("aria-posinset", position);
      if (row.getAttribute("aria-setsize") !== count) row.setAttribute("aria-setsize", count);
      if (isSlash && row.dataset.slash !== String(index)) row.dataset.slash = String(index);
      nextRows.set(option, row);
      children.push(row);
    }
    if (virtual) {
      const height = `${ends[ends.length - 1]! - ends[last - 1]!}px`;
      if (trailing.style.height !== height) trailing.style.height = height;
      children.push(trailing);
    }
    const keep = new Set(children);
    for (const child of [...el.children]) if (!keep.has(child as HTMLElement)) child.remove();
    let at = el.firstChild;
    for (const child of children) {
      if (child !== at) el.insertBefore(child, at);
      at = child.nextSibling;
    }
    rows = nextRows; headings = nextHeadings;
    highlight();
    if (active && anchor.getAttribute("aria-activedescendant") !== active.id) anchor.setAttribute("aria-activedescendant", active.id);
  }

  function choose(value: string): void {
    closeMenu();
    anchor.focus({ preventScroll: true });
    onPick(value);
  }
  function ensureWindow(top: number, height: number): void {
    if (top < offsets[firstMounted]! || (lastMounted < options.length && top + height > ends[lastMounted - 1]!)) draw(top, height);
  }
  function keydown(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229 || !["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(event.key)) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.key === "Escape") { closeMenu(); return; }
    if (event.key === "Enter" || event.key === "Tab") { if (options[selected]) choose(options[selected]!.value); return; }
    selected = (selected + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
    if (offsets.length) {
      const height = el.clientHeight, current = el.scrollTop;
      const top = Math.max(0, Math.min(offsets[selected]!, Math.max(current, ends[selected]! - height + 12)));
      if (top !== current) { ensureWindow(top, height); el.scrollTop = top; }
    }
    const button = rows.get(options[selected]!);
    if (!offsets.length) button?.scrollIntoView?.({ block: "nearest" });
    highlight();
  }
  anchor.addEventListener("keydown", keydown, true);
  el.addEventListener("scroll", () => { if (offsets.length) ensureWindow(el.scrollTop, el.clientHeight); });
  el.addEventListener("pointerdown", event => event.preventDefault());
  el.addEventListener("pointermove", event => {
    const row = (event.target as Element).closest("button");
    const point = `${event.clientX},${event.clientY}`;
    if (!row || point === lastPoint) return;
    if (!row.hasAttribute("title")) {
      const label = row.querySelector<HTMLElement>(".mt");
      const description = offsets.length ? row.querySelector<HTMLElement>(".mdesc") : null;
      const clipped = [label, description].filter(line => line && line.scrollWidth > line.clientWidth);
      if (clipped.length) row.title = clipped.map(line => line!.textContent).join("\n");
    }
    lastPoint = point;
    selected = Number(row.getAttribute("aria-posinset")) - 1;
    highlight();
  });
  el.addEventListener("click", event => {
    const row = (event.target as Element).closest("button");
    if (row) choose(row.dataset.value ?? "");
  });
  state.completion = (next, nextPick, anchorRect) => {
    onPick = nextPick;
    const moved = state.anchorRect !== anchorRect;
    state.anchorRect = anchorRect;
    selected = 0;
    if (options.length === next.length && options.every((option, index) => option === next[index]) && rows.has(next[0]!)) {
      if (el.scrollTop) el.scrollTop = 0;
      highlight();
      if (moved) placeMenu();
      return;
    }
    options = next;
    el.classList.toggle("described", next.some(option => option.desc));
    el.classList.toggle("detailed", next.some(option => option.detail));
    measureRows();
    el.classList.toggle("is-virtual", offsets.length > 0);
    draw();
    placeMenu(!moved);
    if (el.scrollTop) el.scrollTop = 0;
  };
  state.completion(choices, pick, placement.anchorRect);
}

export function openMenu(
  anchor: HTMLElement,
  options: Choice[],
  current: string,
  onPick: (value: string) => void,
  head?: string,
  actions: readonly MenuAction[] = [],
  placement?: MenuPlacement,
): void {
  if (placement?.completion) { openCompletion(anchor, options, onPick, placement); return; }
  const scrolls = placement?.scroll;
  const active = document.activeElement as HTMLElement | null;
  const again = menu && (menu.anchor === anchor || (!menu.anchor.isConnected && menu.anchor.dataset.k === anchor.dataset.k)) &&
    active && menu.el.contains(active) ? active : null;
  const detailed = options.some((o) => o.detail);
  const described = options.some((o) => o.desc) || actions.some(a => a.desc);
  const choices = options.map((o, index) => {
    const startsGroup = o.group !== options[index - 1]?.group;
    const scrollGroup = o.group !== undefined && o.group === placement?.scrollGroup;
    const row = `<button type="button" class="menu-choice${o.ownerData ? " owner-data" : ""}" role="menuitemradio" tabindex="-1" data-value="${esc(o.value)}" aria-checked="${o.value === current}"` +
      `${o.title ? ` title="${esc(o.title)}"` : ""}>` +
      choiceBody(o, placement?.selectionIndicator === false ? "" : `<span class="ck">${o.value === current ? CHECK : ""}</span>`) +
      "</button>";
    return (o.group && startsGroup ? menuHeading(o.group) : "") +
      (scrollGroup && startsGroup ? `<div class="menu-group-scroll" role="group" aria-label="${esc(o.group ?? "")}">` : "") +
      (o.secondary
        ? `<div class="menu-choice-row" role="none">${row}<button type="button" role="menuitem" tabindex="-1" class="menu-secondary" data-secondary="${esc(o.value)}" aria-label="${esc(o.secondary.label)}" title="${esc(o.secondary.label)}">${ico(o.secondary.icon)}</button></div>`
        : row) +
      (scrollGroup && o.group !== options[index + 1]?.group ? "</div>" : "");
  }).join("");
  const html =
    (head ? `<div class="menu-head" aria-hidden="true">${esc(head)}</div>` : "") +
    choices +
    (options.length && actions.length ? `<div class="menu-sep" role="separator"></div>` : "") +
    actions
      .map(
        (a, i) =>
          `<button type="button" role="menuitem" tabindex="-1" class="menu-action${a.danger ? " danger" : ""}" data-action="${i}"${a.busy ? ' aria-disabled="true"' : ""}${a.submenu ? ' aria-haspopup="menu" aria-expanded="false"' : ""}>` +
          `${a.mark ? `<span class="mmark" aria-hidden="true">${a.mark}</span>` : `<span class="ck">${a.icon ? ico(a.icon) : ""}</span>`}<span class="mtd"><span class="mt">${esc(a.label)}</span>${a.desc ? `<span class="mdesc">${esc(a.desc)}</span>` : ""}</span>` +
          (a.detail ? `<span class="mtrail menu-action-detail${a.ownerData ? " owner-data" : ""}" title="${esc(a.detail)}">${esc(a.detail)}</span>` : "") +
          (a.submenu ? ico("right") : "") + "</button>",
      )
      .join("");
  const el = openPopover(anchor, html, {
    ...placement,
    className: `menu${detailed ? " detailed" : ""}${described ? " described" : ""}${placement?.placement === "beside" ? " menu-submenu" : ""}${scrolls ? " menu-scroll" : ""}${placement?.className ? " " + placement.className : ""}`,
    role: "menu",
    label: anchor.getAttribute("aria-label") ?? undefined,
  });
  el.querySelectorAll<HTMLElement>("button").forEach((button) => {
    const label = button.querySelector<HTMLElement>(".mt");
    if (label && !button.hasAttribute("title") && label.scrollWidth > label.clientWidth) button.setAttribute("title", label.textContent ?? "");
  });
  el.addEventListener("click", (e) => {
    const pick = (e.target as Element).closest("button");
    if (!pick) return;
    if (pick.dataset.action !== undefined) {
      const action = actions[Number(pick.dataset.action)];
      if (action && !action.busy) action.run(pick);
      return;
    }
    const root = menuRootAnchor();
    closeMenu();
    (root ?? anchor).focus();
    if (pick.dataset.secondary !== undefined) {
      options.find(option => option.value === pick.dataset.secondary)?.secondary?.run();
      return;
    }
    onPick(pick.dataset.value ?? "");
  });
  const remembered = again === null ? null : Array.from(el.querySelectorAll<HTMLElement>("button")).find((button) =>
    again.dataset.action !== undefined ? button.dataset.action === again.dataset.action :
      again.dataset.secondary !== undefined ? button.dataset.secondary === again.dataset.secondary :
        button.dataset.value === again.dataset.value);
  if (placement?.focus !== false) (remembered ?? el.querySelector<HTMLElement>('[aria-checked="true"]') ?? el.querySelector<HTMLElement>("button") ?? el).focus();
}

const choiceNames = new WeakMap<Choice, { lower: string[]; prepared: PreparedName[] }>();
export function matchingChoices(options: Choice[], query: string): Choice[] {
  const finished = /\s$/u.test(query) ? query.trimStart().toLocaleLowerCase() : "";
  const wanted = prepareQuery(query);
  const groups = new Map<string | undefined, { choice: Choice; score: number }[]>();
  for (const choice of options) {
    let group = groups.get(choice.group);
    if (!group) groups.set(choice.group, group = []);
    let names = choiceNames.get(choice);
    if (!names) {
      const distinct = [...new Set([choice.value, choice.label.replace(/^[@/]/, ""), ...(choice.aliases ?? [])].filter(Boolean))];
      names = { lower: distinct.map(name => name.toLocaleLowerCase()), prepared: distinct.map(prepareName) };
      choiceNames.set(choice, names);
    }
    if (finished && !names.lower.some(name => name.startsWith(finished))) continue;
    const score = scorePreparedQuery(names.prepared, wanted);
    if (score < Infinity) group.push({ choice, score });
  }
  return [...groups.values()].flatMap(group => group.sort((a, b) => a.score - b.score).map(item => item.choice));
}

export const CHECK = `<svg class="tick" viewBox="0 0 24 24" aria-hidden="true"><path d="m5.1 12.2 5.3 4.9 8.4-9.1"/></svg>`;

export const infoMs = (message: string): number => Math.min(8000, 2000 + 100 * message.length);
const TOAST_LAYERS = ".av-crop-scrim, .mb-scrim, :root[data-desktop-expanded] .page-agent .mb-det, .modal-scrim";
let toastPlace = (): string => "";

export function setToastPlace(read: () => string): void { toastPlace = read; }

interface Notice {
  place: string;
  composer?: HTMLElement;
  duration: number;
  refresh: () => void;
  elapsed: number;
  announced?: boolean;
  since?: number;
  timer?: number;
}

function ancestry(el: Element): Element[] {
  const chain: Element[] = [];
  for (let node: Element | null = el; node; node = node.parentElement) chain.unshift(node);
  return chain;
}

function drawnAbove(a: Element, b: Element): boolean {
  const first = ancestry(a), second = ancestry(b);
  let at = 0;
  while (at < first.length && first[at] === second[at]) at++;
  if (at === first.length || at === second.length) return at === second.length;
  const height = (chain: Element[]): number =>
    chain.slice(at).map(node => Number.parseInt(getComputedStyle(node).zIndex, 10)).find(Number.isFinite) ?? 0;
  const difference = height(first) - height(second);
  return difference ? difference > 0 : !!(second[at].compareDocumentPosition(first[at]) & Node.DOCUMENT_POSITION_FOLLOWING);
}

function toastLayer(): HTMLElement | undefined {
  let top: HTMLElement | undefined;
  for (const layer of document.querySelectorAll<HTMLElement>(TOAST_LAYERS)) {
    if (!layer.closest("[hidden]") && (!top || drawnAbove(layer, top))) top = layer;
  }
  return top;
}

function toastComposer(): HTMLElement | undefined {
  const focused = document.activeElement?.closest<HTMLElement>(".composer, .room-side-thread");
  if (focused && !focused.closest("[hidden]")) return focused.matches(".composer") ? focused : focused.querySelector<HTMLElement>(".composer") ?? undefined;
  const room = document.querySelector(".page-agent:not([hidden]) .au-room-pane:not([hidden])");
  return [...(room ?? document).querySelectorAll<HTMLElement>(room ? ".composer" : ".page-agent:not([hidden]) .composer")]
    .find(el => !el.closest("[hidden], .room-side-thread"));
}

class Toaster implements Notifier {
  private host?: HTMLElement;
  private undoToast?: HTMLElement;
  private current?: HTMLElement;
  private status?: HTMLElement;
  private notices = new Map<HTMLElement, Notice>();
  private observer?: MutationObserver;
  private resize?: ResizeObserver;
  private quiet = false;

  constructor() {
    onLocaleChange(() => { for (const notice of this.notices.values()) notice.refresh(); });
  }

  get visible(): boolean { return !!this.current?.isConnected && !this.current.hidden; }

  private container(layer?: HTMLElement): HTMLElement {
    if (!layer && this.host?.isConnected) return this.host;
    const host = layer?.querySelector<HTMLElement>(":scope > .toasts") ?? document.createElement("div");
    host.className = "toasts";
    if (!host.isConnected) {
      host.innerHTML = '<div class="toast-status" role="status" aria-atomic="true"></div>';
      (layer ?? document.body).append(host);
    }
    if (!layer) this.host = host;
    return host;
  }

  private add(toast: HTMLElement, duration: number, refresh: () => void, origin?: HTMLElement): void {
    const layer = toastLayer(), host = this.container(layer);
    const composer = layer ? undefined : origin?.parentElement?.closest<HTMLElement>(".composer") ?? origin ?? toastComposer(), place = toastPlace();
    const text = toast.querySelector("span")?.textContent;
    if (toast !== this.undoToast && text) {
      for (const [other, notice] of this.notices) {
        if (other !== this.undoToast && other.parentElement === host && notice.place === place &&
            notice.composer === composer && other.querySelector("span")?.textContent === text) this.remove(other);
      }
    }
    toast.hidden = true;
    host.append(toast);
    this.notices.set(toast, { place, composer, duration, refresh, elapsed: 0, since: toast === this.undoToast ? performance.now() : undefined });
    if (!this.observer) {
      this.observer = new MutationObserver(() => this.sync());
      this.observer.observe(document.documentElement, { childList: true, subtree: true, attributeFilter: ["hidden", "aria-selected", "aria-current", "data-desktop-expanded"] });
      window.addEventListener("resize", this.place);
      window.addEventListener("scroll", this.place, true);
    }
    this.sync();
  }

  private remove(toast: HTMLElement): void {
    clearTimeout(this.notices.get(toast)?.timer);
    this.notices.delete(toast);
    toast.remove();
    if (toast === this.undoToast) this.undoToast = undefined;
  }

  private place = (event?: Event): void => {
    if (!this.current || !this.host || this.current.parentElement !== this.host) return;
    const composer = this.notices.get(this.current)?.composer;
    if (event?.type === "scroll" && event.target instanceof Node && !event.target.contains(composer ?? null)) return;
    const box = composer && !composer.closest("[hidden]") ? composer.getBoundingClientRect() : undefined;
    if (!box?.width || !box.height) {
      for (const name of ["right", "bottom", "--toast-max"]) this.host.style.removeProperty(name);
      return;
    }
    this.host.style.right = `${Math.max(8, window.innerWidth - box.right)}px`;
    this.host.style.bottom = `${Math.max(8, window.innerHeight - box.top + 8)}px`;
    this.host.style.setProperty("--toast-max", `${box.width}px`);
  };

  private start(toast: HTMLElement, notice: Notice): void {
    notice.since = performance.now();
    if (toast !== this.undoToast) {
      notice.timer = window.setTimeout(() => { this.remove(toast); this.sync(); }, notice.duration - notice.elapsed);
    }
  }

  sync(): void {
    if (!this.notices.size && !this.observer) return;
    const here = toastPlace(), layer = toastLayer();
    const covered = menu?.el.isConnected && menu.el.matches('.menu, [role="menu"], [role="listbox"]');
    const undoPlace = this.undoToast && this.notices.get(this.undoToast)?.place;
    let next: HTMLElement | undefined;
    for (const [toast, notice] of this.notices) {
      if (!toast.isConnected || (notice.composer && !notice.composer.isConnected)) { this.remove(toast); continue; }
      if (notice.place !== here || toast.parentElement?.parentElement !== (layer ?? document.body)) {
        if (notice.since === undefined && notice.place !== undoPlace) this.start(toast, notice);
        continue;
      }
      if (!covered && (!next || toast === this.undoToast)) next = toast;
    }
    if (!this.notices.size) {
      this.observer?.disconnect();
      this.observer = undefined;
      window.removeEventListener("resize", this.place);
      window.removeEventListener("scroll", this.place, true);
    }
    if (this.current === next) return;
    const now = performance.now();
    if (this.status) { this.status.textContent = ""; this.status = undefined; }
    if (this.current) {
      this.current.hidden = true;
      const prior = this.notices.get(this.current);
      if (prior && prior.since !== undefined && this.current !== this.undoToast && prior.place === here &&
          (covered || (next && next === this.undoToast))) {
        clearTimeout(prior.timer);
        prior.elapsed += now - prior.since;
        prior.since = undefined;
      }
    }
    this.resize?.disconnect();
    this.current = next;
    if (!next) return;
    dismissTip();
    const notice = this.notices.get(next)!;
    if (notice.since === undefined) this.start(next, notice);
    const bar = next.querySelector<HTMLElement>(".toast-bar");
    if (bar) bar.style.animationDelay = `${Math.min(0, (notice.since ?? now) - now) - notice.elapsed}ms`;
    next.hidden = false;
    if (!notice.announced) window.setTimeout(() => {
      if (next !== this.current || !this.visible || notice.announced) return;
      this.status = next.parentElement!.querySelector<HTMLElement>(".toast-status")!;
      this.status.textContent = spokenParts(next);
      notice.announced = true;
    }, 0);
    if (notice.composer && typeof ResizeObserver !== "undefined") {
      this.resize ??= new ResizeObserver(() => this.place());
      this.resize.observe(notice.composer, { box: "border-box" });
      const stage = notice.composer.closest(".room-side-thread, .ra-stage");
      if (stage) this.resize.observe(stage, { box: "border-box" });
    }
    this.place();
  }

  hush(): () => void {
    this.quiet = true;
    for (const toast of this.notices.keys()) this.remove(toast);
    this.sync();
    return () => { this.quiet = false; };
  }

  show(message: string, undo?: () => void, origin?: HTMLElement): void {
    if (this.quiet) return;
    const toast = document.createElement("div");
    toast.className = "toast";
    const text = document.createElement("span"), translate = translatedMessage(message);
    text.textContent = message;
    toast.append(text);
    const ms = undo ? UNDO_MS : infoMs(message);
    if (undo) {
      if (this.undoToast) this.remove(this.undoToast);
      this.undoToast = toast;
      toast.insertAdjacentHTML("beforeend", btn(t("ui.001"), "sm"));
      toast.querySelector("button")?.addEventListener("click", undo);
    }
    const bar = document.createElement("i");
    bar.className = "toast-bar";
    bar.setAttribute("aria-hidden", "true");
    bar.style.animationDuration = `${ms}ms`;
    toast.append(bar);
    this.add(toast, ms, () => {
      text.textContent = translate();
      if (undo) toast.querySelector("button")!.textContent = t("ui.001");
    }, origin);
  }

  info(message: string, origin?: HTMLElement): void { this.show(message, undefined, origin); }

  notice(render: () => string, cls = ""): void {
    if (this.quiet) return;
    const toast = document.createElement("div");
    toast.className = cls ? `toast ${cls}` : "toast";
    const refresh = () => {
      toast.innerHTML = render();
      toast.querySelectorAll('[role="status"]').forEach(el => el.removeAttribute("role"));
    };
    refresh();
    this.add(toast, 12000, refresh);
  }

  hide(): void {
    if (this.undoToast) this.remove(this.undoToast);
    this.sync();
  }
}

export const toaster = new Toaster();

function spokenParts(node: Node): string {
  return node.nodeType === Node.TEXT_NODE ? node.textContent!.trim() : [...node.childNodes].map(spokenParts).filter(Boolean).join(" ");
}

export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  const copied = document.execCommand("copy");
  area.remove();
  if (!copied) throw new Error(t("ui.002"));
}

export async function copyRich(text: string, html: string): Promise<void> {
  if (typeof ClipboardItem === "function" && typeof navigator.clipboard?.write === "function") {
    try {
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": new Blob([text], { type: "text/plain" }), "text/html": new Blob([html], { type: "text/html" }) })]);
      return;
    } catch {
    }
  }
  await copyText(text);
}

const copyFeedback = new WeakMap<HTMLElement, { html: string; label: string | null; title: string | null; tooltip: string | null; width: string; timer?: ReturnType<typeof setTimeout> }>();
const copyPresses = new WeakMap<HTMLElement, number>();

export function copyLabel(label: string, withIcon = false): string {
  return `<span class="copy-label"><span>${withIcon ? ico("copy") : ""}${esc(label)}</span><span class="copy-reserve" aria-hidden="true">${ico("check")}${esc(t("setup.copied"))}</span></span>`;
}

function resetCopyButton(button: HTMLElement): void {
  const state = copyFeedback.get(button);
  if (!state) return;
  clearTimeout(state.timer);
  button.innerHTML = state.html; button.style.width = state.width;
  for (const [name, value] of [["aria-label", state.label], ["title", state.title], ["data-tooltip", state.tooltip]] as const) {
    if (value === null) button.removeAttribute(name); else button.setAttribute(name, value);
  }
  copyFeedback.delete(button);
}

export async function copyButton(button: HTMLElement, copy: string | (() => Promise<void>)): Promise<boolean> {
  const press = (copyPresses.get(button) ?? 0) + 1; copyPresses.set(button, press);
  try { await (typeof copy === "string" ? copyText(copy) : copy()); }
  catch { if (copyPresses.get(button) === press) resetCopyButton(button); toaster.info(t("ui.002")); return false; }
  if (copyPresses.get(button) !== press) return true;
  let state = copyFeedback.get(button);
  if (!state) {
    state = { html: button.innerHTML, label: button.getAttribute("aria-label"), title: button.getAttribute("title"), tooltip: button.getAttribute("data-tooltip"), width: button.style.width };
    const width = button.getBoundingClientRect().width;
    if (width) button.style.width = `${width}px`;
    copyFeedback.set(button, state);
  }
  clearTimeout(state.timer);
  const label = t("setup.copied");
  button.innerHTML = ico("check") + (button.classList.contains("icon") ? "" : `<span>${esc(label)}</span>`);
  button.setAttribute("aria-label", label);
  if (state.tooltip !== null) { button.dataset.tooltip = label; button.removeAttribute("title"); }
  else button.title = label;
  state.timer = setTimeout(() => resetCopyButton(button), 1600);
  return true;
}
