export type Platform = "windows" | "macos";

export function platformOf(userAgent: string): Platform {
  return /Macintosh|Mac OS X/.test(userAgent) ? "macos" : "windows";
}

export const PLATFORM: Platform = typeof navigator === "undefined" ? "windows" : platformOf(navigator.userAgent);

export const IS_MAC = PLATFORM === "macos";

export function markPlatform(root: HTMLElement = document.documentElement): void {
  root.dataset.platform = PLATFORM;
}

export const primaryKey = (event: Pick<KeyboardEvent, "ctrlKey" | "metaKey">, mac = IS_MAC): boolean =>
  mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
