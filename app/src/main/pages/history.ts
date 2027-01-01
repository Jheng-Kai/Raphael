import { onLocaleChange, t } from "../i18n";

import * as api from "../api";
import { historyEmptyHint } from "../dictation";
import { confirmDelete } from "../member-dialogs";
import { loadingHTML } from "../loading";
import { dayBounds, dayLabel, describeError, formatClock } from "../format";
import { bindingLabels } from "../keys";
import type { AppContext, HistoryItem, Page } from "../types";
import { Deletions, debounce } from "../undo";
import { closeMenu, copyButton, esc, fieldHTML, ico, iconBtn, openMenuOnArrow, swapHTML, tabs, toaster } from "../ui";

const SEARCH_DELAY_MS = 200;
const PAGE_SIZE = 50;

const MAC_APPS: Record<string, string> = {
  "com.apple.mail": "Mail", "com.apple.notes": "Notes", "com.apple.mobilesms": "Messages", "com.apple.safari": "Safari",
  "com.apple.terminal": "Terminal", "com.apple.textedit": "TextEdit", "com.apple.iwork.pages": "Pages", "com.apple.dt.xcode": "Xcode",
  "com.google.chrome": "Chrome", "company.thebrowser.browser": "Arc", "org.mozilla.firefox": "Firefox", "com.microsoft.edgemac": "Edge",
  "com.tinyspeck.slackmacgap": "Slack", "com.hnc.discord": "Discord", "jp.naver.line.mac": "LINE", "ru.keepcoder.telegram": "Telegram",
  "org.telegram.desktop": "Telegram", "net.whatsapp.whatsapp": "WhatsApp", "com.microsoft.teams2": "Teams", "com.tencent.xinwechat": "WeChat",
  "com.facebook.archon": "Messenger", "com.microsoft.outlook": "Outlook", "com.microsoft.word": "Word", "notion.id": "Notion", "md.obsidian": "Obsidian",
  "com.microsoft.vscode": "VS Code", "com.todesktop.230313mzl4w4u92": "Cursor", "dev.zed.zed": "Zed", "com.googlecode.iterm2": "iTerm",
  "dev.warp.warp-stable": "Warp", "com.mitchellh.ghostty": "Ghostty", "com.openai.chat": "ChatGPT", "com.anthropic.claudefordesktop": "Claude",
};

export const programName = (app: string): string =>
  /\.exe$/i.test(app) ? app.slice(0, -4)
    : MAC_APPS[app] ?? (/^[a-z0-9-]+(\.[a-z0-9-]+){2,}$/.test(app) ? app.slice(app.lastIndexOf(".") + 1) : app);

export function historyQuery(query: string, day: string | null, cursor: number | null): api.HistoryQuery {
  const params: api.HistoryQuery = { limit: PAGE_SIZE };
  if (query) params.query = query;
  if (day !== null) [params.after_ms, params.before_ms] = dayBounds(day);
  if (cursor !== null) params.before_ms = cursor;
  return params;
}

type Filter = "all" | "cleaned" | "raw";
const FILTERS: { id: Filter; name: string }[] = [
  { id: "all", get name() { return t("dictionary.001"); } },
  { id: "cleaned", get name() { return t("history.001"); } },
  { id: "raw", get name() { return t("history.002"); } },
];

export function itemHTML(item: HistoryItem, expanded: boolean): string {
  const where = item.kind === "ask" ? t("history.sentTo", { p0: item.target_app || t("agent.title") }) : item.target_app ? programName(item.target_app) : "";
  const meta = [where, item.cleaned ? "" : t("history.002")]
    .filter(Boolean)
    .map(esc)
    .join("　");
  return (
    `<div class="row hrow" data-id="${item.id}" tabindex="0" aria-expanded="${expanded}">` +
    `<div class="time num">${esc(formatClock(item.created_at_ms))}</div>` +
    `<div class="lbl"><div class="txt">${esc(item.text)}</div>${meta ? `<div class="meta">${meta}</div>` : ""}</div>` +
    `<div class="ctl acts">${iconBtn("copy", t("history.003"), ' data-act="copy"')}${iconBtn("trash", t("history.004"), ' data-act="history-delete"', "", { danger: true })}</div></div>` +
    t("history.005", { p0: expanded ? "" : " hidden", p1: esc(item.raw_text) })
  );
}

export interface HistoryPage extends Page {
  setDay(date: string | null): void;
  day(): string | null;
}

export function createHistory(app: AppContext): HistoryPage {
  const el = document.createElement("div");
  el.className = "page";
  el.dataset.page = "history";
  el.hidden = true;
  el.innerHTML =
    t("history.006") +
    `<div class="tools">` +
    tabs(FILTERS.map((f) => ({ id: f.id, label: f.name, attrs: ` data-filter="${f.id}"` })), "all", { label: t("common.filter"), kind: "filter" }) +
    `${fieldHTML(t("history.007"), "", { icon: "search", get label() { return t("history.008"); }, id: "hist-q" })}</div>` +
    `<div class="day-row" hidden></div>` +
    `<div class="days"></div>` +
    `<div class="more" hidden aria-hidden="true"></div>` +
    `<div class="empty" hidden></div>`;
  const search = el.querySelector<HTMLInputElement>("#hist-q")!;
  const dayRow = el.querySelector<HTMLElement>(".day-row")!;
  const days = el.querySelector<HTMLElement>(".days")!;
  const more = el.querySelector<HTMLElement>(".more")!;
  const empty = el.querySelector<HTMLElement>(".empty")!;
  const nextPage = typeof IntersectionObserver === "function"
    ? new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting) && cursor && !pending) void load(true); }, { rootMargin: "400px 0px" })
    : null;
  nextPage?.observe(more);

  let items: HistoryItem[] = [];
  const deletions = new Deletions();
  const expanded = new Set<number>();
  let query = "";
  let cursor: HistoryItem | undefined;
  let failure: (() => string) | null = null;
  let loads = 0;
  let filter: Filter = "all";
  let pending = false;
  let day: string | null = null;

  function paintDay(): void {
    dayRow.hidden = day === null;
    if (day === null) return;
    const all = esc(t("history.dayAll"));
    dayRow.innerHTML =
      `<span class="chip day-chip"><span class="chip-label">${esc(dayLabel(dayBounds(day)[0], Date.now()))}</span>` +
      `<button type="button" class="chip-x" data-act="all-days" aria-label="${all}" title="${all}">${ico("x")}</button></span>`;
  }

  function render(): void {
    paintDay();
    days.setAttribute("aria-busy", String(pending));
    if (pending && items.length === 0) {
      days.innerHTML = loadingHTML();
      empty.hidden = more.hidden = true;
      return;
    }
    const now = Date.now();
    const groups: { label: string; items: HistoryItem[] }[] = [];
    for (const item of items) {
      const label = dayLabel(item.created_at_ms, now);
      const last = groups[groups.length - 1];
      if (last?.label === label) last.items.push(item);
      else groups.push({ label, items: [item] });
    }
    swapHTML(
      days,
      `<div data-stagger="${esc(`${query}|${filter}|${day ?? ""}`)}">` +
        groups
          .map(
            (g) =>
              `<section class="group day"><h3>${esc(g.label)}</h3><div class="list card">` +
              g.items.map((item) => itemHTML(item, expanded.has(item.id))).join("") +
              `</div></section>`,
          )
          .join("") +
        `</div>`,
    );

    more.hidden = !cursor;
    empty.hidden = items.length > 0;
    if (items.length === 0) {
      if (failure) {
        empty.innerHTML = t("history.010", { p0: esc(failure()) });
      } else if (query || filter !== "all") {
        empty.innerHTML = t("history.011");
      } else if (day !== null) {
        empty.innerHTML = t("history.dayEmpty");
      } else {
        const dictate = app.device().dictation_keys[0];
        const key = dictate ? bindingLabels(dictate).join(" + ") : t("history.012");
        empty.innerHTML = t("history.013", { p0: esc(historyEmptyHint(app.device().dictation_mode, key)) });
      }
    }
  }

  async function load(append: boolean): Promise<void> {
    const mine = ++loads;
    const page: HistoryItem[] = [];
    let next = append ? cursor : undefined;
    pending = true;
    if (items.length) {
      paintDay();
      days.setAttribute("aria-busy", "true");
      more.hidden = true;
    } else {
      render();
    }
    const read = deletions.startRead();
    try {
      do {
        const params = historyQuery(query, day, next?.created_at_ms ?? null);
        if (next) params.before_id = next.id;
        const { items: got } = await api.historyList(params);
        if (mine !== loads) return;
        const last = got[got.length - 1];
        if (next && last && last.id === next.id) {
          next = undefined;
          break;
        }
        next = got.length === PAGE_SIZE ? last : undefined;
        for (const item of got) {
          if (filter === "all" || (filter === "cleaned") === item.cleaned) page.push(item);
        }
      } while (next && page.length < PAGE_SIZE);
      const found = deletions.filter(read, page);
      if (append) items.push(...found);
      else items = found;
      cursor = next;
      failure = null;
    } catch (err) {
      if (mine !== loads) return;
      if (!append) items = [];
      cursor = undefined;
      failure = () => describeError(err);
    }
    pending = false;
    render();
  }

  app.cleared.on("dictation", () => {
    loads++;
    items = [];
    expanded.clear();
    cursor = undefined;
    failure = null;
    pending = false;
    render();
  });

  async function remove(id: number): Promise<void> {
    try {
      await api.historyDelete(id);
      deletions.confirm(id);
      items = items.filter((item) => item.id !== id);
      render();
    } catch (err) {
      toaster.info(t("dictionary.024", { p0: describeError(err) }));
    }
  }

  async function copy(id: number, control: HTMLElement): Promise<void> {
    const item = items.find((i) => i.id === id);
    if (!item) return;
    try {
      await copyButton(control, item.text);
    } catch (err) {
      toaster.info(describeError(err));
    }
  }

  function toggle(row: HTMLElement): void {
    const id = Number(row.dataset.id);
    const detail = row.nextElementSibling as HTMLElement;
    detail.hidden = !detail.hidden;
    row.setAttribute("aria-expanded", String(!detail.hidden));
    if (detail.hidden) expanded.delete(id);
    else expanded.add(id);
  }

  const runSearch = debounce(() => {
    const text = search.value.trim();
    if (text === query) return;
    query = text;
    void load(false);
  }, SEARCH_DELAY_MS);

  search.addEventListener("input", runSearch);

  onLocaleChange(() => {
    el.querySelector("h1")!.textContent = t("main.002");
    el.querySelector(".tabs")!.setAttribute("aria-label", t("common.filter"));
    for (const f of FILTERS) {
      const label = el.querySelector<HTMLElement>(`[data-filter="${f.id}"] .tab-label`)!;
      label.dataset.label = f.name;
      label.querySelector("span")!.textContent = f.name;
    }
    search.placeholder = t("history.007");
    search.setAttribute("aria-label", t("history.008"));
    render();
  });

  el.addEventListener("click", (e) => {
    const target = e.target as Element;
    const tab = target.closest<HTMLElement>("[data-filter]");
    if (tab) {
      if (filter === tab.dataset.filter) return;
      filter = tab.dataset.filter as Filter;
      el.querySelectorAll<HTMLElement>("[data-filter]").forEach((b) => b.setAttribute("aria-pressed", String(b === tab)));
      void load(false);
      return;
    }
    const act = target.closest<HTMLElement>("[data-act]");
    const row = target.closest<HTMLElement>(".hrow");
    if (act?.dataset.act === "all-days") {
      day = null;
      void load(false);
      el.querySelector<HTMLElement>("#hist-q")?.focus();
    } else if (act && row) {
      const id = Number(row.dataset.id);
      if (act.dataset.act === "copy") void copy(id, act);
      else if (act.dataset.act === "history-delete") {
        const clock = formatClock(items.find(item => item.id === id)?.created_at_ms ?? 0);
        void confirmDelete(clock, { words: { title: t("confirm.deleteTitle", { p0: clock }), hint: t("members.deleteHint"), action: t("members.delete") } }).then(yes => { if (yes) void remove(id); });
      }
    } else if (row) {
      toggle(row);
    }
  });
  el.addEventListener("keydown", (e) => {
    if (openMenuOnArrow(e)) return;
    if ((e.key === "Enter" || e.key === " ") && (e.target as Element).matches(".hrow")) {
      e.preventDefault();
      toggle(e.target as HTMLElement);
    }
  });

  return {
    id: "history",
    el,
    setDay(date) {
      day = date;
    },
    day: () => day,
    show() {
      void load(false);
    },
    hide() {
      closeMenu();
      runSearch.cancel();
      loads++;
      day = null;
    },
  };
}
