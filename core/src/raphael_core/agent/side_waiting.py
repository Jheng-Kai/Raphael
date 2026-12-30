_SOURCES = (
    ("permission_cards", "permission", "c.state='pending' AND (c.source!='ask' OR t.status='confirm')", True),
    ("owner_questions", "question", "c.result IS NULL", False),
    ("connect_cards", "connect", "c.state IN ('pending','authorizing','failed')", True),
    ("secret_cards", "key", "c.state IN ('pending','failed')", True),
    ("handback_cards", "computer", "c.state='control'", True),
    ("connection_proposals", "connection", "c.state NOT IN ('enabled','cancelled')", False),
    ("messaging_pairing_cards", "pairing", "c.state='pending'", True),
    ("email_drafts", "draft", "c.state='draft' AND c.offer_state='pending'", False),
)


def waiting_cards(conn, now, member=None, conversation=None, chat=None):
    where = " AND ".join(f"s.{key}=:{key}" for key, value in (
        ("member_id", member), ("conversation_id", conversation), ("chat_id", chat)) if value is not None)
    return _cards(conn, "SELECT s.member_id, s.chat_id, s.conversation_id, s.turn_id, t.status "
                  "FROM agent_side_chat s JOIN agent_turns t ON s.turn_id=t.id WHERE " + (where or "1"),
                  dict(now=now, member_id=member, conversation_id=conversation, chat_id=chat))


def turn_cards(conn, now, turn_id):
    return _cards(conn, "SELECT id AS turn_id, status FROM agent_turns WHERE id=:turn_id", dict(now=now, turn_id=turn_id))


def _cards(conn, turns, values):
    parts = [
        f"SELECT t.*, c.id, '{kind}' AS kind FROM here t JOIN {table} c ON c.turn_id=t.turn_id WHERE {condition}"
        + (" AND (c.expires_at_ms=0 OR c.expires_at_ms>:now)" if expires else "")
        for table, kind, condition, expires in _SOURCES
    ]
    parts.append("SELECT t.*, c.id, 'permission' FROM here t JOIN worker_tasks w ON "
                 "coalesce(w.turn_id, CASE WHEN w.mode='delegate' THEN w.source_turn_id END)=t.turn_id "
                 "JOIN worker_questions c ON c.task_id=w.id WHERE c.state='waiting' AND (c.expires_at_ms=0 OR c.expires_at_ms>:now)")
    return conn.execute(f"WITH here AS ({turns}) " + " UNION ALL ".join(parts), values)
