import type { RoomMessage } from "./types";

type RoomPosition = { id: number; arrival_id?: number };

export const roomArrival = (message: RoomPosition): number => message.arrival_id ?? message.id;

export function roomOrder<T extends RoomPosition & { afterMessage?: number; phase?: number }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) =>
    (a.afterMessage ?? roomArrival(a)) - (b.afterMessage ?? roomArrival(b)) ||
    (a.phase ?? 0) - (b.phase ?? 0) ||
    a.id - b.id);
}

export async function coverRoomOpening(page: RoomMessage[], needsEarlier: (first: RoomMessage) => boolean,
  earlier: (before: number) => Promise<{ messages: RoomMessage[] }>, current: () => boolean): Promise<boolean> {
  let more = page.length === 100;
  while (more && needsEarlier(page[0]!)) {
    const before = page[0]!.id;
    const older = await earlier(before);
    if (!current() || !older.messages.length || older.messages.some(row => row.id === before)) return false;
    page.unshift(...roomOrder(older.messages));
    more = older.messages.length === 100;
  }
  return more;
}
