import { openReactionBar, quickReactionsHTML } from "./emoji-picker";
import { t } from "./i18n";
import { esc, iconButton } from "./ui";

export const reactionControlHTML = (): string => iconButton("smile", t("chat.react"), ' data-act="react-message" aria-expanded="false"').replace(" title=", " data-tooltip=");
export const ownReaction = (reactions: readonly string[] | undefined): readonly string[] => (reactions ?? []).slice(-1);
export function reactionRowHTML(reactions: readonly string[] = []): string {
  const own = ownReaction(reactions);
  return own.length ? `<div class="message-reactions" aria-label="${esc(t("chat.reactions"))}">${own.map(emoji => `<button type="button" class="btn sm reaction" data-reaction="${esc(emoji)}" aria-pressed="true" aria-label="${esc(t("chat.reactionToggle", { p0: emoji }))}">${esc(emoji)}</button>`).join("")}</div>` : "";
}
const FIRST_BUBBLE = /<div class="(?:ans|bubble)(?=[\s"])[^"]*"[^>]*>/;
export function withReactions(html: string, reactions: readonly string[] | undefined): string {
  const row = reactionRowHTML(reactions);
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
export function mountMessageMetadata(host: HTMLElement, source: (control: HTMLElement) => MessageMetadataSource | null, refresh: () => void, fail: (error: unknown) => void): () => void {
  let alive = true;
  const onClick = (event: Event): void => {
    const button = (event.target as Element).closest<HTMLElement>('[data-act="react-message"], [data-reaction]');
    if (!button || !host.contains(button) || (button as HTMLButtonElement).disabled) return;
    const message = source(button);
    if (!message) return;
    const own = ownReaction(message.reactions);
    const react = (emoji: string): void => {
      void message.react(emoji, !own.includes(emoji)).then(() => { if (alive) refresh(); }).catch(fail);
    };
    if (button.dataset.reaction) react(button.dataset.reaction);
    else if (button.dataset.act === "react-message") openReactionBar(button, own, react);
  };
  host.addEventListener("click", onClick);
  return () => { alive = false; host.removeEventListener("click", onClick); };
}
