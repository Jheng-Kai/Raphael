export * from "./ui-markup";

let shown: (() => void) | null = null;

export function claimTip(hide: () => void): boolean {
  if (shown !== hide) { shown?.(); shown = hide; }
  return true;
}

export function releaseTip(hide: () => void): void {
  if (shown === hide) shown = null;
}

export const openMenu = (): void => {};
export const toaster = { show: (): void => {} };
