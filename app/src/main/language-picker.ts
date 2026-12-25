import { fromIme } from "../shared/ime";
import { searchOnCommit } from "./composition";
import { t } from "./i18n";
import { CHECK, closeMenu, esc, ico, openPopover } from "./ui";
import { findsName } from "./find-match";

export interface LanguageChoice { value: string; label: string; english?: string; lead?: string }

const SEARCH_FROM = 8;

const fold = (text: string): string => text.normalize("NFKC").toLocaleLowerCase();

export function languageButtonHTML(languages: readonly LanguageChoice[], current: string, attrs: string): string {
  const shown = languages.find(language => language.value === current) ?? languages[0];
  return `<button type="button" class="btn lang-btn" aria-haspopup="menu" aria-expanded="false"${attrs} aria-label="${esc(`${t("settings.059")}: ${shown?.label ?? ""}`)}">` +
    `${ico("globe")}<span>${esc(shown?.label ?? "")}</span>${ico("down")}</button>`;
}

export function openLanguagePicker(anchor: HTMLElement, languages: readonly LanguageChoice[], current: string, onPick: (value: string) => void,
  words = { label: t("settings.059"), search: t("lang.search"), none: t("lang.none") }, query = ""): void {
  const searchable = languages.length > SEARCH_FROM;
  const rows = (query: string): string => {
    const wanted = fold(query.trim());
    const found = languages.filter(language => !wanted || fold(`${language.lead ?? ""} ${language.label} ${language.english ?? ""} ${language.value}`).includes(wanted) ||
      findsName([language.label, language.english ?? "", language.value], wanted));
    return found.length
      ? found.map(language => `<button type="button" class="menu-choice" role="menuitemradio" tabindex="-1" data-choice="${esc(language.value)}" aria-checked="${language.value === current}">` +
        `${language.lead ? `<span class="mzone">${esc(language.lead)}</span>` : ""}<span class="mt">${esc(language.label)}</span>${language.english && language.english !== language.label ? `<small class="msource">${esc(language.english)}</small>` : ""}` +
        `<span class="ck">${language.value === current ? CHECK : ""}</span></button>`).join("")
      : `<p class="lang-none">${esc(words.none)}</p>`;
  };
  const search = searchable
    ? `<label class="lang-search">${ico("search")}<input type="search" data-choice-search autocomplete="off" spellcheck="false" placeholder="${esc(words.search)}" aria-label="${esc(words.search)}" value="${esc(query)}"></label>`
    : "";
  const panel = openPopover(anchor, `${search}<div class="lang-list" role="group" aria-label="${esc(words.label)}">${rows(query)}</div>`,
    { className: "menu lang-menu", role: "menu", label: words.label });
  const input = panel.querySelector<HTMLInputElement>("[data-choice-search]");
  if (input) searchOnCommit(input, () => { panel.querySelector(".lang-list")!.innerHTML = rows(input.value); });
  input?.addEventListener("keydown", event => {
    if (event.key !== "Enter" || fromIme(event)) return;
    const first = panel.querySelector<HTMLElement>("[data-choice]");
    if (first) { event.preventDefault(); first.click(); }
  });
  panel.addEventListener("click", event => {
    const choice = (event.target as Element).closest<HTMLElement>("[data-choice]");
    if (!choice) return;
    closeMenu();
    anchor.focus({ preventScroll: true });
    if (choice.dataset.choice !== current) onPick(choice.dataset.choice!);
  });
  (input ?? panel.querySelector<HTMLElement>('[aria-checked="true"]') ?? panel).focus({ preventScroll: true });
}
