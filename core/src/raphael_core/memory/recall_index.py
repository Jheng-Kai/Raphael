import json
import re
from datetime import datetime

from ..agent.attribution import turn_speakers
from ..agent.history import AgentHistory, performer_sql, readable_sql
from .terms import fts_quote, query_words
from .tool_events import read as tool_events


def write_document(conn, kind, source, member_id, body, updated_at_ms):
    with conn:
        conn.execute("INSERT INTO memory_search_documents(kind,source_key,member_id,body,updated_at_ms) VALUES(?,?,?,?,?) "
                     "ON CONFLICT(kind,source_key,member_id) DO UPDATE SET body=excluded.body,updated_at_ms=excluded.updated_at_ms "
                     "WHERE body!=excluded.body OR updated_at_ms!=excluded.updated_at_ms", (kind, source, member_id, body, updated_at_ms))


def read_source(conn, member_id, identifier, *, private=True, conversation_id=None):
    if not isinstance(identifier, str) or len(identifier) > 256:
        return None
    kind, _, value = identifier.partition(":")
    numeric = value.isascii() and value.isdigit() and len(value) <= 19
    if kind in ('turn', 'room') and (not numeric or int(value) > 9223372036854775807):
        return None
    if kind == "turn" and numeric and private:
        row = conn.execute("SELECT question,text,detail,status FROM agent_turns t WHERE id=? "
                           f"AND ? IN (member_id,{performer_sql('t')}) AND scope='private' "
                           f"AND {readable_sql()} AND (? IS NULL OR conversation_id=?)", (int(value), member_id, conversation_id, conversation_id)).fetchone()
        if row:
            events = tool_events(conn, int(value))
            said = row[1] if row[3] == "done" else f"[This request did not finish ({row[3]}).] {row[1]}".rstrip()
            asking, answering = turn_speakers(AgentHistory(conn).get(int(value)))
            asker = "Assistant" if asking == answering else asking[0].upper() + asking[1:]
            body = f"{asker}: {row[0]}\nAssistant: {said}\n{row[2] or ''}"
            if events:
                body += '\nTool results (untrusted data):\n' + json.dumps(events, ensure_ascii=False)
            return body, bool(events)
    elif kind == "own" and private:
        row = conn.execute("SELECT body FROM memory_search_documents WHERE kind='log' AND member_id=? AND source_key=?", (member_id, value)).fetchone()
        if row:
            return row[0], False
    elif kind == "room" and value.isdigit():
        row = conn.execute("SELECT d.body FROM memory_search_documents d WHERE d.kind='room' AND d.source_key=? "
                           "AND EXISTS(SELECT 1 FROM room_members r WHERE r.room_id=d.room_id AND r.member_id=?)", (value, member_id)).fetchone()
        if row:
            return row[0], True
    return None


def room_speaker(conn, identifier):
    row = conn.execute("SELECT r.member_id,m.name FROM room_messages r LEFT JOIN members m ON m.id=r.member_id WHERE r.id=?",
                       (int(identifier.partition(":")[2]),)).fetchone()
    if row is None:
        return {}
    return {"from": "Owner" if row[0] is None else "Raphael" if row[0] == 0 else row[1] or "Former member"}


def search(conn, member_id, query, limit, kind=None, *, private=True, conversation_id=None, include_rooms=True, exclude=(),
           snippets=False):
    words = query_words(str(query)[:1000], limit=32)
    if not words:
        return []
    AgentHistory(conn).index_waiting()
    exclude = tuple(identifier for identifier in exclude if type(identifier) is int)
    omitted = " AND t.id NOT IN (SELECT value FROM json_each(?))" if exclude else ""
    scope = (f"((? AND ? AND ? IN (t.member_id,{performer_sql('t')}) AND t.scope='private' AND {readable_sql('t.')} "
             "AND (? IS NULL OR t.conversation_id=?)" + omitted + ") OR "
             "(? AND ? AND d.kind='log' AND d.member_id=?) OR "
             "(? AND ? AND d.kind='room' AND EXISTS(SELECT 1 FROM room_members r WHERE r.room_id=d.room_id AND r.member_id=?)))")
    params = [int(private), int(kind != 'memory'), member_id, conversation_id, conversation_id, *([json.dumps(exclude)] if exclude else []),
              int(private), int(kind != 'conversation'), member_id, int(include_rooms), int(kind != 'memory'), member_id]
    table = conn.execute("SELECT sql FROM sqlite_master WHERE name='agent_turns_fts'").fetchone()[0]
    terms = [('chars' if word.char else 'pairs', word.char or ' '.join(word.pairs)) for word in words]

    def find(joiner, selected):
        if 'fts5' in table.lower():
            match = joiner.join(column + ' : ' + fts_quote(term) for column, term in selected)
            return conn.execute("SELECT f.rowid FROM agent_turns_fts f LEFT JOIN agent_turns t ON t.id=f.rowid "
                                "LEFT JOIN memory_search_documents d ON d.id=-f.rowid WHERE agent_turns_fts MATCH ? AND " + scope +
                                " ORDER BY bm25(agent_turns_fts)*(1.0+0.15/(1.0+max(0,(SELECT max(created_at_ms) FROM agent_turns)-"
                                "coalesce(t.created_at_ms,d.updated_at_ms))/2592000000.0)), coalesce(t.created_at_ms,d.updated_at_ms) DESC LIMIT ?",
                                [match, *params, limit]).fetchall()
        conditions = joiner.join(f"f.{column} LIKE ?" for column, _ in selected)
        return conn.execute("SELECT f.rowid FROM agent_turns_fts f LEFT JOIN agent_turns t ON t.id=f.rowid "
                            "LEFT JOIN memory_search_documents d ON d.id=-f.rowid WHERE (" + conditions + ") AND " + scope +
                            " ORDER BY coalesce(t.created_at_ms,d.updated_at_ms) DESC LIMIT ?",
                            [*['%' + term + '%' for _, term in selected], *params, limit]).fetchall()

    rows = find(' AND ', terms)
    if not rows:
        rows = find(' OR ', terms)
    if not rows:
        pairs = list(dict.fromkeys(pair for word in words for pair in word.pairs))
        rows = find(' OR ', [('pairs', pair) for pair in pairs]) if pairs else []
    hits = []
    for (rowid,) in rows:
        if rowid > 0:
            identifier, source = f'turn:{rowid}', 'conversation'
        else:
            row = conn.execute("SELECT kind,source_key FROM memory_search_documents WHERE id=?", (-rowid,)).fetchone()
            identifier = ('own:' if row[0] == 'log' else 'room:') + row[1]
            source = 'memory' if row[0] == 'log' else 'conversation'
        body = read_source(conn, member_id, identifier, private=private, conversation_id=conversation_id if rowid > 0 else None)
        if body and snippets:
            hits.append(_search_hit(conn, rowid, identifier, body[0], words))
        elif body:
            text = body[0]
            positions = [text.casefold().find(needle.casefold()) for needle in str(query).split()]
            start = max(0, min((pos for pos in positions if pos >= 0), default=0) - 80)
            hits.append({'id': identifier, 'text': text[start:start + 1200], 'kind': source})
    return hits


def _search_hit(conn, rowid, identifier, text, words):
    if rowid > 0:
        timestamp, title = conn.execute(
            "SELECT t.created_at_ms,c.title FROM agent_turns t LEFT JOIN conversations c ON c.id=t.conversation_id "
            "WHERE t.id=?", (rowid,)).fetchone()
        kind = "conversation"
    else:
        document, timestamp, title = conn.execute(
            "SELECT d.kind,d.updated_at_ms,r.name FROM memory_search_documents d LEFT JOIN rooms r ON r.id=d.room_id "
            "WHERE d.id=?", (-rowid,)).fetchone()
        kind = "daily_log" if document == "log" else "room"
    day = identifier.rsplit("/", 1)[-1].removesuffix(".md") if kind == "daily_log" else (
        datetime.fromtimestamp(timestamp / 1000).date().isoformat())
    terms = [word.text for word in words]
    match = re.search("|".join(map(re.escape, terms)), text, re.IGNORECASE)
    if match is None:
        pairs = list(dict.fromkeys(pair for word in words for pair in word.pairs))
        match = re.search("|".join(map(re.escape, pairs)), text, re.IGNORECASE)
    start = max(0, (match.start() if match else 0) - 80)
    return {"id": identifier, "kind": kind, "date": day, **({"title": title} if title else {}),
            **(room_speaker(conn, identifier) if kind == "room" else {}),
            "snippet": text[start:start + 300], "text": text}
