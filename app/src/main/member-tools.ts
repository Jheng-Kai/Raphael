import type { Member } from "./types";

export interface ToolChoices { tools: string[]; connections: { id: string; name: string; enabled: boolean; logo?: string }[] }

export const connectedApps = (choices: ToolChoices): ToolChoices["connections"] => choices.connections.filter(connection => connection.enabled);

export const toolOn = (tools: Member["tools"], id: string): boolean => tools === null || tools.includes(id);

export function createToolSwitches(update: (id: number, patch: { tools: Member["tools"] }) => Promise<unknown>) {
  let pending: { id: number; tools: Member["tools"] } | null = null;
  const now = (member: Member): Member["tools"] => pending?.id === member.id ? pending.tools : member.tools;
  return {
    now,
    busy: () => pending !== null,
    async toggle(member: Member, choices: ToolChoices, app: string): Promise<boolean> {
      const mine = pending = { id: member.id, tools: toolsAfterToggle(now(member), choices, app) };
      try { return await update(member.id, { tools: mine.tools }) !== false; }
      finally { if (pending === mine) pending = null; }
    },
  };
}

export function toolsAfterToggle(tools: Member["tools"], choices: ToolChoices, id: string): string[] | null {
  const everything = [...choices.tools, ...connectedApps(choices).map(connection => connection.id)];
  const base = tools ?? everything;
  const next = toolOn(tools, id) ? base.filter(item => item !== id) : [...new Set([...base, id])];
  return everything.every(item => next.includes(item)) && next.every(item => everything.includes(item)) ? null : next;
}
