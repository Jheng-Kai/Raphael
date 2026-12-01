import { LogicalSize, type PhysicalSize } from "@tauri-apps/api/window";

export const GUIDE_WIDTH = 1080;
export const GUIDE_HEIGHT = 720;
const MIN_WIDTH = 720, MIN_HEIGHT = 480, MARGIN = 32;

export interface GuideWindow {
  isMaximized(): Promise<boolean>;
  unmaximize(): Promise<void>;
  setSize(size: LogicalSize | PhysicalSize): Promise<void>;
  setResizable(resizable: boolean): Promise<void>;
  setMaximizable(maximizable: boolean): Promise<void>;
  center(): Promise<void>;
}

export type ScreenRoom = () => Promise<{ width: number; height: number } | null>;

let restore: (() => Promise<void>) | null = null;

export async function fitGuideWindow(win: GuideWindow, controls: number, root: HTMLElement = document.documentElement, room?: ScreenRoom): Promise<void> {
  if (restore) return;
  if (await win.isMaximized()) await win.unmaximize();
  restore = async () => {
    await win.setResizable(true);
    await win.setMaximizable(true);
  };
  const free = room ? await room().catch(() => null) : null;
  const width = free ? Math.max(MIN_WIDTH, Math.min(GUIDE_WIDTH, Math.floor(free.width - MARGIN))) : GUIDE_WIDTH;
  const height = free ? Math.max(MIN_HEIGHT, Math.min(GUIDE_HEIGHT + controls, Math.floor(free.height - MARGIN))) : GUIDE_HEIGHT + controls;
  await win.setSize(new LogicalSize(width, height));
  await win.setResizable(false);
  await win.setMaximizable(false);
  await win.center();
  root.dataset.windowFixed = "true";
}

export async function releaseGuideWindow(root: HTMLElement = document.documentElement): Promise<void> {
  const back = restore;
  restore = null;
  delete root.dataset.windowFixed;
  if (back) await back();
}
