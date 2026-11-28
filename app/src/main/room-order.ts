type RoomPosition = { id: number; arrival_id?: number };

export const roomArrival = (message: RoomPosition): number => message.arrival_id ?? message.id;

/** For rows sharing a position, show the message, receipts and status in that order. */
export function roomOrder<T extends RoomPosition & { afterMessage?: number; phase?: number }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) =>
    (a.afterMessage ?? roomArrival(a)) - (b.afterMessage ?? roomArrival(b)) ||
    (a.phase ?? 0) - (b.phase ?? 0) ||
    a.id - b.id);
}
