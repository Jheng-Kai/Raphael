import "./member-creator.css";
import { holdForSave, revealInvalid } from "./member-save";
import { describeError } from "./format";
import { t } from "./i18n";
import { type Dialog, openDialog } from "./member-dialogs";
import { cleanName, isMemberNameTaken } from "./members";
import { newMemberSlime, pickSlime, slimeFaceHTML } from "./slime";
import { selectSlimeTab, slimeKeys, slimePickerHTML } from "./slime-tabs";
import type { Member, NewMember } from "./types";
import { clearFieldError, btn, esc, centrePlaceholder, toaster } from "./ui";

const FACE_SIZE = 96, ARRIVING_MS = 700;

export interface MemberCreatorOptions {
  groupId: number | null;
  taken: readonly string[];
  create(member: NewMember): Promise<Member | null>;
}

export function openMemberCreator(o: MemberCreatorOptions): Dialog {
  const initialAvatar = newMemberSlime(o.taken.length);
  let avatar = initialAvatar;
  let busy = false;
  let hop: ReturnType<typeof setTimeout> | undefined;

  const dialog = openDialog({
    title: t("members.newMember"),
    cls: "cr-dialog mb-confirm",
    body: `<div class="cr-face"></div>` +
      `<input id="mb-new-name" class="mb-fin cr-name" placeholder="${esc(t("members.name"))}" aria-label="${esc(t("members.name"))}" autocomplete="off" spellcheck="false">` +
      `<p class="note field-error" role="alert" hidden></p>` +
      `<div class="menu mb-avpop cr-picker" role="group" aria-label="${esc(t("settings.avatar"))}">${slimePickerHTML(avatar, esc)}</div>`,
    actions: {
      secondary: btn(esc(t("common.cancel")), "", ' data-dlg="cancel"'),
      primary: { label: esc(t("members.create")), attrs: ' data-dlg="create" disabled' },
    },
    canClose: () => !busy,
    onAct(act) {
      if (busy) return;
      if (act === "create") void create();
      else if (act === "cancel") dialog.close();
    },
    onEnter() { void create(); },
    navigationSuspend: true,
    navigationDirty: () => avatar !== initialAvatar,
    onClose() { clearTimeout(hop); },
  });

  const name = dialog.el.querySelector<HTMLInputElement>("#mb-new-name")!;
  centrePlaceholder(name);
  const start = dialog.el.querySelector<HTMLButtonElement>('[data-dlg="create"]')!;
  const picker = dialog.el.querySelector<HTMLElement>(".cr-picker")!;
  const refusal = dialog.el.querySelector<HTMLElement>(".field-error")!;

  function drawFace(arriving: boolean): void {
    const face = dialog.el.querySelector<HTMLElement>(".cr-face")!;
    face.innerHTML = slimeFaceHTML({ id: -1, avatar }, FACE_SIZE);
    if (!arriving) return;
    const svg = face.querySelector<SVGElement>("svg.slime")!;
    svg.dataset.state = "arriving";
    clearTimeout(hop);
    hop = setTimeout(() => { svg.dataset.state = "idle"; }, ARRIVING_MS);
  }

  function nameChanged(): void {
    start.disabled = busy || !cleanName(name.value);
    clearFieldError(name);
    refusal.hidden = true;
  }

  async function create(): Promise<void> {
    if (busy) return;
    const wanted = cleanName(name.value);
    if (!wanted) return;
    if (isMemberNameTaken(wanted, o.taken)) {
      name.setAttribute("aria-invalid", "true");
      refusal.textContent = t("members.nameTaken", { p0: wanted });
      refusal.hidden = false;
      revealInvalid(name);
      return;
    }
    busy = true;
    const release = holdForSave(dialog.el);
    start.textContent = t("members.creating");
    try {
      const made = await o.create({ name: wanted, group_id: o.groupId, avatar, greet: true });
      if (!made) return;
      busy = false;
      dialog.close();
    } catch (error) {
      toaster.info(describeError(error));
    } finally {
      busy = false;
      release();
      if (dialog.el.isConnected) {
        start.textContent = t("members.create");
        nameChanged();
      }
    }
  }

  picker.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLElement>("button");
    if (!button || busy) return;
    if (button.dataset.slimeTab) { selectSlimeTab(picker, button.dataset.slimeTab); return; }
    const next = pickSlime(button);
    if (!next) return;
    avatar = next;
    drawFace(true);
  });
  picker.addEventListener("keydown", event => { if (!busy && slimeKeys(picker, event)) event.preventDefault(); });
  name.addEventListener("input", nameChanged);
  drawFace(false);
  name.focus({ preventScroll: true });
  return dialog;
}
