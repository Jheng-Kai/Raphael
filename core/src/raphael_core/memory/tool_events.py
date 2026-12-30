import asyncio
import json
import re
import uuid
from contextlib import nullcontext
from typing import NamedTuple

from ..agent.history import performer_sql
from ..clock import wall_clock_ms
from ..failures import scrub
from ..bots.homes import redact_secrets

ARGS_CHARS = 8192
RESULT_CHARS = 32768
INDEX_CHARS = 8192
_PRIVATE = re.compile(r"password|passwd|secret|token|authorization|cookie|api.?key|credential|card.?number|cvv", re.I)


def private_field(key, schema=None):
    return _PRIVATE.search(key) is not None or isinstance(schema, dict) and (
        schema.get("writeOnly") is True or schema.get("format") == "password")


def safe_text(value, limit, *, schema=None, on_mask=None):
    def clean(item, spec):
        spec = spec if isinstance(spec, dict) else {}
        if isinstance(item, dict):
            props = spec.get("properties")
            props = props if isinstance(props, dict) else {}
            result = {}
            for key, content in item.items():
                if private_field(str(key), props.get(key)) or on_mask and key == "key":
                    if on_mask:
                        on_mask()
                    result[str(key)] = "[redacted]"
                else:
                    result[str(key)] = clean(content, props.get(key))
            return result
        if isinstance(item, (list, tuple)):
            return [clean(content, spec.get("items")) for content in item]
        return item if isinstance(item, (str, int, float, bool, type(None))) else str(item)
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except (ValueError, TypeError):
            pass
    text = value if isinstance(value, str) else json.dumps(clean(value, schema), ensure_ascii=False)
    cleaned = redact_secrets(scrub(text))
    if on_mask and cleaned != text:
        on_mask()
    text = cleaned
    return text if limit is None or len(text) <= limit else text[:limit - 16] + "\n[truncated]"


def _prepare(arguments, result):
    return safe_text(arguments, ARGS_CHARS), safe_text(result, RESULT_CHARS)


def _turn_exists(conn, turn_id):
    return turn_id and conn.execute("SELECT 1 FROM agent_turns WHERE id=?", (turn_id,)).fetchone()


def record(conn, turn_id, call_id, tool, arguments, result, *, ok, kind=None, external=False, in_transaction=False):
    if _turn_exists(conn, turn_id):
        _write(conn, turn_id, call_id, tool, _prepare(arguments, result), ok, kind, external, in_transaction=in_transaction)


async def record_async(conn, turn_id, call_id, tool, arguments, result, *, ok, kind=None, external=False):
    if not _turn_exists(conn, turn_id):
        return
    prepared = await asyncio.to_thread(_prepare, arguments, result)
    if _turn_exists(conn, turn_id):
        _write(conn, turn_id, call_id, tool, prepared, ok, kind, external)


def _write(conn, turn_id, call_id, tool, prepared, ok, kind, external, *, in_transaction=False):
    with nullcontext() if in_transaction else conn:
        conn.execute("INSERT INTO turn_tool_events(turn_id,call_id,tool,redacted_args,redacted_result,outcome,external,created_at_ms) "
                     "VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(turn_id,call_id) DO UPDATE SET "
                     "redacted_result=excluded.redacted_result,outcome=excluded.outcome,external=excluded.external",
                     (turn_id, call_id or uuid.uuid4().hex, str(tool)[:160], *prepared,
                      "ok" if ok else str(kind or "error")[:80], int(bool(external)), wall_clock_ms()))
        from ..agent.history import AgentHistory
        AgentHistory(conn).reindex(turn_id)


def unfinished(conn, turn_id):
    latest = dict(conn.execute("SELECT tool,outcome FROM turn_tool_events WHERE turn_id=? ORDER BY id", (turn_id,)))
    return any(outcome != "ok" for outcome in latest.values())


def read(conn, turn_id):
    return [dict(row) for row in conn.execute(
        "SELECT id,tool,redacted_args,redacted_result,outcome,external FROM turn_tool_events WHERE turn_id=? ORDER BY id", (turn_id,))]


class SkillLoad(NamedTuple):
    turn_id: int
    name: str
    owner_call: str | None


def skill_loads(conn, member_id, *, turn_id=None, room=None):
    scope, params = "", (member_id,)
    if turn_id is not None:
        scope, params = " AND t.id=?", (member_id, turn_id)
    elif room is not None:
        scope, params = " AND t.scope='room' AND t.room_id=? AND t.thread_id IS ?", (member_id, *room)
    return [SkillLoad(turn, name, owner_call) for turn, name, owner_call in conn.execute(
        "SELECT e.turn_id, CASE WHEN json_valid(e.redacted_args) AND json_extract(e.redacted_args, '$.reference') IS NULL"
        " THEN json_extract(e.redacted_args, '$.name') END, CASE WHEN e.call_id='slash' THEN t.question END"
        " FROM agent_turns t JOIN turn_tool_events e ON e.turn_id=t.id"
        f" WHERE {performer_sql('t')}=? AND e.tool='skill_read' AND e.outcome='ok'" + scope + " ORDER BY e.id", params)
        if isinstance(name, str) and name]


def placeholders(conn, turn_id):
    return "\n".join(f"[Tool {row['tool']}: {row['outcome']}; output pruned; session_read turn:{turn_id}]"
                     for row in conn.execute("SELECT tool,outcome FROM turn_tool_events WHERE turn_id=? ORDER BY id", (turn_id,)))
