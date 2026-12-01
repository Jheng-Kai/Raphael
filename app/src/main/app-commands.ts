import type { MessageKey } from "./i18n/zh-TW";
import type { PageArgument } from "./types";

export const APP_COMMANDS = { usage: "slash.usage" } as const satisfies Record<string, MessageKey>;
export type AppCommand = keyof typeof APP_COMMANDS;

export const APP_COMMAND_VALUE = "app:";

export function appCommandOf(text: string): AppCommand | null {
  const word = /^\s*\/([a-z]+)\s*$/iu.exec(text)?.[1]?.toLowerCase();
  return word !== undefined && Object.prototype.hasOwnProperty.call(APP_COMMANDS, word) ? word as AppCommand : null;
}

export function runAppCommand(command: AppCommand, go: (page: "settings", argument: PageArgument) => void): void {
  if (command === "usage") go("settings", "usage");
}
