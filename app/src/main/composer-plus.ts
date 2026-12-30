import * as api from "./api";
import { rememberAppLogos } from "./app-logos";
import { describeError } from "./format";
import { t } from "./i18n";
import { shortcutText } from "./keys";
import { connectedApps, createToolSwitches, toolOn, type ToolChoices } from "./member-tools";
import { memberAccent, memberColor, memberSwitch } from "./owner-bubble";
import { entryIcon } from "./service-mark";
import type { Member, MemberPatch, MemberSkill, MainEvent } from "./types";
import { type IconName, closeMenu, closeMenuAndFocus, esc, ico, openPopover, placeMenu, toaster } from "./ui";
import { primaryKey } from "../shared/platform";
import { composerEdge, flushAnchor } from "./composer-edge";
import "./composer-plus.css";

export interface ComposerPlusHost {
  input: HTMLTextAreaElement;
  member(): Member;
  update(id: number, patch: MemberPatch, origin?: HTMLElement): Promise<boolean>;
  pickFiles(): void;
  browseApps(): void;
  manage(tab: "tools" | "skills"): void;
  skillsChanged?(): void;
  onEvent?(handler: (event: MainEvent) => void): unknown;
}

type Sub = "apps" | "skills";

export const filesShortcut = (): string => shortcutText(["Primary", "U"]);

export function isFilesShortcut(event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">): boolean {
  if (!primaryKey(event) || event.altKey || event.shiftKey) return false;
  const typed = event.key.toLowerCase();
  return typed === "u" || (!/^[a-z0-9]$/.test(typed) && event.code === "KeyU");
}

export function insertSlash(input: HTMLTextAreaElement): void {
  input.focus({ preventScroll: true });
  const start = input.selectionStart ?? input.value.length, end = input.selectionEnd ?? start;
  const before = input.value.slice(0, start);
  const text = before && !/\s$/u.test(before) ? " /" : "/";
  input.setRangeText(text, start, end, "end");
  input.setSelectionRange(start + text.length, start + text.length);
  input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
}

const row = (id: string, icon: IconName, words: string, o: { trail?: string; popup?: boolean } = {}): string =>
  `<button type="button" role="menuitem" tabindex="-1" data-plus="${id}"${o.popup ? ' aria-haspopup="menu" aria-expanded="false"' : ""}><span class="ck">${ico(icon)}</span><span class="mt">${esc(words)}</span>` +
  `${o.trail ? `<span class="mtrail">${esc(o.trail)}</span>` : ""}${o.popup ? ico("right") : ""}</button>`;

const switchRow = (attr: string, id: string | number, lead: string, name: string, on: boolean): string =>
  `<button type="button" role="menuitemcheckbox" tabindex="-1" class="pm-switch" ${attr}="${esc(id)}" aria-checked="${on}"><span class="mlead" aria-hidden="true">${lead}</span>` +
  `<span class="mt">${esc(name)}</span><span class="tg" aria-hidden="true"></span></button>`;

const leave = (go: () => void): void => { closeMenu(); go(); };

function memberChoices(button: HTMLElement, host: ComposerPlusHost, menu: () => HTMLElement | null) {
  let sub: HTMLElement | null = null, subKind: Sub | null = null;
  let choices: ToolChoices | null = null, skills: MemberSkill[] | null = null, skillsOf = -1;
  let asked = 0;
  const composer = button.closest("form") ?? undefined;
  const switches = createToolSwitches((id, patch) => host.update(id, patch, composer));
  const toolsNow = (): Member["tools"] => switches.now(host.member());
  const mySkills = (): MemberSkill[] | null => (skillsOf === host.member().id ? skills?.filter(skill => !skill.shared) ?? null : null);

  function wear(panel: HTMLElement): void {
    const color = memberColor(host.member()), { track, knob } = memberSwitch(color);
    panel.dataset.memberSwitch = "";
    panel.style.setProperty("--member-accent", memberAccent(color));
    panel.style.setProperty("--member-switch", track);
    panel.style.setProperty("--member-knob", knob);
  }

  const rootHTML = (): string =>
    row("slash", "slash", t("composerPlus.slash")) +
    `<div class="menu-sep" role="separator"></div>` +
    row("apps", "plug", t("conn.apps"), { popup: true }) +
    row("skills", "sparkle", t("members.panelSkills"), { popup: true });

  function appsHTML(): string {
    const apps = choices ? connectedApps(choices) : [];
    const tools = toolsNow();
    return row("browse-apps", "store", t("composerPlus.browseApps")) + row("manage-apps", "gear", t("composerPlus.manageApps")) +
      (apps.length ? `<div class="menu-sep" role="separator"></div><div class="pm-list">${apps.map(app =>
        switchRow("data-app", app.id, entryIcon({ name: app.name, icon: app.id, logo: app.logo }, "md"), app.name, toolOn(tools, app.id))).join("")}</div>` : "");
  }

  function skillsHTML(): string {
    const mine = mySkills() ?? [];
    return (mine.length ? `<div class="pm-list">${mine.map(skill => switchRow("data-skill", skill.id, ico("fileText"), skill.name, skill.enabled)).join("")}</div><div class="menu-sep" role="separator"></div>` : "") +
      row("manage-skills", "sliders", t("composerPlus.manageSkills"));
  }

  function nameCut(panel: HTMLElement): void {
    panel.querySelectorAll<HTMLElement>(".pm-switch").forEach(button => {
      const label = button.querySelector<HTMLElement>(".mt");
      if (label && label.scrollWidth > label.clientWidth && !button.hasAttribute("title")) button.setAttribute("title", label.textContent ?? "");
    });
  }

  function drawSub(): void {
    if (!sub?.isConnected || !subKind) return;
    const html = subKind === "apps" ? appsHTML() : skillsHTML();
    if (sub.dataset.drawn === html) return;
    const key = ({ dataset }: HTMLButtonElement) => dataset.app !== undefined ? `app:${dataset.app}`
      : dataset.skill !== undefined ? `skill:${dataset.skill}` : `plus:${dataset.plus}`;
    const before = [...sub.querySelectorAll("button")], at = before.indexOf(document.activeElement as HTMLButtonElement);
    const scrolled = sub.querySelector(".pm-list")?.scrollTop ?? 0;
    sub.innerHTML = html; sub.dataset.drawn = html;
    nameCut(sub); placeMenu();
    const list = sub.querySelector(".pm-list");
    if (list) list.scrollTop = scrolled;
    if (at < 0) return;
    const rows = [...sub.querySelectorAll("button")], byKey = new Map(rows.map(row => [key(row), row]));
    for (let offset = 0; offset < before.length; offset++) {
      const next = before[at + offset], previous = before[at - offset];
      const target = (next && byKey.get(key(next))) ?? (previous && byKey.get(key(previous)));
      if (target) { target.focus({ preventScroll: true }); return; }
    }
    rows[Math.min(at, rows.length - 1)]?.focus({ preventScroll: true });
  }

  async function read(): Promise<void> {
    const mine = ++asked, member = host.member().id;
    const [tools, list] = await Promise.allSettled([api.membersToolChoices(), api.membersSkillsList(member)]);
    if (mine !== asked || member !== host.member().id) return;
    if (tools.status === "fulfilled" && tools.value) { choices = tools.value; rememberAppLogos(choices.connections); }
    if (list.status === "fulfilled") { skills = list.value?.skills ?? []; skillsOf = member; }
    if (!switches.busy()) drawSub();
  }

  async function toggleApp(id: string): Promise<void> {
    if (!choices) return;
    const opened = menu(), done = switches.toggle(host.member(), choices, id);
    paintApps();
    const saved = await done.catch(error => { toaster.info(describeError(error), composer); return false; });
    drawSub();
    if (!saved && opened?.isConnected) closeMenuAndFocus(button);
  }

  function paintApps(): void {
    const tools = toolsNow();
    sub?.querySelectorAll<HTMLElement>("[data-app]").forEach(button => button.setAttribute("aria-checked", String(toolOn(tools, button.dataset.app ?? ""))));
    if (sub && subKind === "apps") sub.dataset.drawn = appsHTML();
  }

  async function toggleSkill(id: number): Promise<void> {
    const skill = mySkills()?.find(item => item.id === id);
    if (!skill) return;
    const opened = menu(), member = host.member().id, enabled = !skill.enabled;
    skill.enabled = enabled; paintSkills();
    try { await api.membersSkillsUpdate(member, id, enabled); host.skillsChanged?.(); }
    catch (error) {
      skill.enabled = !enabled;
      paintSkills();
      if (opened?.isConnected) closeMenuAndFocus(button);
      toaster.info(describeError(error), composer);
    }
    void read();
  }

  function paintSkills(): void {
    const mine = mySkills();
    sub?.querySelectorAll<HTMLElement>("[data-skill]").forEach(button => button.setAttribute("aria-checked", String(mine?.find(item => item.id === Number(button.dataset.skill))?.enabled ?? false)));
    if (sub && subKind === "skills") sub.dataset.drawn = skillsHTML();
  }

  function openSub(anchor: HTMLElement, kind: Sub): void {
    subKind = kind;
    const html = kind === "apps" ? appsHTML() : skillsHTML();
    sub = openPopover(anchor, html, { className: "menu menu-submenu composer-plus-sub", role: "menu", label: anchor.querySelector(".mt")?.textContent ?? undefined, placement: "beside",
      onClose: () => { sub = null; subKind = null; } });
    sub.dataset.drawn = html;
    wear(sub); nameCut(sub);
    sub.addEventListener("click", press => {
      const target = press.target as Element;
      const app = target.closest<HTMLElement>("[data-app]"), skill = target.closest<HTMLElement>("[data-skill]"), plus = target.closest<HTMLElement>("[data-plus]")?.dataset.plus;
      if (app) void toggleApp(app.dataset.app ?? "");
      else if (skill) void toggleSkill(Number(skill.dataset.skill));
      else if (plus === "browse-apps") leave(() => host.browseApps());
      else if (plus === "manage-apps") leave(() => host.manage("tools"));
      else if (plus === "manage-skills") leave(() => host.manage("skills"));
    });
    sub.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  }

  const stopEvents = host.onEvent?.(event => { if ((event.type === "MembersChanged" || event.type === "ConnectionsChanged") && sub?.isConnected) void read(); });
  return { read, rootHTML, openSub, stop: () => { if (typeof stopEvents === "function") stopEvents(); } };
}

export function mountComposerPlus(button: HTMLElement, host: ComposerPlusHost | Pick<ComposerPlusHost, "input" | "pickFiles">): { destroy(): void } {
  const form = button.closest("form") ?? host.input;
  let menu: HTMLElement | null = null;
  const choices = "member" in host ? memberChoices(button, host, () => menu) : undefined;

  function atComposerEdge(): DOMRect {
    return flushAnchor(composerEdge(button, button.getBoundingClientRect()));
  }

  function open(): void {
    const html = row("files", "attach", t("composerPlus.files"), { trail: filesShortcut() }) + (choices?.rootHTML() ?? "");
    menu = openPopover(button, html, { className: "menu composer-plus", role: "menu", label: t("composerPlus.label"), placement: "start", anchorRect: atComposerEdge, onClose: () => { menu = null; } });
    menu.addEventListener("click", press => {
      const item = (press.target as Element).closest<HTMLElement>("[data-plus]");
      if (!item) return;
      switch (item.dataset.plus) {
        case "files": leave(() => host.pickFiles()); break;
        case "slash": leave(() => insertSlash(host.input)); break;
        case "apps": choices?.openSub(item, "apps"); break;
        case "skills": choices?.openSub(item, "skills"); break;
      }
    });
    menu.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    void choices?.read();
  }

  button.addEventListener("click", event => {
    event.stopPropagation();
    if (menu?.isConnected) { closeMenu(); return; }
    open();
  });

  const key = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat || !isFilesShortcut(event)) return;
    event.preventDefault();
    closeMenu();
    host.pickFiles();
  };
  form.addEventListener("keydown", key as EventListener);

  return { destroy() { choices?.stop(); form.removeEventListener("keydown", key as EventListener); if (menu?.isConnected) closeMenu(); } };
}
