import { t } from "./i18n";
import { RAPHAEL_ID, faceHTML } from "./members";
import { raphaelName } from "./raphael";
import type { AppContext, ChatGptStatus, Status } from "./types";
import { closeMenu, esc, ico, openPopover, placeMenu } from "./ui";
import type { CliAllowances } from "./usage-analytics-types";
import { usageBlocks, type UsageBlock } from "./usage-blocks";

export function accountMenuHTML(blocks: UsageBlock[], dictationEnabled = true): string {
  const row = (id: string, icon: Parameters<typeof ico>[0], words: string, trail = "", extra = ""): string =>
    `<button type="button" role="menuitem" tabindex="-1" data-account="${id}"${extra}><span class="ck">${ico(icon)}</span><span class="mt">${esc(words)}</span>${trail}</button>`;
  const usage = blocks.length
    ? row("usage", "gauge", t("models.usage"), ico("right"), ' aria-haspopup="menu" aria-expanded="false"')
    : row("usage-settings", "gauge", t("models.usage"));
  const raphael = `<button type="button" role="menuitem" tabindex="-1" data-account="raphael"><span class="ck ck-face">${faceHTML({ id: RAPHAEL_ID, name: "" }, 16)}</span><span class="mt">${esc(raphaelName())}</span></button>`;
  const hairline = `<div class="menu-sep" role="separator"></div>`;
  return usage + (dictationEnabled ? row("dictation", "mic", t("nav.dictation")) : "") + row("calendar", "calendar", t("overview.calendar")) +
    hairline + raphael + hairline + row("settings", "gear", t("nav.settings"));
}

export function usageSubmenuHTML(blocks: UsageBlock[]): string {
  return blocks.map(block => `<div class="account-window" data-menu-row data-provider="${esc(block.id)}" data-state="${block.state}"><span class="account-window-name">${esc(block.name)}</span><span class="account-window-used num">${esc(block.value)}</span>` +
    (block.detail ? `<span class="account-window-reset">${esc(block.detail)}</span>` : "") + `</div>`).join("") +
    `<div class="menu-sep" role="separator"></div>` +
    `<button type="button" role="menuitem" tabindex="-1" data-account="manage"><span class="mt">${esc(t("brains.manageUsage"))}</span></button>`;
}

export interface AccountMenuHost extends Pick<AppContext, "go"> {
  dictationEnabled?(): boolean;
  allowances(): Promise<CliAllowances>;
  chatgptStatus?(): Promise<ChatGptStatus>;
  status?(): Promise<Status>;
}

const known: { allowances: CliAllowances | null; chatgpt: ChatGptStatus | null; status: Status | null } = { allowances: null, chatgpt: null, status: null };
const blocksNow = (): UsageBlock[] => usageBlocks(known);
export function forgetUsageReadings(): void { known.allowances = null; known.chatgpt = null; known.status = null; }

export function openAccountMenu(anchor: HTMLElement, host: AccountMenuHost, side: "above" | "right"): void {
  let shown = blocksNow();
  const rail = anchor.closest<HTMLElement>(".sidebar");
  const railRect = (): DOMRect => { const face = anchor.getBoundingClientRect(), bar = rail?.getBoundingClientRect() ?? face; return new DOMRect(bar.left, face.top, bar.right - bar.left, face.height); };
  const root = openPopover(anchor, accountMenuHTML(shown, host.dictationEnabled?.()), { className: "menu account-menu", role: "menu", label: anchor.getAttribute("aria-label") ?? undefined, placement: side === "right" ? "right" : "start", ...(side === "right" ? { anchorRect: railRect } : {}) });
  const leave = (go: () => void): void => { closeMenu(); anchor.focus({ preventScroll: true }); go(); };
  root.addEventListener("click", event => {
    const item = (event.target as Element).closest<HTMLElement>("[data-account]");
    if (!item) return;
    const id = item.dataset.account;
    if (id === "usage" && shown.length) {
      const sub = openPopover(item, usageSubmenuHTML(shown), { className: "menu menu-submenu account-usage", role: "menu", label: item.textContent?.trim() || undefined, placement: "beside" });
      sub.addEventListener("click", press => {
        if ((press.target as Element).closest('[data-account="manage"]')) leave(() => host.go("settings", "usage"));
      });
      sub.querySelector<HTMLElement>("button")?.focus();
    }
    else if (id === "dictation" && host.dictationEnabled?.() !== false) leave(() => host.go("dictation"));
    else if (id === "calendar") leave(() => host.go("automations"));
    else if (id === "raphael") leave(() => host.go("agent", "raphael"));
    else if (id === "settings") leave(() => host.go("settings", "general"));
    else if (id === "usage-settings") leave(() => host.go("settings", "usage"));
  });
  root.querySelector<HTMLElement>("button")?.focus();
  const correct = (): void => {
    if (!root.isConnected || document.getElementById("app-submenu")) return;
    const fresh = blocksNow();
    if (JSON.stringify(fresh) === JSON.stringify(shown)) return;
    const at = [...root.querySelectorAll("button")].indexOf(document.activeElement as HTMLButtonElement);
    shown = fresh;
    root.innerHTML = accountMenuHTML(fresh, host.dictationEnabled?.());
    if (at >= 0) root.querySelectorAll("button")[at]?.focus({ preventScroll: true });
    placeMenu();
  };
  const read = <K extends keyof typeof known>(key: K, ask: (() => Promise<NonNullable<(typeof known)[K]>>) | undefined): void => {
    if (!ask) return;
    void ask().then(next => { known[key] = next; correct(); }, () => { });
  };
  read("allowances", host.allowances);
  read("chatgpt", host.chatgptStatus);
  read("status", host.status);
}
