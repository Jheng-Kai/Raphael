import type { DictationTab, MainPageId, PageId } from "./types";

export const START_PAGE = "agent";
export const isDictationPage = (id: PageId): boolean => id === "dictation" || id === "history" || id === "dictionary";
export function resolvePage(id: Exclude<PageId, "settings">, dictationEnabled = true): { page: MainPageId; tab?: DictationTab } {
  if (!dictationEnabled && isDictationPage(id)) return { page: START_PAGE };
  if (id === "history" || id === "dictionary") return { page: "dictation", tab: id };
  return { page: id };
}
