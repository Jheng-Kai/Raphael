import type { MessageKey } from "./i18n/zh-TW";
import type { PageArgument } from "./types";

export const APP_COMMANDS = { usage: "slash.usage", compact: "slash.compact", "skill-doctor": "slash.skillDoctor", btw: "slash.btw" } as const satisfies Record<string, MessageKey>;
export type AppCommand = keyof typeof APP_COMMANDS;

export const APP_COMMAND_VALUE = "app:";

const sideCommand = /^\s*\/btw(?:\s+([\s\S]*))?$/iu;

export function appCommandOf(text: string, hasExtras = false): AppCommand | null {
  if (sideCommand.test(text)) return "btw";
  if (hasExtras) return null;
  const word = /^\s*\/([a-z][a-z-]*)\s*$/iu.exec(text)?.[1]?.toLowerCase();
  return word !== undefined && Object.prototype.hasOwnProperty.call(APP_COMMANDS, word) ? word as AppCommand : null;
}

export const sentAsMessage = (command: AppCommand): boolean => command === "compact";

export interface AppCommandRunner {
  go(page: "settings", argument: PageArgument): void;
  send(text: string): void;
  skillReport(): void;
  sideChat(question?: string): void;
}

export function submitAppCommand(command: AppCommand, input: HTMLTextAreaElement, run: AppCommandRunner, reset: () => void): boolean {
  if (sentAsMessage(command)) return false;
  const draft = input.value;
  input.value = "";
  input.dispatchEvent(new Event("composer-draft-restored"));
  reset();
  runAppCommand(command, run, draft);
  return true;
}

export function runAppCommand(command: AppCommand, run: AppCommandRunner, draft = ""): void {
  if (command === "btw") { run.sideChat(sideCommand.exec(draft)?.[1]?.trim()); return; }
  if (sentAsMessage(command)) run.send("/" + command);
  else if (command === "skill-doctor") run.skillReport();
  else run.go("settings", "usage");
}
