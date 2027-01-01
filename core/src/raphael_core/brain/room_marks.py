import json
from bisect import bisect_right


def _sent_ids(conn, turn):
    row = conn.execute("SELECT question FROM agent_turns WHERE id=?", (turn,)).fetchone()
    if not row:
        return ()
    try:
        messages = json.loads(row[0].rpartition("\n")[2])
    except (ValueError, RecursionError):
        return ()
    if not isinstance(messages, list):
        return ()
    return [item["id"] for item in messages if isinstance(item, dict) and type(item.get("id")) is int]


def _migrate_sessions(conn, room, thread, arrivals, through, successful):
    sessions = conn.execute("SELECT rowid,member_id,state FROM room_cli_sessions WHERE room_id=? AND thread_id=? AND json_valid(state)",
                            (room, thread)).fetchall()
    if not sessions:
        return
    keys = {str(key): str(value) for key, value in arrivals.items()}
    parent = conn.execute("SELECT m.id,m.arrival_id FROM room_threads t JOIN room_messages m ON m.id=t.parent_message_id "
                          "WHERE t.id=? AND t.room_id=? AND m.room_id=t.room_id", (thread, room)).fetchone()
    if parent:
        keys[str(parent[0])] = str(parent[1])
    for rowid, member, raw in sessions:
        state = json.loads(raw)
        if not isinstance(state, dict) or type(state.get("turn")) is not int:
            continue
        records = state.get("records")
        sent = []
        if isinstance(records, dict):
            sent = [int(key) for key in records if key in keys]
            state["records"] = {keys[key]: digest for key, digest in records.items() if key in keys}
        mark = state["turn"]
        state["turn"] = through(mark, sent) if sent else successful.get((member, mark), through(mark))
        conn.execute("UPDATE room_cli_sessions SET state=? WHERE rowid=?", (json.dumps(state), rowid))


def _migrate_thread(conn, room, thread):
    rows = conn.execute(
        "SELECT m.id,m.arrival_id,m.member_id,m.turn_id,m.seen_through,x.seen_through,x.state "
        "FROM room_messages m LEFT JOIN room_exchange_turns x ON x.turn_id=m.turn_id "
        "WHERE m.room_id=? AND m.thread_id=? ORDER BY m.arrival_id", (room, thread)).fetchall()
    arrivals = {row[0]: row[1] for row in rows}
    boundaries = []
    for message in arrivals:
        if not boundaries or message > boundaries[-1]:
            boundaries.append(message)

    def through(mark, sent=()):
        position = bisect_right(boundaries, mark)
        fallback = arrivals[boundaries[position - 1]] if position else 0
        return max((arrivals[key] for key in sent if key <= mark and key in arrivals), default=fallback)

    fixed = {None}
    next_id = float("inf")
    for message, _, member, *_ in reversed(rows):
        if member is None and message < next_id:
            fixed.add(message)
        next_id = min(next_id, message)

    summary = conn.execute("SELECT through_message_id,updated_at_ms FROM room_thread_summaries WHERE room_id=? AND thread_id=?",
                           (room, thread)).fetchone()
    covered = through(summary[0], [summary[0]]) if summary else 0
    successful = {}
    for message, _, member, turn, saved, snapshot, state in rows:
        if saved is None and snapshot is None:
            continue
        sent = () if saved in fixed and snapshot in fixed else _sent_ids(conn, turn)
        if saved is not None:
            conn.execute("UPDATE room_messages SET seen_through=? WHERE id=?", (through(saved, sent), message))
        if snapshot is not None:
            arrival = through(snapshot, sent)
            conn.execute("UPDATE room_exchange_turns SET seen_through=? WHERE turn_id=?", (arrival, turn))
            if summary and snapshot == summary[0] and arrival > covered and sent:
                if conn.execute("SELECT 1 FROM agent_turns WHERE id=? AND created_at_ms<=?", (turn, summary[1])).fetchone():
                    covered = arrival
            if state == "done":
                successful[member, snapshot] = max(successful.get((member, snapshot), 0), arrival)

    for member, mark in conn.execute("SELECT member_id,seen_message_id FROM room_member_cursor WHERE room_id=? AND thread_id=?",
                                     (room, thread)).fetchall():
        arrival = successful.get((member, mark), through(mark))
        conn.execute("UPDATE room_member_cursor SET seen_message_id=? WHERE room_id=? AND thread_id=? AND member_id=?",
                     (arrival, room, thread, member))

    if summary:
        conn.execute("UPDATE room_thread_summaries SET through_message_id=? WHERE room_id=? AND thread_id=?",
                     (covered, room, thread))
    _migrate_sessions(conn, room, thread, arrivals, through, successful)


def migrate_room_marks(conn):
    with conn:
        if not conn.in_transaction:
            conn.execute("BEGIN IMMEDIATE")
        if conn.execute("PRAGMA user_version").fetchone()[0] >= 134:
            return
        threads = conn.execute("SELECT room_id,thread_id FROM room_member_cursor UNION SELECT room_id,thread_id FROM room_cli_sessions "
                               "UNION SELECT room_id,thread_id FROM room_thread_summaries "
                               "UNION SELECT m.room_id,m.thread_id FROM room_messages m LEFT JOIN room_exchange_turns x ON x.turn_id=m.turn_id "
                               "WHERE m.seen_through IS NOT NULL OR x.seen_through IS NOT NULL").fetchall()
        for room, thread in threads:
            _migrate_thread(conn, room, thread)
        conn.execute("""
            CREATE TRIGGER IF NOT EXISTS place_finished_room_alarm AFTER UPDATE OF status ON agent_turns
            WHEN NEW.scope='room' AND NEW.source='alarm' AND NEW.status='done' AND OLD.status<>'done'
                AND EXISTS (SELECT 1 FROM room_messages WHERE turn_id=NEW.id AND kind='report')
            BEGIN
                UPDATE room_arrival_sequence SET last_id=last_id+1;
                UPDATE room_messages SET arrival_id=(SELECT last_id FROM room_arrival_sequence)
                WHERE turn_id=NEW.id AND kind='report';
            END
        """)
        conn.execute("PRAGMA user_version = 134")
