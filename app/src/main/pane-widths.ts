import { savedWidth, saveWidth } from "./edge-drag";
import { setLive, useLive } from "./live-size";
import { evenWidth } from "./pixel-grid";

const LIST = { key: "raphael.sidebar.width", min: 240, max: 400 };
const PANEL = { key: "raphael.panel.width", min: 300, max: 720 };
const RAIL = 88, CONVERSATION = 424, DOCK = 1120, OVERLAY_INSET = 16;
const ROW_BUTTONS = 3 * 36 + 2 * 10 + 12, WINDOW_BUTTONS = 80 + 8;

export function leastListWidth(root: HTMLElement = document.documentElement): number {
  if (root.dataset.platform !== "macos" || root.hasAttribute("data-window-fullscreen")) return LIST.min;
  const zoom = Number(root.style.getPropertyValue("--page-zoom")) || 1;
  return Math.max(LIST.min, ROW_BUTTONS + WINDOW_BUTTONS / zoom);
}

interface Width {
  min: number;
  max: number;
  shown: number;
}

function fit(limits: typeof LIST, room: number, preferred: number): Width {
  const bound = Math.max(0, Math.min(limits.max, room));
  const max = evenWidth(bound, "down");
  const min = Math.min(max, evenWidth(limits.min, "up"));
  return { min, max, shown: Math.max(min, Math.min(max, evenWidth(preferred))) };
}

export function paneWidths(view: number, list: number, panel: number, rail: boolean, open: boolean, least = LIST.min) {
  const overlay = view < DOCK;
  const reserve = !overlay && open ? evenWidth(PANEL.min, "up") : 0;
  const side = fit({ ...LIST, min: least }, view - CONVERSATION - reserve, list);
  if (rail) {
    side.min = side.shown = RAIL;
    side.max = Math.max(RAIL, side.max);
  }
  const room = view - side.shown - (overlay ? OVERLAY_INSET : CONVERSATION);
  return { side, panel: fit(PANEL, Math.min(view * 0.6, room), panel), overlay };
}

function announce(edge: HTMLElement, width: Width): void {
  for (const [key, value] of [["now", width.shown], ["min", width.min], ["max", width.max]] as const) {
    const name = "aria-value" + key;
    if (edge.getAttribute(name) !== String(value)) edge.setAttribute(name, String(value));
  }
}

class Panes {
  private listWidth = savedWidth(LIST.key, LIST.min, LIST.max);
  private panelWidth = savedWidth(PANEL.key, PANEL.min, PANEL.max);
  private defaultList = 280;
  private view = innerWidth;
  private list?: { edge: HTMLElement; rail: () => boolean };
  private details?: { edge: HTMLElement; open: () => boolean };
  private widths = this.fit();
  private least = leastListWidth();

  constructor() {
    window.addEventListener("resize", this.measure);
    window.addEventListener("raphael:pixel-grid", this.measure);
    new MutationObserver(() => {
      const least = leastListWidth();
      if (least === this.least) return;
      this.least = least;
      this.measure();
    }).observe(document.documentElement, { attributeFilter: ["style", "data-window-fullscreen", "data-platform"] });
  }

  bindList(edge: HTMLElement, rail: () => boolean): void {
    this.list = { edge, rail };
    const width = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--sidebar-width"));
    if (width >= LIST.min) this.defaultList = width;
    this.measure();
  }

  bindPanel(edge: HTMLElement, open: () => boolean): void {
    this.details = { edge, open };
    this.measure();
  }

  private fit(list = this.listWidth, panel = this.panelWidth) {
    return paneWidths(this.view, list ?? this.defaultList, panel ?? 320,
      this.list?.rail() ?? false, this.details?.open() ?? false, leastListWidth());
  }

  private measure = (): void => {
    if (!this.list?.edge.isConnected && !this.details?.edge.isConnected) return;
    this.view = document.documentElement.getBoundingClientRect().width || innerWidth;
    if (!this.list) this.defaultList = document.getElementById("nav")?.getBoundingClientRect().width || this.defaultList;
    this.place();
  };

  place(widths = this.fit()): void {
    this.widths = widths;
    const { side, panel, overlay } = widths;
    if (this.list) {
      const automatic = this.list.rail() || (this.listWidth === null && side.shown === this.defaultList);
      setLive("--side-live", automatic ? null : `${side.shown}px`);
      announce(this.list.edge, side);
    }
    if (this.details) {
      const el = this.details.edge.parentElement!, page = el.parentElement;
      page?.toggleAttribute("data-det-overlay", overlay);
      setLive("--panel-live", `${panel.shown}px`);
      useLive("--panel-live", page);
      useLive("--panel-live", el);
      announce(this.details.edge, panel);
    }
  }

  shown(pane: "side" | "panel"): number {
    return this.widths[pane].shown;
  }

  resize(pane: "side" | "panel", next: number): void {
    const least = leastListWidth();
    if (pane === "side" && next <= least && (this.listWidth ?? this.defaultList) <= least) {
      this.place();
      return;
    }
    const widths = pane === "side" ? this.fit(next) : this.fit(this.listWidth, next);
    const width = widths[pane].shown;
    if (width === this.shown(pane) && (pane === "side" ? this.listWidth : this.panelWidth) !== null) return;
    if (pane === "side") this.listWidth = width;
    else if (width >= PANEL.min) this.panelWidth = width;
    this.place(widths);
  }

  keep(pane: "side" | "panel"): void {
    if (pane === "side") saveWidth(LIST.key, this.listWidth);
    else saveWidth(PANEL.key, this.panelWidth);
  }
}

const layouts = new WeakMap<HTMLElement, Panes>();

export function panesFor(column: HTMLElement): Panes {
  let panes = layouts.get(column);
  if (!panes) layouts.set(column, panes = new Panes());
  return panes;
}
