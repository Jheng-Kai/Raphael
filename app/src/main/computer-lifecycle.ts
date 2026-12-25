import * as api from "./api";
import type { DesktopState } from "./desktop-viewer";
import { describeError } from "./format";
import { t } from "./i18n";
import { confirmDelete } from "./member-dialogs";
import { btn, esc, openMenu, openMenuOnArrow, patchHTML, sel, toaster } from "./ui";

export type ComputerMaintenance = "restart" | "update" | "repair" | "reset";
const maintenanceWords = {
  restart: ['desktop.restart', 'desktop.restartHint'], update: ['desktop.update', 'desktop.updateHint'],
  repair: ['desktop.repair', 'desktop.repairHint'], reset: ['desktop.reset', 'desktop.resetHint'],
} as const;
const maintenanceActions = ["restart", "update", "repair", "reset"] as const;

export function mountComputerLifecycle(holder: HTMLElement, member: () => number,
  read: () => DesktopState | undefined, perform: (action: ComputerMaintenance, captured: DesktopState) => Promise<void>,
  drawSettings: () => void): { draw(state: DesktopState | undefined): void } {
  let savingSleep = false;
  const minutes = [5, 15, 60, 0];
  const sleepOptions = () => minutes.map(value => ({
    value: String(value), label: t(value === 0 ? 'desktop.neverSleep' : 'desktop.sleepMinutes', {p0: value}),
  }));
  const scope = (state: DesktopState) => t(state.mode === 'shared' ? 'desktop.shared' : 'desktop.perMember');
  holder.addEventListener('keydown', openMenuOnArrow);
  holder.addEventListener('click', event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-computer-maintain], [data-computer-sleep]');
    const captured = read();
    if (!button || button.disabled || !captured || holder.hidden) return;
    const owner = member();
    if (button.hasAttribute('data-computer-sleep')) {
      openMenu(button, sleepOptions(), String(captured.idle_minutes ?? 15), value => {
        if (savingSleep || owner !== member()) return;
        savingSleep = true;
        button.disabled = true;
        void api.settingsSet('computer_vm_idle_minutes', Number(value)).then(({settings}) => {
          const current = read();
          if (owner === member() && current) {
            current.idle_minutes = settings.computer_vm_idle_minutes ?? Number(value);
            drawSettings();
          }
        }).catch(error => toaster.info(describeError(error))).finally(() => {
          savingSleep = false;
          const sleep = holder.querySelector<HTMLButtonElement>('[data-computer-sleep]');
          if (sleep) sleep.disabled = false;
        });
      }, t('desktop.sleepAfter'));
      return;
    }
    const action = maintenanceActions.find(action => action === button.dataset.computerMaintain);
    if (!action || captured.lifecycle) return;
    if (action !== 'reset') { void perform(action, captured); return; }
    void confirmDelete('', { words: { title: t('desktop.resetConfirm'), hint: t(captured.mode === 'shared' ? 'desktop.resetAskShared' : 'desktop.resetAskPerMember'), action: t('desktop.reset') } })
      .then(yes => { if (yes && owner === member()) void perform('reset', captured); });
  });
  return { draw(state) {
    const available = !!state && state.state !== 'absent' && state.transport !== 'host';
    if (holder.hidden === available) holder.hidden = !available;
    if (!available) return;
    const sleep = t('desktop.sleepAfter');
    const controls = maintenanceActions.map(action => {
      const [label, hint] = maintenanceWords[action];
      return `<div class="row ms-row${action === "reset" ? " row-open" : ""}" data-k="computer-${action}"><span class="ms-label" id="computer-${action}-hint">${esc(t(hint))}</span>` +
        btn(esc(t(label)), action === 'reset' ? 'sm danger' : 'sm', ` data-computer-maintain="${action}" data-k="computer-maintain-${action}" aria-describedby="computer-${action}-hint"${state.lifecycle ? ' disabled' : ''}`) + `</div>`;
    }).join('');
    patchHTML(holder, `<div class="ms-head"><h2>${esc(scope(state))}</h2></div><div class="slist ms-list">` +
      `<div class="row ms-row"><span class="ms-label">${esc(sleep)}<small>${esc(t('desktop.waitHint'))}</small></span>${sel(sleepOptions(), String(state.idle_minutes ?? 15), sleep, ` data-computer-sleep data-k="computer-sleep"${savingSleep ? ' disabled' : ''}`)}</div>` +
      `${controls}</div>`);
  } };
}
