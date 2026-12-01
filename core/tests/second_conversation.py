import sqlite3


def another_conversation(conn: sqlite3.Connection) -> int:
    conn.execute("INSERT OR IGNORE INTO conversations(member_id,title,created_at_ms,updated_at_ms,is_default,kind)"
                 " VALUES (0,'',1,1,0,'quick')")
    conn.commit()
    return conn.execute("SELECT id FROM conversations WHERE kind = 'quick'").fetchone()[0]
