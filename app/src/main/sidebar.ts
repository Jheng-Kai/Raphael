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
import { evenWidth, mountEdge, savedWidth, saveWidth } from "./edge-drag";
import { setLive, useLive } from "./live-size";
import { mountUpdateNotice } from "./update-notice";

const MIN_WIDTH = 240, MAX_WIDTH = 400;
const CONVERSATION_MIN = 424;
const RAIL_WIDTH = 88, TO_RAIL = 150, FROM_RAIL = 170;
const WIDTH_KEY = "raphael.sidebar.width";
const STARTER_APPS = [{ name: "Gmail", icon: "gmail" }, { name: "Notion", icon: "notion" }, { name: "Google Calendar", icon: "googlecalendar" }] as const;
const DEFAULT_WIDTH = 280;
const ROW_BUTTONS = 3 * 36 + 2 * 10 + 16, WINDOW_BUTTONS = 80 + 8;
export function leastListWidth(root: HTMLElement = document.documentElement): number {
  if (root.dataset.platform !== "macos" || root.hasAttribute("data-window-fullscreen")) return MIN_WIDTH;
  const zoom = Number(root.style.getPropertyValue("--page-zoom")) || 1;
  return Math.max(MIN_WIDTH, 2 * Math.ceil((ROW_BUTTONS + WINDOW_BUTTONS / zoom) / 2));
}
const clampWidth = (width: number): number => evenWidth(Math.min(MAX_WIDTH, Math.max(leastListWidth(), width)));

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
  let width: number | null = savedWidth(WIDTH_KEY, MIN_WIDTH, MAX_WIDTH);
  const edge = document.createElement("div");
  edge.className = "side-edge";
  nav.append(edge);
  const fitWidth = (): number => clampWidth(innerWidth - CONVERSATION_MIN);
  useLive("--side-live", nav.parentElement);
  useLive("--side-live", document.getElementById("window-chrome"));
  const rail = (): boolean => collapsed || compactWindow.matches;
  const placeWidth = (): void => {
    const wanted = width ?? DEFAULT_WIDTH;
    const shown = rail() || (width === null && clampWidth(wanted) === wanted) ? null : Math.min(clampWidth(wanted), fitWidth());
    setLive("--side-live", shown === null ? null : `${shown}px`);
    edge.setAttribute("aria-valuenow", String(shown ?? (Math.round(nav.getBoundingClientRect().width) || (rail() ? RAIL_WIDTH : width ?? 0))));
    edge.setAttribute("aria-valuemin", String(RAIL_WIDTH));
    edge.setAttribute("aria-valuemax", String(MAX_WIDTH));
  };
  const dragged = (next: number): number | null =>
    next <= leastListWidth() && (width ?? DEFAULT_WIDTH) <= leastListWidth() ? width : clampWidth(next);
  const placeRail = (): void => {
    const folded = rail();
    document.documentElement.toggleAttribute("data-sidebar-collapsed", folded);
    document.documentElement.toggleAttribute("data-sidebar-narrow", compactWindow.matches);
    if (folded) foot.prepend(add); else header?.append(search, add);
    if (!folded) nav.querySelectorAll(".mb-row[data-tooltip], .sidebar-account[data-tooltip]").forEach(row => row.removeAttribute("data-tooltip"));
    placeWidth();
  };
  const keep = (): void => {
    try { localStorage.setItem("raphael.sidebar.collapsed", String(collapsed)); } catch { }
    saveWidth(WIDTH_KEY, width);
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
    width: () => (rail() ? FROM_RAIL : Math.max(leastListWidth(), width ?? Math.round(nav.getBoundingClientRect().width))),
    resize: next => {
      if (rail()) {
        if (next <= FROM_RAIL) return;
        collapsed = false; width = dragged(next); placeRail();
      } else if (next < TO_RAIL) { collapsed = true; placeRail(); }
      else { width = dragged(next); placeWidth(); }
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
  compactWindow.addEventListener("change", placeRail);
  window.addEventListener("resize", () => placeWidth());
  new MutationObserver(() => placeWidth()).observe(document.documentElement, { attributeFilter: ["style", "data-window-fullscreen", "data-platform"] });
  onLocaleChange(draw); onOwnerProfile(draw); placeRail(); draw();
}
