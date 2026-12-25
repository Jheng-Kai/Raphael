import { visibilityGate } from "../window-visibility";

import { onLocaleChange, t } from "../i18n";

import { getVersion } from "@tauri-apps/api/app";
import * as api from "../api";
import { homeHint } from "../dictation";
import { buildGrid, heatmapSVG, heatReading, weeksThatFit } from "../heatmap";
import { bindingLabels } from "../keys";
import { loadingHTML } from "../loading";
import { durationParts, formatCount, hasDictations, periodSpeed } from "../stats";
import type { AppContext, DeviceSettings, Page, PageId, SettingsPane, StatsSummary } from "../types";
import { SHORTCUTS } from "../hotkey-recording";
import { openShortcutEditor } from "../shortcut-editor";
import { btn, claimTip, esc, iconBtn, keys, releaseTip } from "../ui";
import "../dictation-overview.css";

let readings = 0;
const REFRESH_MS = 30_000;
const DAYS_FIRST = 182;
const DAYS_ALL = 371;
const unit = (n: string, u: string): string => `${esc(n)}<small>${esc(u)}</small>`;
const duration = (seconds: number): string =>
  durationParts(seconds)
    .map(([n, u]) => unit(n, u))
    .join("");

const card = (value: string, label: string, none = false): string =>
  `<div class="icard"><div class="v${none ? " none" : ""}">${value}</div><div class="k">${esc(label)}</div></div>`;

function statsHTML(s: StatsSummary): string {
  const all = s.all;
  const speed = s.speed_wpm ?? periodSpeed(all);
  const estimated = (s.estimated_dictations ?? 0) > 0
    ? ` title="${esc(t("home.estimated", { p0: formatCount(s.estimated_words ?? 0) }))}"`
    : "";
  return (
    `<div class="icards"${estimated}>` +
    card(unit(formatCount(all.words), t("home.003")), t("home.004")) +
    card(duration(s.time_saved_seconds), t("home.005")) +
    (speed === null ? card(t("home.006"), t("home.007"), true) : card(unit(formatCount(speed), t("home.008")), t("home.007"))) +
    card(duration(all.audio_seconds), t("home.009")) +
    `</div>`
  );
}

function activitySummary(s: StatsSummary): string {
  const part = (text: string): string => `<span class="num">${esc(text)}</span>`;
  return part(t(s.active_days === 1 ? "home.activeDaysOne" : "home.activeDays", { p0: formatCount(s.active_days) })) + part(t(s.streak_days === 1 ? "home.streakOne" : "home.streak", { p0: formatCount(s.streak_days) })) + part(t(s.longest_streak_days === 1 ? "home.longestOne" : "home.longest", { p0: formatCount(s.longest_streak_days) }));
}

const legend = (): string =>
  `<div class="legend" aria-hidden="true"><span>${esc(t("home.less"))}</span>` +
  [1, 2, 3, 4].map((k) => `<i class="h${k}"></i>`).join("") +
  `<span>${esc(t("home.more"))}</span></div>`;

function activityHTML(s: StatsSummary): string {
  return (
    `<section class="card activity" aria-labelledby="activity-h">` +
    `<div class="activity-head"><h2 id="activity-h">${esc(t("home.activity"))}</h2><div class="activity-sum">${activitySummary(s)}</div>` +
    `<div class="activity-nav">${iconBtn("left", t("home.023"), ' data-act="older"')}${iconBtn("right", t("home.024"), ' data-act="newer"')}</div></div>` +
    `<div class="heat-box"></div>` +
    `<div class="heat-foot">${legend()}</div>` +
    `</section>`
  );
}

export const usageHTML = (s: StatsSummary): string => statsHTML(s) + activityHTML(s);

export function keysCardHTML(d: DeviceSettings): string {
  const shortcut = (name: string, bindings: readonly string[]): string =>
    `<div class="kc-row"><div class="kc-name">${esc(name)}</div>` +
    `<div class="kc-keys">${bindings.map((b) => keys(bindingLabels(b))).join(t("home.017"))}</div></div>`;
  return (
    `<div class="card-head"><h2>${esc(t("home.shortcuts"))}</h2>${btn(esc(t("keys.edit")), "sm", ' data-act="keys-edit"')}</div>` +
    SHORTCUTS.map(({ field, name }) => ((d[field] ?? []).length ? shortcut(name(), d[field] ?? []) : "")).join("") +
    shortcut(t("common.cancel"), ["Escape"])
  );
}

export const overviewHTML = (): string =>
  `<div class="home">` +
  `<div class="home-main"><div class="usage"></div></div>` +
  `<aside class="home-side" aria-label="${esc(t("home.shortcuts"))}">` +
  `<section class="card keys-card"></section></aside>` +
  `</div>` +
  `<p class="ver num home-version" hidden></p>`;

export function createDictationOverview(app: AppContext): Page {
  const el = document.createElement("div");
  el.className = "page page-overview";
  el.dataset.page = "overview";
  el.hidden = true;
  el.innerHTML = overviewHTML();
  const usage = el.querySelector<HTMLElement>(".usage")!;
  const keysCard = el.querySelector<HTMLElement>(".keys-card")!;
  const ver = el.querySelector<HTMLElement>(".ver")!;

  let visible = false;
  const poll = visibilityGate(() => void load(), () => visible);
  let timer: ReturnType<typeof setInterval> | undefined;
  let loads = 0;
  let stats: StatsSummary | null = null;
  let version = "";
  let daysWanted = DAYS_FIRST;
  let back = 0;

  function hintHTML(): string {
    const parts = app.device().dictation_keys.map((binding) => keys(bindingLabels(binding)));
    return `${parts.join(t("home.017"))}<span>${esc(homeHint(app.device().dictation_mode))}</span>`;
  }

  const chartFocus = () => el.querySelector(".heat:focus") ? { date: keyboardDate, reading: !dayTip.hidden } : null;
  function paintGrid(focused = chartFocus()): void {
    const box = el.querySelector<HTMLElement>(".heat-box");
    if (!box || !stats) return;
    const grid = buildGrid(stats.by_day, weeksThatFit(box.clientWidth || 600), back);
    hideDay();
    box.innerHTML = heatmapSVG(grid);
    if (focused) {
      const chart = box.querySelector<SVGSVGElement>(".heat[tabindex]");
      keyboardDate = focused.date;
      chart?.focus({ preventScroll: true });
      if (!focused.reading) hideDay();
    }
    el.querySelector<HTMLButtonElement>('[data-act="older"]')!.disabled = !(grid.older || daysWanted < DAYS_ALL);
    el.querySelector<HTMLButtonElement>('[data-act="newer"]')!.disabled = back === 0;
  }

  function paint(s: StatsSummary | null): void {
    keysCard.innerHTML = keysCardHTML(app.device());
    stats = s;
    if (s && hasDictations(s)) {
      const focused = chartFocus();
      usage.innerHTML = usageHTML(s);
      paintGrid(focused);
    } else if (s) {
      hideDay();
      usage.innerHTML = t("home.025") + t("home.026") + `<p class="hint">${hintHTML()}</p></section>`;
    } else {
      hideDay();
      usage.innerHTML = `<p class="hint">${hintHTML()}</p>`;
    }
  }

  async function load(): Promise<void> {
    const mine = ++loads;
    if (!stats) usage.innerHTML = loadingHTML();
    usage.setAttribute("aria-busy", "true");
    let next: StatsSummary | null;
    try { next = await api.statsSummary(daysWanted); } catch { next = null; }
    if (mine !== loads || !visible) return;
    paint(next);
    usage.setAttribute("aria-busy", "false");
  }
  app.cleared.on("dictation", () => { if (visible) void load(); });

  async function turn(older: boolean): Promise<void> {
    const box = el.querySelector<HTMLElement>(".heat-box");
    if (!box || !stats) return;
    const step = weeksThatFit(box.clientWidth || 600);
    if (!older) {
      back = Math.max(0, back - step);
      paintGrid();
      return;
    }
    if (!buildGrid(stats.by_day, step, back).older && daysWanted < DAYS_ALL) {
      daysWanted = DAYS_ALL;
      try {
        stats = await api.statsSummary(daysWanted);
      } catch {
        return;
      }
    }
    if (buildGrid(stats.by_day, step, back).older) back += step;
    paintGrid();
  }

  const dayTip = document.createElement("div");
  dayTip.id = `heat-reading-${++readings}`;
  dayTip.className = "message-tooltip heat-tip";
  dayTip.setAttribute("role", "tooltip");
  dayTip.hidden = true;
  el.append(dayTip);
  let picked: SVGRectElement | null = null;
  let keyboardDate: string | undefined;
  function hideDay(): void {
    releaseTip(hideDay);
    picked?.classList.remove("is-picked");
    picked?.closest(".heat")?.removeAttribute("aria-describedby");
    picked = null;
    dayTip.hidden = true;
  }
  function showDay(day: SVGRectElement, keys = false): void {
    if (!claimTip(hideDay)) return;
    picked?.classList.remove("is-picked");
    picked = day;
    if (keys) keyboardDate = day.dataset.date;
    dayTip.setAttribute("aria-live", keys ? "polite" : "off");
    day.closest(".heat")?.setAttribute("aria-describedby", dayTip.id);
    day.classList.add("is-picked");
    dayTip.textContent = day.dataset.tip ?? "";
    dayTip.hidden = false;
    const box = day.getBoundingClientRect(), size = dayTip.getBoundingClientRect();
    dayTip.style.left = `${Math.max(8, Math.min(window.innerWidth - size.width - 8, box.left + (box.width - size.width) / 2))}px`;
    dayTip.style.top = `${box.top - size.height - 6 < 8 ? box.bottom + 6 : box.top - size.height - 6}px`;
  }
  const dayOf = (node: EventTarget | null): SVGRectElement | null => (node instanceof Element ? node.closest<SVGRectElement>(".heat rect[data-tip]") : null);
  el.addEventListener("pointerover", (e) => { const day = dayOf(e.target); if (day) showDay(day); });
  el.addEventListener("pointerout", (e) => { if (picked && !dayOf(e.relatedTarget)) hideDay(); });
  el.addEventListener("focusin", event => {
    const chart = event.target;
    if (!(chart instanceof Element) || !chart.matches(".heat[tabindex]:focus-visible")) return;
    const day = chart.querySelector<SVGRectElement>(`rect[data-date="${keyboardDate}"][data-tip]`) ?? heatReading(chart, keyboardDate, "End");
    if (day) showDay(day, true);
  });
  el.addEventListener("focusout", event => {
    if (event.target instanceof Element && event.target.matches(".heat")) {
      keyboardDate = undefined;
      hideDay();
    }
  });
  el.addEventListener("keydown", event => {
    const chart = event.target;
    if (!(chart instanceof Element) || !chart.matches(".heat[tabindex]") || event.altKey || event.ctrlKey || event.metaKey) return;
    const day = heatReading(chart, keyboardDate, event.key);
    if (!day && (event.key !== "Escape" || !picked)) return;
    event.preventDefault();
    event.stopPropagation();
    if (day) showDay(day, true);
    else hideDay();
  });
  document.addEventListener("keydown", () => { if (picked) hideDay(); });
  document.addEventListener("scroll", () => { if (picked) hideDay(); }, { capture: true, passive: true });

  el.addEventListener("click", (e) => {
    const target = e.target as Element;
    const go = target.closest<HTMLElement>("[data-go]");
    if (go) app.go(go.dataset.go as PageId, go.dataset.pane as SettingsPane | undefined);
    const act = target.closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act === "older" || act === "newer") void turn(act === "older");
    else if (act === "keys-edit") openShortcutEditor(app, () => {
      const focused = keysCard.contains(document.activeElement);
      keysCard.innerHTML = keysCardHTML(app.device());
      if (focused) keysCard.querySelector<HTMLElement>('[data-act="keys-edit"]')?.focus({ preventScroll: true });
    });
  });

  let lastWidth = 0;
  new ResizeObserver(() => {
    const width = el.querySelector<HTMLElement>(".heat-box")?.clientWidth ?? 0;
    if (width && Math.abs(width - lastWidth) > 8) {
      lastWidth = width;
      paintGrid();
    }
  }).observe(el);

  getVersion()
    .then((v) => {
      version = v;
      ver.textContent = t("home.027", { p0: v });
    })
    .catch(() => undefined);

  onLocaleChange(() => {
    el.querySelector("aside")!.setAttribute("aria-label", t("home.shortcuts"));
    if (version) ver.textContent = t("home.027", { p0: version });
    paint(stats);
  });

  return {
    id: "dictation",
    el,
    show() {
      visible = true;
      ver.hidden = false;
      void load();
      clearInterval(timer);
      timer = setInterval(() => {
        poll.run();
      }, REFRESH_MS);
    },
    hide() {
      hideDay();
      keyboardDate = undefined;
      visible = false;
      ver.hidden = true;
      loads++;
      clearInterval(timer);
    },
  };
}
