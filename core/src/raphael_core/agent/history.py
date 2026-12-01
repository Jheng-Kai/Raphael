"""The voice assistant's history: what it was asked and what it said, one row for each turn.

A turn is written when the assistant has its answer, or when it has asked for a yes or a no
(`status` "confirm"), and the row is completed when that is answered (`resolve`). The app's page of
conversations shows them, and they are the one continuous conversation the model reads: the
latest turns as they were said, the earlier ones through a summary (`memory.conversation`). A request
that failed, was refused or stopped, or was never answered is in that conversation too (`is_unfinished`),
told as one that did not finish, with what its steps already did (`Turn.work`).

A turn keeps file metadata and opaque IDs for locally stored copies. The bytes live in
its data folder, outside the database; legacy turns with names and types remain readable.

Each turn keeps where it came from (`source`: "voice", or a chat app such as "telegram") and the
model that answered, and its steps (`agent_steps`, `steps.Step`): what the fast tier did for it, so
the conversation view can show what happened between the question and the answer. The steps go with
their turns when the history is cleared.

Every turn is also in the search (`agent_turns_fts`, `search`): its question and its answer as
words and pairs of CJK characters (`memory.terms`), so that Raphael can look up what was said long
ago, a word of two Chinese characters too.

Each turn is in the thread of one member of the owner's team (`member_id`, raphael_core.members):
0 is Raphael, whose thread every turn was in before there were members, and the rest are the members
the owner made. Every reading here is of one thread (Raphael's, unless another is named), so each
member has a conversation, a summary and a search of its own. Two kinds of turn are not the owner's
own words: an exchange (`route` "exchange", `source` "member"), where one member asked another
something through `ask_member` and the other answered (kept as a separate exchange audit, `peer_id`
naming the requester), and a routine's run (`route` and `source` "routine"), whose `question` is the
routine's title and whose answer is what the run reported.

Private reads include the member's own exchanges. Room turns require a room/thread, never resolve or
touch a private conversation, and remain available through the room service and internal audit.
A member's own chat also lists its exchanges with colleagues where they came (`list` and `after`
with `exchanges`), each drawn as one line; context and search also include its own delegated work.

The conversation is not pruned: unlike the dictations, which go after the retention setting, the
turns stay until the user clears them (`clear`). Nothing here logs a question or an answer.

An owner's message edited after its member answered it has versions (`agent_turn_versions`): the turn is always the
newest, standing in the place every version holds (its id and its time), and each earlier version is kept beside it with
its words, files and quote and the lines its member answered it with (`snapshot`). Only the turn is read as the
conversation; an earlier version is read for the owner alone (`version_view`), never by a model, a summary or the search.
"""

# Postponed annotations: AgentHistory has a method called `list`, which would otherwise hide the
# builtin in the annotations of the methods defined after it.
from __future__ import annotations

from contextlib import nullcontext

import json
import re
import sqlite3
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field

from ..brain.db import NEXT_AGENT_TURN_ID
from ..clock import wall_clock_ms
from ..protocol import RpcError
from ..memory.terms import QueryWord, fts_quote, index_terms, query_words
from .steps import Step, reason_of, work_summary
from .failure import public_failure
from .quotes import quote_from_wire
from .conversations import Conversations
from .public_events import event_text
from .actions import is_action

# Where a turn came from when nobody says: the hotkey and the overlay.
VOICE = "voice"
# The statuses of a turn that ended without the answer asked for: it failed, the owner said no or
# stopped it, or nobody answered it. It is part of the conversation all the same: the owner said it. A turn
# still "running" or waiting for a yes ("confirm") is not over, and says nothing yet.
UNFINISHED = ("error", "denied", "expired", "cancelled")
# A superseded request is still useful context for the message that took over.
_CONTEXT_UNFINISHED = (*UNFINISHED, "superseded")


@dataclass
class Turn:
    id: int | None
    created_at_ms: int
    session_id: str
    question: str  # what the user said, after the dictionary's replacements
    route: str  # command, answer, delegate, discuss, chat or unclear
    prefix: str  # how Raphael answered, in the language the user reads
    text: str  # the short line of the overlay; empty for a command that was done
    detail: str | None  # the longer text of an answer, if it had one
    # "superseded" records work taken over by Send Now, distinct from an owner's Stop.
    status: str
    cost_usd: float = 0.0
    source: str = VOICE  # "voice", or the chat app the request came from
    model: str | None = None  # the model that answered, when one did
    # File metadata, optionally including a stored-copy ID and byte count; None for no files.
    attachments: list[dict[str, str | int]] | None = None
    member_id: int = 0  # whose thread it is in: 0 for Raphael
    peer_id: int | None = None  # for an exchange, the member on the other side
    messages: list[str] = field(default_factory=list)
    quote: dict[str, str] | None = None
    conversation_id: int | None = None
    scope: str = "private"
    room_id: int | None = None
    thread_id: int | None = None
    source_turn_id: int | None = None
    # For a turn that did not finish, what it already did (`steps.work_summary`); set where the model
    # reads the turn (`AgentHistory.with_work`), empty otherwise.
    work: str = ""
    # For an answered turn that ended on a failed call with a reply saying it could not go on (`gave_up_words`): the calls
    # that failed, set where the model reads it (`AgentHistory.with_work`), empty otherwise.
    stopped: str = ""
    reactions: dict = field(default_factory=dict)
    card_outcomes: list[str] = field(default_factory=list)
    failure: dict | None = None
    colleague_answers: list[Turn] = field(default_factory=list, repr=False)
    admitted: bool = False


def is_unfinished(turn: Turn) -> bool:
    """Whether the owner asked for `turn` and it ended without an answer. What a routine
    or a colleague asked is not the owner's, and a failed routine is no part of their conversation."""
    return (
        turn.status in _CONTEXT_UNFINISHED
        and turn.source not in ("routine", "member")
        and turn.route not in ("routine", "exchange")
    )


# What a reply says when it could not do what was asked (R-PERSIST-05: a member's 「我無法讀到」 of one
# day was read back every later day as a fact, and it stopped trying). Only a short reply counts, and only with the turn's
# last call failed (`with_work`): a delivered answer that mentions a limit is an answer.
_COULD_NOT = re.compile(
    r"無法|无法|沒辦法|没办法|沒法|没法|不能|做不到|未能|讀不到|读不到|打不開|打不开|拿不到|取得不了|失敗|失败"
    r"|できません|できなかった|読めません|読めなかった|開けません|失敗しました"
    r"|\bcould(?:n['’]t| not)\b|\bcan(?:['’]t|not)\b|\bunable to\b|\bwas(?:n['’]t| not) able\b|\bfailed to\b",
    re.IGNORECASE,
)
GAVE_UP_CHARS = 800
STOPPED_CHARS = 200
# The reasons of a step the owner or a safety rule decided (`steps.REASONS`).
_DECIDED = frozenset(("denied", "declined", "forbidden", "cancelled", "presence_required", "private_chat_only"))


def gave_up_words(turn: Turn) -> bool:
    """Whether an answered turn's reply is a short one that says it could not go on. Exchanges keep their own words."""
    said = "\n".join(turn.messages) if turn.messages else (turn.text or "")
    return (turn.status == "done" and turn.route != "exchange" and len(said) <= GAVE_UP_CHARS
            and bool(_COULD_NOT.search(said)))


def is_readable(turn: Turn) -> bool:
    """Whether the model reads `turn` as part of the conversation: it was answered, or it is a request
    of the owner's that did not finish, or a turn carrying a card whose current state is needed."""
    return turn.status == "done" or is_unfinished(turn) or bool(turn.card_outcomes)


_COLUMNS = (
    "id, created_at_ms, session_id, question, route, prefix, text, detail, status, cost_usd,"
    " source, model, attachments, member_id, peer_id, quote, conversation_id, scope, room_id, thread_id, source_turn_id, failure"
)
_STEP_COLUMNS = "turn_id, kind, tool, server, outcome, ms, reason, at_ms, detail"
_VERSION_COLUMNS = (
    "version, created_at_ms, replaced_at_ms, session_id, question, attachments, quote, source, route, prefix, text, detail,"
    " status, model, failure, messages"
)
# The lines of a turn a version keeps: what its member said and showed (and what it did, in the conversation's own lines).
# Its progress and thinking lines were work, not words to read again.
_VERSION_KINDS = ("reply", "media", "event")
# The statuses of work an edit stopped: the version it leaves behind is one that did not finish.
_STOPPED_BY_EDIT = ("running", "confirm", "queued")
_ADMITTED_COLUMN = "EXISTS (SELECT 1 FROM agent_inbox WHERE turn_id = {}.id) AS admitted"
_TURN_COLUMNS = ", ".join(f"t.{name.strip()}" for name in _COLUMNS.split(",")) + ", " + _ADMITTED_COLUMN.format("t")
_COLUMNS += ", " + _ADMITTED_COLUMN.format("agent_turns")
# The most turns a search returns to the model (the conversation page asks for more).
SEARCH_MAX = 10


def _attachments(saved: str | None) -> list[dict[str, str | int]] | None:
    """The files of a turn as saved (JSON), or None when it had none or what is saved is damaged."""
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
    failure = public_failure(value) if status == "error" else None
    return json.dumps(failure) if failure else None


def _to_turn(row: sqlite3.Row) -> Turn:
    data = dict(row)
    if "admitted" in data:
        data["admitted"] = bool(data["admitted"])
    data["attachments"] = _attachments(data.get("attachments"))
    try:
        data["failure"] = public_failure(json.loads(data["failure"])) if data.get("failure") and data["status"] == "error" else None
    except (ValueError, TypeError):
        data["failure"] = None
    try:
        data["quote"] = quote_from_wire(json.loads(data["quote"])) if data.get("quote") else None
    except (ValueError, TypeError, RpcError):
        # Damaged saved context must not prevent reading the rest of a thread.
        data["quote"] = None
    return Turn(**data)


# A member's exchanges with colleagues: what another member asked it (`ask_member`) or handed it (`handoff`), kept
# outside its private conversations. Room work stays in rooms.
_EXCHANGES = "scope = 'exchange' AND peer_id IS NOT NULL"
# Each side keeps its own copy: `member_id` scopes these exchanges to the member whose thread is read.
_OWN_EXCHANGES = _EXCHANGES
# The turns the model reads as the conversation (`is_readable`), as SQL.
def readable_sql(table: str = "") -> str:
    return (
        f"({table}status = 'done' OR ({table}status IN ({', '.join(repr(status) for status in _CONTEXT_UNFINISHED)})"
        f" AND {table}source NOT IN ('routine', 'member') AND {table}route NOT IN ('routine', 'exchange')))"
    )


_READABLE = readable_sql()


def _anything(step: Step) -> bool:
    return True


def _thread(member_id: int, conversation_id: int | None, exchanges: bool) -> tuple[str, list[object]]:
    """The conditions of a member's thread as its chat lists it, and their params."""
    scopes = f"(scope = 'private' OR ({_OWN_EXCHANGES}))" if exchanges else "scope = 'private'"
    where, params = f"{scopes} AND status != 'withdrawn' AND member_id = ?", [member_id]
    if conversation_id is not None:
        where += " AND conversation_id = ?"
        params.append(conversation_id)
    return where, params


def _filters(
    since_ms: int | None, exclude: Sequence[int], member_id: int | None = 0,
    conversation_id: int | None = None,
) -> tuple[str, list[object]]:
    """The conditions of a search besides its words, as SQL to add to its WHERE, and their params:
    the turns of the thread of `member_id`, made from `since_ms` on, and none of the ids of
    `exclude`."""
    scopes = "t.scope = 'private'" if member_id is None else "t.scope IN ('private', 'exchange')"
    where, params = (f" AND {scopes} AND t.status != 'withdrawn'", [])
    if member_id is not None:
        where += " AND t.member_id = ?"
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


class AgentHistory:
    """The `agent_turns` table. Use it on the thread that owns `conn`."""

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
        """Store a new turn, made now, in the thread of `member_id`, with the steps taken for it,
        and return its id. `attachments` are the names and the types of the files handed with the
        request; `peer_id` is the other member of an exchange. `place` is `(id, created_at_ms)` of a
        turn that was removed: the new turn stands where that one stood (an edited message keeps its
        place in the thread). When replacing a stored message, its removal and admission share this transaction. `versions` are the earlier versions of an edited message
        (`versions`, `snapshot`), kept with the new turn, which is the newest, in the same transaction."""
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
                if keep_answer:
                    versions.append(self.snapshot(old, len(versions) + 1))
                waiting = self._conn.execute(
                    "SELECT 1 FROM agent_inbox WHERE turn_id=? AND state IN ('queued','steering')", (old.id,),
                ).fetchone()
                if waiting:
                    self._conn.execute("UPDATE agent_inbox SET state='terminal', outcome='cancelled', settled_at_ms=?"
                                       " WHERE turn_id=?", (self._now_ms(), old.id))
                    self._conn.execute("UPDATE agent_turns SET status='withdrawn' WHERE id=?", (old.id,))
                    self._conn.execute("DELETE FROM agent_turns_fts WHERE rowid=?", (old.id,))
                    place = None
                else:
                    self._delete(old.id)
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
            self._index(turn_id, question, text, detail)
            if conversation_id is not None:
                conversations.touch(conversation_id, question)
            if admission is not None:
                self._conn.execute(
                    "INSERT INTO agent_inbox(turn_id,request_id,member_id,conversation_id,seq,state,payload_json,created_at_ms)"
                    " SELECT ?,?,?,?,COALESCE(MAX(seq),0)+1,'queued',?,? FROM agent_inbox WHERE member_id=? AND conversation_id=?",
                    (turn_id, request_id or session_id, member_id, conversation_id, admission, self._now_ms(), member_id, conversation_id),
                )
        return turn_id

    def _index(self, turn_id: int, question: str, text: str, detail: str | None) -> None:
        """Put a turn into the search, in place of what it held for it."""
        saved = self._conn.execute(
            "SELECT kind, text FROM agent_messages WHERE turn_id = ? ORDER BY seq", (turn_id,)
        ).fetchall()
        tools = self._conn.execute("SELECT tool,redacted_args,substr(redacted_result,1,8192) FROM turn_tool_events WHERE turn_id=? ORDER BY id", (turn_id,)) if self._conn.execute("SELECT 1 FROM sqlite_master WHERE name='turn_tool_events'").fetchone() else ()
        tool_text = "\n".join(" ".join(row) for row in tools)
        terms = index_terms(question, text, (detail or "") + "\n" + tool_text + "\n" + "\n".join(event_text(row["text"]) if row["kind"] == "event" else row["text"] for row in saved if not (row["kind"] == "event" and is_action(row["text"]))))
        self._conn.execute("DELETE FROM agent_turns_fts WHERE rowid = ?", (turn_id,))
        self._conn.execute(
            "INSERT INTO agent_turns_fts (rowid, pairs, chars) VALUES (?, ?, ?)",
            (turn_id, terms.pairs, terms.chars),
        )

    def reindex(self, turn_id):
        row = self._conn.execute("SELECT question,text,detail FROM agent_turns WHERE id=?", (turn_id,)).fetchone()
        if row:
            self._index(turn_id, row[0], row[1], row[2])

    def add_steps(self, turn_id: int, steps: Sequence[Step]) -> None:
        """Add steps to a turn that is already stored: the call made after a yes, say. They come
        after the ones it has."""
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
        """The steps of each of `turn_ids` that has any, in the order they were taken."""
        ids = sorted({int(turn_id) for turn_id in turn_ids})
        found: dict[int, list[Step]] = {}
        # SQLite takes at most 999 parameters in old builds: a page of turns is far fewer.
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
        """Commit one visible line immediately; cleared turns are never resurrected."""
        if kind not in ("progress", "reply", "event", "thinking", "media"):
            raise ValueError("unknown message kind")
        with self._conn:
            cursor = self._conn.execute(
                "INSERT INTO agent_messages (turn_id, seq, kind, text, at_ms)"
                " SELECT ?, COALESCE(MAX(seq), 0) + 1, ?, ?, ? FROM agent_messages"
                " WHERE turn_id = ? HAVING EXISTS (SELECT 1 FROM agent_turns WHERE id = ?)",
                (turn_id, kind, text, self._now_ms(), turn_id, turn_id),
            )
            if cursor.rowcount and not action:
                turn = self.get(turn_id)
                if turn:
                    self._index(turn_id, turn.question, turn.text, turn.detail)
        return bool(cursor.rowcount)

    def _with_messages(self, turns: list[Turn], *, omit_cards: Iterable[str] = ()) -> list[Turn]:
        saved = self.messages(turn.id for turn in turns if turn.id is not None)
        from .reactions import private_reactions
        from .card_context import card_outcomes
        outcomes = card_outcomes(self._conn, (turn.id for turn in turns), self._now_ms(), omit_cards=omit_cards)
        asked = self.asked_from(turn.id for turn in turns if turn.id is not None)
        for turn in turns:
            turn.card_outcomes = outcomes.get(turn.id, [])
            turn.reactions = private_reactions(self._conn, turn.id)
            turn.messages = [event_text(m["text"]) if m["kind"] == "event" else m["text"] for m in saved.get(turn.id, []) if not (m["kind"] == "event" and is_action(m["text"]))]
            turn.colleague_answers = [exchange for exchange in asked.get(turn.id, []) if exchange.status == "done"]
        return turns

    def last_words(self, turn_ids: Iterable[int]) -> dict[int, str]:
        """What the member last said in each turn, a reply or a line it sent while it worked: the member column's line for
        a turn that has no answer yet but already spoke after the question. A turn that said nothing has no entry."""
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

    def messages(self, turn_ids: Iterable[int]) -> dict[int, list[dict]]:
        """The visible messages of each turn, in insertion order."""
        found: dict[int, list[dict]] = {}
        ids = sorted(set(turn_ids))
        for start in range(0, len(ids), 500):
            chunk = ids[start : start + 500]
            rows = self._conn.execute(
                "SELECT turn_id, seq, kind, text, at_ms, after_turn_id FROM agent_messages"
                f" WHERE turn_id IN ({','.join('?' * len(chunk))}) ORDER BY turn_id, seq",
                chunk,
            )
            for row in rows:
                data = dict(row)
                if data["after_turn_id"] is None:
                    del data["after_turn_id"]
                found.setdefault(data.pop("turn_id"), []).append(data)
        return found

    def publish_terminal(self, turn_id, *, prefix, text, detail, status, cost_usd, replies, model, failure=None):
        """Publish inside TaskStore's transaction, together with its terminal outbox event."""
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
    ) -> bool:
        """Give a turn its outcome: what Raphael said in the end, how it ended, and the cost of
        getting there on top of what the turn cost so far (and the model that worded it, if one
        did). False if the turn is gone (the history was cleared meanwhile)."""
        with self._conn:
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
        return cursor.rowcount > 0

    def changes(self, after_id: int, turn_ids: list[int], limit: int, *, member_id: int,
                conversation_id: int, exchanges: bool = False) -> tuple[list[Turn], list[int], bool, int]:
        """One bounded forward page plus explicitly invalidated rows in this same private thread."""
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
        """The thread of `member_id`, newest first. `before_id` keeps the turns made before that
        one: the cursor for the next page. With `exchanges`, what colleagues asked or handed the
        member's own received exchanges are among them, where they came."""
        where, params = _thread(member_id, conversation_id, exchanges)
        if before_id is not None:
            where += " AND id < ?"
            params.append(before_id)
        rows = self._conn.execute(
            f"SELECT {_COLUMNS} FROM agent_turns WHERE {where} ORDER BY id DESC LIMIT ?",
            [*params, limit],
        )
        return [_to_turn(row) for row in rows]

    def sent(self, limit: int) -> list[str]:
        """What the owner typed into a composer, newest first, whichever private conversation or room it went to (only
        their own words; typed means `source` "app", so not spoken, routine, colleague, resumed, draft or phone ones). Words
        sent twice in a row are one entry. Up to `limit` of them."""
        # A few more rows than asked for: a run of repeats collapses into one.
        rows = self._conn.execute(
            "SELECT text FROM ("
            " SELECT created_at_ms AS at, question AS text FROM agent_turns"
            "  WHERE scope = 'private' AND source = 'app' AND status != 'withdrawn' AND route <> 'draft' AND trim(question) <> ''"
            " UNION ALL SELECT created AS at, text FROM room_messages WHERE member_id IS NULL AND trim(text) <> ''"
            ") ORDER BY at DESC LIMIT ?", (limit * 4,)).fetchall()
        texts: list[str] = []
        for (text,) in rows:
            if not texts or texts[-1] != text:
                texts.append(text)
        return texts[:limit]

    def asked_from(self, turn_ids: Iterable[int]) -> dict[int, list[Turn]]:
        """What each of `turn_ids` asked or handed colleagues while it ran, by that turn: the
        exchanges written in the colleagues' own threads, oldest first."""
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
        unfinished: bool = False, changes: Callable[[Step], bool] | None = None,
    ) -> list[Turn]:
        """The last `count` turns of the thread of `member_id` that were answered, oldest first:
        the context of what is asked next. A turn that is waiting for a yes or a no, was refused
        or failed says nothing. With `unfinished`, the owner's requests that did not finish are among
        them, in their place (`is_unfinished`), each told what it already did (`with_work`)."""
        if count <= 0:
            return []
        condition = "" if conversation_id is None else " AND conversation_id = ?"
        from .card_context import CARD_TURNS_SQL
        said = _READABLE if unfinished else "status = 'done'"
        said = f"({said} OR id IN ({CARD_TURNS_SQL}))"
        rows = self._conn.execute(
            f"SELECT {_COLUMNS} FROM agent_turns WHERE scope IN ('private', 'exchange') AND {said} AND member_id = ?"
            + condition + " ORDER BY id DESC LIMIT ?",
            [member_id, *([] if conversation_id is None else [conversation_id]), count],
        )
        turns = self._with_messages([_to_turn(row) for row in reversed(rows.fetchall())])
        return self.with_work(turns, changes) if unfinished else turns

    def with_work(self, turns: list[Turn], changes: Callable[[Step], bool] | None = None) -> list[Turn]:
        """`turns`, with `Turn.work` set for each one that did not finish: what its steps already did
        (`steps.work_summary`). `changes` says which step changed something (`ToolGate.step_changes`);
        without it every step counts as a change, since a step not known to only read may have changed
        something."""
        waiting = [turn for turn in turns if turn.id is not None and is_unfinished(turn)]
        # An answer that said it could not go on, right after a call that failed, did not finish either (R-PERSIST-05):
        # the next turn reads which calls failed, never the "I cannot" as a settled fact.
        gave_up = [turn for turn in turns if turn.id is not None and gave_up_words(turn)]
        if waiting or gave_up:
            steps = self.steps(turn.id for turn in waiting + gave_up)
            for turn in waiting:
                turn.work = work_summary(steps.get(turn.id, []), changes or _anything)
            for turn in gave_up:
                calls = [step for step in steps.get(turn.id, []) if step.kind != "model"]
                # What the owner or a rule said no to stays a no: such a turn is read as it was.
                decided = any(step.reason in _DECIDED or step.outcome == "cancelled" for step in calls)
                if calls and calls[-1].outcome != "ok" and not decided:
                    failed = dict.fromkeys(f"{step.tool} ({step.reason or step.outcome})" for step in calls if step.outcome != "ok")
                    turn.stopped = ", ".join(failed)[:STOPPED_CHARS]
                    turn.work = work_summary(calls, changes or _anything)
        return turns

    def after(
        self, turn_id: int, *, limit: int | None = None, member_id: int = 0,
        conversation_id: int | None = None, exchanges: bool = False, omit_cards: Iterable[str] = (),
    ) -> list[Turn]:
        """The turns of the thread of `member_id` made after the turn `turn_id`, whatever their
        status, oldest first; with a `limit`, only the newest that many of them. `exchanges` as
        for `list`."""
        where, params = _thread(member_id, conversation_id, exchanges)
        where = f"id > ? AND {where}"
        params = [turn_id, *params]
        if limit is None:
            rows = self._conn.execute(
                f"SELECT {_COLUMNS} FROM agent_turns WHERE {where} ORDER BY id", params,
            ).fetchall()
            return self._with_messages([_to_turn(row) for row in rows], omit_cards=omit_cards)
        if limit <= 0:
            return []
        rows = self._conn.execute(
            f"SELECT {_COLUMNS} FROM agent_turns WHERE {where} ORDER BY id DESC LIMIT ?",
            [*params, limit],
        ).fetchall()
        return self._with_messages([_to_turn(row) for row in reversed(rows)], omit_cards=omit_cards)

    def last_id(self) -> int:
        """The id of the latest turn of any thread; 0 when there is none."""
        (found,) = self._conn.execute("SELECT COALESCE(MAX(id), 0) FROM agent_turns").fetchone()
        return int(found)

    def latest_by_member(self) -> dict[int, Turn]:
        """The latest turn of each thread that has one, by member: what the member column shows
        under each name."""
        rows = self._conn.execute(
            f"SELECT {_COLUMNS} FROM agent_turns WHERE id IN"
            " (SELECT MAX(id) FROM agent_turns WHERE scope = 'private' GROUP BY member_id)"
        ).fetchall()
        return {turn.member_id: turn for turn in map(_to_turn, rows)}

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
        """The turns the model reads (`readable_sql`) that hold the words of `query`, best first (BM25, then the newest),
        at most `limit` and `most` (SEARCH_MAX for the model, more for the conversation page). Each
        word is looked for as it is written, a word of two Chinese characters too (`memory.terms`),
        and a turn that holds any of them is found. A word that is a long run of Chinese and is not
        found as it is written is looked for by its pairs of characters. `since_ms` keeps the turns made from then on. The turns of `exclude` (the
        ones the model already reads) are left out by the query itself, before the limit, so that
        the older turns behind them are found however many of them match. Only the thread of
        `member_id` is searched."""
        words = query_words(query, limit=None) if limit is None or most is None else query_words(query)
        if limit is None:
            limit = -1
        else:
            limit = max(1, min(limit, most if most is not None else 2**63 - 1))
        if not words:
            return []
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
            f" WHERE agent_turns_fts MATCH ? AND {readable_sql('t.')}{where}"
            " ORDER BY bm25(agent_turns_fts), t.id DESC LIMIT ?",
            [match, *params, limit],
        ).fetchall()
        return [_to_turn(row) for row in rows]

    def _search_like(
        self, words: Sequence[QueryWord], limit: int, where: str, params: Sequence[object]
    ) -> list[Turn]:
        """The search where this SQLite has no FTS5: the same terms, read with LIKE, newest first.
        The table holds a few thousand turns a year, so a scan takes milliseconds."""
        # Batch the predicates within SQLite's expression depth and bind parameter limits.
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
            f" WHERE ({' OR '.join(conditions)}) AND {readable_sql('t.')}{where}"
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
        """Delete every turn of every thread, with its steps and its place in the search; return
        how many went."""
        with self._conn:
            self._conn.execute("DELETE FROM agent_messages")
            self._conn.execute("DELETE FROM agent_steps")
            self._conn.execute("DELETE FROM agent_turns_fts WHERE rowid > 0")
            cursor = self._conn.execute("DELETE FROM agent_turns")
        return cursor.rowcount

    def for_session(self, session_id: str) -> list[Turn]:
        rows = self._conn.execute(
            f"SELECT {_COLUMNS} FROM agent_turns WHERE session_id = ?", (session_id,)
        ).fetchall()
        return [_to_turn(row) for row in rows]

    def delete(self, turn_id: int) -> bool:
        """Remove a single turn and its public lines, steps and search terms."""
        with self._conn:
            return self._delete(turn_id)

    def _delete(self, turn_id: int) -> bool:
        self._conn.execute("UPDATE worker_tasks SET turn_id = NULL WHERE turn_id = ?", (turn_id,))
        self._conn.execute("DELETE FROM agent_messages WHERE turn_id = ?", (turn_id,))
        self._conn.execute("DELETE FROM agent_steps WHERE turn_id = ?", (turn_id,))
        self._conn.execute("DELETE FROM agent_turns_fts WHERE rowid = ?", (turn_id,))
        cursor = self._conn.execute("DELETE FROM agent_turns WHERE id = ?", (turn_id,))
        return cursor.rowcount > 0

    # --- the versions of an edited message ------------------------------------------------------------

    # What the thread shows of a step: every one but a model call that went well (the thinking between the calls), the looking
    # a background task does through its tools, a look at the owner's windows or screen, and a call a stop cut off
    # (`shownSteps`, timeline.ts).
    SHOWN_STEP = ("NOT (kind='model' AND outcome='ok') AND outcome<>'cancelled' AND NOT (outcome='ok' AND ((server='Raphael' AND tool='find_tools')"
                  " OR (kind='computer' AND tool IN ('apps','look'))))")

    def shown(self, turn_id: int, before: tuple[int, int] | None = None) -> bool:
        """Whether the owner has been shown anything of the turn's reply: a line (words, a thinking line, a note, a picture) or
        a step the thread draws. `before` is the last line and the last step written at a moment (`AgentService._marks`): only
        what was written up to it counts, so what a stop writes afterwards is no reply."""
        line, step = before if before is not None else (None, None)
        if self._conn.execute(f"SELECT 1 FROM agent_steps WHERE turn_id=? AND (? IS NULL OR rowid<=?) AND {self.SHOWN_STEP} LIMIT 1",
                              (turn_id, step, step)).fetchone():
            return True
        return self._conn.execute("SELECT 1 FROM agent_messages WHERE turn_id=? AND kind IN ('reply','media','progress','thinking','event')"
                                  " AND trim(text)<>'' AND (? IS NULL OR rowid<=?) LIMIT 1", (turn_id, line, line)).fetchone() is not None

    def answered(self, turn_id: int) -> bool:
        """Whether the member answered the turn with a message the owner reads: a reply or something it showed (a picture,
        a card of a link), or the answer of a turn that has no reply lines. The app draws the same messages (timeline.ts),
        and the owner's edit of an answered message keeps it as a version (`snapshot`)."""
        row = self._conn.execute(
            "SELECT status, route, text FROM agent_turns WHERE id = ?", (turn_id,)
        ).fetchone()
        if row is None:
            return False
        said = self._conn.execute(
            "SELECT 1 FROM agent_messages WHERE turn_id = ? AND kind IN ('reply', 'media') AND trim(text) <> '' LIMIT 1",
            (turn_id,),
        ).fetchone()
        if said is not None:
            return True
        replies = self._conn.execute(
            "SELECT 1 FROM agent_messages WHERE turn_id = ? AND kind = 'reply' LIMIT 1", (turn_id,)
        ).fetchone()
        return not replies and row["status"] != "confirm" and row["route"] != "draft" and (row["text"] or "").strip() != ""

    def versions(self, turn_id: int) -> list[dict]:
        """The earlier versions of a turn, oldest first, as stored: each to be kept again with the turn that takes its
        place (`add`)."""
        rows = self._conn.execute(
            f"SELECT {_VERSION_COLUMNS} FROM agent_turn_versions WHERE turn_id = ? ORDER BY version", (turn_id,)
        ).fetchall()
        return [dict(row) for row in rows]

    def snapshot(self, turn: Turn, version: int) -> dict:
        """`turn` as a version of its message: its words, files and quote, and the lines its member answered it with,
        kept when an edit takes its place. Work that the edit stopped is kept as a turn that did not finish."""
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

    def restore_previous(self, turn_id: int) -> bool:
        """Replace an unanswered edit with the preceding exchange and its earlier versions."""
        with self._conn:
            if not self._conn.in_transaction:
                self._conn.execute("BEGIN IMMEDIATE")
            versions = self.versions(turn_id)
            if not versions:
                return False
            last = versions.pop()
            turn = self.get(turn_id)
            self._delete(turn_id)
            fields = ("created_at_ms", "session_id", "question", "attachments", "quote", "source", "route",
                      "prefix", "text", "detail", "status", "model", "failure")
            self._conn.execute(
                f"INSERT INTO agent_turns (id, member_id, conversation_id, {', '.join(fields)})"
                f" VALUES (?, ?, ?, {', '.join('?' for _ in fields)})",
                (turn_id, turn.member_id, turn.conversation_id, *(last[key] for key in fields)),
            )
            self._insert_versions(turn_id, versions)
            self._conn.executemany(
                "INSERT INTO agent_messages(turn_id, seq, kind, text, at_ms, after_turn_id) VALUES (?,?,?,?,?,?)",
                [(turn_id, line["seq"], line["kind"], line["text"], line["at_ms"], line.get("after_turn_id", turn_id))
                 for line in json.loads(last["messages"])],
            )
            self.reindex(turn_id)
            return True

    def version_counts(self, turn_ids: Iterable[int]) -> dict[int, int]:
        """How many versions each of `turn_ids` has, the turn itself the newest; only turns with more than one."""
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

    def version_view(self, turn: Turn, version: int, versions: int) -> dict | None:
        """An earlier version of `turn` as the app reads a turn (the shape of `agent.history.list`), for the owner to read
        again: in the turn's place, with the words, files and quote it had and what its member answered it with. It has
        no steps, task or cards: it is not work that goes on. None when there is no such version."""
        row = self._conn.execute(
            f"SELECT {_VERSION_COLUMNS} FROM agent_turn_versions WHERE turn_id = ? AND version = ?", (turn.id, version)
        ).fetchone()
        if row is None:
            return None
        try:
            lines = json.loads(row["messages"] or "[]")
        except ValueError:
            lines = []
        try:
            quote = quote_from_wire(json.loads(row["quote"])) if row["quote"] else None
        except (ValueError, TypeError, RpcError):
            quote = None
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
            **({"quote": quote} if quote else {}), "steps": [], "task": None, "pages": [],
            "messages": [line for line in lines if isinstance(line, dict) and line.get("kind") in _VERSION_KINDS],
            "version": version, "versions": versions,
        }

    def clear_member(self, member_id: int) -> int:
        """Remove all of this member's rows and peer exchanges outside room history."""
        both = (member_id, member_id)
        ids = "SELECT id FROM agent_turns WHERE scope != 'room' AND (member_id = ? OR peer_id = ?)"
        with self._conn:
            self._conn.execute(f"DELETE FROM agent_messages WHERE turn_id IN ({ids})", both)
            self._conn.execute(f"DELETE FROM agent_steps WHERE turn_id IN ({ids})", both)
            self._conn.execute(f"DELETE FROM agent_turns_fts WHERE rowid IN ({ids})", both)
            cursor = self._conn.execute(
                "DELETE FROM agent_turns WHERE scope != 'room' AND (member_id = ? OR peer_id = ?)", both
            )
        return cursor.rowcount

    def expire_pending(self) -> int:
        """Mark the turns that still wait for a yes or a no, or still run, as expired: the confirmation lived in
        a process that is gone. Returns how many there were. A turn that background work the restart kept still holds (a
        hand-off still queued, a task that waits for its colleagues or for the owner's answer, and the colleague's brief it
        answers) is that work's to end: expired, the brief never took its hand-back, and the member read its own queued work
        as a request that did not finish (R-PUMP-01)."""
        with self._conn:
            cursor = self._conn.execute(
                "UPDATE agent_turns SET status = 'expired' WHERE status IN ('confirm', 'running')"
                " AND NOT EXISTS (SELECT 1 FROM worker_tasks w WHERE w.state IN ('queued', 'running', 'waiting')"
                " AND (w.turn_id = agent_turns.id OR agent_turns.session_id = 'handoff:' || w.turn_id))"
            )
        return cursor.rowcount
