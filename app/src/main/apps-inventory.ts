import { t } from "./i18n";
import type { AppState, AppsInventory, InventoryApp } from "./types";

export type InventoryView = AppsInventory | "loading" | "failed";

export function connectedCount(inventory: InventoryView): number | null {
  return typeof inventory === "object" && inventory.state === "complete" ? inventory.count : null;
}

export const countUnknown = (inventory: InventoryView): boolean =>
  inventory === "failed" || (typeof inventory === "object" && connectedCount(inventory) === null);

export function countText(inventory: InventoryView): string {
  const count = connectedCount(inventory);
  return count !== null ? String(count) : countUnknown(inventory) ? "—" : "";
}

export function entryLabel(inventory: InventoryView): string {
  const count = connectedCount(inventory);
  if (count !== null) return t(count === 1 ? "nav.appsCountOne" : "nav.appsCount", { p0: count });
  return countUnknown(inventory) ? t("nav.appsUnknown") : t("nav.apps");
}

export const appOf = (inventory: InventoryView, id: string): InventoryApp | undefined =>
  typeof inventory === "object" ? inventory.apps.find((app) => app.id === id) : undefined;

export function isConnected(inventory: InventoryView, id: string): boolean | null {
  if (typeof inventory !== "object" || inventory.state === "unknown") return null;
  const app = appOf(inventory, id);
  return app && app.state !== "unknown" ? app.connected : null;
}

export function whyNot(state: AppState): "conn.state.duplicate" | "conn.state.noTools" | "conn.state.unknown" | null {
  switch (state) {
    case "duplicate": return "conn.state.duplicate";
    case "no_tools": return "conn.state.noTools";
    case "unknown": return "conn.state.unknown";
    default: return null;
  }
}
