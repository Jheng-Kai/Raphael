import sqlite3
import time


def another_conversation(conn: sqlite3.Connection) -> int:
    conn.execute("INSERT OR IGNORE INTO conversations(member_id,title,created_at_ms,updated_at_ms,is_default,kind)"
                 " VALUES (0,'',1,1,0,'quick')")
    conn.commit()
    return conn.execute("SELECT id FROM conversations WHERE kind = 'quick'").fetchone()[0]


def main_conversation(conn: sqlite3.Connection, member_id: int = 0) -> int:
    row = conn.execute(
        "SELECT id FROM conversations WHERE member_id = ? AND kind = 'standard'"
        " ORDER BY is_default DESC, updated_at_ms DESC, id DESC LIMIT 1", (member_id,)).fetchone()
    with conn:
        if row is None:
            now = time.time_ns() // 1_000_000
            return conn.execute(
                "INSERT INTO conversations(member_id,title,created_at_ms,updated_at_ms,is_default) VALUES (?,'',?,?,1)",
                (member_id, now, now)).lastrowid
        conn.execute("UPDATE conversations SET is_default = 1 WHERE id = ?", (row[0],))
    return row[0]
