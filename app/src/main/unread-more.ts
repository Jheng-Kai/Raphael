import { t } from "./i18n";
import { memberColor, paintCountButton } from "./owner-bubble";
import { ico, reducedMotion } from "./ui";

const UNREAD = '.mb-dot:is([data-light="message"], [data-light="done"])';
const COVERED = 24;

export function unreadMore(area: HTMLElement): () => void {
  const button = (up: boolean): HTMLButtonElement => {
    const edge = document.createElement("div"), more = document.createElement("button");
    edge.className = `unread-edge ${up ? "is-above" : "is-below"}`;
    more.type = "button";
    more.className = "btn unread-more";
    more.hidden = true;
    more.innerHTML = `${ico(up ? "arrowUp" : "arrowDown")}<span></span>`;
    paintCountButton(more, memberColor({ id: 0 }));
    more.addEventListener("click", () => {
      const row = beyond(up);
      if (!row) return;
      const box = row.getBoundingClientRect(), view = area.getBoundingClientRect();
      area.scrollBy({ top: box.top + box.height / 2 - (view.top + view.height / 2), behavior: reducedMotion() ? "auto" : "smooth" });
    });
    edge.append(more);
    if (up) area.before(edge); else area.after(edge);
    return more;
  };
  const beyond = (up: boolean): HTMLElement | undefined => {
    const view = area.getBoundingClientRect();
    const rows = [...area.querySelectorAll<HTMLElement>(UNREAD)].map(dot => dot.closest<HTMLElement>(".mb-row") ?? dot).filter(row => {
      const { top, height } = row.getBoundingClientRect(), middle = top + height / 2;
      return height > 0 && (up ? middle < view.top : middle > view.bottom - COVERED);
    });
    return up ? rows[rows.length - 1] : rows[0];
  };
  const above = button(true), below = button(false);
  let frame = 0;
  const look = (): void => {
    frame = 0;
    for (const more of [above, below]) {
      const words = t("members.moreUnread");
      more.hidden = !beyond(more === above);
      more.title = words;
      more.setAttribute("aria-label", words);
      more.lastElementChild!.textContent = words;
    }
  };
  const later = (): void => { frame ||= requestAnimationFrame(look); };
  area.addEventListener("scroll", later, { passive: true });
  const changed = new MutationObserver(later), sized = new ResizeObserver(later);
  changed.observe(area, { childList: true, subtree: true });
  sized.observe(area);
  if (area.firstElementChild) sized.observe(area.firstElementChild);
  return () => {
    cancelAnimationFrame(frame);
    area.removeEventListener("scroll", later);
    changed.disconnect();
    sized.disconnect();
  };
}
