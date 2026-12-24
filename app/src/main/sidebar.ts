import { onLocaleChange, t } from "./i18n";
import { messageTooltip } from "./message-tooltip";
import * as api from "./api";
import { entryLabel, type InventoryView } from "./apps-inventory";
import { markLogo, pillMarks } from "./service-mark";
import { rememberAppLogos } from "./app-logos";
import type { AppContext } from "./types";
import { onOwnerProfile, ownerFaceHTML, ownerName } from "./owner-avatar";
import { esc, ico } from "./ui";
import { openAccountMenu } from "./account-menu";
import { mountEdge } from "./edge-drag";
import { useLive } from "./live-size";
import { panesFor } from "./pane-widths";
import { mountUpdateNotice } from "./update-notice";

const TO_RAIL = 150, FROM_RAIL = 170;
const STARTER_APPS = [{ name: "Gmail", icon: "gmail" }, { name: "Notion", icon: "notion" }, { name: "Google Calendar", icon: "googlecalendar" }] as const;

export function createSidebar(nav: HTMLElement, column: HTMLElement, app?: Pick<AppContext, "onEvent" | "go"> & Partial<Pick<AppContext, "device">>): void {
  nav.classList.add("sidebar");
  nav.innerHTML = `<div class="sidebar-conversations"></div><div class="side-foot"><div class="sidebar-update" hidden></div><div class="sidebar-foot-row"><button type="button" class="nav sidebar-account" aria-haspopup="menu" aria-expanded="false"></button><button type="button" class="nav sidebar-apps" data-connect-apps><span class="sidebar-apps-icon" aria-hidden="true">${ico("gridPlus")}</span><span class="nav-t"></span><span class="sidebar-app-marks" aria-hidden="true"></span></button></div></div>`;
  let inventory: InventoryView = "loading";
  let lastMarks = "";
  mountUpdateNotice(nav.querySelector<HTMLElement>(".sidebar-update")!);
  const apps = nav.querySelector<HTMLElement>(".sidebar-apps")!;
  const drawApps = (): void => {
    const label = entryLabel(inventory), name = t("nav.apps");
    if (apps.getAttribute("aria-label") !== label) apps.setAttribute("aria-label", label);
    if (apps.querySelector(".nav-t")!.textContent !== name) apps.querySelector(".nav-t")!.textContent = name;
    if (typeof inventory === "object") rememberAppLogos(inventory.apps);
    const connected: { name: string; logo?: string }[] = typeof inventory === "object" ? [...inventory.apps].filter(item => item.connected)
      .sort((a, b) => (b.last_used_at ?? 0) - (a.last_used_at ?? 0)).map(item => ({ name: item.name, logo: markLogo(item) })) : [];
    const marks = typeof inventory === "object" ? pillMarks(connected, STARTER_APPS, 3)
      .map(({ key, html }, at, all) => `<span class="sidebar-app-mark" data-mark="${esc(key)}" style="--spread:${at - (all.length - 1) / 2}">${html}</span>`).join("") : "";
    const host = apps.querySelector(".sidebar-app-marks")!;
    if (lastMarks !== marks) { host.innerHTML = marks; lastMarks = marks; }
    fitMarks();
  };
  const fitMarks = (): void => {
    const host = apps.querySelector<HTMLElement>(".sidebar-app-marks")!, marks = [...host.children] as HTMLElement[];
    if (!marks.length) return;
    const style = getComputedStyle(apps), words = apps.querySelector<HTMLElement>(".nav-t")!;
    const room = apps.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - words.scrollWidth - parseFloat(style.columnGap || "8") - 8;
    const fit = Math.max(0, Math.min(marks.length, Math.floor(room / parseFloat(style.getPropertyValue("--marks-tile-w") || "14"))));
    marks.forEach((mark, at) => {
      const shown = at < fit, spread = String(at - (fit - 1) / 2);
      if (mark.hidden === shown) mark.hidden = !shown;
      if (shown && mark.style.getPropertyValue("--spread") !== spread) mark.style.setProperty("--spread", spread);
    });
  };
  if (typeof ResizeObserver === "function") new ResizeObserver(fitMarks).observe(apps);
  let inventoryRead = 0;
  const refreshApps = async (): Promise<void> => {
    const read = ++inventoryRead;
    const next = await api.integrationsInventory().catch(() => "failed" as const);
    if (read !== inventoryRead) return;
    inventory = next; drawApps();
  };
  app?.onEvent(event => { if (["ConnectionsChanged", "CoreReady"].includes(event.type)) void refreshApps(); });
  void refreshApps();
  const header = column.querySelector('.mb-top');
  nav.querySelector(".sidebar-conversations")!.append(column);
  const search = column.querySelector<HTMLElement>('[data-col="search"]')!;
  const add = column.querySelector<HTMLElement>('[data-col="add"]')!;
  const foot = nav.querySelector<HTMLElement>(".side-foot")!;
  const compactWindow = matchMedia("(max-width: 767px)");
  let collapsed = false;
  try { collapsed = localStorage.getItem("raphael.sidebar.collapsed") === "true"; } catch { }
  const panes = panesFor(column);
  const edge = document.createElement("div");
  edge.className = "side-edge";
  nav.append(edge);
  useLive("--side-live", nav.parentElement);
  useLive("--side-live", document.getElementById("window-chrome"));
  const rail = (): boolean => collapsed || compactWindow.matches;
  panes.bindList(edge, rail);
  const placeRail = (next?: number): void => {
    const folded = rail();
    document.documentElement.toggleAttribute("data-sidebar-collapsed", folded);
    document.documentElement.toggleAttribute("data-sidebar-narrow", compactWindow.matches);
    if (folded) foot.prepend(add); else header?.append(search, add);
    if (!folded) nav.querySelectorAll(".mb-row[data-tooltip], .sidebar-account[data-tooltip]").forEach(row => row.removeAttribute("data-tooltip"));
    if (next === undefined) panes.place(); else panes.resize("side", next);
  };
  const keep = (): void => {
    try { localStorage.setItem("raphael.sidebar.collapsed", String(collapsed)); } catch { }
    panes.keep("side");
  };
  const toggleRail = (): void => {
    collapsed = !collapsed;
    placeRail(); keep();
  };
  window.addEventListener("raphael:toggle-sidebar", () => { if (!compactWindow.matches) toggleRail(); });
  mountEdge(edge, {
    label: t("nav.sidebarWidth"),
    grow: 1,
    widthAt: x => x - nav.getBoundingClientRect().left,
    width: () => panes.shown("side"),
    resize: (next, keyboard) => {
      if (compactWindow.matches) return;
      if (rail()) {
        if (keyboard ? next <= panes.shown("side") : next <= FROM_RAIL) return;
        collapsed = false; placeRail(next);
      } else if (next < TO_RAIL) { collapsed = true; placeRail(); }
      else panes.resize("side", next);
    },
    done: keep,
    toggle: toggleRail,
  });
  const nameFace = (event: Event): void => {
    if (!document.documentElement.hasAttribute("data-sidebar-collapsed")) return;
    const row = (event.target as Element).closest<HTMLElement>(".mb-row, .sidebar-account");
    if (row) row.dataset.tooltip = row.matches(".sidebar-account") ? row.getAttribute("aria-label") ?? "" : row.querySelector("b, .nav-t")?.textContent ?? "";
  };
  nav.addEventListener("pointerover", nameFace, true);
  nav.addEventListener("focusin", nameFace, true);
  messageTooltip(nav);
  const draw = (): void => {
    nav.setAttribute("aria-label", t("nav.pages"));
    add.setAttribute("aria-label", t("members.add")); add.title = t("members.add");
    edge.setAttribute("aria-label", t("nav.sidebarWidth"));
    drawApps();
    const face = ownerFaceHTML(36);
    if (drawnFace !== face) { account.innerHTML = face; drawnFace = face; }
    if (account.getAttribute("aria-label") !== ownerName()) account.setAttribute("aria-label", ownerName());
  };
  const account = nav.querySelector<HTMLElement>(".sidebar-account")!;
  let drawnFace = "";
  account.addEventListener("click", () => {
    if (!app?.go) return;
    openAccountMenu(account, {
      go: app.go, dictationEnabled: () => app.device?.().dictation !== false,
      allowances: api.usageAllowances, chatgptStatus: api.chatgptStatus, status: api.statusGet,
    }, rail() ? "right" : "above");
  });
  compactWindow.addEventListener("change", () => placeRail());
  onLocaleChange(draw); onOwnerProfile(draw); placeRail(); draw();
}
