import type { MainEvent, PageId } from "./types";

export interface TrayTarget {
  inGuide(): boolean;
  go(page: PageId): void;
  addWord(): void;
}

export function followTray(event: MainEvent, target: TrayTarget): void {
  if (event.type !== "TrayOpen" || target.inGuide()) return;
  target.go(event.page);
  if (event.page === "dictionary" && event.action === "add-word") target.addWord();
}
