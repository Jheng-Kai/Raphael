import * as api from "./api";
import { describeError } from "./format";
import { onLocaleChange, t } from "./i18n";
import { routineSentenceHTML } from "./members";
import type { ProactiveBuiltin, ProactiveOverview } from "./types";
import { esc, fieldHTML, tg, toaster } from "./ui";

export const PROACTIVE_LIMITS = [
  ["proactive_open_proposals", "proactive.limit.open", 1, 50],
  ["proactive_hourly_proposals", "proactive.limit.hourly", 0, 20],
  ["proactive_step_attempts", "proactive.limit.attempts", 1, 5],
  ["connector_suggestion_quiet_days", "proactive.limit.pause", 0, 365],
] as const;

export interface ProactiveSettingsHost {
  redraw(): void;
  changed(): void;
}

export interface ProactiveSettings {
  html(): string;
  limitsHTML(): string;
  stamp(): unknown;
  routineIds(): number[];
  load(): Promise<void>;
  click(target: Element): boolean;
  change(target: Element): boolean;
}

export function createProactiveSettings(host: ProactiveSettingsHost): ProactiveSettings {
  let builtin: ProactiveBuiltin[] = [];
  let limits: Record<string, number> = {};
  let loads = 0;
  const busy = new Set<string>();

  async function load(): Promise<void> {
    const mine = ++loads;
    try {
      const read = await api.core<ProactiveOverview>("proactive.overview");
      if (mine !== loads) return;
      builtin = read.builtin ?? [];
      limits = read.limits ?? {};
    } catch {
      if (mine !== loads) return;
    }
    host.redraw();
  }

  function html(): string {
    if (!builtin.length) return "";
    const rows = builtin.map(row =>
      `<div class="mb-routine-row" data-k="rz-builtin:${row.key}"><span class="rz-builtin-row"><span class="mb-rt-main"><b>${esc(row.title)}</b><span>${routineSentenceHTML({ schedule: row.schedule })}</span></span></span>` +
      tg(row.enabled, t("members.routineSwitch", { p0: row.title }), ` data-rz-builtin="${row.key}" data-k="rz-builtin-toggle:${row.key}"${busy.has(row.key) ? " disabled" : ""}`) + `</div>`).join("");
    return `<div class="mb-dh"><span>${esc(t("proactive.builtin"))}</span></div><div class="mb-rts mb-card rz-builtin">${rows}<p class="rz-note">${esc(t("proactive.builtinNote"))}</p></div>`;
  }

  function limitsHTML(): string {
    if (!builtin.length) return "";
    const fields = PROACTIVE_LIMITS.filter(([key]) => Number.isFinite(limits[key])).map(([key, word]) =>
      `<div class="rz-limit" data-k="rz-limit:${key}"><span>${esc(t(word))}</span>${fieldHTML("", String(limits[key]), { id: `rz-limit-${key}`, label: t(word), num: true, w: 68, max: 3 })}</div>`).join("");
    return fields ? `<div class="mb-dh"><span>${esc(t("proactive.limits"))}</span></div><div class="mb-card rz-limits">${fields}</div>` : "";
  }

  function click(target: Element): boolean {
    const toggle = target.closest<HTMLButtonElement>("[data-rz-builtin]");
    if (!toggle) return false;
    const row = builtin.find(item => item.key === toggle.dataset.rzBuiltin);
    if (!row || busy.has(row.key)) return true;
    const enabled = !row.enabled;
    row.enabled = enabled;
    busy.add(row.key);
    toggle.setAttribute("aria-checked", String(enabled));
    void api.core<{ builtin: ProactiveBuiltin[] }>("proactive.builtin_set", { key: row.key, enabled })
      .then(result => { builtin = result.builtin ?? builtin; host.changed(); })
      .catch(error => { row.enabled = !enabled; toaster.info(describeError(error)); })
      .finally(() => { busy.delete(row.key); host.redraw(); });
    return true;
  }

  function change(target: Element): boolean {
    if (!(target instanceof HTMLInputElement) || !target.id.startsWith("rz-limit-")) return false;
    const limit = PROACTIVE_LIMITS.find(([key]) => `rz-limit-${key}` === target.id);
    if (!limit) return true;
    const [key, , low, high] = limit;
    const before = limits[key];
    const typed = Number(target.value.trim());
    if (!target.value.trim() || !Number.isInteger(typed)) { target.value = String(before); return true; }
    const value = Math.min(high, Math.max(low, typed));
    target.value = String(value);
    if (value === before) return true;
    limits = { ...limits, [key]: value };
    void api.settingsSet(key, value)
      .catch(error => { limits = { ...limits, [key]: before }; toaster.info(describeError(error)); })
      .finally(() => host.redraw());
    return true;
  }

  onLocaleChange(() => { if (builtin.length) void load(); });

  return {
    html, limitsHTML, load, click, change,
    stamp: () => [builtin, limits, [...busy]],
    routineIds: () => builtin.flatMap(row => row.routine_id === null ? [] : [row.routine_id]),
  };
}
