import { cardKey } from "./card";
import { t } from "./i18n";
import { paintCountButton } from "./owner-bubble";
import { readingArea } from "./reading-area";
import type { MessagePlace, MessageRow, SeenMessage } from "./message-place";
import { windowVisible } from "./window-visibility";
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

type Part<Row> = { row: Row; part: string; last: boolean; node?: HTMLElement; color?: string };

export function unseenMessages<Row extends MessageRow>(scroll: HTMLElement, button: HTMLButtonElement, shown: () => boolean) {
  const parts = new WeakMap<Row, string[]>();
  function keysOf(row: Row, render: (row: Row) => string) {
    const existing = parts.get(row);
    if (existing) return existing;
    const template = document.createElement("template");
    template.innerHTML = render(row);
    const keys = [...bubbles([template.content]).keys()];
    parts.set(row, keys);
    return keys;
  }
  const words = document.createElement("span");
  let previous = new Map<number, Row>(), newest = 0;
  let waiting = new Map<string, Part<Row>>();
  let place: MessagePlace<Row> | undefined, last: Part<Row> | undefined, tail: Row | undefined;
  let boundary: SeenMessage | undefined, opening = false;
  let first: HTMLElement | undefined, whole = false;

  const label = () => {
    const count = button.dataset.news;
    words.textContent = count ? t("chat.moreMessages", { p0: count }) : "";
    if (count) button.prepend(words);
    else words.remove();
    button.title = [t("chat.latest"), words.textContent].filter(Boolean).join(" · ");
    button.setAttribute("aria-label", button.title);
  };
  function display(count: number, color?: string) {
    paintCountButton(button, color);
    const value = count > 99 ? "99+" : count ? String(count) : undefined;
    if (button.dataset.news === value) return;
    if (value) button.dataset.news = value;
    else delete button.dataset.news;
    label();
  }
  function refresh() {
    if (opening || !shown() || !windowVisible() || !scroll.isConnected || scroll.closest("[hidden], [data-rz-view], .ra-stage.is-page")) return;
    if (!waiting.size && !place) return;
    const bottom = !Number(scroll.dataset.windowLater) && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= 2;
    let seen: Part<Row> | undefined, color: string | undefined, count = 0;
    if (bottom) {
      seen = last;
      if (!last) place?.empty?.(tail);
      waiting.clear();
    } else if (waiting.size) {
      const area = readingArea(scroll);
      const above: string[] = [];
      for (const [key, message] of waiting) {
        const box = message.node?.getBoundingClientRect();
        if (box && box.height > 0 && box.top < area.bottom) {
          if (box.top < area.top) above.push(key);
          else {
            seen = message;
            waiting.delete(key);
            for (const earlier of above) waiting.delete(earlier);
            above.length = 0;
          }
          continue;
        }
        count++;
        color = message.color;
      }
    }
    if (seen) place?.save(seen.row, seen.part, seen.last);
    place?.wait?.(waiting.size > 0);
    display(count, color);
  }

  function locate(rows: readonly Row[], render: (row: Row) => string, source: MessagePlace<Row>) {
    place = source;
    opening = true;
    boundary = undefined;
    const { cursor, from, since } = source;
    if (from == null) return -1;
    let index = rows.findIndex(row => row.id === from);
    if (index < 0) index = rows.findIndex(row => row.id > from);
    for (; index >= 0 && index < rows.length; index++) {
      const row = rows[index]!;
      if (since !== undefined && row.id !== cursor?.id && (since === null || row.id < since)) continue;
      const keys = keysOf(row, render);
      let start = 0;
      if (cursor?.id === row.id && cursor.version === row.version && cursor.part) {
        start = keys.indexOf(cursor.part) + 1;
        if (!start) {
          const seq = Number(cursor.part.split(":")[0]);
          start = keys.findIndex(key => Number(key.split(":")[0]) > seq);
          if (start < 0) continue;
        }
      }
      const part = keys[start];
      if (part !== undefined) {
        boundary = { id: row.id, part };
        whole = start === 0;
        return index;
      }
    }
    return -1;
  }

  function mark(node: HTMLElement, part: string) {
    const target = part.endsWith(":0") && !part.startsWith("card:") ? node.closest(".chat-message") ?? node
      : node.closest(".ans-line") ?? node;
    const line = whole ? target.closest(".tn")?.previousElementSibling : undefined;
    first = line?.matches(".thread-new") ? line as HTMLElement : target as HTMLElement;
  }

  function track(rows: readonly Row[], render: (row: Row) => string, color?: (row: Row) => string | undefined) {
    const mounted = new Map<number, HTMLElement[]>();
    for (const line of scroll.querySelectorAll<HTMLElement>(".tn[data-id], .tn[data-room-message], .tn[data-side-message]")) {
      const id = Math.abs(Number(line.dataset.id ?? line.dataset.roomMessage ?? line.dataset.sideMessage));
      const lines = mounted.get(id) ?? [];
      lines.push(line); mounted.set(id, lines);
    }
    const later = Number(scroll.dataset.windowLater) || 0;
    const next = new Map<string, Part<Row>>();
    const pending = new Set([...waiting.values()].map(item => item.row.id));
    const before = previous, high = newest;
    previous = new Map();
    newest = 0;
    let unread = false;
    last = first = undefined;
    tail = rows[rows.length - 1];
    for (const [index, row] of rows.entries()) {
      const id = row.id, old = before.get(id), lines = mounted.get(id);
      previous.set(id, row);
      newest = Math.max(newest, id);
      const at = id === boundary?.id;
      if (!lines && index < rows.length - later && !opening) continue;
      const changed = !opening && (place || before.size) && (old ? !sameWire(old, row) : id > high);
      if (!lines && !changed && !at && !unread && !pending.has(id)) continue;
      const found = lines && bubbles(lines);
      const earlier = changed && old && old.version === row.version ? new Set(keysOf(old, render)) : undefined;
      const keys = found ? [...found.keys()] : keysOf(row, render);
      if (found) parts.set(row, keys);
      for (const [n, part] of keys.entries()) {
        const key = id + "/" + part, node = found?.get(part);
        if (at && part === boundary!.part) {
          unread = opening;
          if (node) mark(node, part);
        }
        const item = { row, part, last: n === keys.length - 1, node, color: color?.(row) };
        if (node) last = item;
        if (opening ? unread : waiting.has(key) || changed && !earlier?.has(part)) next.set(key, item);
      }
    }
    waiting = next;
    refresh();
  }
  label();
  return {
    locate, track, refresh, label,
    first: () => first,
    opened() { opening = false; },
    pending: () => waiting.size > 0,
    reset() {
      previous.clear(); newest = 0; place = boundary = last = tail = first = undefined; opening = false;
      waiting.clear(); display(0);
    },
  };
}
