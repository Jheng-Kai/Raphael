import { searchOnCommit } from "./composition";
import { t } from "./i18n";
import { openDialog } from "./member-dialogs";
import { faceHTML, memberRole, memberMatches } from "./members";
import type { Member } from "./types";
import { btn, esc, ico } from "./ui";

export interface PrimaryPickerOptions {
  members: readonly Member[];
  chosen?: number;
  title?: string;
  immediate?: boolean;
}

export function openPrimaryPicker(o: PrimaryPickerOptions): Promise<number | null> {
  return new Promise((resolve) => {
    let chosen: number | null = !o.immediate && o.members.some((member) => member.id === o.chosen) ? o.chosen! : null;
    let answer: number | null = null;
    let first: number | null = null;
    const done = (dialog: { close(): void }): void => {
      if (chosen === null) return;
      answer = chosen;
      dialog.close();
    };
    const title = o.title ?? t("members.primaryTitle");
    const dialog = openDialog({
      title,
      cls: "mb-chat-picker mb-primary-picker",
      navigationSuspend: true,
      body:
        `<label class="field search">${ico("search")}<input type="search" data-primary-search placeholder="${esc(t("members.sidePickerHint"))}" aria-label="${esc(t("members.sidePickerHint"))}" autocomplete="off" spellcheck="false"></label>` +
        `<div class="mb-chat-choices"${o.immediate ? ` role="group"` : ` role="radiogroup"`} aria-label="${esc(title)}"></div>`,
      actions: o.immediate ? {} : {
        secondary: btn(esc(t("common.cancel")), "", ' data-dlg="cancel"'),
        primary: { label: esc(t("members.sidePrimary")), attrs: ' data-dlg="set" disabled' },
      },
      onAct(act, target, d) {
        if (act === "pick" && o.immediate) {
          answer = Number(target.dataset.id);
          d.close();
        } else if (act === "pick") {
          choose(target);
        } else if (act === "set") done(d);
        else d.close();
      },
      onEnter: d => { if (o.immediate && first !== null) { answer = first; d.close(); } else done(d); },
      onClose: () => resolve(answer),
    });
    const input = dialog.el.querySelector<HTMLInputElement>("[data-primary-search]")!;
    const choices = dialog.el.querySelector<HTMLElement>(".mb-chat-choices")!;
    const set = dialog.el.querySelector<HTMLButtonElement>('[data-dlg="set"]');
    function choose(target: HTMLElement): void {
      const previous = choices.querySelector<HTMLElement>('[aria-checked="true"]');
      if (previous !== target) {
        previous?.setAttribute("aria-checked", "false");
        previous?.querySelector(":scope > .i")?.remove();
        const stop = choices.querySelector<HTMLElement>('[tabindex="0"]');
        if (stop) stop.tabIndex = -1;
        target.tabIndex = 0;
        target.setAttribute("aria-checked", "true");
        target.insertAdjacentHTML("beforeend", ico("check"));
        chosen = Number(target.dataset.id);
        set!.disabled = false;
      }
      target.focus();
    }
    function draw(): void {
      const shown = o.members.filter((member) => memberMatches(member, input.value));
      first = shown[0]?.id ?? null;
      if (!shown.some((member) => member.id === chosen)) chosen = null;
      choices.innerHTML = shown.length
        ? shown
            .map((member) =>
              btn(
                `${faceHTML(member, 40)}<span class="mb-chat-text"><b>${esc(member.name)}</b>${member.blurb || memberRole(member) ? `<small>${esc(member.blurb || memberRole(member))}</small>` : ""}</span>${member.id === chosen ? ico("check") : ""}`,
                "mb-chat-choice",
                o.immediate ? ` data-dlg="pick" data-id="${member.id}"` : ` role="radio" tabindex="${member.id === (chosen ?? first) ? 0 : -1}" aria-checked="${member.id === chosen}" data-dlg="pick" data-id="${member.id}"`,
              ),
            )
            .join("")
        : `<p class="mb-none">${esc(t("members.noMatch"))}</p>`;
      if (set) set.disabled = chosen === null;
    }
    choices.addEventListener("pointerover", (event) => {
      const row = (event.target as Element).closest<HTMLElement>(".mb-chat-choice");
      if (!row || row.title) return;
      const cut = [...row.querySelectorAll<HTMLElement>(".mb-chat-text > *")].filter((line) => line.scrollWidth > line.clientWidth);
      if (cut.length) row.title = cut.map((line) => line.textContent).join("\n");
    });
    if (!o.immediate) choices.addEventListener("keydown", event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing || event.keyCode === 229) return;
      const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
      if (!step) return;
      const rows = [...choices.querySelectorAll<HTMLElement>('[role="radio"]')];
      const at = rows.indexOf(event.target as HTMLElement);
      if (at < 0) return;
      event.preventDefault();
      choose(rows[(at + step + rows.length) % rows.length]!);
    });
    searchOnCommit(input, draw);
    draw();
  });
}
