def snapshot(conn, room, thread):
    return conn.execute("SELECT COALESCE(MAX(arrival_id),0) FROM room_messages WHERE room_id=? AND thread_id=?",
                        (room, thread)).fetchone()[0]


def read_through(conn, room, thread, member):
    row = conn.execute("SELECT seen_message_id FROM room_member_cursor WHERE room_id=? AND thread_id=? AND member_id=?",
                       (room, thread, member)).fetchone()
    return row[0] if row else 0


def mark_read(conn, room, thread, member, arrival):
    conn.execute("INSERT INTO room_member_cursor(room_id,thread_id,member_id,seen_message_id) VALUES (?,?,?,?) "
                 "ON CONFLICT(room_id,thread_id,member_id) DO UPDATE SET seen_message_id=MAX(seen_message_id,excluded.seen_message_id)",
                 (room, thread, member, arrival))
