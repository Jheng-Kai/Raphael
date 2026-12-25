import { openAvatarPicker } from "./member-dialogs";
import { defaultSlimeAvatar } from "./slime";
import { closeMenu, menuIsOpenFor } from "./ui";
import type { Member, MemberPatch } from "./types";

export function openMemberAvatarMenu(anchor: HTMLElement, member: Member, update: (id: number, patch: MemberPatch) => Promise<boolean>): void {
  openAvatarPicker(anchor, {
    slimes: true,
    current: member.avatar || defaultSlimeAvatar(member.id),
    onSlime: (avatar) => void update(member.id, { avatar }).then((saved) => {
      if (saved || !menuIsOpenFor(anchor)) return;
      closeMenu();
      (anchor.isConnected ? anchor : document.querySelector<HTMLElement>(`[data-k="${CSS.escape(anchor.dataset.k ?? "")}"]`))?.focus({ preventScroll: true });
    }),
  });
}
