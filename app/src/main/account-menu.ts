import { t } from "./i18n";
import type { AppContext, ChatGptStatus, Status } from "./types";
import { closeMenu, esc, ico, openPopover, placeMenu, refreshSubmenuHover } from "./ui";
import type { CliAllowances } from "./usage-analytics-types";
import { usageBlocks, type UsageBlock } from "./usage-blocks";

export function accountMenuHTML(blocks: UsageBlock[], dictationEnabled = true): string {
  const row = (id: string, icon: Parameters<typeof ico>[0], words: string, trail = "", extra = ""): string =>
    `<button type="button" role="menuitem" tabindex="-1" data-account="${id}"${extra}><span class="ck">${ico(icon)}</span><span class="mt">${esc(words)}</span>${trail}</button>`;
  const usage = blocks.length
    ? row("usage", "gauge", t("models.usage"), ico("right"), ' aria-haspopup="menu" aria-expanded="false"')
    : row("usage-settings", "gauge", t("models.usage"));
  const hairline = `<div class="menu-sep" role="separator"></div>`;
  return usage + (dictationEnabled ? row("dictation", "mic", t("nav.dictation")) : "") +
    hairline + row("settings", "gear", t("nav.settings"));
}

function readingRows(blocks: UsageBlock[]): string {
  return blocks.map(block => `<div class="account-window" data-menu-row data-provider="${esc(block.id)}" data-state="${block.state}"><span class="account-window-name">${esc(block.name)}</span><span class="account-window-used num">${esc(block.value)}</span>` +
    (block.detail ? `<span class="account-window-reset">${esc(block.detail)}</span>` : "") + `</div>`).join("");
}

export function usageSubmenuHTML(blocks: UsageBlock[]): string {
  return readingRows(blocks) +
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
      const sub = openPopover(item, usageSubmenuHTML(shown), { className: "menu menu-submenu account-usage", role: "menu", label: item.textContent?.trim() || undefined, placement: "beside", onClose: () => correct() });
      sub.addEventListener("click", press => {
        if ((press.target as Element).closest('[data-account="manage"]')) leave(() => host.go("settings", "usage"));
      });
      sub.querySelector<HTMLElement>("button")?.focus();
    }
    else if (id === "dictation" && host.dictationEnabled?.() !== false) leave(() => host.go("dictation"));
    else if (id === "settings") leave(() => host.go("settings", "general"));
    else if (id === "usage-settings") leave(() => host.go("settings", "usage"));
  });
  root.querySelector<HTMLElement>("button")?.focus();
  const correct = (): void => {
    if (!root.isConnected) return;
    const fresh = blocksNow();
    if (JSON.stringify(fresh) === JSON.stringify(shown)) return;
    const child = document.querySelector<HTMLElement>("#app-submenu.account-usage");
    if (child) {
      if (!fresh.length) return;
      shown = fresh;
      for (const row of child.querySelectorAll(".account-window")) row.remove();
      child.insertAdjacentHTML("afterbegin", readingRows(fresh));
      placeMenu();
      return;
    }
    const wasSubmenu = shown.length > 0;
    shown = fresh;
    if (wasSubmenu === (fresh.length > 0)) return;
    const row = root.querySelector<HTMLElement>("[data-account]")!;
    if (fresh.length) {
      row.dataset.account = "usage";
      row.setAttribute("aria-haspopup", "menu");
      row.setAttribute("aria-expanded", "false");
      row.insertAdjacentHTML("beforeend", ico("right"));
    } else {
      row.dataset.account = "usage-settings";
      row.removeAttribute("aria-haspopup");
      row.removeAttribute("aria-expanded");
      row.querySelector(":scope > svg")?.remove();
    }
    placeMenu();
    refreshSubmenuHover(root);
  };
  const read = <K extends keyof typeof known>(key: K, ask: (() => Promise<NonNullable<(typeof known)[K]>>) | undefined): void => {
    if (!ask) return;
    void ask().then(next => { known[key] = next; correct(); }, () => { });
  };
  read("allowances", host.allowances);
  read("chatgpt", host.chatgptStatus);
  read("status", host.status);
}
