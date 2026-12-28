import uuid
from dataclasses import dataclass

EXCHANGES = frozenset({"ask_main", "side_chats"})


@dataclass(kw_only=True)
class SidePlace:
    conversation_id: int
    chat: str
    row: int = 0
    relay: bool = False
    from_main: bool = False

    @property
    def typed(self):
        return not (self.relay or self.from_main)

    @property
    def place(self):
        return f"relay:{self.row}" if self.relay else self.chat

    @property
    def source(self):
        return "side" if self.relay else "panel"

    @property
    def scope(self):
        return f"conversation:{self.conversation_id}" if self.relay else f"side:{self.chat}"

    def session(self):
        return session(self.chat, self.row, relay=self.relay)


def session(chat, row, *, relay=False):
    return f"{'side' if relay else 'panel'}:{chat}:{row}:{uuid.uuid4().hex}"


def panel_id(session_id):
    prefix, _, tail = (session_id or "").partition(":")
    return tail.partition(":")[0] if prefix == "panel" and ":" in tail else None


def typed_here(conn, turn):
    row = turn.chat_id and conn.execute(
        "SELECT id FROM agent_side_chat WHERE turn_id=? AND from_main=0 AND question!=''", (turn.id,)).fetchone()
    return row[0] if row else None


def lane(member, conversation, chat=None):
    return (member, conversation, chat) if chat else (member, conversation)


def continue_side(conn, source, turn_id, at_ms):
    return conn.execute(
        "INSERT INTO agent_side_chat(member_id,conversation_id,chat_id,through_turn,at_ms,question,state,turn_id) "
        "SELECT member_id,conversation_id,chat_id,through_turn,?,'','running',? FROM agent_side_chat WHERE turn_id=? RETURNING id",
        (at_ms, turn_id, source)).fetchone()[0]
