import { searchOnCommit } from "./composition";
import { emojiSections, searchEmoji, type Emoji, type EmojiSection } from "./emoji-data";
import { t } from "./i18n";
import { spinnerHTML } from "./loading";
import { closeMenu, esc, ico, openPopover } from "./ui";

export const QUICK_REACTIONS = ["👍", "😂", "👎", "❤️", "🎉"] as const;
export const MORE_EMOJI = "+";
const COLUMNS = 8;

export function quickReactionsHTML(chosen: readonly string[], attr: string): string {
  return QUICK_REACTIONS.map((emoji) =>
    `<button type="button" class="btn sm reaction" tabindex="-1" ${attr}="${esc(emoji)}" aria-pressed="${chosen.includes(emoji)}" aria-label="${esc(t("chat.reactionToggle", { p0: emoji }))}">${esc(emoji)}</button>`,
  ).join("") +
    `<button type="button" class="btn sm reaction reaction-more" tabindex="-1" ${attr}="${MORE_EMOJI}" aria-haspopup="dialog" aria-label="${esc(t("chat.emojiMore"))}" data-tooltip="${esc(t("chat.emojiMore"))}">${ico("smilePlus")}</button>`;
}

export function openReactionBar(anchor: HTMLElement, chosen: readonly string[], onPick: (emoji: string) => void): void {
  const el = openPopover(anchor, quickReactionsHTML(chosen, "data-quick"), {
    className: "menu reaction-bar", role: "group", label: t("chat.react"), placement: "below",
    onKey(event) {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return false;
      const buttons = [...el.querySelectorAll("button")], index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[(index + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length].focus();
      return true;
    },
  });
  void emojiSections().catch(() => {});
  el.addEventListener("click", (event) => {
    const button = (event.target as Element).closest<HTMLElement>("[data-quick]");
    if (!button) return;
    const emoji = button.dataset.quick ?? "";
    if (emoji === MORE_EMOJI) return openEmojiPicker(anchor, chosen, onPick);
    closeMenu();
    anchor.focus({ preventScroll: true });
    onPick(emoji);
  });
  el.querySelector<HTMLElement>("button")?.focus();
}

const cellHTML = (emoji: Emoji, chosen: readonly string[]): string =>
  `<button type="button" role="option" class="emoji-cell" tabindex="-1" data-emoji="${esc(emoji.char)}" data-name="${esc(emoji.name)}" aria-label="${esc(emoji.name)}" aria-selected="${chosen.includes(emoji.char)}">${esc(emoji.char)}</button>`;

export function emojiGridHTML(sections: readonly EmojiSection[], query: string, chosen: readonly string[]): string {
  if (query.trim()) {
    const found = searchEmoji(sections, query);
    return found.length ? `<div class="emoji-cells" role="group">${found.map((emoji) => cellHTML(emoji, chosen)).join("")}</div>`
      : `<p class="emoji-none">${esc(t("chat.emojiNone"))}</p>`;
  }
  return sections.map((section) => `<section class="emoji-sec" role="group" aria-label="${esc(section.name)}"><h4 aria-hidden="true">${esc(section.name)}</h4>${blocksHTML(section.emoji, chosen)}</section>`).join("");
}

const BLOCK_ROWS = 4;

function blocksHTML(emoji: readonly Emoji[], chosen: readonly string[]): string {
  const size = BLOCK_ROWS * COLUMNS, blocks: string[] = [];
  for (let at = 0; at < emoji.length; at += size) blocks.push(`<div class="emoji-cells emoji-block">${emoji.slice(at, at + size).map((each) => cellHTML(each, chosen)).join("")}</div>`);
  return blocks.join("");
}

export function openEmojiPicker(anchor: HTMLElement, chosen: readonly string[], onPick: (emoji: string) => void, query = ""): void {
  const el = openPopover(
    anchor,
    `<label class="emoji-find">${ico("search")}<input type="search" autocomplete="off" spellcheck="false" placeholder="${esc(t("chat.emojiSearch"))}" aria-label="${esc(t("chat.emojiSearch"))}"></label>` +
      `<div class="emoji-grid" role="listbox" aria-label="${esc(t("chat.react"))}"><p class="emoji-none">${spinnerHTML()}</p></div>` +
      `<div class="emoji-foot" aria-hidden="true"><span class="emoji-foot-char"></span><span class="emoji-foot-name"></span></div>`,
    { className: "menu emoji-picker", role: "dialog", label: t("chat.react"), placement: "start", onKey: (event) => move(event),
      navigation: { restore: () => {
        const text = input.value;
        return () => { if (anchor.isConnected) openEmojiPicker(anchor, chosen, onPick, text); };
      } },
    },
  );
  const input = el.querySelector<HTMLInputElement>("input")!;
  const grid = el.querySelector<HTMLElement>(".emoji-grid")!;
  const footChar = el.querySelector<HTMLElement>(".emoji-foot-char")!;
  const footName = el.querySelector<HTMLElement>(".emoji-foot-name")!;
  let sections: EmojiSection[] = [];
  const cells = (): HTMLButtonElement[] => [...grid.querySelectorAll<HTMLButtonElement>(".emoji-cell")];
  const name = (cell: HTMLElement | null | undefined): void => {
    footChar.textContent = cell?.dataset.emoji ?? "";
    footName.textContent = cell?.dataset.name ?? "";
  };
  let pass = 0;
  const draw = (): void => {
    const mine = ++pass;
    if (input.value.trim()) { grid.innerHTML = emojiGridHTML(sections, input.value, chosen); grid.scrollTop = 0; name(cells()[0]); return; }
    grid.innerHTML = emojiGridHTML(sections.slice(0, 1), "", chosen);
    grid.scrollTop = 0;
    name(cells()[0]);
    let next = 1;
    const more = (): void => {
      if (mine !== pass || !el.isConnected || next >= sections.length) return;
      grid.insertAdjacentHTML("beforeend", emojiGridHTML(sections.slice(next, next + 2), "", chosen));
      next += 2;
      requestAnimationFrame(more);
    };
    requestAnimationFrame(more);
  };
  const pick = (cell: HTMLElement): void => {
    closeMenu();
    anchor.focus({ preventScroll: true });
    onPick(cell.dataset.emoji ?? "");
  };
  function move(event: KeyboardEvent): boolean {
    const list = cells();
    if (event.target === input) {
      if (event.key === "ArrowDown" && list.length) { list[0].focus(); return true; }
      if (event.key === "Enter" && list.length) { pick(list[0]); return true; }
      return false;
    }
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return false;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -COLUMNS, ArrowDown: COLUMNS }[event.key];
    if (step === undefined) return false;
    const next = at + step;
    if (next < 0) input.focus();
    else list[Math.min(next, list.length - 1)].focus();
    return true;
  }
  grid.addEventListener("click", (event) => {
    const cell = (event.target as Element).closest<HTMLElement>(".emoji-cell");
    if (cell) pick(cell);
  });
  grid.addEventListener("pointerover", (event) => name((event.target as Element).closest<HTMLElement>(".emoji-cell") ?? undefined));
  grid.addEventListener("focusin", (event) => name((event.target as Element).closest<HTMLElement>(".emoji-cell") ?? undefined));
  searchOnCommit(input, draw);
  input.value = query;
  input.focus();
  void emojiSections().then((loaded) => {
    if (!el.isConnected) return;
    sections = loaded;
    draw();
  }).catch(() => {
    if (el.isConnected) grid.innerHTML = `<p class="emoji-none" role="alert">${esc(t("chat.emojiFailed"))}</p>`;
  });
}
