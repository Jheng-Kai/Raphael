import type { AppContext, DictationTab, MainPageId, Page, PageId } from "./types";

export const START_PAGE = "agent";
export const isDictationPage = (id: PageId): boolean => id === "dictation" || id === "history" || id === "dictionary";
export function resolvePage(id: Exclude<PageId, "settings">, dictationEnabled = true): { page: MainPageId; tab?: DictationTab } {
  if (!dictationEnabled && isDictationPage(id)) return { page: START_PAGE };
  if (id === "history" || id === "dictionary") return { page: "dictation", tab: id };
  return { page: id };
}

type Area = "automations";
const factories: Partial<Record<Area, (ctx: AppContext) => Page>> = {};
export function registerNavigationPages(pages: Record<Area, (ctx: AppContext) => Page>): void { Object.assign(factories, pages); }
export function createNavigationPage(id: Area, ctx: AppContext): Page {
  const factory = factories[id];
  if (!factory) throw new Error(`Navigation page is not registered: ${id}`);
  return factory(ctx);
}
