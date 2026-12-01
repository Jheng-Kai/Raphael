import type { Member } from "./types";

export interface ToolChoices { tools: string[]; connections: { id: string; name: string; enabled: boolean; logo?: string }[] }

export const connectedApps = (choices: ToolChoices): ToolChoices["connections"] => choices.connections.filter(connection => connection.enabled);

export const toolOn = (tools: Member["tools"], id: string): boolean => tools === null || tools.includes(id);

export function toolsAfterToggle(tools: Member["tools"], choices: ToolChoices, id: string): string[] | null {
  const everything = [...choices.tools, ...connectedApps(choices).map(connection => connection.id)];
  const base = tools ?? everything;
  const next = toolOn(tools, id) ? base.filter(item => item !== id) : [...new Set([...base, id])];
  return everything.every(item => next.includes(item)) && next.every(item => everything.includes(item)) ? null : next;
}
