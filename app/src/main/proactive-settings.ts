import * as api from "./api";
import { holdForSave } from "./member-save";
import { describeError } from "./format";
import { onLocaleChange, t } from "./i18n";
import { routineSentenceHTML } from "./members";
import { openRoutineView } from "./routine-view";
import type { ProactiveBuiltin, ProactiveOverview } from "./types";
import { esc, tg, toaster } from "./ui";

export interface ProactiveSettingsHost {
  visible?(): boolean;
  redraw(): void;
  changed(): void;
}

export interface ProactiveSettings {
  html(): string;
  stamp(): unknown;
  routineIds(): number[];
  load(): Promise<void>;
  click(target: Element): boolean;
}

export function createProactiveSettings(host: ProactiveSettingsHost): ProactiveSettings {
  let builtin: ProactiveBuiltin[] = [];
  let loads = 0;
  const busy = new Map<string, boolean>();

  async function load(): Promise<void> {
    if (host.visible && !host.visible()) return;
    const mine = ++loads;
    try {
      const read = await api.core<ProactiveOverview>("proactive.overview");
      if (mine !== loads) return;
      builtin = read.builtin ?? [];
    } catch {
      if (mine !== loads) return;
    }
    host.redraw();
  }

  function html(): string {
    if (!builtin.length) return "";
    const rows = builtin.map(row =>
      `<div class="mb-routine-row" data-k="rz-builtin:${row.key}"><button type="button" class="btn mb-rt" data-rz-routine="${row.key}" data-k="rz-builtin-open:${row.key}"><span class="mb-rt-main"><b>${esc(row.title)}</b><span>${routineSentenceHTML({ schedule: row.schedule })}</span></span></button>` +
      tg(busy.get(row.key) ?? row.enabled, t("members.routineSwitch", { p0: row.title }), ` data-rz-builtin="${row.key}" data-k="rz-builtin-toggle:${row.key}"${busy.has(row.key) ? " disabled" : ""}`) + `</div>`).join("");
    return `<div class="mb-dh"><span>${esc(t("proactive.builtin"))}</span></div><div class="mb-rts mb-card rz-builtin">${rows}</div>`;
  }

  function click(target: Element): boolean {
    const opened = builtin.find(item => item.key === target.closest<HTMLElement>("[data-rz-routine]")?.dataset.rzRoutine);
    if (opened) { openRoutineView(opened, []); return true; }
    const toggle = target.closest<HTMLButtonElement>("[data-rz-builtin]");
    if (!toggle) return false;
    const row = builtin.find(item => item.key === toggle.dataset.rzBuiltin);
    if (!row || busy.has(row.key)) return true;
    const enabled = !row.enabled;
    const release = holdForSave(toggle);
    busy.set(row.key, enabled);
    toggle.setAttribute("aria-checked", String(enabled));
    void api.core<{ builtin: ProactiveBuiltin[] }>("proactive.builtin_set", { key: row.key, enabled })
      .then(result => {
        const saved = result.builtin?.find(item => item.key === row.key);
        builtin = builtin.map(item => item.key === row.key ? saved ?? {...item, enabled} : item);
        host.changed();
      })
      .catch(error => toaster.info(describeError(error)))
      .finally(() => {
        busy.delete(row.key);
        release();
        toggle.setAttribute("aria-checked", String(builtin.find(item => item.key === row.key)?.enabled ?? row.enabled));
        host.redraw();
      });
    return true;
  }

  onLocaleChange(() => void load());

  return {
    html, load, click,
    stamp: () => [builtin, [...busy]],
    routineIds: () => builtin.flatMap(row => row.routine_id === null ? [] : [row.routine_id]),
  };
}
