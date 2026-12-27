import type { MainEvent, TrayAction, TrayPage } from "./types";

export interface TrayTarget {
  inGuide(): boolean;
  go(page: TrayPage, action?: TrayAction): void;
}

export function isTrayAction(action?: string): action is TrayAction {
  return action === "search" || action === "new";
}

export function followTray(event: MainEvent, target: TrayTarget): void {
  if (event.type !== "TrayOpen" || target.inGuide()) return;
  if (event.page === "agent") target.go("agent", isTrayAction(event.action) ? event.action : undefined);
  else if (event.page === "settings") target.go("settings");
}
