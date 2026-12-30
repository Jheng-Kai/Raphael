import type { ThreadLine } from "./thread-diff";
import { TRANSCRIPT_WINDOW } from "./transcript-window";
import { esc } from "./ui";
import { t } from "./i18n";

export function unreadLine(boundary: number): ThreadLine {
  return { key: `unread:${boundary}`, html: `<li class="thread-new" role="separator" aria-label="${esc(t("chat.newMessages"))}"><span>${esc(t("chat.newMessages"))}</span></li>` };
}

export function openUnread(scroller: HTMLElement, line?: HTMLElement): boolean {
  const header = parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 24;
  const top = line ? Math.max(0, line.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - header) : 0;
  const atLine = !!line && (!!Number(scroller.dataset.windowLater) || scroller.scrollHeight - scroller.clientHeight > top);
  scroller.scrollTop = atLine ? top : scroller.scrollHeight;
  return atLine;
}

export function unreadInTail(index: number, total: number): boolean {
  return total - index <= TRANSCRIPT_WINDOW.initial;
}
