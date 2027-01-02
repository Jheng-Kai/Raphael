from __future__ import annotations

from contextlib import nullcontext

import json
import logging
import sqlite3
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace

from ..brain.db import NEXT_AGENT_TURN_ID
from ..brain.reasoning import without_breaks
from ..clock import wall_clock_ms
from ..protocol import RpcError
from ..memory.terms import QueryWord, fts_quote, index_terms, query_words
from .steps import Step, reason_of, work_summary
from .failure import public_failure
from .interruption import CLOSED, CONTINUATION, cause as unfinished_cause
from .quotes import quote_from_wire
from .conversations import Conversations
from .public_events import event_text
from .receipts import clear_detached_receipts, detach_receipts
from .actions import is_action
from .side_place import lane, panel_id

logger = logging.getLogger(__name__)

VOICE = "voice"
UNFINISHED = ("error", "denied", "expired", "cancelled")
_CONTEXT_UNFINISHED = (*UNFINISHED, "superseded")
Addition = tuple[int, str, dict[str, str] | None]



@dataclass
class Turn:
    id: int | None
    created_at_ms: int
    session_id: str
    question: str
    route: str
    prefix: str
    text: str
    detail: str | None
    status: str
    cost_usd: float = 0.0
    source: str = VOICE
    model: str | None = None
    attachments: list[dict[str, str | int]] | None = None
    member_id: int = 0
    peer_id: int | None = None
    messages: list[str] = field(default_factory=list)
    quote: dict[str, str] | None = None
    conversation_id: int | None = None
    scope: str = "private"
    room_id: int | None = None
    thread_id: int | None = None
    source_turn_id: int | None = None
    work: str = ""
    stopped: str = ""
    closed: bool = False
    reactions: dict = field(default_factory=dict)
    card_outcomes: list[str] = field(default_factory=list)
    failure: dict | None = None
    colleague_answers: list[Turn] = field(default_factory=list, repr=False)
    steering: bool = False
    queue_seq: int | None = None
    read_id: int | None = None
    additions: list[Addition] = field(default_factory=list)
    joined: int | None = None
    resumes: int | None = None
    skills: list[tuple[str, str]] = field(default_factory=list)

    @property
    def chat_id(self):
        return panel_id(self.session_id) if self.source == "panel" else None

    @property
    def owner_chat(self):
        return self.scope == "private" or self.scope == "exchange" and self.source in ("panel", "side")

    @property
    def in_chat(self):
        return self.scope == "private" or self.chat_id is not None

    @property
    def lane(self):
        return lane(self.member_id, self.conversation_id, self.chat_id)

    @property
    def added(self) -> list[str]:
        return [words for _, words, _ in self.additions]


def is_unfinished(turn: Turn) -> bool:
    return (
        turn.status in _CONTEXT_UNFINISHED
        and turn.source not in ("routine", "member")
        and turn.route not in ("routine", "exchange")
    )


STOPPED_CHARS = 200
_DECIDED = frozenset(("denied", "declined", "forbidden", "cancelled", "presence_required", "own_conversation_only"))

COMPACT_ROUTE = "compact"


def is_readable(turn: Turn) -> bool:
    return not turn.steering and turn.joined is None and turn.route != COMPACT_ROUTE and (turn.status == "done" or is_unfinished(turn) or bool(turn.card_outcomes))


_COLUMNS = (
    "id, created_at_ms, session_id, question, route, prefix, text, detail, status, cost_usd,"
    " source, model, attachments, member_id, peer_id, quote, conversation_id, scope, room_id, thread_id, source_turn_id, failure"
)
_STEP_COLUMNS = "turn_id, kind, tool, server, outcome, ms, reason, at_ms, detail"
_VERSION_COLUMNS = (
    "version, created_at_ms, replaced_at_ms, session_id, question, attachments, quote, source, route, prefix, text, detail,"
    " status, model, failure, messages"
)
_VERSION_KINDS = ("reply", "media", "event")
_STOPPED_BY_EDIT = ("running", "confirm", "queued")
_INBOX_COLUMNS = (
    "(SELECT state = 'steering' FROM agent_inbox WHERE turn_id = {0}.id) AS steering,"
    " (SELECT seq FROM agent_inbox WHERE turn_id = {0}.id AND state IN ('queued','steering')) AS queue_seq,"
    " (SELECT json_extract(payload_json,'$.read_id') FROM agent_inbox WHERE turn_id = {0}.id) AS read_id,"
    " (SELECT json_extract(payload_json,'$.resume_turn_id') FROM agent_inbox WHERE turn_id = {0}.id) AS resumes"
)
_READ_ORDER = "COALESCE(read_id, agent_turns.id)"
_TURN_COLUMNS = ", ".join(f"t.{name.strip()}" for name in _COLUMNS.split(",")) + ", " + _INBOX_COLUMNS.format("t")
_COLUMNS += ", " + _INBOX_COLUMNS.format("agent_turns")
SEARCH_MAX = 10
_UNINDEXED = "unindexed:"


def _attachments(saved: str | None) -> list[dict[str, str | int]] | None:
    if not saved:
        return None
    try:
        items = json.loads(saved)
    except ValueError:
        return None
    if not isinstance(items, list):
        return None
    kept = [
        {key: item[key] for key in ("name", "mime", "id", "size") if key in item}
        for item in items
        if isinstance(item, dict)
        and isinstance(item.get("name"), str)
        and isinstance(item.get("mime"), str)
    ]
    return kept or None


def _failure_json(value, status):
    if status == "expired" and value == {"unfinished": "closed"}:
        return CLOSED
    failure = public_failure(value) if status == "error" else None
    return json.dumps(failure) if failure else None


def _stored_quote(value):
    try:
        return quote_from_wire(json.loads(value)) if value else None
    except (ValueError, TypeError, RpcError):
        return None


def _to_turn(row: sqlite3.Row) -> Turn:
    data = dict(row)
    if "steering" in data:
        data["steering"] = bool(data["steering"])
    data["closed"] = data["status"] == "expired" and data.get("failure") == CLOSED
    data["attachments"] = _attachments(data.get("attachments"))
    data["text"], data["detail"] = without_breaks(data["text"]), without_breaks(data["detail"])
    try:
        data["failure"] = public_failure(json.loads(data["failure"])) if data.get("failure") and data["status"] == "error" else None
    except (ValueError, TypeError):
        data["failure"] = None
    data["quote"] = _stored_quote(data.get("quote"))
    return Turn(**data)


_EXCHANGES = "scope = 'exchange' AND peer_id IS NOT NULL"
_OWN_EXCHANGES = _EXCHANGES


def performer_sql(table: str) -> str:
    return f"(CASE WHEN {table}.route='routine' THEN COALESCE({table}.peer_id,{table}.member_id) ELSE {table}.member_id END)"


def readable_sql(table: str = "") -> str:
    return (
        f"({table}route <> '{COMPACT_ROUTE}' AND ({table}status = 'done' OR ({table}status IN ({', '.join(repr(status) for status in _CONTEXT_UNFINISHED)})"
        f" AND {table}source NOT IN ('routine', 'member') AND {table}route NOT IN ('routine', 'exchange'))))"
    )


_READABLE = readable_sql()


def _anything(step: Step) -> bool:
    return True


def insert_message(conn, turn_id, kind, text, at_ms):
    return conn.execute(
        "INSERT INTO agent_messages (turn_id, seq, kind, text, at_ms)"
        " SELECT ?, COALESCE(MAX(seq), 0) + 1, ?, ?, ? FROM agent_messages"
        " WHERE turn_id = ? HAVING EXISTS (SELECT 1 FROM agent_turns WHERE id = ?)",
        (turn_id, kind, text, at_ms, turn_id, turn_id),
    )


def card_views(cards, turn_ids):
    if cards is None:
        return {}
    try:
        return cards.views(turn_ids)
    except sqlite3.OperationalError as error:
        code = getattr(error, "sqlite_errorcode", 0) & 255
        if code not in (sqlite3.SQLITE_READONLY, sqlite3.SQLITE_FULL, sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
            raise
        logger.warning("Could not refresh conversation cards: %s", error.sqlite_errorname)
        return {}


def silent_sql(table: str) -> str:
    return (
        f"(({table}.status IN ('running', 'withdrawn') OR ({table}.status='done' AND {table}.text=''))"
        f" AND EXISTS (SELECT 1 FROM worker_tasks quiet WHERE quiet.turn_id={table}.id"
        f" AND json_extract(quiet.schedule_provenance, CASE WHEN {table}.status='done' THEN '$.passed' ELSE '$.silent' END)))"
    )


def silent_task_sql(table: str) -> str:
    return (
        f"({table}.state='done' AND (json_extract({table}.schedule_provenance,'$.passed') IS 1"
        f" OR ({table}.turn_id IS NULL AND {table}.dispatch_policy IS 'alarm')))"
    )


def hidden_sql(table: str) -> str:
    return f"({table}.status IS 'withdrawn' OR {silent_sql(table)})"


def _thread(member_id: int, conversation_id: int | None, exchanges: bool) -> tuple[str, list[object]]:
    scopes = f"(scope = 'private' OR ({_OWN_EXCHANGES}))" if exchanges else "scope = 'private'"
    where = f"{scopes} AND NOT {hidden_sql('agent_turns')} AND member_id = ?"
    params: list[object] = [member_id]
    if conversation_id is not None:
        where += " AND conversation_id = ?"
        params.append(conversation_id)
    return where, params


def _filters(
    since_ms: int | None, exclude: Sequence[int], member_id: int | None = 0,
    conversation_id: int | None = None,
) -> tuple[str, list[object]]:
    scopes = "t.scope = 'private'" if member_id is None else "t.scope IN ('private', 'exchange') AND t.source!='panel'"
    where = (f" AND {scopes} AND NOT {hidden_sql('t')} AND ({readable_sql('t.')} OR "
             "(t.scope='private' AND t.route='routine' AND t.source='routine' AND t.text<>''"
             " AND t.status IN ('error','denied','expired','cancelled')"
             " AND NOT EXISTS (SELECT 1 FROM routine_runs r WHERE r.turn_id=t.id)))")
    params = []
    if member_id is not None:
        where += f" AND ? IN (t.member_id, {performer_sql('t')})"
        params.append(member_id)
    if conversation_id is not None:
        where += " AND t.conversation_id = ?"
        params.append(conversation_id)
    if since_ms is not None:
        where += " AND t.created_at_ms >= ?"
        params.append(since_ms)
    ids = sorted({turn for turn in exclude if type(turn) is int})
    if ids:
        where += f" AND t.id NOT IN ({', '.join('?' * len(ids))})"
        params += ids
    return where, params


def _last_part(turn: Turn, said: str) -> str:
    return said if turn.closed or said and turn.text.rstrip().endswith(said.strip()) else turn.text


class AgentHistory:
    def __init__(
        self, conn: sqlite3.Connection, now_ms: Callable[[], int] = wall_clock_ms, *, event_index=None
    ) -> None:
        self._conn = conn
        self._now_ms = now_ms
        self._event_index = event_index

    async def wait_for_event_index(self) -> None:
        if self._event_index is not None:
            await self._event_index.wait()

    def add(
        self,
        *,
        session_id: str,
        question: str,
        route: str,
        prefix: str,
        text: str,
        status: str,
        detail: str | None = None,
        cost_usd: float = 0.0,
        source: str = VOICE,
        model: str | None = None,
        steps: Sequence[Step] = (),
        attachments: Sequence[Mapping[str, str | int]] = (),
        member_id: int = 0,
        peer_id: int | None = None,
        quote: dict[str, str] | None = None,
        conversation_id: int | None = None,
        scope: str = "private",
        room_id: int | None = None,
        thread_id: int | None = None,
        source_turn_id: int | None = None,
        admission: str | None = None,
        request_id: str | None = None,
        failure: dict | None = None,
        place: tuple[int, int] | None = None,
        versions: Sequence[Mapping[str, object]] = (),
        replacing_session: str | None = None,
        keep_answer: bool = False,
        in_transaction: bool = False,
    ) -> int:
        files = [{key: item[key] for key in ("name", "mime", "id", "size") if key in item} for item in attachments]
        if scope == "private" and (source == "member" or route == "exchange"):
            scope = "exchange"
        if scope not in ("private", "room", "exchange", "quarantine"):
            raise ValueError("unknown turn scope")
        if scope == "room":
            if not self._conn.execute("SELECT 1 FROM room_threads WHERE id=? AND room_id=?", (thread_id, room_id)).fetchone():
                raise ValueError("room turns require a valid room thread")
        elif room_id is not None or thread_id is not None:
            raise ValueError("non-room turns cannot name a room")
        if (source == "room" or route == "room") and scope != "room":
            raise ValueError("room source requires room scope")
        with nullcontext() if in_transaction else self._conn:
            conversations = Conversations(self._conn, self._now_ms)
            conversation_id = conversations.resolve(member_id, conversation_id) if scope in ("private", "exchange") else None
            if replacing_session is not None:
                if not self._conn.in_transaction:
                    self._conn.execute("BEGIN IMMEDIATE")
                old = self.get(place[0])
                if old is None or old.session_id != replacing_session or old.conversation_id != conversation_id:
                    raise ValueError("the message being edited has changed")
                versions = self.versions(old.id)
                if keep_answer or self._conn.execute("SELECT 1 FROM pages WHERE turn_id=? AND version IS NULL", (old.id,)).fetchone():
                    versions.append(self.snapshot(old, len(versions) + 1))
                    self._conn.execute("UPDATE pages SET version=? WHERE turn_id=? AND version IS NULL", (len(versions), old.id))
                self._set_pages_aside(old.id)
                waiting = self._conn.execute(
                    "SELECT json_extract(payload_json,'$.original_read_id') FROM agent_inbox"
                    " WHERE turn_id=? AND state IN ('queued','steering')", (old.id,),
                ).fetchone()
                position = waiting[0] if waiting else old.read_id or old.id
                host = self.edit_target(old)
                if admission is not None and position is not None and (host.id == old.id or self._next_addition(host, old) is None):
                    admission = json.dumps({**json.loads(admission), "original_read_id": position}, ensure_ascii=False)
                if waiting:
                    self._conn.execute("UPDATE agent_inbox SET state='terminal', outcome='cancelled', settled_at_ms=?"
                                       " WHERE turn_id=?", (self._now_ms(), old.id))
                    self._conn.execute("UPDATE agent_turns SET status='withdrawn' WHERE id=?", (old.id,))
                    self._conn.execute("DELETE FROM agent_turns_fts WHERE rowid=?", (old.id,))
                    place = None
                else:
                    self._remove_joined_answer(old)
                    self._delete(old.id, keep_receipt=True)
            cursor = self._conn.execute(
                "INSERT INTO agent_turns (id, created_at_ms, session_id, question, route, prefix,"
                " text, detail, status, cost_usd, source, model, attachments, member_id, peer_id, quote, conversation_id, scope, room_id, thread_id, source_turn_id, failure)"
                f" VALUES (COALESCE(?, {NEXT_AGENT_TURN_ID}), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    place[0] if place else None,
                    place[1] if place else self._now_ms(),
                    session_id,
                    question,
                    route,
                    prefix,
                    text,
                    detail,
                    status,
                    cost_usd,
                    source,
                    model,
                    json.dumps(files, ensure_ascii=False) if files else None,
                    member_id,
                    peer_id,
                    json.dumps(quote, ensure_ascii=False) if quote else None,
                    conversation_id,
                    scope, room_id, thread_id, source_turn_id, _failure_json(failure, status),
                ),
            )
            turn_id = cursor.lastrowid
            assert turn_id is not None
            self._insert_steps(turn_id, steps)
            self._insert_versions(turn_id, versions)
            if replacing_session is not None:
                self._bring_pages_back(old.id, turn_id)
            self._index(turn_id, question, text, detail)
            if conversation_id is not None and source != 'panel':
                conversations.touch(conversation_id, question)
            if admission is not None:
                self._conn.execute(
                    "INSERT INTO agent_inbox(turn_id,request_id,member_id,conversation_id,seq,state,payload_json,created_at_ms)"
                    " SELECT ?,?,?,?,COALESCE(MAX(seq),0)+1,'queued',?,? FROM agent_inbox WHERE member_id=? AND conversation_id=?",
                    (turn_id, request_id or session_id, member_id, conversation_id, admission, self._now_ms(), member_id, conversation_id),
                )
                if source == "panel" and (chat := panel_id(session_id)):
                    self._conn.execute("UPDATE agent_inbox SET chat_id=? WHERE turn_id=?", (chat, turn_id))
        return turn_id

    def _index(self, turn_id: int, question: str, text: str, detail: str | None) -> None:
        from ..services.generated_media import SENT
        if self._conn.execute("SELECT 1 FROM agent_turns WHERE id=? AND source='panel'", (turn_id,)).fetchone():
            return
        saved = self._conn.execute(
            "SELECT m.kind,m.text FROM agent_messages m JOIN agent_turns t ON t.id=m.turn_id"
            f" WHERE m.turn_id=? AND {SENT} ORDER BY m.seq", (turn_id,)
        ).fetchall()
        tools = self._conn.execute("SELECT tool,redacted_args,substr(redacted_result,1,8192) FROM turn_tool_events WHERE turn_id=? ORDER BY id", (turn_id,)) if self._conn.execute("SELECT 1 FROM sqlite_master WHERE name='turn_tool_events'").fetchone() else ()
        tool_text = "\n".join(" ".join(row) for row in tools)
        terms = index_terms(question, text, (detail or "") + "\n" + tool_text + "\n" + "\n".join(event_text(row["text"]) if row["kind"] == "event" else row["text"] for row in saved if not (row["kind"] == "event" and is_action(row["text"]))))
        self._conn.execute("DELETE FROM agent_turns_fts WHERE rowid = ?", (turn_id,))
        self._conn.execute(
            "INSERT INTO agent_turns_fts (rowid, pairs, chars) VALUES (?, ?, ?)",
            (turn_id, terms.pairs, terms.chars),
        )
        self._conn.execute("DELETE FROM memory_state WHERE key = ?", (f"{_UNINDEXED}{turn_id}",))

    def reindex(self, turn_id):
        row = self._conn.execute("SELECT question,text,detail FROM agent_turns WHERE id=? AND status<>'withdrawn'", (turn_id,)).fetchone()
        if row:
            self._index(turn_id, row[0], row[1], row[2])

    def index_later(self, turn_id: int) -> None:
        self._conn.execute("INSERT OR IGNORE INTO memory_state(key,value) VALUES (?,?)", (f"{_UNINDEXED}{turn_id}", turn_id))

    def index_waiting(self) -> None:
        for (turn_id,) in self._conn.execute(
            "SELECT id FROM agent_turns WHERE status NOT IN ('running','confirm','queued')"
            f" AND id IN (SELECT value FROM memory_state WHERE key GLOB '{_UNINDEXED}*')"
        ).fetchall():
            with self._conn:
                self.reindex(turn_id)
                self._conn.execute("DELETE FROM memory_state WHERE key = ?", (f"{_UNINDEXED}{turn_id}",))

    def add_steps(self, turn_id: int, steps: Sequence[Step]) -> None:
        with self._conn:
            self._insert_steps(turn_id, steps)

    def _insert_steps(self, turn_id: int, steps: Sequence[Step]) -> None:
        for step in steps:
            self._conn.execute(
                "INSERT INTO agent_steps (turn_id, n, at_ms, kind, tool, server, outcome, ms,"
                " reason, detail) VALUES (?, (SELECT COALESCE(MAX(n), 0) + 1 FROM agent_steps"
                " WHERE turn_id = ?), ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    turn_id,
                    turn_id,
                    step.at_ms or self._now_ms(),
                    step.kind,
                    step.tool,
                    step.server,
                    step.outcome,
                    max(int(step.ms), 0),
                    step.reason or (reason_of(step.outcome, None) if step.outcome == 'blocked' else None),
                    step.detail,
                ),
            )

    def steps(self, turn_ids: Iterable[int]) -> dict[int, list[Step]]:
        ids = sorted({int(turn_id) for turn_id in turn_ids})
        found: dict[int, list[Step]] = {}
        for start in range(0, len(ids), 500):
            chunk = ids[start : start + 500]
            marks = ", ".join("?" * len(chunk))
            rows = self._conn.execute(
                f"SELECT {_STEP_COLUMNS} FROM agent_steps WHERE turn_id IN ({marks})"
                " ORDER BY turn_id, n",
                chunk,
            )
            for row in rows:
                data = dict(row)
                found.setdefault(data.pop("turn_id"), []).append(Step(**data))
        return found

    def get(self, turn_id: int) -> Turn | None:
        row = self._conn.execute(
            f"SELECT {_COLUMNS} FROM agent_turns WHERE id = ?", (turn_id,)
        ).fetchone()
        return None if row is None else _to_turn(row)

    def get_many(self, turn_ids) -> dict[int, Turn]:
        ids = sorted(set(turn_ids))
        found = {}
        for start in range(0, len(ids), 500):
            chunk = ids[start:start + 500]
            for row in self._conn.execute(
                f"SELECT {_COLUMNS} FROM agent_turns WHERE id IN ({','.join('?' for _ in chunk)})", chunk):
                turn = _to_turn(row)
                found[turn.id] = turn
        return found

    def add_message(self, turn_id: int, kind: str, text: str, *, action: bool = False) -> bool:
        if kind not in ("progress", "reply", "event", "thinking", "media"):
            raise ValueError("unknown message kind")
        with self._conn:
            cursor = insert_message(self._conn, turn_id, kind, text, self._now_ms())
            if cursor.rowcount and not action:
                self.index_later(turn_id)
        return bool(cursor.rowcount)

    def _with_messages(self, turns: list[Turn]) -> list[Turn]:
        saved = self.messages(turn.id for turn in turns if turn.id is not None)
        from .reactions import private_reactions
        from .card_context import card_outcomes
        outcomes = card_outcomes(self._conn, (turn.id for turn in turns), self._now_ms())
        asked = self.asked_from(turn.id for turn in turns if turn.id is not None)
        added, joined = self._steered_words(turn.id for turn in turns if turn.id is not None)
        for turn in turns:
            if turn.source == CONTINUATION:
                turn.question = ""
            turn.card_outcomes = outcomes.get(turn.id, [])
            turn.reactions = private_reactions(self._conn, turn.id)
            lines = [m for m in saved.get(turn.id, []) if m["kind"] != "thinking" and not (m["kind"] == "event" and is_action(m["text"]))]
            turn.messages = [event_text(m["text"]) if m["kind"] == "event" else m["text"] for m in lines]
            turn.colleague_answers = [exchange for exchange in asked.get(turn.id, []) if exchange.status == "done" and exchange.route == "exchange"]
            for read_id, words, quote in added.get(turn.id, []):
                after = max((n for n, m in enumerate(lines, 1) if m.get("after_turn_id", turn.id) < read_id), default=0)
                turn.additions.append((after, words, quote))
            turn.joined = joined.get(turn.id)
        return turns

    def added_messages(self, turn_id: int) -> list[str]:
        try:
            added, _ = self._steered_words([turn_id])
        except sqlite3.Error as exc:
            logger.warning("Could not read the messages added during the turn: %s", type(exc).__name__)
            return []
        return [words for _, words, _ in added.get(turn_id, [])]

    def _steered_words(self, turn_ids: Iterable[int]) -> tuple[dict[int, list[Addition]], dict[int, int]]:
        added: dict[int, list[Addition]] = {}
        joined: dict[int, int] = {}
        ids = sorted(set(turn_ids))
        for start in range(0, len(ids), 400):
            chunk = ids[start : start + 400]
            marks = ",".join("?" * len(chunk))
            for row in self._conn.execute(
                "SELECT i.turn_id, i.steered_into, t.question, t.quote, json_extract(i.payload_json,'$.read_id') AS read_id"
                " FROM agent_inbox i JOIN agent_turns t ON t.id=i.turn_id"
                f" WHERE i.outcome='steered' AND i.steered_into IS NOT NULL AND (i.turn_id IN ({marks}) OR i.steered_into IN ({marks}))"
                " ORDER BY read_id, i.seq", (*chunk, *chunk),
            ):
                if row["turn_id"] not in joined and row["question"].strip():
                    added.setdefault(row["steered_into"], []).append((row["read_id"] or 0, row["question"], _stored_quote(row["quote"])))
                joined[row["turn_id"]] = row["steered_into"]
        return added, joined

    def last_words(self, turn_ids: Iterable[int]) -> dict[int, str]:
        found: dict[int, str] = {}
        ids = sorted({turn_id for turn_id in turn_ids if turn_id is not None})
        for start in range(0, len(ids), 500):
            chunk = ids[start : start + 500]
            rows = self._conn.execute(
                "SELECT turn_id, text FROM agent_messages"
                f" WHERE turn_id IN ({','.join('?' * len(chunk))}) AND kind IN ('reply', 'progress') AND trim(text) <> ''"
                " ORDER BY turn_id, seq",
                chunk,
            )
            for row in rows:
                found[row["turn_id"]] = row["text"]
        return found

    def messages(self, turn_ids: Iterable[int], *, held=None, acknowledgements=None) -> dict[int, list[dict]]:
        from ..services.generated_media import MEDIA_STATE
        from .member_reactions import PREFIX
        found: dict[int, list[dict]] = {}
        ids = sorted(set(turn_ids))
        for start in range(0, len(ids), 500):
            chunk = ids[start : start + 500]
            rows = self._conn.execute(
                f"SELECT m.turn_id,m.seq,m.kind,m.text,m.at_ms,m.after_turn_id,{MEDIA_STATE} AS delivery"
                " FROM agent_messages m JOIN agent_turns t ON t.id=m.turn_id"
                f" WHERE m.turn_id IN ({','.join('?' * len(chunk))}) ORDER BY m.turn_id,m.seq",
                chunk,
            )
            for row in rows:
                if row["kind"] == "event" and row["text"].startswith('{"type": "subagent_item",'):
                    continue
                if row["kind"] == "event" and row["text"].startswith(PREFIX):
                    if acknowledgements is not None:
                        acknowledgements[row["turn_id"]] = [json.loads(row["text"])]
                    continue
                if row["delivery"] != "sent":
                    if held is not None and row["delivery"] == "held":
                        held.add(row["turn_id"])
                    continue
                data = dict(row)
                if row["kind"] in ("reply", "progress"):
                    data["text"] = without_breaks(row["text"])
                del data["delivery"]
                if data["after_turn_id"] is None:
                    del data["after_turn_id"]
                found.setdefault(data.pop("turn_id"), []).append(data)
        return found

    def publish_terminal(self, turn_id, *, prefix, text, detail, status, cost_usd, replies, model, failure=None):
        cursor = self._conn.execute("UPDATE agent_turns SET prefix=?,text=?,detail=?,status=?,cost_usd=cost_usd+?,"
                                    "model=COALESCE(?,model),failure=? WHERE id=?",
                                    (prefix,text,detail,status,cost_usd,model,_failure_json(failure, status),turn_id))
        if not cursor.rowcount:
            return
        row = self._conn.execute('SELECT question FROM agent_turns WHERE id=?',(turn_id,)).fetchone()
        self._index(turn_id,row[0],text,detail)
        for line in replies:
            if line:
                self._conn.execute("INSERT INTO agent_messages(turn_id,seq,kind,text,at_ms) "
                    "SELECT ?,COALESCE(MAX(seq),0)+1,'reply',?,? FROM agent_messages WHERE turn_id=?",
                    (turn_id,line,self._now_ms(),turn_id))

    def resolve(
        self,
        turn_id: int,
        *,
        prefix: str,
        text: str,
        status: str,
        detail: str | None = None,
        cost_usd: float = 0.0,
        model: str | None = None,
        route: str | None = None,
        failure: dict | None = None,
        in_transaction: bool = False,
        steps: Sequence[Step] = (),
    ) -> bool:
        with nullcontext() if in_transaction else self._conn:
            cursor = self._conn.execute(
                "UPDATE agent_turns SET prefix = ?, text = ?, detail = ?, status = ?,"
                " cost_usd = cost_usd + ?, model = COALESCE(?, model),"
                " route = COALESCE(?, route), failure = ? WHERE id = ?",
                (prefix, text, detail, status, cost_usd, model, route, _failure_json(failure, status), turn_id),
            )
            if cursor.rowcount:
                row = self._conn.execute(
                    "SELECT question FROM agent_turns WHERE id = ?", (turn_id,)
                ).fetchone()
                self._index(turn_id, row[0], text, detail)
                self._insert_steps(turn_id, steps)
        return cursor.rowcount > 0

    def changes(self, after_id: int, turn_ids: list[int], limit: int, *, member_id: int,
                conversation_id: int, exchanges: bool = False) -> tuple[list[Turn], list[int], bool, int]:
        where, params = _thread(member_id, conversation_id, exchanges)
        fresh = self._conn.execute(
            f"SELECT {_COLUMNS} FROM agent_turns WHERE {where} AND id > ? ORDER BY id LIMIT ?",
            [*params, after_id, limit + 1],
        ).fetchall()
        changed = self._conn.execute(
            f"SELECT {_COLUMNS} FROM agent_turns WHERE {where} AND id IN ({','.join('?' for _ in turn_ids)})",
            [*params, *turn_ids],
        ).fetchall() if turn_ids else []
        found = {row["id"] for row in changed}
        rows = {row["id"]: row for row in [*fresh[:limit], *changed]}
        return ([_to_turn(rows[key]) for key in sorted(rows, reverse=True)],
                [key for key in turn_ids if key not in found], len(fresh) > limit,
                fresh[min(len(fresh), limit) - 1]["id"] if fresh else after_id)

    def list(
        self, limit: int = 50, before_id: int | None = None, *, member_id: int = 0,
        conversation_id: int | None = None, exchanges: bool = False,
    ) -> list[Turn]:
        where, params = _thread(member_id, conversation_id, exchanges)
        if before_id is not None:
            where += " AND id < ?"
            params.append(before_id)
        rows = self._conn.execute(
            f"SELECT {_COLUMNS} FROM agent_turns WHERE {where} ORDER BY id DESC LIMIT ?",
            [*params, limit],
        )
        return [_to_turn(row) for row in rows]

    def latest_shown(self, member_id: int, conversation_id: int) -> int | None:
        where, params = _thread(member_id, conversation_id, True)
        return self._conn.execute(f"SELECT max(id) FROM agent_turns WHERE {where}", params).fetchone()[0]

    def latest_request(self, member_id: int, conversation_id: int, chat: str | None = None) -> Turn | None:
        where, params = _thread(member_id, conversation_id, True)
        if chat:
            where = ("status<>'withdrawn' AND id IN (SELECT turn_id FROM agent_side_chat"
                     " WHERE member_id=? AND conversation_id=? AND chat_id=?)")
            params = [member_id, conversation_id, chat]
        row = self._conn.execute(
            f"SELECT {_COLUMNS} FROM agent_turns WHERE {where} AND (route <> 'owner_input' OR queue_seq IS NOT NULL)"
            f" ORDER BY queue_seq IS NULL, queue_seq DESC, {_READ_ORDER} DESC LIMIT 1", params,
        ).fetchone()
        return None if row is None else _to_turn(row)

    def sent(self, limit: int, *, member_id: int | None = None, room_id: int | None = None,
             conversation_id: int | None = None) -> list[str]:
        typed = ("SELECT created_at_ms AS at, question AS text FROM agent_turns WHERE scope = 'private' AND source = 'app'"
                 " AND status != 'withdrawn' AND route <> 'draft' AND trim(question) <> ''")
        said = "SELECT created AS at, text FROM room_messages WHERE member_id IS NULL AND trim(text) <> ''"
        if room_id is not None:
            union, params = f"{said} AND room_id = ?", [room_id]
        elif member_id is not None:
            union, params = f"{typed} AND member_id = ? AND (? IS NULL OR conversation_id = ?)", [member_id, conversation_id, conversation_id]
        else:
            union, params = f"{typed} UNION ALL {said}", []
        rows = self._conn.execute(f"SELECT text FROM ({union}) ORDER BY at DESC LIMIT ?", (*params, limit * 4)).fetchall()
        texts: list[str] = []
        for (text,) in rows:
            if not texts or texts[-1] != text:
                texts.append(text)
        return texts[:limit]

    def asked_from(self, turn_ids: Iterable[int]) -> dict[int, list[Turn]]:
        found: dict[int, list[Turn]] = {}
        ids = sorted({int(turn_id) for turn_id in turn_ids})
        for start in range(0, len(ids), 500):
            chunk = ids[start : start + 500]
            rows = self._conn.execute(
                f"SELECT {_COLUMNS} FROM agent_turns WHERE source_turn_id IN ({','.join('?' * len(chunk))})"
                f" AND {_EXCHANGES} ORDER BY id", chunk,
            )
            for turn in map(_to_turn, rows):
                found.setdefault(turn.source_turn_id, []).append(turn)
        return found

    def recent(
        self, count: int, *, member_id: int = 0, conversation_id: int | None = None,
        unfinished: bool = False, changes: Callable[[Step], bool] | None = None, without: int | None = None, chat_id: str | None = None,
    ) -> list[Turn]:
        if count <= 0:
            return []
        condition = "" if conversation_id is None else " AND conversation_id = ?"
        from .card_context import CARD_TURNS_SQL
        said = _READABLE if unfinished else f"(status = 'done' AND route <> '{COMPACT_ROUTE}')"
        said = f"({said} OR id IN ({CARD_TURNS_SQL}))"
        place = ("id IN (SELECT turn_id FROM agent_side_chat WHERE chat_id=?)" if chat_id else
                 "scope IN ('private', 'exchange') AND source!='panel'")
        rows = self._conn.execute(
            f"SELECT {_COLUMNS} FROM agent_turns WHERE {place} AND route NOT IN ('note', 'note_read') AND {said} AND member_id = ?"
            f" AND NOT {silent_sql('agent_turns')}"
            + condition + " AND id IS NOT ? AND NOT EXISTS (SELECT 1 FROM agent_inbox i WHERE i.turn_id = agent_turns.id"
            " AND (i.state = 'steering' OR i.steered_into IS NOT NULL AND i.steered_into IS NOT ?))"
            f" ORDER BY {_READ_ORDER} DESC LIMIT ?",
            [*([chat_id] if chat_id else []), member_id, *([] if conversation_id is None else [conversation_id]), without, without, count],
        )
        turns = self._with_messages([_to_turn(row) for row in reversed(rows.fetchall())])
        return self.with_work(turns, changes) if unfinished else turns

    def with_work(self, turns: list[Turn], changes: Callable[[Step], bool] | None = None) -> list[Turn]:
        waiting = [turn for turn in turns if turn.id is not None and is_unfinished(turn)]
        finished = [turn for turn in turns if turn.id is not None and turn.status == "done" and turn.route != "exchange"]
        if waiting or finished:
            steps = self.steps(turn.id for turn in waiting + finished)
            for turn in waiting:
                turn.work = work_summary(steps.get(turn.id, []), changes or _anything)
            for turn in finished:
                calls = [step for step in steps.get(turn.id, []) if step.kind != "model"]
                decided = any(step.reason in _DECIDED or step.outcome == "cancelled" for step in calls)
                if calls and calls[-1].outcome != "ok" and not decided:
                    failed = dict.fromkeys(f"{step.tool} ({step.reason or step.outcome})" for step in calls if step.outcome != "ok")
                    turn.stopped = ", ".join(failed)[:STOPPED_CHARS]
                    turn.work = work_summary(calls, changes or _anything)
        return turns

    def after(
        self, turn_id: int, *, limit: int | None = None, member_id: int = 0,
        conversation_id: int | None = None, exchanges: bool = False,
    ) -> list[Turn]:
        where, params = _thread(member_id, conversation_id, exchanges)
        where = f"id > ? AND {where}"
        params = [turn_id, *params]
        if limit is None:
            rows = self._conn.execute(
                f"SELECT {_COLUMNS} FROM agent_turns WHERE {where} ORDER BY id", params,
            ).fetchall()
            return self._with_messages([_to_turn(row) for row in rows])
        if limit <= 0:
            return []
        rows = self._conn.execute(
            f"SELECT {_COLUMNS} FROM agent_turns WHERE {where} ORDER BY id DESC LIMIT ?",
            [*params, limit],
        ).fetchall()
        return self._with_messages([_to_turn(row) for row in reversed(rows)])

    def last_id(self) -> int:
        (found,) = self._conn.execute("SELECT COALESCE(MAX(id), 0) FROM agent_turns").fetchone()
        return int(found)

    def latest_by_member(self) -> dict[int, Turn]:
        rows = self._conn.execute(
            f"SELECT {_COLUMNS} FROM agent_turns WHERE id IN"
            " (SELECT MAX(id) FROM agent_turns WHERE scope = 'private' GROUP BY member_id)"
        ).fetchall()
        latest = {turn.member_id: turn for turn in map(_to_turn, rows)}
        for turn in [turn for turn in latest.values() if turn.status == "withdrawn" or self.silent(turn.id) or self._wordless(turn)]:
            del latest[turn.member_id]
            latest.update(self.latest_of(turn.member_id))
        return self._answered(latest)

    def latest_of(self, member_id: int) -> dict[int, Turn]:
        shown = self.list(2, member_id=member_id)
        return self._answered({member_id: next((turn for turn in shown if not self._wordless(turn)), shown[0])}) if shown else {}

    def _answered(self, latest: dict[int, Turn]) -> dict[int, Turn]:
        joined = self._steered_words(turn.id for turn in latest.values())[1]
        answers = {member_id: (self.get(joined[turn.id]) or turn) if turn.id in joined else turn for member_id, turn in latest.items()}
        said = self.last_words(answer.id for answer in answers.values())
        return {member_id: replace(turn, text=_last_part(answers[member_id], said.get(answers[member_id].id, "")))
                for member_id, turn in latest.items()}

    def _wordless(self, turn: Turn) -> bool:
        return not turn.text and not turn.question and not self.last_words((turn.id,))

    def silent(self, turn_id: int | None) -> bool:
        return self._conn.execute(
            f"SELECT 1 FROM agent_turns WHERE id = ? AND {silent_sql('agent_turns')}", (turn_id,)).fetchone() is not None

    def has_generated(self, turn_id):
        return self._conn.execute(
            "SELECT 1 FROM agent_messages WHERE turn_id=? AND kind='media'"
            " AND json_extract(CASE WHEN json_valid(text) THEN text END,'$.draft')=1 LIMIT 1", (turn_id,)
        ).fetchone() is not None

    def unfinished(self) -> list[Turn]:
        rows = self._conn.execute(
            f"SELECT {_COLUMNS} FROM agent_turns WHERE scope = 'private' AND status IN ('expired', 'interrupted', 'error')"
            " AND NOT EXISTS (SELECT 1 FROM worker_tasks w WHERE w.turn_id = agent_turns.id)"
            " AND NOT EXISTS (SELECT 1 FROM agent_turns later WHERE later.conversation_id = agent_turns.conversation_id"
            f" AND later.id > {_READ_ORDER} AND later.scope = 'private' AND later.status != 'withdrawn' AND later.route <> 'owner_input'"
            f" AND NOT {silent_sql('later')})"
        ).fetchall()
        return [turn for turn in map(_to_turn, rows) if unfinished_cause(turn)
                and self.latest_request(turn.member_id, turn.conversation_id).id == turn.id]

    def search(
        self,
        query: str,
        *,
        limit: int | None = 5,
        since_ms: int | None = None,
        exclude: Sequence[int] = (),
        most: int | None = SEARCH_MAX,
        member_id: int | None = 0,
        conversation_id: int | None = None,
    ) -> list[Turn]:
        words = query_words(query, limit=None) if limit is None or most is None else query_words(query)
        if limit is None:
            limit = -1
        else:
            limit = max(1, min(limit, most if most is not None else 2**63 - 1))
        if not words:
            return []
        self.index_waiting()
        where, params = _filters(since_ms, exclude, member_id, conversation_id)
        found = self._find(words, limit, where, params)
        if not found and any(len(word.pairs) > 1 for word in words):
            pairs = dict.fromkeys(pair for word in words for pair in word.pairs)
            found = self._find([QueryWord(pair, (pair,)) for pair in pairs], limit, where, params)
        return self._with_messages(found)

    def _find(
        self, words: Sequence[QueryWord], limit: int, where: str, params: Sequence[object]
    ) -> list[Turn]:
        if not self._has_fts():
            return self._search_like(words, limit, where, params)
        match = " OR ".join(
            f"chars : {fts_quote(word.char)}"
            if word.char
            else "pairs : " + fts_quote(" ".join(word.pairs))
            for word in words
        )
        return self._match(match, limit, where, params)

    def _match(self, match: str, limit: int, where: str, params: Sequence[object]) -> list[Turn]:
        rows = self._conn.execute(
            f"SELECT {_TURN_COLUMNS} FROM agent_turns_fts JOIN agent_turns t"
            " ON t.id = agent_turns_fts.rowid"
            f" WHERE agent_turns_fts MATCH ?{where}"
            " ORDER BY bm25(agent_turns_fts), t.id DESC LIMIT ?",
            [match, *params, limit],
        ).fetchall()
        return [_to_turn(row) for row in rows]

    def _search_like(
        self, words: Sequence[QueryWord], limit: int, where: str, params: Sequence[object]
    ) -> list[Turn]:
        if len(words) > 400:
            found = {
                turn.id: turn
                for start in range(0, len(words), 400)
                for turn in self._search_like(words[start:start + 400], limit, where, params)
            }
            ordered = sorted(found, reverse=True)
            return [found[turn_id] for turn_id in ordered[:limit if limit > 0 else None]]
        conditions: list[str] = []
        terms: list[object] = []
        for word in words:
            if word.char:
                conditions.append("f.chars LIKE ?")
                terms.append(f"%{word.char}%")
            else:
                conditions.append("(' ' || f.pairs || ' ') LIKE ?")
                terms.append(f"% {' '.join(word.pairs)} %")
        rows = self._conn.execute(
            f"SELECT {_TURN_COLUMNS} FROM agent_turns_fts f JOIN agent_turns t ON t.id = f.rowid"
            f" WHERE ({' OR '.join(conditions)}){where}"
            " ORDER BY t.id DESC LIMIT ?",
            [*terms, *params, limit],
        ).fetchall()
        return [_to_turn(row) for row in rows]

    def _has_fts(self) -> bool:
        row = self._conn.execute(
            "SELECT sql FROM sqlite_master WHERE name = 'agent_turns_fts'"
        ).fetchone()
        return row is not None and "fts5" in (row[0] or "").lower()

    def clear(self) -> int:
        with self._conn:
            self._conn.execute("DELETE FROM agent_messages")
            self._conn.execute("DELETE FROM agent_steps")
            self._conn.execute("DELETE FROM agent_turns_fts WHERE rowid > 0")
            clear_detached_receipts(self._conn)
            cursor = self._conn.execute("DELETE FROM agent_turns")
        return cursor.rowcount

    def for_session(self, session_id: str) -> list[Turn]:
        rows = self._conn.execute(
            f"SELECT {_COLUMNS} FROM agent_turns WHERE session_id = ?", (session_id,)
        ).fetchall()
        return [_to_turn(row) for row in rows]

    def delete(self, turn_id: int) -> bool:
        with self._conn:
            return self._delete(turn_id)

    def edit_target(self, turn: Turn) -> Turn:
        row = self._conn.execute(
            "SELECT steered_into FROM agent_inbox WHERE turn_id=? AND outcome='steered'", (turn.id,),
        ).fetchone()
        return (self.get(row[0]) or turn) if row else turn

    def _next_addition(self, host: Turn, turn: Turn) -> int | None:
        return self._conn.execute(
            "SELECT min(json_extract(payload_json,'$.read_id')) FROM agent_inbox"
            " WHERE steered_into=? AND outcome='steered' AND json_extract(payload_json,'$.read_id')>?",
            (host.id, turn.read_id),
        ).fetchone()[0]

    def _remove_joined_answer(self, turn: Turn) -> None:
        from ..messaging.words import plain_replies

        host = self.edit_target(turn)
        if host.id == turn.id or turn.read_id is None:
            return
        end = self._next_addition(host, turn)
        removed = self._conn.execute(
            "DELETE FROM agent_messages WHERE turn_id=? AND kind='reply' AND after_turn_id>=?"
            " AND (? IS NULL OR after_turn_id<?)", (host.id, turn.read_id, end, end),
        )
        if removed.rowcount:
            lines = self._conn.execute(
                "SELECT text FROM agent_messages WHERE turn_id=? AND kind='reply' ORDER BY seq", (host.id,),
            )
            text = "\n\n".join(plain_replies([line[0] for line in lines]))
            self._conn.execute("UPDATE agent_turns SET text=?,detail=NULL WHERE id=?", (text, host.id))
            self.reindex(host.id)

    def _delete(self, turn_id: int, *, keep_receipt: bool = False) -> bool:
        if keep_receipt:
            detach_receipts(self._conn, turn_id)
        self._conn.execute("UPDATE worker_tasks SET turn_id = NULL WHERE turn_id = ?", (turn_id,))
        self._conn.execute("DELETE FROM agent_messages WHERE turn_id = ?", (turn_id,))
        self._conn.execute("DELETE FROM agent_steps WHERE turn_id = ?", (turn_id,))
        self._conn.execute("DELETE FROM agent_turns_fts WHERE rowid = ?", (turn_id,))
        cursor = self._conn.execute("DELETE FROM agent_turns WHERE id = ?", (turn_id,))
        return cursor.rowcount > 0

    SHOWN_STEP = ("NOT (kind='model' AND outcome='ok') AND outcome<>'cancelled' AND NOT (outcome='ok' AND ((server='Raphael' AND tool='find_tools')"
                  " OR (kind='computer' AND tool IN ('apps','look'))))")

    def shown(self, turn_id: int, before: tuple[int, int] | None = None) -> bool:
        line, step = before if before is not None else (None, None)
        if self._conn.execute(f"SELECT 1 FROM agent_steps WHERE turn_id=? AND (? IS NULL OR rowid<=?) AND {self.SHOWN_STEP} LIMIT 1",
                              (turn_id, step, step)).fetchone():
            return True
        return self._conn.execute("SELECT 1 FROM agent_messages WHERE turn_id=? AND kind IN ('reply','media','progress','thinking','event')"
                                  " AND trim(text)<>'' AND (? IS NULL OR rowid<=?) LIMIT 1", (turn_id, line, line)).fetchone() is not None

    def answered(self, turn_id: int, *, include_held=True) -> bool:
        return bool(self.answer_through(turn_id, include_held=include_held))

    def answer_through(self, turn_id: int, *, placeholder: str | None = None, include_held=True) -> int:
        from ..services.generated_media import MEDIA_STATE
        messages = self._conn.execute(
            "SELECT m.kind, m.text, m.after_turn_id, m.seq FROM agent_messages m JOIN agent_turns t ON t.id=m.turn_id "
            f"WHERE m.turn_id=? AND m.kind IN ('reply', 'media') AND ({MEDIA_STATE}) IN ('sent',?)",
            (turn_id, "held" if include_held else "sent"),
        )
        through = 0
        has_reply = False
        for kind, text, after, seq in messages:
            if kind == "reply":
                has_reply = True
                if text == placeholder:
                    continue
            if text.strip():
                through = max(through, turn_id, after or 0)
        if not has_reply and placeholder is None and (turn := self.get(turn_id)):
            if turn.status != "confirm" and turn.route != "draft" and turn.text.strip():
                return max(through, turn_id)
        return through

    def versions(self, turn_id: int) -> list[dict]:
        rows = self._conn.execute(
            f"SELECT {_VERSION_COLUMNS} FROM agent_turn_versions WHERE turn_id = ? ORDER BY version", (turn_id,)
        ).fetchall()
        return [dict(row) for row in rows]

    def snapshot(self, turn: Turn, version: int) -> dict:
        lines = [
            item
            for item in self.messages([turn.id or 0]).get(turn.id or 0, [])
            if item["kind"] in _VERSION_KINDS
        ]
        return {
            "version": version,
            "created_at_ms": turn.created_at_ms,
            "replaced_at_ms": self._now_ms(),
            "session_id": turn.session_id,
            "question": turn.question,
            "attachments": json.dumps(turn.attachments, ensure_ascii=False) if turn.attachments else None,
            "quote": json.dumps(turn.quote, ensure_ascii=False) if turn.quote else None,
            "source": turn.source,
            "route": turn.route,
            "prefix": turn.prefix,
            "text": turn.text,
            "detail": turn.detail,
            "status": "cancelled" if turn.status in _STOPPED_BY_EDIT else turn.status,
            "model": turn.model,
            "failure": json.dumps(turn.failure) if turn.failure and turn.status == "error" else None,
            "messages": json.dumps(lines, ensure_ascii=False),
        }

    def _insert_versions(self, turn_id: int, versions: Sequence[Mapping[str, object]]) -> None:
        for number, kept in enumerate(versions, start=1):
            self._conn.execute(
                f"INSERT INTO agent_turn_versions (turn_id, {_VERSION_COLUMNS})"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (turn_id, number, kept["created_at_ms"], kept["replaced_at_ms"], kept["session_id"], kept["question"],
                 kept.get("attachments"), kept.get("quote"), kept["source"], kept["route"], kept["prefix"], kept["text"],
                 kept.get("detail"), kept["status"], kept.get("model"), kept.get("failure"), kept.get("messages") or "[]"),
            )

    def _set_pages_aside(self, turn_id: int) -> None:
        self._conn.execute("UPDATE pages SET turn_id=-turn_id WHERE turn_id=? AND version IS NOT NULL", (turn_id,))

    def _bring_pages_back(self, from_turn: int, turn_id: int, *, current: int | None = None) -> None:
        self._conn.execute("UPDATE pages SET turn_id=?, version=NULLIF(version, ?) WHERE turn_id=?", (turn_id, current, -from_turn))

    def restore_previous(self, turn_id: int, *, take_back: bool = False) -> bool:
        with self._conn:
            if not self._conn.in_transaction:
                self._conn.execute("BEGIN IMMEDIATE")
            if take_back:
                from ..background.tasks import forget_request
                forget_request(self._conn, turn_id)
            versions = self.versions(turn_id)
            if not versions:
                return take_back and self._delete(turn_id, keep_receipt=True)
            last = versions.pop()
            previous = self._conn.execute(
                "SELECT seq, json_extract(payload_json,'$.original_read_id') AS read_id FROM agent_inbox WHERE turn_id=?",
                (turn_id,),
            ).fetchone()
            turn = self.get(turn_id)
            self._set_pages_aside(turn_id)
            self._delete(turn_id, keep_receipt=True)
            fields = ("created_at_ms", "session_id", "question", "attachments", "quote", "source", "route",
                      "prefix", "text", "detail", "status", "model", "failure")
            self._conn.execute(
                f"INSERT INTO agent_turns (id, member_id, conversation_id, scope, peer_id, {', '.join(fields)})"
                f" VALUES (?, ?, ?, ?, ?, {', '.join('?' for _ in fields)})",
                (turn_id, turn.member_id, turn.conversation_id, turn.scope, turn.peer_id, *(last[key] for key in fields)),
            )
            if previous and previous["read_id"] is not None:
                outcome = ("failed" if last["status"] in ("error", "expired") else
                           "cancelled" if last["status"] in ("cancelled", "denied", "superseded") else "completed")
                self._conn.execute(
                    "INSERT INTO agent_inbox(turn_id,request_id,member_id,conversation_id,seq,state,outcome,"
                    "payload_json,created_at_ms,settled_at_ms) VALUES (?,?,?,?,?,'terminal',?,?,?,?)",
                    (turn_id, last["session_id"], turn.member_id, turn.conversation_id, previous["seq"], outcome,
                     json.dumps({"read_id": previous["read_id"], "text": last["question"]}, ensure_ascii=False),
                     last["created_at_ms"], self._now_ms()),
                )
            self._insert_versions(turn_id, versions)
            self._bring_pages_back(turn_id, turn_id, current=last["version"])
            self._conn.executemany(
                "INSERT INTO agent_messages(turn_id, seq, kind, text, at_ms, after_turn_id) VALUES (?,?,?,?,?,?)",
                [(turn_id, line["seq"], line["kind"], line["text"], line["at_ms"], line.get("after_turn_id", turn_id))
                 for line in json.loads(last["messages"])],
            )
            from ..services.attachment_store import restore_turn_files
            restore_turn_files(self._conn, self.get(turn_id), last)
            self.reindex(turn_id)
            return True

    def version_counts(self, turn_ids: Iterable[int]) -> dict[int, int]:
        ids = sorted({int(turn_id) for turn_id in turn_ids})
        found: dict[int, int] = {}
        for start in range(0, len(ids), 500):
            chunk = ids[start : start + 500]
            for row in self._conn.execute(
                f"SELECT turn_id, COUNT(*) FROM agent_turn_versions WHERE turn_id IN ({','.join('?' * len(chunk))})"
                " GROUP BY turn_id", chunk,
            ):
                found[row[0]] = row[1] + 1
        return found

    def version_view(self, turn: Turn, version: int, versions: int, pages: Sequence[Mapping[str, object]] = ()) -> dict | None:
        row = self._conn.execute(
            f"SELECT {_VERSION_COLUMNS} FROM agent_turn_versions WHERE turn_id = ? AND version = ?", (turn.id, version)
        ).fetchone()
        if row is None:
            return None
        try:
            lines = json.loads(row["messages"] or "[]")
        except ValueError:
            lines = []
        quote = _stored_quote(row["quote"])
        try:
            failure = public_failure(json.loads(row["failure"])) if row["failure"] and row["status"] == "error" else None
        except (ValueError, TypeError):
            failure = None
        return {
            "id": turn.id, "created_at_ms": row["created_at_ms"], "session_id": row["session_id"], "source": row["source"],
            "question": row["question"], "route": row["route"], "prefix": row["prefix"], "text": row["text"],
            "detail": row["detail"], "status": row["status"], "failure": failure, "cost_usd": 0.0, "model": row["model"],
            "member_id": turn.member_id, "conversation_id": turn.conversation_id, "scope": turn.scope, "room_id": None,
            "thread_id": None, "reactions": {}, "peer_id": None, "attachments": _attachments(row["attachments"]) or [],
            **({"quote": quote} if quote else {}), "steps": [], "task": None, "pages": list(pages),
            "messages": [line for line in lines if isinstance(line, dict) and line.get("kind") in _VERSION_KINDS],
            "version": version, "versions": versions,
        }

    def clear_member(self, member_id: int) -> int:
        both = (member_id, member_id)
        theirs = "scope != 'room' AND (member_id = ? OR scope != 'private' AND peer_id = ?)"
        ids = f"SELECT id FROM agent_turns WHERE {theirs}"
        with self._conn:
            self._conn.execute(f"DELETE FROM agent_messages WHERE turn_id IN ({ids})", both)
            self._conn.execute(f"DELETE FROM agent_steps WHERE turn_id IN ({ids})", both)
            self._conn.execute(f"DELETE FROM agent_turns_fts WHERE rowid IN ({ids})", both)
            clear_detached_receipts(self._conn, member_id)
            cursor = self._conn.execute(f"DELETE FROM agent_turns WHERE {theirs}", both)
        return cursor.rowcount

    def sessions_of(self, member_id: int) -> dict[str, bool]:
        return {row[0]: bool(row[1]) for row in self._conn.execute(
            "SELECT session_id, MAX(status IN ('running', 'confirm')) FROM agent_turns WHERE member_id = ? GROUP BY session_id", (member_id,))}

    def expire_pending(self) -> int:
        with self._conn:
            cursor = self._conn.execute(
                "UPDATE agent_turns SET status = 'expired', failure=? WHERE status IN ('confirm', 'running')"
                " AND NOT EXISTS (SELECT 1 FROM worker_tasks w WHERE w.state IN ('queued', 'running', 'waiting')"
                " AND (w.turn_id = agent_turns.id OR agent_turns.session_id = 'handoff:' || w.turn_id))", (CLOSED,),
            )
        return cursor.rowcount
