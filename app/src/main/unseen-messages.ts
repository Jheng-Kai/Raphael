import { cardKey } from "./card";
import { t } from "./i18n";
import { ownerBubble } from "./owner-bubble";
import { readingArea } from "./reading-area";
import { sameWire } from "./thread-render";

const contents = ".chat-message[data-message]:not(.owner-message), [data-room-part], .conversation-card, .pg-link";

function bubbles(lines: ParentNode[]) {
  const result = new Map<string, HTMLElement>();
  let card = 0;
  for (const line of lines) for (const item of line.querySelectorAll<HTMLElement>(contents)) {
    if (item.closest('.me, .work-section, .timeline-event, .handoff-event, [data-owner-kind="ask_owner"], [data-room-placeholder]') || item.parentElement?.closest(contents)) continue;
    const key = item.dataset.message ?? item.dataset.roomPart;
    if (key === undefined) {
      result.set("card:" + (item.dataset.page ?? cardKey(item) ?? card++), item);
    } else {
      const parts = item.querySelectorAll<HTMLElement>(":scope > .ans-line > .ans, :scope > .ans:not(.progress), :scope > .rich-block, :scope > .math-display");
      if (parts.length) parts.forEach((part, index) => result.set(key + ":" + index, part));
      else if (!item.querySelector(".progress")) result.set(key + ":0", item);
    }
  }
  return result;
}

export function unseenMessages<Row extends { id: number }>(scroll: HTMLElement, button: HTMLButtonElement) {
  const waiting = new Map<string, { id: number; node?: HTMLElement; color?: string }>();
  const words = document.createElement("span");
  let previous = new Map<number, Row>(), newest = 0;
  const known = new Map<number, Set<string>>();
  const label = () => {
    const count = button.dataset.news;
    words.textContent = count ? t("chat.moreMessages", { p0: count }) : "";
    if (count) button.prepend(words);
    else words.remove();
    button.title = [t("chat.latest"), words.textContent].filter(Boolean).join(" · ");
    button.setAttribute("aria-label", button.title);
  };
  const refresh = () => {
    if (button.hidden) waiting.clear();
    const bottom = waiting.size ? readingArea(scroll).bottom : 0;
    let color: string | undefined;
    for (const [key, message] of waiting) {
      const box = message.node?.getBoundingClientRect();
      if (box && box.height > 0 && box.top < bottom) waiting.delete(key);
      else color = message.color;
    }
    if (color) {
      const { fill, words } = ownerBubble(color);
      button.style.setProperty("--member-bubble", fill);
      button.style.setProperty("--member-ink", "var(--on-tint-" + words + ")");
    } else if (button.style.getPropertyValue("--member-bubble")) {
      button.style.removeProperty("--member-bubble");
      button.style.removeProperty("--member-ink");
    }
    const count = waiting.size > 99 ? "99+" : waiting.size ? String(waiting.size) : undefined;
    if (button.dataset.news === count) return;
    if (count) button.dataset.news = count;
    else delete button.dataset.news;
    label();
  };
  const clear = () => { waiting.clear(); refresh(); };
  function track(rows: readonly Row[], render: (row: Row) => string, color?: (row: Row) => string | undefined) {
    const before = previous, last = newest;
    previous = new Map(rows.map(row => [row.id, row]));
    for (const row of rows) newest = Math.max(newest, row.id);
    if (!before.size || button.hidden) { known.clear(); clear(); return; }
    const mounted = new Map<number, HTMLElement[]>();
    for (const line of scroll.querySelectorAll<HTMLElement>(".tn[data-id], .tn[data-room-message]")) {
      const id = Number(line.dataset.id ?? line.dataset.roomMessage);
      const lines = mounted.get(id) ?? [];
      lines.push(line); mounted.set(id, lines);
    }
    const project = (row: Row) => {
      const template = document.createElement("template");
      template.innerHTML = render(row);
      return bubbles([template.content]);
    };
    const later = Number(scroll.dataset.windowLater) || 0;
    const below = later ? new Set(rows.slice(-later).map(row => row.id)) : undefined;
    const pending = new Set(waiting.keys()), unseen = new Set([...waiting.values()].map(item => item.id));
    for (const row of rows) {
      const id = row.id, old = before.get(id), lines = mounted.get(id);
      if ((!old && id <= last) || (!lines && !below?.has(id))) continue;
      if (sameWire(old, row)) {
        if (!unseen.has(id)) continue;
        if (!lines) {
          for (const part of known.get(id) ?? []) {
            const key = id + "/" + part, item = waiting.get(key);
            if (item) { item.node = undefined; pending.delete(key); }
          }
          continue;
        }
      }
      const found = lines ? bubbles(lines) : project(row);
      const seen = known.get(id) ?? new Set(old ? project(old).keys() : []);
      for (const [part, node] of found) {
        const key = id + "/" + part;
        if (!seen.has(part) || pending.delete(key)) waiting.set(key, { id, node: lines ? node : undefined, color: color?.(row) });
        seen.add(part);
      }
      known.set(id, seen);
    }
    for (const key of pending) waiting.delete(key);
    refresh();
  }
  return { track, refresh, clear, label, reset() { previous.clear(); newest = 0; known.clear(); clear(); } };
}
