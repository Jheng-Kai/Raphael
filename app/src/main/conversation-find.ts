import { holdPixel, type Line, lineTop, nudgeBy, readLine } from "./reading-line";
import { readingArea } from "./reading-area";
import { revealTableCell } from "./message-table";
import { findPattern, markFindRuns, setFindDisclosure } from "./conversation-find-text";
import { bindNavLayer } from "./nav-layers";
import { onLocaleChange, t } from "./i18n";
import { describeError } from "./format";
import { esc, ico, iconButton } from "./ui";

const surfaces = ".bubble, .ans, .conversation-card, .media-card, .me-file, .attachment-file, .team-file, .rich-block, .message-quote, .pg-card";

export function mountConversationFind(o: { button?: HTMLElement; bar: HTMLElement; thread: HTMLElement; scroll: HTMLElement; load(current: () => boolean): Promise<void>; changed?(open: boolean): void;
  records?(): { key: string; texts: string[] }[] | undefined; reveal?(key: string): void;
}) {
  const controller = new AbortController(), { signal } = controller;
  let opened = false, loading = false, query = "", index = -1, epoch = 0, complete = false, positioned = false;
  let marks: HTMLElement[] = [], timer: ReturnType<typeof setTimeout> | undefined;
  let results: { key: string; occurrence: number }[] | undefined, resultIndex = -1, mounting = false;
  let painted: {query: string; text: string | null; clear(): void} | undefined;
  let opening: { before: number; after: number } | undefined;
  let nudgedAt: number | undefined;
  o.scroll.addEventListener("scroll", () => {
    if (nudgedAt !== undefined && nudgedAt !== o.scroll.scrollTop) resetNudge();
    if (opening && o.scroll.scrollTop !== opening.after) opening = undefined;
  }, { passive: true, signal });
  const restore = new Map<HTMLElement, () => void>();
  o.bar.className = "ra-find";
  o.bar.hidden = true;
  o.bar.innerHTML = `<span class="ra-find-ic">${ico("search")}</span><input type="search" class="ra-find-input" autocomplete="off" spellcheck="false" aria-label="${esc(t("agent.search"))}" placeholder="${esc(t("agent.search"))}">` +
    `<span class="ra-find-count num" role="status" aria-live="polite"></span><span class="ra-find-sep" aria-hidden="true"></span>` +
    iconButton("up", t("chat.findPrevious"), ' data-find="previous"', "ra-tool") +
    iconButton("down", t("chat.findNext"), ' data-find="next"', "ra-tool") +
    iconButton("x", t("agent.searchClose"), ' data-find="close"', "ra-tool");
  const input = o.bar.querySelector<HTMLInputElement>("input")!, count = o.bar.querySelector<HTMLElement>(".ra-find-count")!;
  const stopLocale = onLocaleChange(() => {
    if (o.button) { o.button.title = t("agent.search"); o.button.setAttribute("aria-label", t("agent.search")); }
    input.placeholder = t("agent.search"); input.setAttribute("aria-label", t("agent.search"));
    for (const [action, label] of [["previous", t("chat.findPrevious")], ["next", t("chat.findNext")], ["close", t("agent.searchClose")]]) {
      const button = o.bar.querySelector<HTMLElement>(`[data-find="${action}"]`)!;
      button.title = label!; button.setAttribute("aria-label", label!);
    }
    if (loading) count.textContent = t("common.loading");
    else if (complete) position();
  });
  function clear(): void {
    painted?.clear(); painted = undefined; marks = [];
    for (const node of restore.keys()) if (!o.thread.contains(node)) restore.delete(node);
  }
  function restoreFolds(): void {
    for (const undo of restore.values()) undo();
    restore.clear();
    o.thread.querySelectorAll(".is-search-expanded").forEach(message => message.classList.remove("is-search-expanded"));
  }
  const recordKey = (mark: HTMLElement) => mark.closest<HTMLElement>("[data-key]")?.dataset.key?.replace(/:(?:after:\d+|answer)$/, "");
  function position(scroll = false): void {
    if (results) {
      const target = results[resultIndex];
      const match = target && marks.filter(mark => recordKey(mark) === target.key)[target.occurrence];
      index = match ? marks.indexOf(match) : -1;
    }
    marks.forEach((mark, at) => { mark.classList.toggle("is-current", at === index); if (at === index) mark.setAttribute("aria-current", "true"); else mark.removeAttribute("aria-current"); });
    const total = results?.length ?? marks.length, current = results ? resultIndex : index;
    count.textContent = !query ? "" : total ? `${current + 1}/${total}` : t("chat.findEmpty");
    for (const button of o.bar.querySelectorAll<HTMLButtonElement>('[data-find="next"], [data-find="previous"]')) button.disabled = !complete || !total;
    const mark = marks[index];
    if (mark) {
      if (mark.closest(".message-table")) revealTableCell(mark, restore);
      const source = mark.closest<HTMLPreElement>(".message-diagram > pre");
      const toggle = source?.parentElement?.querySelector('[data-rich-act="view-source"]');
      if (source && toggle && toggle.getAttribute("aria-expanded") !== "true") {
        restore.set(source, () => {
          toggle.setAttribute("aria-expanded", "false");
          source.hidden = source.parentElement?.dataset.diagramState === "rendered";
        });
        toggle.setAttribute("aria-expanded", "true");
        source.hidden = false;
      }
      const message = mark.closest<HTMLElement>('.chat-message, .timeline-event, .event-group');
      const work = mark.closest<HTMLElement>('.work-body');
      if (work?.hidden) {
        const section = work.closest<HTMLElement>('[data-thinking-turn]')!;
        restore.set(work, () => { work.hidden = true; section.classList.remove("is-open"); });
        work.hidden = false; section.classList.add('is-open');
      }
      for (let group = mark.closest('details'); group; group = group.parentElement?.closest('details') ?? null) {
        if (!group.open && !group.querySelector(':scope > summary')?.contains(mark)) {
          const opened = group;
          setFindDisclosure(opened, true);
          restore.set(opened, () => { if (opened.open) setFindDisclosure(opened, false); });
        }
      }
      message?.classList.add("is-search-expanded");
      if (scroll) {
        opening = undefined;
        resetNudge();
        mark.scrollIntoView?.({ block: "center", inline: "nearest" });
      }
    }
  }
  function refresh(newest = false): void {
    if (mounting) return;
    if (opened && complete && painted?.query === query && painted.text === o.thread.textContent && marks.every(mark => o.thread.contains(mark))) return;
    clear();
    if (!opened || !query || !complete) { if (!query) position(); return; }
    const found = markFindRuns(o.thread, query);
    marks = found.marks;
    index = newest ? marks.length - 1 : Math.min(Math.max(index, 0), marks.length - 1);
    position(newest);
    painted = { query, text: o.thread.textContent, clear: found.clear };
  }
  async function search(): Promise<void> {
    const mine = ++epoch;
    query = input.value.trim(); complete = false; results = undefined;
    if (!query) {
      held(inView(), () => { clear(); restoreFolds(); });
      complete = true; positioned = false; position(); return;
    }
    clear();
    count.textContent = t("common.loading");
    try {
      await o.load(() => opened && mine === epoch);
      if (!opened || mine !== epoch) return;
      loading = false;
      const records = o.records?.();
      complete = true;
      if (records) {
        const pattern = findPattern(query);
        results = records.flatMap(record => {
          let occurrence = 0;
          return record.texts.flatMap(text => Array.from(text.matchAll(pattern), () => ({ key: record.key, occurrence: occurrence++ })));
        });
        resultIndex = results.length - 1;
        revealResult(-1, !positioned);
      } else refresh(!positioned);
      if (marks.length) positioned = true;
    } catch (error) {
      if (!opened || mine !== epoch) return;
      loading = false;
      count.textContent = describeError(error);
    }
  }
  function resetNudge(): void {
    if (nudgedAt === undefined) return;
    nudgeBy(o.thread, 0, true);
    nudgedAt = undefined;
  }
  interface Reading { target: Line | HTMLElement; top: number }
  function restoreReading(reading: Reading, move = 0, room = 0): void {
    const margin = holdPixel(o.scroll, o.thread === o.scroll ? null : o.thread, reading.target, reading.top + move, 0, room);
    if (margin) nudgedAt = o.scroll.scrollTop;
  }
  function held(reading: Reading | undefined, change: () => void): void {
    resetNudge();
    change();
    if (reading) restoreReading(reading);
  }
  function inView(): Reading | undefined {
    const folds = (element: HTMLElement) => {
      for (const group of restore.keys()) {
        if (group.contains(element) && !group.querySelector(":scope > summary")?.contains(element)) return true;
      }
      return false;
    };
    const line = readLine(o.scroll, o.thread.children, undefined, restore.size ? folds : undefined);
    const at = line && lineTop(line);
    if (line && at !== null) return { target: line, top: at };
    const view = readingArea(o.scroll);
    for (const selector of [".message-text > *, .rich-block, .attachment-file, .media-card, .pg-card", surfaces, ".message-text, .chat-message, .timeline-event, .event-group"]) {
      for (const target of o.thread.querySelectorAll<HTMLElement>(selector)) {
        const box = target.getBoundingClientRect();
        if (box.height && box.bottom > view.top && box.top < view.bottom && !folds(target)) return { target, top: box.top };
      }
    }
  }
  function open(): void {
    if (signal.aborted) return;
    const alreadyOpen = opened;
    opened = true;
    o.changed?.(true);
    if (!alreadyOpen) {
      bindNavLayer(o.bar, close, { restore: () => () => open() });
      const before = o.scroll.scrollTop, reading = inView();
      resetNudge();
      o.bar.hidden = false;
      if (reading) {
        const added = (lineTop(reading.target) ?? reading.top) - reading.top;
        const find = o.bar.getBoundingClientRect();
        let move = 0;
        if (added > 0 && find.width && find.height) {
          const gap = parseFloat(getComputedStyle(o.bar).getPropertyValue("--sp-2")) || 8;
          const edge = find.bottom + gap, room = Math.min(added, find.height + gap);
          for (const node of o.thread.querySelectorAll<HTMLElement>(surfaces)) {
            const box = node.getBoundingClientRect();
            if (box.width && box.height && box.left < find.right && box.right > find.left &&
                box.bottom - added > find.top && box.top - added < edge) {
              move = Math.max(move, Math.min(room, edge - (box.top - added)));
              if (move === room) break;
            }
          }
        }
        restoreReading(reading, move, added);
        if (move) o.scroll.dispatchEvent(new CustomEvent("conversation-hold"));
      }
      opening = { before, after: o.scroll.scrollTop };
      o.button?.setAttribute("aria-expanded", "true");
    }
    input.focus({ preventScroll: true });
  }
  function close(focus = true): void {
    const back = opening && opening.after === o.scroll.scrollTop ? opening.before : undefined;
    opening = undefined;
    held(back === undefined ? inView() : undefined, () => {
      epoch++; clearTimeout(timer); opened = false; positioned = false; query = ""; input.value = ""; results = undefined; clear(); restoreFolds();
      loading = complete = false; count.textContent = "";
      o.changed?.(false);
      o.bar.hidden = true; o.button?.setAttribute('aria-expanded', 'false');
    });
    if (back !== undefined) o.scroll.scrollTop = back;
    if (focus) o.button?.focus({preventScroll:true});
  }
  function revealResult(delta: number, scroll: boolean): void {
    while (results?.length) {
      const target = results[resultIndex]!;
      mounting = true;
      try { o.reveal?.(target.key); } finally { mounting = false; }
      refresh();
      const shown = marks.filter(mark => recordKey(mark) === target.key).length;
      if (target.occurrence < shown) break;
      results = results.filter(item => item.key !== target.key || item.occurrence < shown);
      resultIndex -= target.occurrence - shown + (delta < 0 ? 1 : 0);
      if (resultIndex < 0) resultIndex = results.length - 1;
      if (resultIndex >= results.length) resultIndex = 0;
    }
    position(scroll);
  }
  function move(delta: number): void {
    if (!complete) return;
    if (results?.length) {
      resultIndex = (resultIndex + delta + results.length) % results.length;
      revealResult(delta, true);
    } else if (marks.length) { index = (index + delta + marks.length) % marks.length; position(true); }
  }
  o.button?.addEventListener('click', () => opened ? close() : open(), { signal });
  o.bar.addEventListener('click', event => {
    const action = (event.target as Element).closest<HTMLElement>('[data-find]')?.dataset.find;
    if (action === 'close') close(); else if (action) move(action === 'previous' ? -1 : 1);
  }, { signal });
  input.addEventListener('input', () => {
    epoch++; complete = false; clearTimeout(timer);
    loading = !!input.value.trim();
    count.textContent = loading ? t("common.loading") : "";
    positionButtons();
    timer = setTimeout(() => void search(), 200);
  }, { signal });
  function positionButtons(): void { for (const button of o.bar.querySelectorAll<HTMLButtonElement>('[data-find="next"], [data-find="previous"]')) button.disabled = true; }
  input.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    if (event.key === 'Enter') { event.preventDefault(); move(event.shiftKey ? -1 : 1); }
  }, { signal });
  function dispose(): void {
    if (signal.aborted) return;
    controller.abort(); stopLocale();
    if (opened) close(false);
    else { epoch++; clearTimeout(timer); clear(); }
    resetNudge();
  }
  return { open, close, refresh: () => refresh(), isOpen: () => opened, dispose };
}
