import asyncio
import json
import sqlite3
from contextlib import closing
from pathlib import Path

from .agent.history import AgentHistory, hidden_sql, performer_sql
from .agent.interruption import CONTINUATION
from .agent.service import HISTORY_MAX_LIMIT, CARD_PREVIEW_CHARS
from .members.exchanges import is_pass
from .members.service import routine_view as routine_details
from .memory.terms import normalized, query_words
from .phone_files import delivered_files
from .phone_lines import delegated
from .phone_members import routine_view
from .phone_views import pick
from .protocol import invalid_params


HISTORY = ("((scope='private' AND source!='side') OR (scope='exchange' AND peer_id IS NOT NULL "
           "AND (source!='side' OR peer_id=member_id))) "
           f"AND source!='panel' AND NOT {hidden_sql('t')}")


def passage(text, words):
    if not text:
        return None
    lower = normalized(text)
    positions = [pos for word in words if (pos := lower.find(word)) >= 0]
    if not positions:
        return None
    if len(text) <= CARD_PREVIEW_CHARS:
        return text
    first, last = min(positions), max(positions)
    width = CARD_PREVIEW_CHARS // 2

    def piece(pos, length):
        start = min(max(0, pos - length // 3), len(text) - length)
        return ("…" if start else "") + text[start:start + length] + ("…" if start + length < len(text) else "")

    if last - first > width:
        return piece(first, width) + " " + piece(last, width)
    return piece(first, CARD_PREVIEW_CHARS)


def candidates(conn, query, words):
    history = AgentHistory(conn)
    turns = history.search(query, limit=None, member_id=None, with_messages=False)
    hits = []
    for turn in turns:
        if turn.scope != "private" or turn.source in ("panel", "side"):
            continue
        lines = [] if turn.source == CONTINUATION or delegated(turn.route, turn.peer_id, turn.member_id) else [turn.question]
        if not turn.failure and turn.status != "confirm":
            lines.append(turn.text)
        lines.extend(item["text"] for item in history.messages([turn.id]).get(turn.id, []) if item["kind"] == "reply")
        if text := next((part for line in lines if (part := passage(line, words))), None):
            hits.append(dict(kind="private", member_id=turn.member_id, conversation_id=turn.conversation_id,
                             turn_id=turn.id, text=text, at_ms=turn.created_at_ms))
    conn.create_function("phone_normalized", 1, normalized, deterministic=True)
    rooms = conn.execute(
        "SELECT m.id,m.created FROM room_messages m JOIN rooms r ON r.id=m.room_id "
        "JOIN room_threads h ON h.id=m.thread_id AND h.room_id=r.id LEFT JOIN agent_turns t ON t.id=m.turn_id "
        "WHERE EXISTS (SELECT 1 FROM json_each(?) WHERE instr(phone_normalized(COALESCE(NULLIF(t.detail,''),t.text,m.text,'')),value))",
        (json.dumps(words),))
    hits.extend(dict(kind="room", message_id=row[0], at_ms=row[1]) for row in rooms)
    owners = conn.execute(
        f"SELECT DISTINCT {performer_sql('t')} FROM agent_turns t WHERE t.scope='private' AND ("
        "instr(t.text,'](') OR t.id IN (SELECT turn_id FROM agent_messages WHERE kind='media' OR "
        "(kind='reply' AND instr(text,']('))) OR t.id IN (SELECT w.turn_id FROM task_evidence e "
        "JOIN worker_tasks w ON w.id=e.task_id WHERE e.kind='artifact' AND e.verdict='verified')) ORDER BY 1")
    return hits, [row[0] for row in owners]


def read_candidates(filename, query, words):
    with closing(sqlite3.connect(Path(filename).as_uri() + "?mode=ro", uri=True)) as conn:
        conn.row_factory = sqlite3.Row
        return candidates(conn, query, words)


def room_message(app, identifier):
    row = app._conn.execute("SELECT * FROM room_messages WHERE id=?", (identifier,)).fetchone()
    if row:
        message = app.rooms._message(row)
        if message["member_id"] is None or message["kind"] == "report" or message["status"] == "running" or (
                message["status"] == "done" and not is_pass(message["text"])):
            return message
    return None


async def search(app, params):
    query = params["query"].strip()
    terms = query_words(query, limit=None)
    words = list(dict.fromkeys(word.text for word in terms))
    if not words:
        return {"hits": []}
    await app.agent._history.wait_for_event_index()
    filename = app._conn.execute("PRAGMA database_list").fetchone()[2]
    found, owners = (await asyncio.to_thread(read_candidates, filename, query, words) if filename
             else candidates(app._conn, query, words))
    for member in owners:
        await asyncio.sleep(0)
        if app.members.member_exists(member):
            for item, _ in delivered_files(app, member, matches=lambda name: passage(name, words)):
                found.append(dict(kind="file", member_id=member, text=item["name"], file=item, at_ms=item["at_ms"]))
    for routine in app.members.store.routines():
        if text := passage(routine.title, words) or passage(routine.prompt, words):
            found.append(dict(kind="routine", member_id=routine.member_id, text=text, at_ms=routine.created_at_ms,
                              routine=routine_view(routine_details(routine))))
    found.sort(key=lambda hit: -hit["at_ms"])
    offset = params.get("offset", 0)
    hits = []
    for index, hit in enumerate(found[offset:], offset):
        if hit["kind"] == "room":
            message = room_message(app, hit["message_id"])
            if not message or not (text := passage(message["text"], words)):
                continue
            hit.update(pick(message, "room_id thread_id member_id"), text=text)
        if len(hits) == HISTORY_MAX_LIMIT:
            return {"hits": hits, "next_offset": index}
        hits.append(hit)
    return {"hits": hits}


def removed(app, params):
    checks = {
        "member_ids": "SELECT id FROM members WHERE id IN (SELECT value FROM json_each(?))",
        "room_ids": "SELECT id FROM rooms WHERE id IN (SELECT value FROM json_each(?))",
        "thread_ids": "SELECT h.id FROM room_threads h JOIN rooms r ON h.room_id=r.id "
                      "WHERE h.id IN (SELECT value FROM json_each(?)) "
                      "AND (h.parent_message_id IS NULL OR EXISTS (SELECT 1 FROM room_messages m "
                      "WHERE m.id=h.parent_message_id AND m.room_id=r.id))",
        "conversation_ids": "SELECT id FROM conversations WHERE id IN (SELECT value FROM json_each(?))",
        "turn_ids": "SELECT id FROM agent_turns t WHERE id IN (SELECT value FROM json_each(?)) "
                    f"AND {HISTORY}",
    }
    result = {}
    for field, ids in params.items():
        if field == "message_ids":
            result[field] = [key for key in ids if not room_message(app, key)]
        else:
            present = {row[0] for row in app._conn.execute(checks[field], (json.dumps(ids),))}
            if field == "member_ids":
                present.add(0)
            result[field] = [key for key in ids if key not in present]
    return result


def older_turns(app, params, rows):
    member = params["member_id"]
    conversation = app.agent.conversations.resolve(member, params.get("conversation_id"))
    cursor = min((row["id"] for row in rows), default=None)
    if cursor is None:
        return {"oldest": True}
    previous = app._conn.execute(
        "SELECT max(t.id) FROM agent_turns t WHERE member_id=? AND conversation_id=? AND id<? "
        f"AND {HISTORY}",
        (member, conversation, cursor)).fetchone()[0]
    if previous is None:
        return {"oldest": True}
    continues = app._conn.execute(
        "SELECT 1 FROM agent_turns t WHERE t.member_id=? AND t.conversation_id=? AND t.id<? "
        f"AND t.scope='private' AND {HISTORY} AND (t.status IN ('running','confirm','queued') "
        "OR EXISTS (SELECT 1 FROM agent_messages m WHERE m.turn_id=t.id AND m.after_turn_id>=?) "
        "OR EXISTS (SELECT 1 FROM owner_questions q WHERE q.turn_id=t.id AND q.after_turn_id>=?) "
        "OR EXISTS (SELECT 1 FROM agent_inbox i WHERE i.turn_id=t.id AND json_extract(i.payload_json,'$.read_id')>=?)) LIMIT 1",
        (member, conversation, cursor, cursor, cursor, cursor)).fetchone()
    return {"oldest": False, "next_before_id": previous + 1, **({"continues": True} if continues else {})}


def around(app, params):
    room = app.rooms._room(params)
    thread_id = app.rooms._thread(room, params.get("thread_id"))
    row = app._conn.execute(
        "SELECT arrival_id FROM room_messages WHERE room_id=? AND thread_id=? AND id=?",
        (room["id"], thread_id, params["around_id"])).fetchone()
    if not row:
        raise invalid_params("no such message in this thread")
    after = app._conn.execute(
        "SELECT id FROM room_messages WHERE room_id=? AND thread_id=? AND arrival_id>? "
        "ORDER BY arrival_id LIMIT 1 OFFSET 49", (room["id"], thread_id, row[0])).fetchone()
    return {"room_id": room["id"], "thread_id": thread_id, **({"before": after[0]} if after else {})}
