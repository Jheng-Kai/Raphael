import type { Member } from "./types";

export interface ToolChoices { tools: string[]; connections: { id: string; name: string; enabled: boolean; logo?: string }[] }

export const connectedApps = (choices: ToolChoices): ToolChoices["connections"] => choices.connections.filter(connection => connection.enabled);

export const toolOn = (tools: Member["tools"], id: string): boolean => tools === null || tools.includes(id);

export function createToolSwitches(update: (id: number, patch: { tools: Member["tools"] }) => Promise<unknown>) {
  type Press = { id: number; app: string; on: boolean; choices: ToolChoices };
  const stored = new Map<number, Member["tools"]>(), waiting: Press[] = [];
  let turn: Promise<unknown> = Promise.resolve();
  const pressed = (tools: Member["tools"], press: Press): Member["tools"] => toolOn(tools, press.app) === press.on ? tools : toolsAfterToggle(tools, press.choices, press.app);
  const now = (member: Member): Member["tools"] => waiting.filter(press => press.id === member.id).reduce(pressed, stored.has(member.id) ? stored.get(member.id)! : member.tools);
  return {
    now,
    busy: () => waiting.length > 0,
    toggle(member: Member, choices: ToolChoices, app: string): Promise<boolean> {
      if (!stored.has(member.id)) stored.set(member.id, member.tools);
      const press = { id: member.id, app, on: !toolOn(now(member), app), choices };
      waiting.push(press);
      const done = turn.then(async () => {
        const tools = pressed(stored.get(press.id)!, press);
        try {
          const saved = await update(press.id, { tools }) !== false;
          if (saved) stored.set(press.id, tools);
          return saved;
        } finally {
          waiting.splice(waiting.indexOf(press), 1);
          if (!waiting.some(other => other.id === press.id)) stored.delete(press.id);
        }
      });
      turn = done.catch(() => {});
      return done;
    },
  };
}

export function toolsAfterToggle(tools: Member["tools"], choices: ToolChoices, id: string): string[] | null {
  const everything = [...choices.tools, ...connectedApps(choices).map(connection => connection.id)];
  const base = tools ?? everything;
  const next = toolOn(tools, id) ? base.filter(item => item !== id) : [...new Set([...base, id])];
  return everything.every(item => next.includes(item)) && next.every(item => everything.includes(item)) ? null : next;
}
