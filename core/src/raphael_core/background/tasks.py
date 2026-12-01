"""The background tasks and their steps, in the database.

`worker_tasks` is one row for each task: what was handed over, how it stands and the report it ended
with. `worker_steps` is one row for each model call and each tool call: which tool, at which tier,
how it ended and what it cost. A step holds no argument and no result. The text of a task is what the
user said, so tasks go with the assistant's history when it is cleared; like the conversation they
are part of, they are not pruned by age.

`state` is one of:

- "queued" and "running": not over;
- "waiting": not over either: the task waits for delegated children, or paused for the owner's yes to one of its calls, which is a
  row of `worker_questions` (the question as the card shows it). It goes on when the owner answers
  in the app, and ends when nobody has after 24 hours;
- "done": the model reported;
- "failed": the model failed (no network, no credit, no key) or the worker could not start;
- "limit": a limit stopped it (model calls, tool calls, time, the cost of one task, the month's);
- "cancelled": the user stopped it;
- "interrupted": the worker died, or the core was closed or restarted while it ran. It is never
  started again by itself.

A task is someone's (`member_id`: 0 for Raphael, else a member of the owner's team, whose persona,
tools and memory it runs with), and a routine's run says which routine started it (`routine_id`).
Such a task is `quiet`: its report stays in its thread and is never said on the overlay.
`worker_questions` is one row for each question a task asked (see `Question`): it goes with its
task.

Use it on the thread that owns `conn` (the event loop). Nothing here logs a task.
"""

import sqlite3
import hashlib
import json
import re
from pathlib import Path
from collections.abc import Callable, Iterable
from contextlib import nullcontext
from dataclasses import dataclass

from ..brain.db import NEXT_AGENT_TURN_ID
from ..clock import wall_clock_ms
from ..paths import local_storage_root
from ..agent.conversations import Conversations
from ..agent.steps import reason_of
from ..worker.stall_guards import stalled
from .outcomes import file_named_in

QUEUED, RUNNING, WAITING = "queued", "running", "waiting"
FINAL_STATES = ("done", "failed", "limit", "cancelled", "interrupted")
ROUTINE_CATCH_UP_MS = 12 * 3_600_000
ROUTINE_TASK_SQL = """EXISTS (
    SELECT 1 FROM routine_runs r WHERE r.routine_id=worker_tasks.routine_id
    AND r.turn_id=worker_tasks.turn_id AND r.finished IS NULL
)"""
_STALE_SCHEDULED_ROUTINE_SQL = f"""EXISTS (
    SELECT 1 FROM routine_runs r JOIN routine_slots s ON s.run_id=r.id
    WHERE r.routine_id=worker_tasks.routine_id AND r.turn_id=worker_tasks.turn_id AND r.finished IS NULL
    AND s.scheduled < ? - {ROUTINE_CATCH_UP_MS}
)"""
_STALE_MANUAL_ROUTINE_SQL = """EXISTS (
    SELECT 1 FROM routine_runs r JOIN routines routine ON routine.id=r.routine_id
    WHERE r.routine_id=worker_tasks.routine_id AND r.turn_id=worker_tasks.turn_id AND r.finished IS NULL
    AND COALESCE(json_extract(r.trigger_json,'$.manual'),
        worker_tasks.session_id='routine:' || r.routine_id
        AND NOT EXISTS (SELECT 1 FROM routine_slots s WHERE s.run_id=r.id)
        AND (json_extract(r.trigger_json,'$.when.webhook') IS NOT 1 OR worker_tasks.text=routine.prompt))
    AND r.started < ? - COALESCE(1000 * (
        unixepoch(json_extract(r.trigger_json,'$.schedule.to')) -
        unixepoch(json_extract(r.trigger_json,'$.schedule.from'))), 86400000)
)"""
# File names narrow the scan only after the caller explicitly requires an artifact.
FILE_NAMES = re.compile(r'(?i)(?<![\w/])([\w.-]+\.(?:html?|xlsx?|pdf|csv|tsv|txt|jsonl?|ndjson|md|docx?|pptx?|rtf|odt|ods|odp|epub|ipynb|'
                        r'ya?ml|toml|ini|xml|log|sql|diff|patch|png|jpe?g|gif|svg|webp|bmp|tiff?|heic|mp4|mov|webm|mkv|avi|mp3|wav|m4a|flac|ogg|'
                        r'zip|7z|rar|tar|tgz|gz))(?!\w)')
# What a condition says of a file it only reads: a verb of reading before the name, within the same part of the sentence.
_PART_START = re.compile(r"[.;。,，；]|\band\b|\bthen\b|並|并|然後|然后|再")
_READ_BEFORE = re.compile(r"(?:\b(?:read|reads|open|use|using|parse|analy[sz]e|review|check|inspect|look at|based on|from|given|using)\b|"
                          r"讀取?|读取?|閱讀|阅读|打開|打开|開啟|使用|根據|根据|依據|依据|分析|參考|参考|檢查|检查|查看|來自|来自)[^\n]{0,40}$", re.I)


def deliverable_names(text: str) -> list[str]:
    """The files a condition names for the work to leave: the names in it, less the ones it only reads ("read server.log and
    write up what failed") and so cannot ask the work to make."""
    names = []
    for found in FILE_NAMES.finditer(text):
        before = _PART_START.split(text[max(0, found.start() - 60):found.start()])[-1]
        if not _READ_BEFORE.search(before):
            names.append(found.group(1))
    return names


# A design, a plan or a review is work done in the words themselves, on a brain that used no tool for it. So few words
# are a promise or a line, not that.
WRITTEN_WORK_CHARS = 200
# Chinese, Japanese and Korean say in one character what English says in two or three: a character of theirs counts twice, so that
# a hundred of them (a paragraph) is as much work in the words as two hundred letters.
_WIDE = re.compile(r"[⺀-鿿가-힯豈-﫿＀-￯]")


def written_length(said: str) -> int:
    """How much work a reply holds in its words, in letters; a character of Chinese, Japanese or Korean counts for two."""
    said = said.strip()
    return len(said) + len(_WIDE.findall(said))
MAX_ARTIFACT_BYTES = 50 * 1024 * 1024


def _artifact_digest(path):
    digest, size = hashlib.sha256(), 0
    with path.open("rb") as stream:
        while chunk := stream.read(min(1024 * 1024, MAX_ARTIFACT_BYTES + 1 - size)):
            size += len(chunk)
            if size > MAX_ARTIFACT_BYTES:
                raise ValueError("artifact_size")
            digest.update(chunk)
    return digest.hexdigest()


def _asker_key(turn_id: int) -> str:
    return hashlib.sha256(json.dumps(["asker", turn_id]).encode()).hexdigest()


# The most work one reply in a room may hand off (a room holds six, and a reply gives each colleague one piece), and the
# most that starts in one room thread between two messages of the owner's: the bound a single task already has on its own
# fan-out (`background.service.MAX_HANDOFFS`). Live, one member ran about 87 background tasks in a meeting nobody had asked
# for them in.
MAX_TURN_HANDOFFS = 6
MAX_THREAD_HANDOFFS = 24


class Refused(Exception):
    """A task cannot be taken. `kind` names the phrase that says why (`persona.Phrases`):
    "worker_disabled" (the worker crashed too often). A long queue is no reason: work waits its turn."""

    def __init__(self, kind: str) -> None:
        super().__init__(kind)
        self.kind = kind


@dataclass
class Task:
    id: int
    created_at_ms: int
    started_at_ms: int | None
    finished_at_ms: int | None
    state: str
    session_id: str
    turn_id: int | None  # the turn of the assistant's history that handed the task over
    language: str
    text: str  # what was handed over: what the user said
    report_prefix: str | None
    report_text: str | None
    report_detail: str | None
    reason: str | None  # why it did not finish: a kind, never a message
    model_calls: int
    tool_calls: int
    cost_usd: float
    # 0 for the report of an interrupted task that has not been said yet; 1 otherwise.
    announced: int = 1
    rerun_of: int | None = None  # the task this one runs again
    member_id: int = 0  # whose task it is: 0 for Raphael's, else a member of the team's
    routine_id: int | None = None  # the routine that started it, if one did
    scope: str = "private"
    room_id: int | None = None
    thread_id: int | None = None
    parent_task_id: int | None = None
    root_task_id: int | None = None
    stage_id: str | None = None
    from_member_id: int | None = None
    source_turn_id: int | None = None
    model_ref: str | None = None
    mode: str | None = None
    done_when: str = ""
    idempotency_key: str | None = None
    ready_at_ms: int | None = None
    dispatch_policy: str = "immediate"
    schedule_provenance: str = "{}"
    continuation: str | None = None
    generation: int = 0
    requires_artifact: bool = False
    report_room_id: int | None = None
    report_thread_id: int | None = None
    # A work hand-off's words to whoever handed it over (background/handback.py); None before it ends.
    handback: str | None = None

    @property
    def full_report(self) -> str:
        """Read complete new reports and legacy rows that kept the full answer in detail."""
        text, detail = self.report_text or "", self.report_detail or ""
        prefix = " ".join(text.rstrip("…").split())
        if prefix and len(detail) > len(text) and " ".join(detail.split()).startswith(prefix):
            return detail
        return text or detail

    @property
    def quiet(self) -> bool:
        """Whether its report stays in its thread: a member's task, or a routine's run, is never
        said on the overlay (the owner reads it in the app)."""
        # A delegated sub-worker answers the member that started it.
        return (self.member_id != 0 or self.routine_id is not None or self.scope != "private" or self.report_room_id is not None
                or self.mode in ("work", "delegate"))


@dataclass
class Step:
    n: int
    at_ms: int
    kind: str  # "model" or "tool"
    tool: str | None
    server: str | None
    tier: str | None
    outcome: str  # "ok", "error", "timeout", "blocked", "cancelled" ...
    cost_usd: float
    ms: int
    reason: str | None = None  # why it failed, one word of agent.steps.REASONS; never a message
    # The service the step used (agent.steps.Step.detail): "brave", "builtin", "pdf"...; or None.
    detail: str | None = None


@dataclass
class Question:
    """A question a task asked the owner. `member_id` is the member whose thread shows it (0 is
    Raphael); `prefix` and `text` are what the card says; `remaining_s` is the task's own time that
    was left when it paused; `state` is "waiting", "approved", "denied", "expired" or "cancelled"."""

    id: str
    task_id: int
    member_id: int
    prefix: str
    text: str
    tier: str | None
    created_at_ms: int
    expires_at_ms: int
    remaining_s: float
    state: str
    answered_at_ms: int | None = None


_QUESTION_COLUMNS = (
    "id, task_id, member_id, prefix, text, tier, created_at_ms, expires_at_ms, remaining_s, state,"
    " answered_at_ms"
)
_TASK_COLUMNS = (
    "id, created_at_ms, started_at_ms, finished_at_ms, state, session_id, turn_id, language, text,"
    " report_prefix, report_text, report_detail, reason, model_calls, tool_calls, cost_usd,"
    " announced, rerun_of, member_id, routine_id, scope, room_id, thread_id,"
    " parent_task_id, root_task_id, stage_id, from_member_id, source_turn_id, model_ref, mode,"
    " done_when, idempotency_key, ready_at_ms, dispatch_policy, schedule_provenance, continuation, generation, requires_artifact,"
    " report_room_id, report_thread_id, handback"
)
_STEP_COLUMNS = "n, at_ms, kind, tool, server, tier, outcome, cost_usd, ms, reason, detail"


class TaskStore:
    """The `worker_tasks` and `worker_steps` tables."""

    def __init__(
        self, conn: sqlite3.Connection, now_ms: Callable[[], int] = wall_clock_ms
    ) -> None:
        self._conn = conn
        self._now_ms = now_ms

    def create(
        self,
        *,
        session_id: str,
        language: str,
        text: str,
        rerun_of: int | None = None,
        member_id: int = 0,
        routine_id: int | None = None,
        turn_id: int | None = None,
        in_transaction: bool = False,
    ) -> int:
        with nullcontext() if in_transaction else self._conn:
            cursor = self._conn.execute(
                "INSERT INTO worker_tasks (created_at_ms, state, session_id, language, text,"
                " rerun_of, member_id, routine_id, turn_id) VALUES (?, 'queued', ?, ?, ?, ?, ?, ?, ?)",
                (self._now_ms(), session_id, language, text, rerun_of, member_id, routine_id, turn_id),
            )
            if rerun_of is not None:
                self._conn.execute("UPDATE worker_tasks SET (mode,done_when,requires_artifact)="
                    "(SELECT mode,done_when,requires_artifact FROM worker_tasks WHERE id=?) "
                    "WHERE id=? AND EXISTS (SELECT 1 FROM worker_tasks WHERE id=?)",
                    (rerun_of, cursor.lastrowid, rerun_of))
                self._conn.execute("UPDATE worker_tasks SET (report_room_id,report_thread_id,source_turn_id,stage_id,from_member_id,model_ref)="
                    "(SELECT report_room_id,report_thread_id,source_turn_id,stage_id,from_member_id,model_ref FROM worker_tasks WHERE id=?) "
                    "WHERE id=? AND EXISTS(SELECT 1 FROM worker_tasks WHERE id=? AND source_turn_id IS NOT NULL)",
                    (rerun_of,cursor.lastrowid,rerun_of))
                self._conn.execute("UPDATE task_stage_owners SET owner_task_id=?,state='queued',reason='' WHERE owner_task_id=? "
                    "AND EXISTS(SELECT 1 FROM worker_tasks WHERE id=? AND source_turn_id IS NOT NULL)",
                    (cursor.lastrowid,rerun_of,rerun_of))
        assert cursor.lastrowid is not None
        return cursor.lastrowid

    def attach_turn(self, task_id: int, turn_id: int) -> None:
        with self._conn:
            self._conn.execute(
                "UPDATE worker_tasks SET turn_id = ?, scope=COALESCE((SELECT scope FROM agent_turns WHERE id=?),scope),"
                " room_id=COALESCE((SELECT room_id FROM agent_turns WHERE id=?),room_id),"
                " thread_id=COALESCE((SELECT thread_id FROM agent_turns WHERE id=?),thread_id) WHERE id = ?",
                (turn_id or None, turn_id, turn_id, turn_id, task_id)
            )

    def start(self, task_id: int) -> None:
        with self._conn:
            self._conn.execute(
                "UPDATE worker_tasks SET state = 'running', started_at_ms = ? WHERE id = ?",
                (self._now_ms(), task_id),
            )
            self._conn.execute("UPDATE task_stage_owners SET state='running' WHERE owner_task_id=?",(task_id,))
            self._conn.execute("INSERT INTO task_executions(task_id,attempt,state,effective_model,started_at_ms) "
                "SELECT id,(SELECT COALESCE(MAX(attempt),0)+1 FROM task_executions WHERE task_id=?),"
                "'running',model_ref,? FROM worker_tasks WHERE id=?", (task_id,self._now_ms(),task_id))

    def acknowledge_owner_resume(self, task_id, continuation):
        with self._conn:
            self._conn.execute(
                "UPDATE worker_tasks SET continuation=NULL WHERE id=? AND state='running' AND continuation=?",
                (task_id, continuation),
            )

    def accept_handoff(self, *, source, parent, assignee, model, request, stage, mode, done_when, language, requires_artifact=False,
                       ask_parent=None):
        """Commit the receipt, isolated work turn and queued event together; source dates never defer work."""
        key = hashlib.sha256(json.dumps([source.id, stage], ensure_ascii=False).encode()).hexdigest()
        existing = self._conn.execute("SELECT id,member_id,text,mode,done_when,requires_artifact FROM worker_tasks WHERE idempotency_key=?", (key,)).fetchone()
        if existing:
            if (existing['member_id'],existing['text'],existing['mode'],existing['done_when'],existing['requires_artifact']) != (assignee,request,mode,done_when,requires_artifact):
                raise Refused('stage_conflict')
            return existing['id'], True
        scope_key = f"root:{parent.root_task_id or parent.id}" if parent else f"turn:{source.id}"
        if source.scope == 'room' and parent is None:
            scope_key = f"room:{source.room_id}:{source.thread_id}"
        elif parent and parent.report_room_id is not None:
            scope_key = f"room:{parent.report_room_id}:{parent.report_thread_id}"
        with self._conn:
            owner = self._conn.execute("SELECT owner_task_id FROM task_stage_owners WHERE scope_key=? AND stage_id=?",
                                       (scope_key, stage)).fetchone()
            if owner and (parent is None or owner[0] != parent.id or mode == 'consult'):
                raise Refused('stage_conflict')
            if scope_key.startswith('room:'):
                # The same work for the same colleague under another stage_id is the same work: a refusal is not mended by a
                # new code (live, eight refused hand-offs were sent again that way).
                # Since the owner last wrote in the thread: a request they make again is new work.
                _, room_id, thread_id = scope_key.split(':')
                since = self._conn.execute("SELECT COALESCE(MAX(created),0) FROM room_messages WHERE room_id=? AND thread_id IS ? AND member_id IS NULL",
                                           (int(room_id), None if thread_id == 'None' else int(thread_id))).fetchone()[0]
                if self._conn.execute(
                        "SELECT 1 FROM task_stage_owners o JOIN worker_tasks w ON w.id=o.owner_task_id WHERE o.scope_key=? "
                        "AND o.stage_id!=? AND w.member_id=? AND w.text=? AND w.mode=? AND w.created_at_ms>=? AND w.state NOT IN "
                        "('failed','cancelled','interrupted','limit')", (scope_key, stage, assignee, request, mode, since)).fetchone():
                    raise Refused('stage_conflict')
                if self.room_handoffs_used(source, parent):
                    raise Refused('handoff_limit')
            if parent and self.get(parent.id).state not in ('running', 'queued'):
                raise Refused('cancelled')
        own_lane = source.scope == 'private' and assignee == source.member_id
        lane = mode == 'work' or source.scope == 'room' or bool(parent and parent.report_room_id) or own_lane
        report_room = source.room_id if source.scope == 'room' else parent.report_room_id if parent else None
        report_thread = source.thread_id if source.scope == 'room' else parent.report_thread_id if parent else None
        conversation = source.conversation_id if own_lane and source.conversation_id is not None else Conversations(self._conn, self._now_ms).main(assignee)
        now = self._now_ms()
        with self._conn:
            if ask_parent:
                parent = self.asker_in_admission(source, **ask_parent)
                scope_key = f"root:{parent.id}"
            cursor = self._conn.execute("INSERT INTO worker_tasks(created_at_ms,state,session_id,language,text,member_id,"
                "scope,room_id,thread_id,parent_task_id,root_task_id,stage_id,from_member_id,source_turn_id,model_ref,"
                "mode,done_when,idempotency_key,ready_at_ms,schedule_provenance,requires_artifact) VALUES (?,'queued',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (now,source.session_id,language,request,assignee,'private' if lane else 'exchange',
                 None,None,parent.id if parent else None,(parent.root_task_id or parent.id) if parent else None,
                 stage,source.member_id,source.id,model,mode,done_when,key,now,
                 json.dumps({'kind':'owner_or_discussion_work','source_turn_id':source.id,'authorization':'immediate_only'}),requires_artifact))
            task_id = cursor.lastrowid
            self._conn.execute('UPDATE worker_tasks SET report_room_id=?,report_thread_id=? WHERE id=?',
                               (report_room,report_thread,task_id))
            if owner:
                changed = self._conn.execute("UPDATE task_stage_owners SET owner_task_id=? WHERE scope_key=? AND stage_id=? AND owner_task_id=?",
                    (task_id, scope_key, stage, parent.id)).rowcount
            else:
                changed = self._conn.execute("INSERT OR IGNORE INTO task_stage_owners(scope_key,stage_id,owner_task_id) VALUES (?,?,?)",
                    (scope_key, stage, task_id)).rowcount
            if not changed:
                raise Refused('stage_conflict')
            self._conn.execute("UPDATE worker_tasks SET root_task_id=COALESCE(root_task_id,id) WHERE id=?", (task_id,))
            exchange_id = None
            if mode == 'work' and assignee != source.member_id:
                exchange_id = self._work_exchange(task_id, source, assignee, request, model, conversation, now)
            work_at = max(now, source.created_at_ms) + 1 if mode == 'work' else now
            cursor = self._conn.execute("INSERT INTO agent_turns(id,created_at_ms,session_id,question,route,prefix,text,status,"
                "source,member_id,peer_id,scope,room_id,thread_id,source_turn_id,model,conversation_id) "
                f"VALUES ({NEXT_AGENT_TURN_ID},?,?,?,?, '','','running',?,?,?,?,?,?,?,?,?)",
                (work_at,f'work:{task_id}','' if mode == 'work' else request,'worker' if lane else 'exchange','worker' if lane else 'member',
                 assignee,source.member_id,'private' if lane else 'exchange',None,None,source.id,model,conversation))
            self._conn.execute("UPDATE worker_tasks SET turn_id=? WHERE id=?", (cursor.lastrowid,task_id))
            if exchange_id is not None:
                self._conn.execute('UPDATE agent_turns SET session_id=? WHERE id=?',
                                   (f'handoff:{cursor.lastrowid}',exchange_id))
            self._conn.execute("INSERT INTO task_outbox VALUES (?,?, 'queued',?,?,?,?,NULL,NULL)",
                (f'{task_id}:queued',task_id,source.id,source.room_id,source.thread_id,now))
        return task_id, False

    def accept_delegates(self, *, source, parent, member_id, language, pieces):
        """Write down the sub-workers a member started (`delegate_task`, agent/delegate.py), queued, together: one task for each
        of `pieces` (goal, context, model). A sub-worker belongs to the member (`member_id`, which is whose folder, tools,
        cards and permission it has) and to the turn that started it (`source_turn_id`, where the conversation shows it), with
        no turn of its own, and below the task that started it when one did. Its `done_when` is the context the member wrote."""
        now = self._now_ms()
        ids = []
        with self._conn:
            for goal, context, model in pieces:
                cursor = self._conn.execute(
                    "INSERT INTO worker_tasks(created_at_ms,state,session_id,language,text,member_id,scope,parent_task_id,root_task_id,"
                    "from_member_id,source_turn_id,model_ref,mode,done_when,ready_at_ms,schedule_provenance) "
                    "VALUES (?,'queued',?,?,?,?,'private',?,?,?,?,?,'delegate',?,?,?)",
                    (now, source.session_id, language, goal, member_id, parent.id if parent else None,
                     (parent.root_task_id or parent.id) if parent else None, member_id, source.id, model, context, now,
                     json.dumps({"kind": "delegate_task", "source_turn_id": source.id, "authorization": "immediate_only"})))
                identifier = cursor.lastrowid
                self._conn.execute("UPDATE worker_tasks SET root_task_id=COALESCE(root_task_id,id) WHERE id=?", (identifier,))
                ids.append(identifier)
        return ids

    def delegated_from(self, source_turn_id):
        """How many sub-workers the turn `source_turn_id` has started, of any end."""
        return self._conn.execute("SELECT COUNT(*) FROM worker_tasks WHERE mode='delegate' AND source_turn_id=?",
                                  (source_turn_id,)).fetchone()[0]

    def room_handoffs_used(self, source, parent):
        """Whether the work handed off from a reply in a room is at its bound: this reply's own
        (`MAX_TURN_HANDOFFS`), or the room thread's since the owner last wrote in it (`MAX_THREAD_HANDOFFS`)."""
        room = source.room_id if source.scope == 'room' else parent.report_room_id if parent else None
        thread = source.thread_id if source.scope == 'room' else parent.report_thread_id if parent else None
        if room is None:
            return False
        if source.scope == 'room' and self._conn.execute(
                "SELECT COUNT(*) FROM worker_tasks WHERE source_turn_id=? AND mode IS NOT NULL", (source.id,)).fetchone()[0] >= MAX_TURN_HANDOFFS:
            return True
        since = self._conn.execute("SELECT COALESCE(MAX(created),0) FROM room_messages WHERE room_id=? AND thread_id IS ? AND member_id IS NULL",
                                   (room, thread)).fetchone()[0]
        return self._conn.execute(
            "SELECT COUNT(*) FROM worker_tasks WHERE report_room_id=? AND report_thread_id IS ? AND mode IS NOT NULL AND created_at_ms>=?",
            (room, thread, since)).fetchone()[0] >= MAX_THREAD_HANDOFFS

    def _work_exchange(self, task_id, source, assignee, request, model, conversation, now):
        """A separate audit of the brief, inserted before the owner's work turn."""
        cursor = self._conn.execute("INSERT INTO agent_turns(id,created_at_ms,session_id,question,route,prefix,text,status,"
            "source,member_id,peer_id,scope,source_turn_id,model,conversation_id) "
            f"VALUES ({NEXT_AGENT_TURN_ID},?,?,?,'exchange','','','running','member',?,?,'exchange',?,?,?)",
            (max(now, source.created_at_ms),f'handoff-pending:{task_id}',request,assignee,source.member_id,source.id,model,conversation))
        return cursor.lastrowid

    def exchange_turn_id(self, task_id):
        task = self.get(task_id)
        if task is None or task.turn_id is None:
            return None
        row = self._conn.execute("SELECT id FROM agent_turns WHERE session_id=? AND scope='exchange' AND source='member'",
                                 (f'handoff:{task.turn_id}',)).fetchone()
        return row[0] if row else None

    def asker_in_admission(self, source, *, model, language):
        """The task a conversation turn that consults colleagues waits as, made once for the turn.
        It is the parent of the questions the turn sends; it runs while the turn does and is tied
        to the turn only when the turn ends (`BackgroundService.settle_asker`), to answer the
        owner there once every answer is in."""
        key = _asker_key(source.id)
        now = self._now_ms()
        self._conn.execute(
            "INSERT OR IGNORE INTO worker_tasks(created_at_ms,started_at_ms,state,session_id,language,text,member_id,"
            "scope,model_ref,idempotency_key,ready_at_ms) VALUES (?,?,'running',?,?,?,?,'private',?,?,?)",
            (now,now,source.session_id,language,source.question,source.member_id,model,key,now))
        return self.get(self._conn.execute("SELECT id FROM worker_tasks WHERE idempotency_key=?", (key,)).fetchone()[0])

    def existing_asker(self, turn_id):
        row = self._conn.execute("SELECT id FROM worker_tasks WHERE idempotency_key=?", (_asker_key(turn_id),)).fetchone()
        return None if row is None else self.get(row[0])

    def asking(self, turn_id):
        """The asker task of a conversation turn that is still under way, if the turn consulted."""
        row = self._conn.execute("SELECT id FROM worker_tasks WHERE idempotency_key=? AND state='running'"
                                 " AND continuation IS NULL", (_asker_key(turn_id),)).fetchone()
        return None if row is None else self.get(row[0])

    def handoffs(self, source_turn_id):
        return [Task(**dict(row)) for row in self._conn.execute(
            f"SELECT {_TASK_COLUMNS} FROM worker_tasks WHERE source_turn_id=? ORDER BY id", (source_turn_id,))]

    def pause_for_children(self, task_id, continuation):
        from ..worker.loop import without_computer_images
        if "messages" in continuation:
            continuation = {**continuation, "messages": without_computer_images(continuation["messages"])}
        with self._conn:
            self._conn.execute("UPDATE worker_tasks SET state='waiting',continuation=? WHERE id=? AND state='running'",
                               (json.dumps(continuation,ensure_ascii=False),task_id))
            self._conn.execute("UPDATE task_executions SET state='waiting',ended_at_ms=? WHERE task_id=? AND state='running'",
                               (self._now_ms(),task_id))

    def resume_from_inbox(self, parent_id):
        """Consume each result once and wake one waiting parent only after every child is terminal."""
        task = self.get(parent_id)
        if task and task.continuation and json.loads(task.continuation).get("owner_wait"):
            return False
        with self._conn:
            pending = self._conn.execute("SELECT 1 FROM worker_tasks WHERE parent_task_id=? AND state IN ('queued','running','waiting')", (parent_id,)).fetchone()
            if pending:
                return False
            cursor = self._conn.execute("UPDATE worker_tasks SET state='queued' WHERE id=? AND state='waiting' AND continuation IS NOT NULL", (parent_id,))
            if not cursor.rowcount:
                return False
            self._conn.execute("UPDATE task_inbox SET consumed_at_ms=? WHERE parent_task_id=? AND consumed_at_ms IS NULL", (self._now_ms(),parent_id))
            return True

    def evidence(self, task_id):
        return [dict(row) for row in self._conn.execute("SELECT * FROM task_evidence WHERE task_id=? ORDER BY id", (task_id,))]

    def record_evidence(self, task_id, call_id, *, kind, uri, digest, mime, in_transaction=False):
        with nullcontext() if in_transaction else self._conn:
            self._conn.execute("INSERT OR IGNORE INTO task_evidence(task_id,tool_call_id,kind,uri,digest,mime,scope,verified_at_ms,verdict) "
                "SELECT id,?,?,?,?,?,scope,?,'verified' FROM worker_tasks WHERE id=?",
                (call_id,kind,uri,digest,mime,self._now_ms(),task_id))

    def artifact_path(self, task_id: int, evidence_id: int) -> Path | None:
        """Resolve only a recorded artifact whose current bytes still match its receipt."""
        item = next((item for item in self.evidence(task_id) if item['id'] == evidence_id
                     and item['kind'] == 'artifact' and item['verdict'] == 'verified'), None)
        if not item or not item.get('workspace') or not item.get('uri'):
            return None
        try:
            root = local_storage_root(item['workspace'])
            found = (root / item['uri']).resolve(strict=True)
            if not found.is_relative_to(root) or not found.is_file() or found.stat().st_size > MAX_ARTIFACT_BYTES:
                return None
            return found if _artifact_digest(found) == item['digest'] else None
        except (OSError, ValueError):
            return None

    def verify_artifact(self,task_id,call_id,path,*,workspace,mime):
        """Trusted executors verify actual bytes inside their authorized workspace, never stdout claims."""
        root = local_storage_root(workspace)
        artifact = Path(path).resolve(strict=True)
        if not artifact.is_file() or not artifact.is_relative_to(root) or artifact.stat().st_size > MAX_ARTIFACT_BYTES:
            raise ValueError('artifact_outside_workspace')
        digest = _artifact_digest(artifact)
        self.record_evidence(task_id,call_id,kind='artifact',uri=artifact.relative_to(root).as_posix(),digest=digest,mime=mime)
        with self._conn:
            self._conn.execute("UPDATE task_evidence SET workspace=? WHERE task_id=? AND tool_call_id=? AND uri=?",
                               (str(root),task_id,call_id,artifact.relative_to(root).as_posix()))
        return digest

    def capture_file(self, task_id, path):
        """Persist the hand-off baseline; it is not evidence that work happened."""
        path = path.resolve(strict=True)
        if not path.is_file() or path.stat().st_size > MAX_ARTIFACT_BYTES:
            raise ValueError('artifact_size')
        self.record_evidence(task_id, 'file_before', kind='file_before', uri=str(path), digest=_artifact_digest(path), mime="application/octet-stream")

    def note_unreadable(self, task_id, path):
        """Write down that `path`, a file the task was to leave, is there but cannot be read: it is no artifact, and no missing file either."""
        with self._conn:
            self._conn.execute("INSERT OR IGNORE INTO task_evidence(task_id,tool_call_id,kind,uri,digest,mime,scope,verified_at_ms,verdict) "
                "SELECT id,'artifact_unreadable','artifact_unreadable',?,'','text/plain',scope,?,'unreadable' FROM worker_tasks WHERE id=?",
                (str(path), self._now_ms(), task_id))

    def forget_unreadable(self, task_id):
        """Each look for the files of a task starts with what it finds now: a file that was locked a moment ago may be free."""
        with self._conn:
            self._conn.execute("DELETE FROM task_evidence WHERE task_id=? AND kind='artifact_unreadable'", (task_id,))

    def file_changed(self, item):
        path = Path(item['uri']).resolve(strict=True)
        return (path.is_file() and path.stat().st_size <= MAX_ARTIFACT_BYTES
                and _artifact_digest(path) != item['digest'])

    def completion_reason(self, task, *, verifiable=True, said=""):
        """Validate receipts and explicit file requirements, even without a member workspace."""
        receipts = self.evidence(task.id)
        evidence = [item for item in receipts if item['kind'] not in ('file_before', 'artifact_note', 'artifact_unreadable')]
        before = {item['uri']: item for item in receipts if item['kind'] == 'file_before'}
        artifacts = [item for item in evidence if item['kind'] == 'artifact']
        waived = [Path(item['uri']).name.lower() for item in receipts if item['kind'] == 'artifact_note']
        unreadable = [Path(item['uri']).name.lower() for item in receipts if item['kind'] == 'artifact_unreadable']
        expected = [name for name in deliverable_names(task.done_when) if not any(
            found == name.lower() or found.endswith(' ' + name.lower()) for found in waived)] if task.requires_artifact else []
        requires_artifact = task.requires_artifact and (not waived or bool(expected) or bool(before))
        if requires_artifact and not artifacts:
            return 'artifact_unreadable' if unreadable else 'missing_artifact'
        if not evidence:
            return None if not requires_artifact and written_length(said) >= WRITTEN_WORK_CHARS and not stalled(said) else 'work_without_action'
        for item in artifacts:
            try:
                root = local_storage_root(item['workspace'])
                path = (root / item['uri']).resolve(strict=True)
                if (not path.is_relative_to(root) or not path.is_file() or path.stat().st_size > MAX_ARTIFACT_BYTES
                        or _artifact_digest(path) != item['digest']):
                    return 'artifact_changed'
                if str(path) in before and not self.file_changed(before[str(path)]):
                    return 'missing_artifact'
            except (FileNotFoundError, NotADirectoryError, TypeError, ValueError):
                return 'missing_artifact'
            except OSError:
                # The file is there (the system said so, not that it is gone) and cannot be read.
                return 'artifact_unreadable'
        names = [Path(item['uri']).name.lower() for item in artifacts]

        def is_named(name, found):
            # A filename extracted from prose can be the last word of a named path containing spaces.
            # Chinese and Japanese have no spaces, so a name can stand against the words around it: it is that name alone.
            return found == name.lower() or (found in task.done_when.lower() and found.endswith(' ' + name.lower())) or file_named_in(name, found)

        lacking = [name for name in expected if not any(is_named(name, found) for found in names)]
        if lacking:
            return 'artifact_unreadable' if any(is_named(name, found) for name in lacking for found in unreadable) else 'missing_artifact'
        return None

    def invalidate_tree(self, task_id):
        """Invalidate before cancelling transports so late results cannot dispatch more work."""
        rows = self._conn.execute("WITH RECURSIVE tree(id) AS (SELECT id FROM worker_tasks WHERE id=? UNION ALL "
            "SELECT t.id FROM worker_tasks t JOIN tree ON t.parent_task_id=tree.id) SELECT id FROM tree", (task_id,)).fetchall()
        with self._conn:
            for row in rows:
                self._conn.execute("UPDATE worker_tasks SET generation=generation+1 WHERE id=? AND state IN ('queued','running','waiting')", (row[0],))
        return [row[0] for row in rows]

    def mark_session_stopping(self, session_id: str) -> None:
        with self._conn:
            self._conn.execute(
                "WITH RECURSIVE tree(id) AS (SELECT id FROM worker_tasks WHERE session_id=?"
                " AND state IN ('queued','running','waiting') UNION SELECT t.id FROM worker_tasks t JOIN tree ON"
                " t.parent_task_id=tree.id) UPDATE worker_tasks SET reason='stopping'"
                " WHERE id IN (SELECT id FROM tree) AND state IN ('queued','running','waiting')", (session_id,))

    def set_state(self, task_id: int, state: str) -> None:
        """Move a task that is not over to another state that is not over: it pauses
        ("waiting"), waits to go on ("queued") or goes on ("running")."""
        if state not in (QUEUED, RUNNING, WAITING):
            raise ValueError(f"{state!r} is not a state of a task that is not over")
        with self._conn:
            self._conn.execute("UPDATE worker_tasks SET state = ? WHERE id = ?", (state, task_id))

    def progress(self, task_id: int, *, model_calls: int, tool_calls: int, cost_usd: float) -> None:
        """What a running task has used so far."""
        with self._conn:
            self._conn.execute(
                "UPDATE worker_tasks SET model_calls = ?, tool_calls = ?, cost_usd = ?"
                " WHERE id = ?",
                (model_calls, tool_calls, cost_usd, task_id),
            )

    def finish(
        self,
        task_id: int,
        state: str,
        *,
        prefix: str,
        text: str,
        detail: str | None,
        reason: str | None,
        publish=None,
        handback: str | None = None,
    ) -> None:
        if state not in FINAL_STATES:
            raise ValueError(f"{state!r} is not a state a task ends in")
        self.settle_in_progress(task_id, stopped=state == "cancelled")
        with self._conn:
            self._conn.execute(
                "UPDATE worker_tasks SET state = ?, finished_at_ms = ?, report_prefix = ?,"
                " report_text = ?, report_detail = ?, reason = ?, handback = ?, continuation=NULL WHERE id = ?",
                (state, self._now_ms(), prefix, text, detail, reason, handback, task_id),
            )
            self._conn.execute("UPDATE worker_tasks SET continuation=NULL WHERE id=? "
                               "AND json_extract(continuation,'$.tool_approval') IS NOT NULL", (task_id,))
            self._conn.execute("UPDATE tool_effects SET state='not_sent', approval=NULL "
                               "WHERE task_id=? AND state='approved'", (task_id,))
            stage_state = 'done' if state == 'done' else 'cancelled' if state == 'cancelled' else 'incomplete' if reason in (
                'missing_artifact','artifact_unreadable','artifact_changed','work_without_action','missing_terminal','child_work_incomplete') else 'blocked'
            self._conn.execute('UPDATE task_stage_owners SET state=?,reason=? WHERE owner_task_id=?',
                               (stage_state,reason or '',task_id))
            if publish is not None:
                publish()
            self._conn.execute("UPDATE task_executions SET state=?,ended_at_ms=?,outcome=? WHERE task_id=? AND state='running'",
                               (state,self._now_ms(),reason or state,task_id))
            self._conn.execute("INSERT OR IGNORE INTO task_outbox "
                "SELECT CAST(id AS TEXT)||':result',id,'result',source_turn_id,COALESCE(report_room_id,room_id),COALESCE(report_thread_id,thread_id),?,NULL,NULL "
                "FROM worker_tasks WHERE id=? AND source_turn_id IS NOT NULL", (self._now_ms(),task_id))

    def add_step(
        self,
        task_id: int,
        *,
        kind: str,
        outcome: str,
        tool: str | None = None,
        server: str | None = None,
        tier: str | None = None,
        cost_usd: float = 0.0,
        ms: int = 0,
        reason: str | None = None,
        detail: str | None = None,
    ) -> int:
        """Write a step; its id. A step with the outcome "in_progress" is a call that was sent and
        has not come back; `update_step` ends it, and `settle_in_progress` does when nobody can."""
        with self._conn:
            cursor = self._conn.execute(
                "INSERT INTO worker_steps (task_id, n, at_ms, kind, tool, server, tier, outcome,"
                " cost_usd, ms, reason, detail) VALUES (?, (SELECT COALESCE(MAX(n), 0) + 1 FROM"
                " worker_steps WHERE task_id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    task_id,
                    task_id,
                    self._now_ms(),
                    kind,
                    tool,
                    server,
                    tier,
                    outcome,
                    cost_usd,
                    ms,
                    reason or (reason_of(outcome, None) if outcome == 'blocked' else None),
                    detail,
                ),
            )
        assert cursor.lastrowid is not None
        self._sync_routine_steps(task_id, cursor.lastrowid)
        return cursor.lastrowid

    def update_step(
        self,
        step_id: int,
        *,
        outcome: str,
        tier: str | None = None,
        ms: int = 0,
        reason: str | None = None,
        detail: str | None = None,
        cost_usd: float | None = None,
    ) -> None:
        """End a step that was written as "in_progress"."""
        with self._conn:
            self._conn.execute(
                "UPDATE worker_steps SET outcome = ?, tier = ?, ms = ?, reason = ?,"
                " detail = COALESCE(?, detail), cost_usd = COALESCE(?, cost_usd) WHERE id = ?"
                " AND NOT (reason IS 'outcome_unknown' AND ? = 'cancelled')",
                (outcome, tier, ms, reason or (reason_of(outcome, None) if outcome == 'blocked' else None), detail, cost_usd, step_id,
                 outcome),
            )
            row = self._conn.execute("SELECT task_id FROM worker_steps WHERE id=?", (step_id,)).fetchone()
            if row:
                self._sync_routine_steps(row[0], step_id)

    def _sync_routine_steps(self, task_id: int, step_id: int | None = None) -> None:
        """Keep routine history auditable even while a run waits or the process is interrupted."""
        with self._conn:
            rows = self._conn.execute(
                "SELECT t.turn_id,s.n,s.at_ms,s.kind,COALESCE(s.tool,''),s.server,s.outcome,s.ms,s.reason,s.detail "
                "FROM worker_steps s JOIN worker_tasks t ON t.id=s.task_id "
                "JOIN agent_turns a ON a.id=t.turn_id WHERE t.id=? AND a.route='routine' "
                "AND (? IS NULL OR s.id=?)", (task_id, step_id, step_id)).fetchall()
            for row in rows:
                changed = self._conn.execute(
                    "UPDATE agent_steps SET outcome=?,ms=?,reason=?,detail=? WHERE turn_id=? AND n=?",
                    (*row[6:10], *row[:2])).rowcount
                if not changed:
                    self._conn.execute("INSERT INTO agent_steps(turn_id,n,at_ms,kind,tool,server,outcome,ms,reason,detail) "
                                       "VALUES(?,?,?,?,?,?,?,?,?,?)", tuple(row))

    def settle_in_progress(self, task_id: int, *, stopped: bool = False) -> None:
        """A call still "in_progress" when its task is over was cut off: it may have been made."""
        with self._conn:
            self._settle(task_id, stopped)
            self._sync_routine_steps(task_id)

    def _settle(self, task_id: int, stopped: bool) -> None:
        self._conn.execute(
            "UPDATE worker_steps SET outcome = 'cancelled', reason = CASE WHEN ? OR NOT EXISTS (SELECT 1 FROM tool_effects e"
            " WHERE e.task_id = worker_steps.task_id AND e.tool = COALESCE(worker_steps.server, '') || '/' || worker_steps.tool"
            " AND e.state IN ('started', 'outcome_unknown')) THEN 'cancelled' ELSE 'outcome_unknown' END"
            " WHERE task_id = ? AND outcome = 'in_progress'",
            (stopped, task_id),
        )

    def get(self, task_id: int) -> Task | None:
        row = self._conn.execute(
            f"SELECT {_TASK_COLUMNS} FROM worker_tasks WHERE id = ?", (task_id,)
        ).fetchone()
        return None if row is None else Task(**dict(row))


    def for_turns(self, turn_ids: Iterable[int]) -> dict[int, Task]:
        """The task each of `turn_ids` handed over, if it handed one over (the newest, should
        there be more)."""
        ids = sorted({int(turn_id) for turn_id in turn_ids})
        found: dict[int, Task] = {}
        for start in range(0, len(ids), 500):
            chunk = ids[start : start + 500]
            marks = ", ".join("?" * len(chunk))
            rows = self._conn.execute(
                f"SELECT {_TASK_COLUMNS} FROM worker_tasks WHERE turn_id IN ({marks})"
                " ORDER BY id",
                chunk,
            )
            for row in rows:
                task = Task(**dict(row))
                assert task.turn_id is not None
                found[task.turn_id] = task
        return found

    def steps(self, task_id: int) -> list[Step]:
        rows = self._conn.execute(
            f"SELECT {_STEP_COLUMNS} FROM worker_steps WHERE task_id = ? ORDER BY n", (task_id,)
        )
        return [Step(**dict(row)) for row in rows]


    def interrupt_unfinished(
        self,
        report: Callable[[str, int], tuple[str, str]] | None = None,
        reason: str = "restart",
        stale_before_ms: int | None = None,
    ) -> list[Task]:
        """Mark the tasks that were queued, running or waiting as interrupted: the worker they ran
        in is gone (and the conversation a waiting one would go on with), and a task is never
        started again by itself. Safe queued handoffs and persisted waiting continuations remain
        recoverable; uncertain running effects are never replayed. Their questions are cancelled. With `report` (the task's language and
        the tool calls it made, to a prefix and a line) each gets that report, to be said once
        (`announced` 0). A hand-off that never began and has waited since before `stale_before_ms` is not put back either: it
        ends as `stale_queue`, without a report (nothing was done, nothing is said: R-STOP-01), so that work the owner has long
        since done another way is not started unseen hours later and a parent that waits for it is woken (R-PUMP-01). Returns
        the tasks as they are now."""
        with self._conn:
            if reason == "restart":
                resumable = self._conn.execute(
                    "UPDATE worker_tasks AS w SET state='queued' WHERE w.state='running' "
                    "AND w.continuation IS NOT NULL AND w.reason IS NOT 'stopping' AND EXISTS (SELECT 1 FROM owner_questions q "
                    "WHERE q.task_id=w.id AND q.id=json_extract(w.continuation,'$.owner_wait') "
                    "AND q.result IS NOT NULL) RETURNING id"
                ).fetchall()
                for row in resumable:
                    self._conn.execute(
                        "UPDATE task_executions SET state='interrupted',ended_at_ms=?,outcome='restart' "
                        "WHERE task_id=? AND state='running'", (self._now_ms(), row["id"]),
                    )
                    self._conn.execute(
                        "UPDATE task_stage_owners SET state='queued' WHERE owner_task_id=?", (row["id"],),
                    )
            rows = self._conn.execute(
                "SELECT id, language, (state='queued' AND mode IS NOT NULL AND started_at_ms IS NULL"
                " AND ready_at_ms < ?) AS stale,"
                f" (state='queued' AND started_at_ms IS NULL AND {_STALE_MANUAL_ROUTINE_SQL}) AS stale_manual,"
                f" (state='queued' AND started_at_ms IS NULL AND {_STALE_SCHEDULED_ROUTINE_SQL}) AS stale_scheduled,"
                " (mode='delegate' OR reason='stopping') AS silent, (reason='stopping') AS stopped FROM worker_tasks"
                " WHERE state IN ('queued', 'running', 'waiting')"
                " AND (stale OR stale_manual OR stale_scheduled OR mode='delegate' OR reason='stopping' OR (NOT ((mode IS NOT NULL OR continuation IS NOT NULL"
                f" OR {ROUTINE_TASK_SQL}) AND state='queued')"
                " AND NOT (state='waiting' AND continuation IS NOT NULL)))",
                (-1 if stale_before_ms is None else stale_before_ms, self._now_ms(), self._now_ms()),
            ).fetchall()
            for row in rows:
                skipped = row["stale_scheduled"]
                ended = ("outside_window" if skipped else "cancelled" if row["stopped"]
                         else "stale_queue" if row["stale"] or row["stale_manual"] else reason)
                state = "cancelled" if skipped or row["stopped"] else "interrupted"
                if skipped:
                    self._skip_stale_scheduled_run(row["id"])
                if row["stale"]:
                    self._conn.execute("UPDATE task_stage_owners SET state='blocked',reason=? WHERE owner_task_id=?",
                                       (ended, row["id"]))
                self._conn.execute("UPDATE task_executions SET state='interrupted',ended_at_ms=?,outcome=? "
                    "WHERE task_id=? AND state='running'",(self._now_ms(),ended,row['id']))
                self._conn.execute(
                    "UPDATE worker_questions SET state = 'cancelled' WHERE task_id = ?"
                    " AND state = 'waiting'",
                    (row["id"],),
                )
                self._settle(row["id"], bool(row["stopped"]))
                self._sync_routine_steps(row["id"])
                if report is None:
                    self._conn.execute(
                        "UPDATE worker_tasks SET state = ?, finished_at_ms = ?,"
                        " reason = ? WHERE id = ?",
                        (state, self._now_ms(), ended, row["id"]),
                    )
                    continue
                # A hand-off nobody began says nothing when it ends: no report, and nothing to announce (R-STOP-01).
                # A sub-worker's end is told to the member that waited for it, never to the owner.
                quiet = row["stale"] or row["silent"] or skipped
                prefix, text = ("", "") if quiet else report(row["language"], self.tool_steps(row["id"]))
                self._conn.execute(
                    "UPDATE worker_tasks SET state = ?, finished_at_ms = ?,"
                    " reason = ?, report_prefix = ?, report_text = ?, announced = ? WHERE id = ?",
                    (state, self._now_ms(), ended, prefix, text, 1 if quiet else 0, row["id"]),
                )
                self._conn.execute("INSERT OR IGNORE INTO task_outbox "
                    "SELECT CAST(id AS TEXT)||':result',id,'result',source_turn_id,COALESCE(report_room_id,room_id),COALESCE(report_thread_id,thread_id),?,NULL,NULL "
                    "FROM worker_tasks WHERE id=? AND source_turn_id IS NOT NULL", (self._now_ms(),row['id']))
        return [task for task in (self.get(row["id"]) for row in rows) if task is not None]

    def _skip_stale_scheduled_run(self, task_id: int) -> None:
        run = self._conn.execute(
            "SELECT r.id AS run, r.routine_id, s.id AS slot FROM routine_runs r JOIN routine_slots s ON s.run_id=r.id"
            " JOIN worker_tasks w ON w.routine_id=r.routine_id AND w.turn_id=r.turn_id WHERE w.id=?", (task_id,),
        ).fetchone()
        if run is None:
            return
        now = self._now_ms()
        self._conn.execute("UPDATE routine_slots SET run_id=NULL,skipped_at=?,reason='outside_window' WHERE id=?",
                           (now, run["slot"]))
        self._conn.execute("DELETE FROM routine_runs WHERE id=?", (run["run"],))
        self._conn.execute(
            "UPDATE routines SET last_skipped_ms=?, last_run_ms=(SELECT MAX(r.started) FROM routine_runs r"
            " JOIN routine_slots s ON s.run_id=r.id WHERE r.routine_id=routines.id) WHERE id=?",
            (now, run["routine_id"]),
        )

    def for_brief(self, since_ms: int, limit: int, *, member_id: int = 0) -> list[Task]:
        """The tasks that run, then the newest of those that are queued or ended at `since_ms` or
        later, with something said (a cleared task keeps nothing)."""
        rows = self._conn.execute(
            f"SELECT {_TASK_COLUMNS} FROM worker_tasks WHERE text != '' AND member_id = ? AND mode IS NOT 'delegate'"
            " AND scope='private'"
            " AND (turn_id IS NULL OR EXISTS(SELECT 1 FROM agent_turns t WHERE t.id=worker_tasks.turn_id AND t.scope='private'))"
            " AND (state IN ('queued', 'running', 'waiting') OR finished_at_ms >= ?)"
            " ORDER BY CASE WHEN state = 'running' THEN 0 ELSE 1 END, id DESC LIMIT ?",
            (member_id, since_ms, limit),
        )
        return [Task(**dict(row)) for row in rows]

    def unannounced(self) -> list[Task]:
        """The interrupted tasks whose report has not been said, newest first."""
        rows = self._conn.execute(
            f"SELECT {_TASK_COLUMNS} FROM worker_tasks WHERE announced = 0 ORDER BY id DESC"
        )
        return [Task(**dict(row)) for row in rows]

    def mark_announced(self) -> None:
        with self._conn:
            self._conn.execute("UPDATE worker_tasks SET announced = 1 WHERE announced = 0")

    def finish_interrupted(self, task_id: int, *, prefix: str, text: str, reason: str) -> None:
        """End a task that was interrupted while it ran, with a report nobody has heard yet. A hand-off's result is written
        with it, as with every other end, and is delivered at the next start: closed the ordinary way, a room never heard of
        the work again."""
        self.settle_in_progress(task_id)
        with self._conn:
            self._conn.execute(
                "UPDATE worker_tasks SET state = 'interrupted', finished_at_ms = ?, reason = ?,"
                " report_prefix = ?, report_text = ?, report_detail = NULL, announced = 0"
                " WHERE id = ?",
                (self._now_ms(), reason, prefix, text, task_id),
            )
            self._conn.execute("INSERT OR IGNORE INTO task_outbox "
                "SELECT CAST(id AS TEXT)||':result',id,'result',source_turn_id,COALESCE(report_room_id,room_id),COALESCE(report_thread_id,thread_id),?,NULL,NULL "
                "FROM worker_tasks WHERE id=? AND source_turn_id IS NOT NULL", (self._now_ms(), task_id))

    def tool_steps(self, task_id: int) -> int:
        """How many tool calls the task made."""
        return self._conn.execute(
            "SELECT count(*) FROM worker_steps WHERE task_id = ? AND kind = 'tool'", (task_id,)
        ).fetchone()[0]

    def delete(self, task_id: int) -> None:
        """Delete a task, its steps and its questions, whatever state it is in."""
        with self._conn:
            self._delete_handoff_records(task_id)
            self._conn.execute("DELETE FROM worker_steps WHERE task_id = ?", (task_id,))
            self._conn.execute("DELETE FROM worker_questions WHERE task_id = ?", (task_id,))
            self._conn.execute("DELETE FROM worker_tasks WHERE id = ?", (task_id,))

    def _delete_handoff_records(self, task_id: int) -> None:
        # Connections do not enable SQLite foreign keys; cleanup must be explicit.
        self._conn.execute("DELETE FROM task_inbox WHERE parent_task_id=? OR event_id IN "
                           "(SELECT event_id FROM task_outbox WHERE task_id=?)", (task_id,task_id))
        self._conn.execute('DELETE FROM task_stage_owners WHERE owner_task_id=?', (task_id,))
        for table in ('task_executions','task_evidence','task_outbox'):
            self._conn.execute(f"DELETE FROM {table} WHERE task_id=?", (task_id,))

    def scrub(self, task_id: int) -> None:
        """Take what the user said, and anything reported, out of a task's row."""
        with self._conn:
            self._conn.execute(
                "UPDATE worker_tasks SET text = '', report_prefix = NULL, report_text = NULL,"
                " report_detail = NULL WHERE id = ?",
                (task_id,),
            )

    def of_member(self, member_id: int) -> list[Task]:
        """The tasks of `member_id`, whatever their state, oldest first."""
        rows = self._conn.execute(
            f"SELECT {_TASK_COLUMNS} FROM worker_tasks WHERE member_id = ? ORDER BY id",
            (member_id,),
        )
        return [Task(**dict(row)) for row in rows]

    def clear(self) -> int:
        """Delete every task that is not queued or running, with its steps and its questions (a
        task that waits for the owner goes too); one that is queued or running stays."""
        with self._conn:
            for row in self._conn.execute("SELECT id FROM worker_tasks WHERE state NOT IN ('queued','running')").fetchall():
                self._delete_handoff_records(row[0])
            self._conn.execute(
                "DELETE FROM worker_questions WHERE task_id IN (SELECT id FROM worker_tasks"
                " WHERE state NOT IN ('queued', 'running'))"
            )
            self._conn.execute(
                "DELETE FROM worker_steps WHERE task_id IN (SELECT id FROM worker_tasks"
                " WHERE state NOT IN ('queued', 'running'))"
            )
            cursor = self._conn.execute(
                "DELETE FROM worker_tasks WHERE state NOT IN ('queued', 'running')"
            )
        return cursor.rowcount

    # --- the questions -------------------------------------------------------------------------

    def add_question(self, question: Question) -> None:
        with self._conn:
            self._conn.execute(
                f"INSERT INTO worker_questions ({_QUESTION_COLUMNS}) VALUES"
                " (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    question.id,
                    question.task_id,
                    question.member_id,
                    question.prefix,
                    question.text,
                    question.tier,
                    question.created_at_ms,
                    question.expires_at_ms,
                    question.remaining_s,
                    question.state,
                    question.answered_at_ms,
                ),
            )

    def close_question(self, question_id: str, state: str) -> None:
        """End a question that waited: "approved", "denied", "expired" or "cancelled"."""
        with self._conn:
            self._conn.execute(
                "UPDATE worker_questions SET state = ?, answered_at_ms = ? WHERE id = ?"
                " AND state = 'waiting'",
                (state, self._now_ms(), question_id),
            )

    def approve_tool(self, task_id, question_id, continuation, persist):
        with self._conn:
            moved = self._conn.execute(
                "UPDATE worker_questions SET state='approved', answered_at_ms=? "
                "WHERE id=? AND task_id=? AND state='waiting'",
                (self._now_ms(), question_id, task_id),
            ).rowcount
            if not moved:
                return False
            self._conn.execute("UPDATE worker_tasks SET state='queued', continuation=? WHERE id=?",
                               (json.dumps(continuation, ensure_ascii=False), task_id))
            persist()
        return True

    def clear_tool_approval(self, task_id):
        with self._conn:
            self._conn.execute(
                "UPDATE worker_tasks SET continuation=NULL WHERE id=? AND json_extract(continuation, '$.tool_approval') IS NOT NULL",
                (task_id,),
            )

    def question(self, question_id: str) -> Question | None:
        row = self._conn.execute(
            f"SELECT {_QUESTION_COLUMNS} FROM worker_questions WHERE id = ?", (question_id,)
        ).fetchone()
        return None if row is None else Question(**dict(row))

    def waiting_questions(self, member_id: int | None = None) -> list[Question]:
        """The questions that wait for the owner, the oldest first; of one member, or of all."""
        sql = f"SELECT {_QUESTION_COLUMNS} FROM worker_questions WHERE state = 'waiting'"
        args: tuple = ()
        if member_id is not None:
            sql += " AND member_id = ?"
            args = (member_id,)
        rows = self._conn.execute(sql + " ORDER BY created_at_ms, id", args)
        return [Question(**dict(row)) for row in rows]
