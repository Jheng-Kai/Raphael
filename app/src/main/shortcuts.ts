import { searchOnCommit } from "./composition";
import { t } from "./i18n";
import { type IconName, closeMenu, esc, ico, openPopover } from "./ui";
import { findsName } from "./find-match";
import { litRows } from "./lit-row";
import { IS_MAC, primaryKey } from "../shared/platform";

export function shortcutOverlayOpen(allowPalette = false): boolean {
  return Array.from(document.querySelectorAll('.mb-scrim, [role="dialog"], #app-popover')).some(element =>
    !element.closest('[hidden], [inert]') &&
    !(allowPalette && element.id === "app-popover" && element.querySelector('[data-command-palette]')),
  );
}

const inEditor = (event: KeyboardEvent): boolean => {
  const target = event.target instanceof Element ? event.target : document.activeElement;
  return !!target?.closest(".ProseMirror");
};

export function shortcut(event: KeyboardEvent, mac = IS_MAC): string | null {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat || (mac ? event.ctrlKey : event.metaKey)) return null;
  const primary = primaryKey(event, mac);
  const typed = event.key.toLowerCase();
  const letter = /^[a-z0-9]$/.test(typed) ? typed
    : /^Key[A-Z]$/.test(event.code) ? event.code.slice(3).toLowerCase() : /^Digit[0-9]$/.test(event.code) ? event.code.slice(5) : typed;
  const editing = primary && !event.altKey && inEditor(event);
  if (primary && !event.altKey && ((!event.shiftKey && letter === "k" && !editing) || (event.shiftKey && letter === "p"))) return shortcutOverlayOpen(true) ? null : "palette";
  if (shortcutOverlayOpen()) return null;
  if (primary && !event.altKey) {
    if (!event.shiftKey && (letter === ";" || event.code === "Semicolon")) return "side-chat";
    if (letter === "f") return event.shiftKey ? "search" : "find";
    if (!event.shiftKey && ["b", "n"].includes(letter) && !(editing && letter === "b")) return letter === "b" ? "sidebar" : "new";
    if (!event.shiftKey && /^[1-9]$/.test(letter)) return `member:${letter}`;
  }
  const key = event.key.toLowerCase();
  const target = event.target instanceof Element ? event.target : document.activeElement;
  if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')) return null;
  if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && ["arrowup", "arrowdown"].includes(key)) return key === "arrowup" ? "previous" : "next";
  return null;
}

export interface Command { id: string; label: string; group?: string; face?: string; keys?: string; run(): void }

export const searchLabelHTML = (words: string): string => `<div class="side-search-label">${esc(words)}</div>`;
export const searchIconHTML = (name: IconName): string => `<span class="side-search-icon">${ico(name)}</span>`;

export function openCommandPalette(anchor: HTMLElement, commands: Command[]): void {
  if (document.querySelector('[data-command-palette]')) { closeMenu(); return; }
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : anchor;
  const panel = openPopover(previous, `<label class="side-search-field" data-command-palette>${ico("search")}<input type="search" class="side-search-input" autocomplete="off" spellcheck="false" aria-label="${esc(t("shortcuts.palette"))}" placeholder="${esc(t("shortcuts.palette"))}"></label><div class="side-search-rows"></div>`, {
    className: "menu side-search", role: "dialog", label: t("shortcuts.palette"),
    placement: "middle",
    onClose: () => previous.focus({ preventScroll: true }),
    onKey: event => lit.key(event),
  });
  const input = panel.querySelector<HTMLInputElement>("input")!;
  const results = panel.querySelector<HTMLElement>(".side-search-rows")!;
  const lit = litRows(results);
  const draw = (): void => {
    const query = input.value.trim().toLocaleLowerCase();
    const found = commands.filter(command => `${command.label} ${command.keys ?? ""}`.toLocaleLowerCase().includes(query) || findsName([command.label], query));
    results.innerHTML = found.map((command, at) => `${command.group && command.group !== found[at - 1]?.group ? searchLabelHTML(command.group) : ""}<button type="button" class="nav side-search-row" data-command="${esc(command.id)}">${command.face ?? ""}<span class="side-search-main"><b>${esc(command.label)}</b></span>${command.keys ? `<span class="side-search-keys">${esc(command.keys)}</span>` : ""}</button>`).join("") || `<p class="mb-none">${esc(t("shortcuts.empty"))}</p>`;
    lit.drawn(input.value);
  };
  searchOnCommit(input, draw);
  results.addEventListener("click", event => {
    const id = (event.target as Element).closest<HTMLElement>("[data-command]")?.dataset.command;
    const command = commands.find(command => command.id === id);
    if (command) { closeMenu(); command.run(); }
  });
  draw(); input.focus();
}
