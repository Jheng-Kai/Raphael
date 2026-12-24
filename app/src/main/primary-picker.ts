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
          chosen = Number(target.dataset.id);
          draw();
        } else if (act === "set") done(d);
        else d.close();
      },
      onEnter: d => { if (o.immediate && first !== null) { answer = first; d.close(); } else done(d); },
      onClose: () => resolve(answer),
    });
    const input = dialog.el.querySelector<HTMLInputElement>("[data-primary-search]")!;
    const choices = dialog.el.querySelector<HTMLElement>(".mb-chat-choices")!;
    const set = dialog.el.querySelector<HTMLButtonElement>('[data-dlg="set"]');
    function draw(): void {
      const focused = document.activeElement instanceof HTMLElement && choices.contains(document.activeElement) ? document.activeElement.dataset.id : undefined;
      const shown = o.members.filter((member) => memberMatches(member, input.value));
      first = shown[0]?.id ?? null;
      if (!shown.some((member) => member.id === chosen)) chosen = null;
      choices.innerHTML = shown.length
        ? shown
            .map((member) =>
              btn(
                `${faceHTML(member, 40)}<span class="mb-chat-text"><b>${esc(member.name)}</b>${member.blurb || memberRole(member) ? `<small>${esc(member.blurb || memberRole(member))}</small>` : ""}</span>${member.id === chosen ? ico("check") : ""}`,
                "mb-chat-choice",
                o.immediate ? ` data-dlg="pick" data-id="${member.id}"` : ` role="radio" aria-checked="${member.id === chosen}" data-dlg="pick" data-id="${member.id}"`,
              ),
            )
            .join("")
        : `<p class="mb-none">${esc(t("members.noMatch"))}</p>`;
      if (set) set.disabled = chosen === null;
      if (focused !== undefined) choices.querySelector<HTMLElement>(`[data-id="${focused}"]`)?.focus({ preventScroll: true });
    }
    choices.addEventListener("pointerover", (event) => {
      const row = (event.target as Element).closest<HTMLElement>(".mb-chat-choice");
      if (!row || row.title) return;
      const cut = [...row.querySelectorAll<HTMLElement>(".mb-chat-text > *")].filter((line) => line.scrollWidth > line.clientWidth);
      if (cut.length) row.title = cut.map((line) => line.textContent).join("\n");
    });
    searchOnCommit(input, draw);
    draw();
  });
}
