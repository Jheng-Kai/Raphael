import json
import re

from .emoji import single_emoji

GUIDANCE = "A brief social acknowledgement may be just (react 👍), with one suitable emoji. Use it sparingly. Answer questions and requests in words. Never use a reaction to promise work."
PREFIX = '{"type": "member_reaction",'


def emoji_of(text):
    match = re.fullmatch(r'\(react (\S+)\)', text.strip())
    if match and match[1] not in ("?", "✓") and single_emoji(match[1]):
        return match[1]


def as_text(reply):
    from dataclasses import replace
    emoji = emoji_of(reply.text)
    return replace(reply, text=emoji, messages=[emoji]) if emoji else reply


def brief(text, attachments):
    return not attachments and len(text) <= 80


def eligible(ask):
    return (ask.source == "app" and not ask.nested and not ask.quick and not ask.setup and brief(ask.text, ask.attachments)
            and not ask.exchange_speakers and not ask.resumption and not ask.resume_turn_id and not ask.intent)


def record(conn, turn, emoji, member, name, now):
    data = json.dumps(dict(type="member_reaction", emoji=emoji, member_id=member, name=name))
    return conn.execute(
        "INSERT INTO agent_messages(turn_id,seq,kind,text,at_ms) SELECT ?,coalesce(max(seq),0)+1,'event',?,?"
        " FROM agent_messages WHERE turn_id=? HAVING count(CASE WHEN kind IN ('reply','media','event') THEN 1 END)=0",
        (turn, data, now, turn)).rowcount


def react(service, ask, reply, seen):
    if not (emoji := emoji_of(reply.text)) or not eligible(ask) or seen or reply.memory or reply.detail or ask.replies:
        return False
    if not ask.turn_id or service._was_cancelled(ask.session_id):
        return False
    conn = service._conn
    if conn.execute("SELECT 1 FROM agent_inbox WHERE steered_into=?", (ask.turn_id,)).fetchone():
        return False
    with conn:
        return record(conn, ask.turn_id, emoji, ask.speaker.id, ask.speaker.name, service._history._now_ms())


def reacted(conn, turn):
    return conn.execute("SELECT 1 FROM agent_messages WHERE turn_id=? AND kind='event' AND text LIKE ?",
                        (turn, PREFIX + '%')).fetchone() is not None


def private(conn, ids):
    from ..brain.db import rows_for_turns
    return {row["turn_id"]: [json.loads(row["text"])] for row in rows_for_turns(conn, "agent_messages", ids, order="seq")
            if row["kind"] == "event" and row["text"].startswith(PREFIX)}


def room_target(conn, turn):
    return conn.execute("SELECT i.recipient_name FROM room_reply_intents i JOIN room_messages m ON m.id=i.source_message_id"
                        " WHERE i.turn_id=? AND m.id=i.origin_message_id AND m.member_id IS NULL", (turn,)).fetchone()


def room(conn, message):
    return [json.loads(row[0]) for row in conn.execute(
        "SELECT a.text FROM room_reply_intents i JOIN agent_messages a ON a.turn_id=i.turn_id"
        " WHERE i.origin_message_id=? AND i.state='done' AND a.kind='event' AND a.text LIKE ? ORDER BY i.id",
        (message, PREFIX + '%'))]


def sent_file(text: str) -> str:
    try:
        file = json.loads(text).get("attachment")
    except (ValueError, AttributeError):
        return ""
    if not isinstance(file, dict) or not isinstance(file.get("name"), str) or not isinstance(file.get("mime"), str):
        return ""
    return f"{file['name']} ({file['mime']})"
