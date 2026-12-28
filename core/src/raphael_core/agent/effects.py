import asyncio
import json
from contextlib import nullcontext
from contextvars import ContextVar
from dataclasses import dataclass
from uuid import uuid4

from ..worker import loop
from ..worker.tool_results import ResultClass
from .policy import action_digest
from .side_place import EXCHANGES

CURRENT_EFFECT_KEY = ContextVar("current_effect_key", default=None)

_NOT_SENT = loop.NOT_MADE | frozenset({
    "bad_arguments", "changed", "gone", "tool_disabled", "tool_not_visible", "unavailable",
    "unknown_tool", "waiting_for_connection", "draft_required", "shows_on_screen",
    "missing_secret", "needs_composio_key", "unknown_member", "url_not_seen",
})
_REFUSED = loop.REFUSED | frozenset({"blocked", "protected_data", "approval_required", "forbidden"})
UNCERTAIN_KINDS = frozenset({"timeout", "network", "cancelled", "outcome_unknown"})
_BUILTIN_OBSERVATIONS = frozenset({
    "cli_permission", "computer_apps", "computer_hand_over", "computer_look", "computer_see", "computer_use_app",
    "connect_app", "connect_messaging", "email_draft", "request_secret", "room_list", "share_template",
    "show", "show_page", "skill_read", "skills_list", "slack_draft", "team_overview", "team_work",
    "update_page", "work_status",
})
_COMPUTER_ACTIONS = frozenset({"click", "type", "key", "keys", "scroll", "drag", "focus"})


def builtin_writes(tool, tier, arguments):
    from ..management import MANAGEMENT_TOOLS, only_reads

    if tool in ("computer", "computer_act", "computer_act_final"):
        if tool == "computer" and isinstance(request := arguments.get("request"), str) and request.strip():
            return True
        action = arguments.get("action")
        return isinstance(action, str) and action in _COMPUTER_ACTIONS
    return tool == "set_my_job" or (bool(tier) and tool not in _BUILTIN_OBSERVATIONS
        and not (tool == "stop_work" and "task_id" not in arguments)
        and not (tool in MANAGEMENT_TOOLS and only_reads(tool, arguments)))


def tool_deadline(tool):
    if tool in ("ask_member", "computer", *EXCHANGES):
        return None
    return loop.TOOL_DEADLINE_S


def replay_arguments(arguments):
    from ..memory.tool_events import safe_text

    text = json.dumps(arguments, ensure_ascii=False)
    return arguments if safe_text(arguments, len(text) + 32) == text else None


def _scope_key(turn_id, task_id):
    return f"task:{task_id}" if task_id is not None else f"turn:{turn_id}"


def call_event_id(task_id, call_id):
    return json.dumps([_scope_key(None, task_id), call_id], separators=(",", ":")) if task_id is not None else call_id


def result_class(ok, kind, *, writes, explicit=None):
    if explicit:
        return ResultClass(explicit)
    if ok:
        return ResultClass.DONE
    if kind == ResultClass.DONE_READBACK_FAILED:
        return ResultClass.DONE_READBACK_FAILED
    if kind in UNCERTAIN_KINDS:
        return ResultClass.OUTCOME_UNKNOWN if writes else ResultClass.FAILED_BEFORE_EFFECT
    if kind in _NOT_SENT:
        return ResultClass.NOT_SENT
    if kind in _REFUSED:
        return ResultClass.REFUSED
    return ResultClass.FAILED_BEFORE_EFFECT


@dataclass(frozen=True)
class Effect:
    turn_id: int | None
    call_id: str
    tool: str
    digest: str
    task_id: int | None = None

    @classmethod
    def of(cls, turn_id, call_id, tool, arguments, *, task_id=None):
        return cls(turn_id, call_id, tool, action_digest(tool, arguments), task_id)

    @property
    def turn_key(self):
        return _scope_key(self.turn_id, self.task_id)

    @property
    def key(self):
        return json.dumps([self.turn_key, self.call_id], separators=(",", ":"))

    @property
    def event_id(self):
        return call_event_id(self.task_id, self.call_id)


class EffectReceipts:
    def __init__(self, conn):
        self.conn = conn

    def new_call_id(self, turn_id, call_id, *, task_id=None, writes=True):
        used = self.conn.execute("SELECT 1 FROM tool_effects WHERE turn_key=? AND call_id=?",
                                 (_scope_key(turn_id, task_id), call_id)).fetchone()
        if used is None and writes and turn_id is not None:
            used = self.conn.execute("SELECT 1 FROM turn_tool_events WHERE turn_id=? AND call_id=?",
                                     (turn_id, call_event_id(task_id, call_id))).fetchone()
        return f"{call_id}:{uuid4().hex}" if used else call_id

    def approve(self, effect, approval, *, in_transaction=False):
        with nullcontext() if in_transaction else self.conn:
            self._insert(effect, json.dumps(approval))

    def _insert(self, effect, approval):
        if self.conn.execute("SELECT 1 FROM tool_effects WHERE turn_key=? AND call_id=?",
                             (effect.turn_key, effect.call_id)).fetchone():
            return
        scope = (effect.turn_key, effect.tool)
        latest = self.conn.execute(
            "SELECT digest, state, idempotency_key FROM tool_effects WHERE turn_key=? AND tool=? ORDER BY rowid DESC LIMIT 1",
            scope,
        ).fetchone()
        position = self.conn.execute(
            "SELECT count(DISTINCT COALESCE(idempotency_key, call_id)) FROM tool_effects "
            "WHERE turn_key=? AND tool=? AND digest=?",
            (*scope, effect.digest),
        ).fetchone()[0]
        key = json.dumps([effect.turn_key, effect.tool, effect.digest, position], separators=(",", ":"))
        if (latest is not None and latest["digest"] == effect.digest and latest["state"] in
                (ResultClass.NOT_SENT, ResultClass.REFUSED, ResultClass.FAILED_BEFORE_EFFECT)):
            key = latest["idempotency_key"] or key
        self.conn.execute(
            "INSERT OR IGNORE INTO tool_effects "
            "(turn_key,call_id,turn_id,task_id,tool,digest,state,approval,idempotency_key) "
            "VALUES (?, ?, ?, ?, ?, ?, 'approved', ?, ?)",
            (effect.turn_key, effect.call_id, effect.turn_id, effect.task_id, effect.tool, effect.digest,
             approval, key),
        )

    def claim(self, effect):
        with self.conn:
            self._insert(effect, None)
            if (previous := self.previous(effect)) is not None:
                return previous
            uncertain = self.conn.execute(
                "SELECT state FROM tool_effects WHERE turn_key=? AND digest=? AND call_id<>? "
                "AND state IN ('started','outcome_unknown','done_readback_failed') LIMIT 1",
                (effect.turn_key, effect.digest, effect.call_id),
            ).fetchone()
            if uncertain is not None:
                outcome = (ResultClass.OUTCOME_UNKNOWN if uncertain["state"] == "started"
                           else ResultClass(uncertain["state"]))
                self._transition(effect, "approved", outcome)
                return outcome
            self._transition(effect, "approved", "started")
        return None

    def previous(self, effect):
        row = self.conn.execute(
            "SELECT digest, state FROM tool_effects WHERE turn_key=? AND call_id=?",
            (effect.turn_key, effect.call_id),
        ).fetchone()
        if row is None:
            return None
        if row["digest"] != effect.digest:
            return ResultClass.NOT_SENT
        if row["state"] == "approved":
            return None
        if row["state"] == "started":
            return ResultClass.OUTCOME_UNKNOWN
        return ResultClass(row["state"])

    def _transition(self, effect, before, after):
        return self.conn.execute(
            "UPDATE tool_effects SET state=?, approval=NULL WHERE turn_key=? AND call_id=? AND state=?",
            (after, effect.turn_key, effect.call_id, before),
        ).rowcount

    def finish(self, effect, outcome, *, before="started", publish=None):
        with self.conn:
            if self._transition(effect, before, outcome) and publish is not None:
                publish()

    def result(self, effect):
        row = self.conn.execute("SELECT result FROM tool_effects WHERE turn_key=? AND call_id=?",
                                (effect.turn_key, effect.call_id)).fetchone()
        return row["result"] if row else None

    def foreground_replay_limit(self):
        return self.conn.execute("SELECT COALESCE(max(rowid), 0) FROM tool_effects").fetchone()[0]

    def foreground_replay(self, effect, origin_turn_id, position, limit, *, resume_source, publish):
        chain = (
            "WITH RECURSIVE replay_turns(id) AS (VALUES (?) UNION "
            "SELECT t.source_turn_id FROM agent_turns t JOIN replay_turns r ON t.id=r.id "
            "WHERE t.source IN (?, 'continuation') AND t.source_turn_id IS NOT NULL UNION "
            "SELECT json_extract(i.payload_json,'$.edit_origin') FROM agent_inbox i JOIN replay_turns r ON i.turn_id=r.id "
            "WHERE json_extract(i.payload_json,'$.edit_origin') IS NOT NULL) "
        )
        matches = "e.turn_id IN (SELECT id FROM replay_turns) AND e.task_id IS NULL AND e.tool=? AND e.digest=? "
        arguments = (origin_turn_id, resume_source, effect.tool, effect.digest)
        result_query = (
            "SELECT e.turn_id, e.call_id, e.idempotency_key, e.state, e.result, t.redacted_result FROM tool_effects e "
            "LEFT JOIN turn_tool_events t ON t.turn_id=e.turn_id AND t.call_id=e.call_id "
        )
        row = self.conn.execute(
            chain + result_query + "WHERE " + matches
            + "AND e.state IN ('started','outcome_unknown','done_readback_failed') ORDER BY e.rowid LIMIT 1",
            arguments,
        ).fetchone()
        if row is None:
            row = self.conn.execute(
                chain + result_query + "WHERE e.rowid=(SELECT max(e.rowid) FROM tool_effects e WHERE "
                + matches + "AND e.rowid<=? GROUP BY COALESCE(e.idempotency_key, json_array(e.turn_key, e.call_id)) "
                "HAVING max(e.rowid)=max(CASE WHEN e.state='done' THEN e.rowid END) "
                "ORDER BY min(e.rowid) LIMIT 1 OFFSET ?)",
                (*arguments, limit, position),
            ).fetchone()
        if row is None:
            return None
        terminal = ResultClass.OUTCOME_UNKNOWN if row["state"] == "started" else ResultClass(row["state"])
        saved = json.loads(row["result"]) if row["result"] else {"content": row["redacted_result"] or ""}
        outcome = loop.ToolOutcome(terminal == ResultClass.DONE, None if terminal == ResultClass.DONE else terminal,
                                   result_class=terminal, effect_tool=effect.tool, **saved)
        if effect.turn_id and effect.turn_id != origin_turn_id:
            key = row["idempotency_key"] or Effect(row["turn_id"], row["call_id"], effect.tool, effect.digest).key
            with self.conn:
                inserted = self.conn.execute(
                    "INSERT OR IGNORE INTO tool_effects "
                    "(turn_key,call_id,turn_id,tool,digest,state,idempotency_key) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (effect.turn_key, effect.call_id, effect.turn_id, effect.tool, effect.digest,
                     terminal, key),
                ).rowcount
                if inserted:
                    publish(outcome)
        return outcome

    def save_result(self, effect, content):
        self.conn.execute("UPDATE tool_effects SET result=? WHERE turn_key=? AND call_id=?",
                          (content, effect.turn_key, effect.call_id))

    def unfinished(self, *, background=False):
        task = "IS NOT NULL" if background else "IS NULL"
        rows = self.conn.execute(
            f"SELECT * FROM tool_effects WHERE task_id {task} AND state IN ('approved','started')"
        ).fetchall()
        return [
            (Effect(row["turn_id"], row["call_id"], row["tool"], row["digest"], row["task_id"]),
             row["state"], json.loads(row["approval"]) if row["approval"] else None)
            for row in rows
        ]

    def recover_started(self, effect):
        from ..memory.tool_events import record

        outcome = ResultClass.OUTCOME_UNKNOWN
        self.finish(effect, outcome, publish=lambda: record(
            self.conn, effect.turn_id, effect.event_id, effect.tool, {},
            outcome.next_step(effect.tool), ok=False, kind=outcome, in_transaction=True))

    async def dispatch(self, work, describe, *, seconds, effect=None, writes=False, publish=None, defer=None):
        from ..integrations.client import MCP_DISPATCH_STATE, McpDispatchState

        if effect is not None and (previous := self.claim(effect)) is not None:
            return None, previous
        key = None
        if effect is not None:
            row = self.conn.execute("SELECT idempotency_key FROM tool_effects WHERE turn_key=? AND call_id=?",
                                    (effect.turn_key, effect.call_id)).fetchone()
            key = row["idempotency_key"] or effect.key
        token = CURRENT_EFFECT_KEY.set(key)
        dispatch = McpDispatchState()
        dispatch_token = MCP_DISPATCH_STATE.set(dispatch)
        try:
            async with asyncio.timeout(seconds):
                result = await work()
        except TimeoutError:
            result = None
            outcome = result_class(False, "timeout", writes=writes and dispatch.sent is not False)
        except asyncio.CancelledError:
            if effect is not None:
                if dispatch.sent is False:
                    terminal = ResultClass.FAILED_BEFORE_EFFECT
                    self.finish(effect, terminal, publish=None if publish is None else lambda: publish(None, terminal))
                else:
                    self.recover_started(effect)
            raise
        except Exception as error:
            waiting = isinstance(error, loop.Stop) and error.kind == loop.WAITING
            if effect is not None and not waiting:
                self.recover_started(effect)
            raise
        else:
            if defer is not None and defer(result):
                return result, None
            ok, kind, explicit = describe(result)
            outcome = result_class(ok, kind, writes=writes, explicit=explicit)
        finally:
            MCP_DISPATCH_STATE.reset(dispatch_token)
            CURRENT_EFFECT_KEY.reset(token)
        if effect is not None:
            self.finish(effect, outcome, publish=None if publish is None else lambda: publish(result, outcome))
        return result, outcome
