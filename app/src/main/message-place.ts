import { roomArrival } from "./room-order";
import type { Room, RoomMessage } from "./types";

export interface MessageRow { id: number; version?: number }
export interface SeenMessage { id: number; part: string; version?: number; waiting?: boolean }
export interface MessagePlace<Row extends MessageRow> {
  cursor?: SeenMessage;
  from?: number | null;
  since?: number | null;
  save(row: Row, part: string, last: boolean): void;
  empty?(row: Row | undefined): void;
  wait?(waiting: boolean): void;
}

function marker(key: string): SeenMessage | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (Number.isSafeInteger(value?.id) && typeof value.part === "string") return value;
  } catch { }
}

export function forgetMessagePlace(scope: string): void {
  try { localStorage.removeItem("raphael.chat.seen." + scope); } catch { }
}

export function messagePlace<Row extends MessageRow>(scope: string, from?: number | null): MessagePlace<Row> {
  const key = "raphael.chat.seen." + scope;
  const cursor = marker(key);
  const write = (next: SeenMessage) => {
    if (place.cursor?.id === next.id && place.cursor.part === next.part && place.cursor.version === next.version && place.cursor.waiting === next.waiting) return;
    place.cursor = next;
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { }
  };
  const place: MessagePlace<Row> = {
    cursor, from: cursor?.id ?? from, since: cursor?.waiting ? undefined : from,
    save(row, part) { write({ id: row.id, part, version: row.version, waiting: place.cursor?.waiting }); },
    wait(waiting) { if (place.cursor && !!place.cursor.waiting !== waiting) write({ ...place.cursor, waiting: waiting || undefined }); },
    empty(row) {
      if (row) write({ id: row.id, part: "", version: row.version });
      else if (place.cursor) {
        place.cursor = undefined;
        forgetMessagePlace(scope);
      }
    },
  };
  return place;
}

export function roomPlace(room: Room, rows: readonly RoomMessage[], read: (id: number) => void): MessagePlace<RoomMessage> {
  let through = room.read_message_id ?? (room.unread ? 0 : roomArrival(rows[rows.length - 1] ?? { id: 0 }));
  const key = "room-part:" + room.id;
  const partial = messagePlace<RoomMessage>(key);
  const started = rows.find(m => m.id === partial.cursor?.id && roomArrival(m) > through);
  return {
    cursor: started && partial.cursor,
    from: (started ?? rows.find(m => roomArrival(m) > through))?.id,
    save(row, part, last) {
      if (roomArrival(row) <= through) return;
      if (!last || row.status === "running" || row.status === "queued") {
        partial.save(row, part, last);
        return;
      }
      through = roomArrival(row);
      if (partial.cursor) {
        partial.cursor = undefined;
        forgetMessagePlace(key);
      }
      read(row.id);
    },
  };
}
