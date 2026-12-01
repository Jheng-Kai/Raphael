import type { MainEvent, PageId } from "./types";

export interface TemplateOpenTarget {
  inGuide(): boolean;
  take(): Promise<string | null>;
  go(page: PageId): void;
  review(text: string): void;
}

export async function openPendingTemplate(target: TemplateOpenTarget): Promise<boolean> {
  if (target.inGuide()) return false;
  const text = await target.take();
  if (text === null) return false;
  target.go("agent");
  target.review(text);
  return true;
}

export function followTemplateFile(event: MainEvent, target: TemplateOpenTarget): void {
  if (event.type === "TemplateFile") void openPendingTemplate(target).catch((error) => console.warn("main: the opened template file was not shown", error));
}
