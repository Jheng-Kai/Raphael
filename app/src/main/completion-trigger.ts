export const AT_TRIGGER = /[@＠]([^@＠\n]*)$/u;

export const SLASH_TRIGGER = /(?<!\S)\/([^\s/]*)$/u;

export interface SlashTrigger { start: number; query: string }

export function slashTrigger(text: string, caret: number = text.length): SlashTrigger | undefined {
  const match = SLASH_TRIGGER.exec(text.slice(0, caret));
  return match ? { start: match.index, query: match[1]! } : undefined;
}
