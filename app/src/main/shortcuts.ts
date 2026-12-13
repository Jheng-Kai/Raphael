import { t } from "./i18n";
import { closeMenu, esc, ico, openPopover } from "./ui";
import { findsName } from "./find-match";
import { IS_MAC, primaryKey } from "../shared/platform";

function shortcutOverlayOpen(allowPalette = false): boolean {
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

export interface Command { id: string; label: string; keys?: string; run(): void }

export function openCommandPalette(anchor: HTMLElement, commands: Command[]): void {
  if (document.querySelector('[data-command-palette]')) { closeMenu(); return; }
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : anchor;
  const panel = openPopover(previous, `<label class="lang-search" data-command-palette>${ico("search")}<input type="search" autocomplete="off" spellcheck="false" aria-label="${esc(t("shortcuts.palette"))}" placeholder="${esc(t("shortcuts.palette"))}"></label><div class="command-results"></div>`, {
    className: "menu conversation-search", role: "dialog", label: t("shortcuts.palette"),
    anchorRect: () => new DOMRect(Math.max(12, (innerWidth - 390) / 2), Math.min(96, innerHeight / 5), Math.min(390, innerWidth - 24), 0),
    onClose: () => previous.focus({ preventScroll: true }),
    onKey: event => {
      if (event.key !== "Enter" || !(event.target instanceof HTMLInputElement)) return false;
      panel.querySelector<HTMLButtonElement>(".command-results button")?.click(); return true;
    },
  });
  const input = panel.querySelector<HTMLInputElement>("input")!;
  const results = panel.querySelector<HTMLElement>(".command-results")!;
  const draw = (): void => {
    const query = input.value.trim().toLocaleLowerCase();
    const found = commands.filter(command => `${command.label} ${command.keys ?? ""}`.toLocaleLowerCase().includes(query) || findsName([command.label], query));
    results.innerHTML = found.map(command => `<button type="button" class="menu-action" data-command="${esc(command.id)}"><span class="mt">${esc(command.label)}</span>${command.keys ? `<span class="note">${esc(command.keys)}</span>` : ""}</button>`).join("") || `<p class="lang-none">${esc(t("shortcuts.empty"))}</p>`;
  };
  input.addEventListener("input", draw);
  results.addEventListener("click", event => {
    const id = (event.target as Element).closest<HTMLElement>("[data-command]")?.dataset.command;
    const command = commands.find(command => command.id === id);
    if (command) { closeMenu(); command.run(); }
  });
  draw(); input.focus();
}
