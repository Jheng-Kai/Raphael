import type { MemberReaction } from "./types";
import { openReactionBar, quickReactionsHTML } from "./emoji-picker";
import { DRAG_PX, overflowAt } from "./context-menu";
import { TEXT_ENTRY } from "./dismissals";
import { t } from "./i18n";
import { messageSelection } from "./message-selection";
import { closeMenu, copyButton, copyRich, esc, iconButton, openMenu, pointMenu } from "./ui";

export const reactionControlHTML = (): string => iconButton("smile", t("chat.react"), ' data-act="react-message" aria-expanded="false"').replace(" title=", " data-tooltip=");
export const ownReaction = (reactions: readonly string[] | undefined): readonly string[] => (reactions ?? []).slice(-1);
export function reactionRowHTML(reactions: readonly string[] = [], members: MemberReaction[] = []): string {
  const own = ownReaction(reactions);
  const groups = new Map<string, string[]>();
  for (const { emoji, name } of members) groups.set(emoji, [...(groups.get(emoji) ?? []), name || t("agent.title")]);
  const badges = Array.from(groups, ([emoji, names]) =>
    `<span class="btn sm reaction" role="img" aria-label="${esc(names.join(", ") + " " + emoji)}" data-tooltip="${esc(names.join(", "))}">${esc(emoji)}${names.length > 1 ? " " + names.length : ""}</span>`).join("");
  return own.length || badges ? `<div class="message-reactions" aria-label="${esc(t("chat.reactions"))}">${own.map(emoji => `<button type="button" class="btn sm reaction" data-reaction="${esc(emoji)}" aria-pressed="true" aria-label="${esc(t("chat.reactionToggle", { p0: emoji }))}">${esc(emoji)}</button>`).join("")}${badges}</div>` : "";
}
const FIRST_BUBBLE = /<div class="(?:ans|bubble)(?=[\s"])[^"]*"[^>]*>/;
export function withReactions(html: string, reactions: readonly string[] | undefined, members?: MemberReaction[]): string {
  const row = reactionRowHTML(reactions, members);
  const bubble = row ? FIRST_BUBBLE.exec(html) : null;
  return !row ? html : bubble ? html.slice(0, bubble.index + bubble[0].length) + row + html.slice(bubble.index + bubble[0].length) : html + row;
}
export function menuReactionsHTML(reactions: readonly string[]): string {
  return `<div class="menu-reactions" role="group" aria-label="${esc(t("chat.react"))}">${quickReactionsHTML(ownReaction(reactions), "data-lead")}</div>`;
}

export interface MessageMetadataSource {
  reactions: readonly string[];
  react(emoji: string, active: boolean): Promise<unknown>;
}
export function mountMessageMetadata(host: HTMLElement, source: (control: HTMLElement) => MessageMetadataSource | null, refresh: (button: HTMLElement) => void, fail: (error: unknown) => void): () => void {
  let alive = true;
  const onClick = (event: Event): void => {
    const button = (event.target as Element).closest<HTMLElement>('[data-act="react-message"], [data-reaction]');
    if (!button || !host.contains(button) || (button as HTMLButtonElement).disabled) return;
    const message = source(button);
    if (!message) return;
    const own = ownReaction(message.reactions);
    const react = (emoji: string): void => {
      void message.react(emoji, !own.includes(emoji)).then(() => { if (alive) refresh(button); }).catch(fail);
    };
    if (button.dataset.reaction) react(button.dataset.reaction);
    else if (button.dataset.act === "react-message") openReactionBar(button, own, react);
  };
  host.addEventListener("click", onClick);
  return () => { alive = false; host.removeEventListener("click", onClick); };
}

const ROW_ICONS = { "copy-message": "copy", "copy-picture": "copy", "read-aloud": "volume2", "react-message": "smile", thread: "chat", reply: "reply" } as const;
export function mountRowMenu(host: HTMLElement): void {
  let press: { x: number; y: number } | null = null;
  host.addEventListener("pointerdown", event => { press = event.button === 2 ? { x: event.clientX, y: event.clientY } : null; }, true);
  host.addEventListener("contextmenu", event => {
    const target = event.target as Element, message = target.closest<HTMLElement>(".chat-message"), from = press;
    press = null;
    if (!message || event.defaultPrevented || overflowAt(target) || target.closest(TEXT_ENTRY)) return;
    const keyboard = event.button !== 2;
    const parts = message.hasAttribute("data-room-part") ? message.parentElement! : message;
    const shared = message.querySelector(":scope > .message-actions, :scope > .ans-line > .shared-actions") ??
      parts.querySelector(":scope > [data-room-part] > .message-actions, :scope > [data-room-part] > .ans-line > .shared-actions");
    const focused = document.activeElement;
    const origin = keyboard && focused && parts.contains(focused) ? focused : target;
    const line = origin.closest(".ans-line") ?? (keyboard ? [...parts.querySelectorAll(".ans-line")].pop() : null);
    const own = line?.querySelector(":scope > .message-actions");
    const rows = [own, shared];
    const selected = messageSelection(message);
    const elsewhere = own !== shared && shared?.classList.contains("shared-actions") ? shared : null;
    const buttons = [...new Set(rows)].flatMap(row => [...(row?.querySelectorAll<HTMLButtonElement>("button:not([hidden])") ?? [])]
      .filter(button => row !== elsewhere || !["copy-message", "read-aloud"].includes(button.dataset.act ?? "")));
    const actions = buttons.flatMap(button => {
      const icon = ROW_ICONS[(button.dataset.act ?? button.dataset.roomAct) as keyof typeof ROW_ICONS];
      return icon ? [{ label: button.getAttribute("aria-label")!, icon, run() {
        closeMenu();
        if (selected && button.dataset.act === "copy-message") {
          void copyButton(button, selected.html ? () => copyRich(selected.text, selected.html) : selected.text);
        } else button.click();
      } }] : [];
    });
    if (!actions.length) return;
    event.preventDefault();
    if (event.button === 2 && from && Math.hypot(event.clientX - from.x, event.clientY - from.y) > DRAG_PX) return;
    const control = "button:not(:disabled, [hidden]), a[href], [tabindex='0'], input:not(:disabled)";
    const invoker = focused instanceof HTMLElement && focused !== document.body && !focused.closest("#app-popover, #app-submenu") ? focused
      : target.closest<HTMLElement>(control) ?? line?.querySelector<HTMLElement>(".message-actions button:not([hidden])") ?? shared?.querySelector<HTMLElement>(control);
    const edge = keyboard ? (line?.querySelector(".ans") ?? message.querySelector(".bubble, .attachment-picture") ?? message).getBoundingClientRect() : null;
    pointMenu(message, { x: edge?.right ?? event.clientX, y: edge ? edge.top + edge.height / 2 : event.clientY, invoker: invoker ?? undefined });
    openMenu(message, [], "", () => {}, undefined, actions, { className: "mb-menu" });
  });
}
