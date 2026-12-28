import logging

from ..agent.side_waiting import waiting_cards

logger = logging.getLogger(__name__)


def by_member(conn, sources, now, strict):
    waiting: dict[int, list[dict]] = {}
    for member, turn, conversation, card in conn.execute(
        "SELECT t.member_id, t.id, t.conversation_id, p.id FROM agent_turns t"
        " LEFT JOIN permission_cards p ON p.turn_id=t.id AND p.state='pending'"
        " WHERE (t.scope='private' OR t.source='side') AND t.status='confirm'"
        " ORDER BY t.id DESC, p.created_at_ms DESC"
    ):
        waiting.setdefault(member or 0, []).append({"id": card or f"turn:{turn}", "conversation_id": conversation})
    for source in sources:
        try:
            for entry in source():
                if type(entry) is int:
                    waiting.setdefault(entry, [])
                elif isinstance(entry, tuple):
                    member, card, conversation = entry
                    waiting.setdefault(member, []).append({"id": card, "conversation_id": conversation})
        except Exception as exc:
            if strict:
                raise
            logger.warning("A source of waiting questions failed: %s", type(exc).__name__)
    if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_side_chat'").fetchone():
        for row in waiting_cards(conn, now):
            entry = {key: row[key] for key in ("id", "conversation_id", "chat_id")}
            cards = waiting.setdefault(row["member_id"], [])
            cards[:] = [card for card in cards if card["id"] != row["id"]]
            cards.append(entry)
    return waiting
