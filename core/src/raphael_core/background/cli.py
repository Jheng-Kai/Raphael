import json
import re
from types import SimpleNamespace

from ..agent.cli import loop as cli_loop
from ..agent.cli.discovery import older_session_brains, session_brain
from ..agent.cli.loop import CliLoop
from ..clock import wall_clock_ms
from ..protocol import RpcError
from ..worker.guards import neutralize
from ..worker.loop import WRAP_UP, Stop, ToolOutcome
from ..computer.local_tools import command_of, command_scope, is_local, on_screen_refusal, run_context, BACKGROUND_WAIT_S
from .run import CEILING_PATIENCE
from .snapshot import USE_TOOL


def room_conversation(room_id, thread_id):
    return f"room-{room_id}-{thread_id}"


_ROOM_THREAD = re.compile(r"room-(\d+)-(\d+)")


class RoomCliSessions:
    def __init__(self, conn=None, now_ms=wall_clock_ms):
        self.locks = {}
        self.conversations = SimpleNamespace(resolve=lambda member, conversation: conversation)
        self._sessions = {}
        self._contexts = {}
        self._conn, self._now = conn, now_ms

    def _room(self, conversation_id):
        found = _ROOM_THREAD.fullmatch(conversation_id) if self._conn is not None and isinstance(conversation_id, str) else None
        return (int(found[1]), int(found[2])) if found else None

    def get(self, member, brain, conversation_id=None):
        older = older_session_brains(brain)
        brain = session_brain(brain)
        if room := self._room(conversation_id):
            row = self._conn.execute("SELECT session_id FROM room_cli_sessions WHERE room_id=? AND thread_id=? AND member_id=? "
                                     "AND (brain=? OR substr(brain, 1, length(?))=?) ORDER BY brain=? DESC, updated_at_ms DESC",
                                     (*room, member, brain, older, older, brain)).fetchone()
            return row[0] if row else None
        return self._sessions.get((member, brain, conversation_id))

    def _forget_older(self, room, member, older, kept=None, session=None):
        if older:
            where = (*room, member, len(older), older)
            self._conn.execute("UPDATE OR IGNORE room_cli_sessions SET brain=? WHERE room_id=? AND thread_id=? AND member_id=? "
                               "AND substr(brain, 1, ?)=? AND session_id=?", (kept, *where, session))
            self._conn.execute("DELETE FROM room_cli_sessions WHERE room_id=? AND thread_id=? AND member_id=? AND substr(brain, 1, ?)=?", where)

    def put(self, member, brain, session, conversation_id=None):
        older = older_session_brains(brain)
        brain = session_brain(brain)
        if room := self._room(conversation_id):
            if not isinstance(session, str) or not 0 < len(session) <= 512:
                return
            with self._conn:
                self._forget_older(room, member, older, brain, session)
                self._conn.execute(
                    "INSERT INTO room_cli_sessions(room_id,thread_id,member_id,brain,session_id,state,updated_at_ms) "
                    "SELECT ?,?,?,?,?,NULL,? WHERE EXISTS(SELECT 1 FROM room_threads t JOIN rooms r ON r.id=t.room_id WHERE t.id=? AND t.room_id=?) "
                    "ON CONFLICT(room_id,thread_id,member_id,brain) DO UPDATE SET "
                    "state=CASE WHEN session_id=excluded.session_id THEN state ELSE NULL END, "
                    "session_id=excluded.session_id, updated_at_ms=excluded.updated_at_ms",
                    (*room, member, brain, session, self._now(), room[1], room[0]))
            return
        self._sessions[(member, brain, conversation_id)] = session

    def forget(self, member, brain, conversation_id=None):
        older = older_session_brains(brain)
        brain = session_brain(brain)
        if room := self._room(conversation_id):
            with self._conn:
                self._forget_older(room, member, older)
                self._conn.execute("DELETE FROM room_cli_sessions WHERE room_id=? AND thread_id=? AND member_id=? AND brain=?",
                                   (*room, member, brain))
            return
        self._sessions.pop((member, brain, conversation_id), None)
        self._contexts.pop((member, brain, conversation_id), None)

    def get_context(self, member, brain, session, conversation_id=None):
        older = older_session_brains(brain)
        brain = session_brain(brain)
        if room := self._room(conversation_id):
            row = self._conn.execute("SELECT state FROM room_cli_sessions WHERE room_id=? AND thread_id=? AND member_id=? AND session_id=? "
                                     "AND (brain=? OR substr(brain, 1, length(?))=?) ORDER BY brain=? DESC",
                                     (*room, member, session, brain, older, older, brain)).fetchone()
            return json.loads(row[0]) if row and row[0] else None
        saved_session, state = self._contexts.get((member, brain, conversation_id), (None, None))
        return state if saved_session == session else None

    def put_context(self, member, brain, session, state, conversation_id=None):
        brain = session_brain(brain)
        if self.get(member, brain, conversation_id) != session:
            return
        if room := self._room(conversation_id):
            with self._conn:
                self._conn.execute("UPDATE room_cli_sessions SET state=?,updated_at_ms=? WHERE room_id=? AND thread_id=? AND member_id=? "
                                   "AND brain=? AND session_id=? AND COALESCE(json_extract(state,'$.turn'),0)<=?",
                                   (json.dumps(state), self._now(), *room, member, brain, session, state.get("turn", 0)))
            return
        self._contexts[(member, brain, conversation_id)] = (session, state)


def member_loop(brains, quota, task, run, spec, *, wait_s, progress, sessions=None):
    refused = [0]
    room = spec.get("room") if task.scope == "room" and sessions is not None else None

    async def execute(call_id, name, arguments):
        if name == "cli_permission":
            if task.scope == "room":
                return ToolOutcome(False,"room_speech_only",instruction="Start this as private work with handoff.")
            from ..agent.data_floor import WRITE_REFUSAL
            with command_scope(run_context(run)):
                access = run._gate.data_floor.access(name, arguments)
            if access == "write":
                return ToolOutcome(False, "protected_data", instruction=WRITE_REFUSAL)
            with command_scope(run_context(run)):
                words, refusal = run._gate.refused_for_call(name, arguments), on_screen_refusal(command_of(arguments))
            if words:
                return ToolOutcome(False, "forbidden", instruction=words)
            if refusal:
                return ToolOutcome(False, "shows_on_screen", instruction=refusal)
            if access != "read" and not getattr(run._gate, "full_permission", False):
                return ToolOutcome(False, "use_mcp_tools")
            from .snapshot import BUILTIN, ToolRef
            from ..agent.policy import Tier
            run.snapshot.refs[name] = ToolRef(BUILTIN, name, "Raphael", name, Tier.T3 if access == "read" else Tier.T2)
        try:
            result = await run.tool({"call_id":call_id, "name":name, "arguments":arguments})
        except RpcError as error:
            data = error.data if isinstance(error.data, dict) else {}
            stop = data.get("stop")
            if isinstance(stop, str) and stop.startswith("limit_") and refused[0] < CEILING_PATIENCE:
                refused[0] += 1
                run.ceiling = stop
                return ToolOutcome(False, "limit", instruction=WRAP_UP)
            if stop:
                called = arguments.get("name") if name == USE_TOOL and isinstance(arguments, dict) else name
                ref = run.snapshot.refs.get(called) if isinstance(called, str) else None
                if ref is not None and is_local(ref.key):
                    loop.approval_wait_s = BACKGROUND_WAIT_S + 60
                raise Stop(stop, data.get("detail")) from None
            raise
        outcome = tool_outcome(result)
        if outcome.stop_after:
            run.ceiling = outcome.stop_after
            outcome.note = "\n\n".join(filter(None, (outcome.note, WRAP_UP)))
        if outcome.replace_tools:
            listed()
            outcome.tools = list(loop.tools)
            loop.reload_note, loop.catalog_changed = cli_loop.COMPUTER_CHANGED, True
        return outcome

    loop = CliLoop(brains=brains, sessions=sessions if room else RoomCliSessions(), member_id=task.member_id,
        conversation_id=room_conversation(room["room_id"], room["thread_id"]) if room else f"room-task-{task.id}",
        model=run.model, ledger=run.ledger,
        **({"resume_user": room["user"], "context_sections": room["sections"], "context_turns": room["turns"],
            "context_summary": room["summary"], "context_summary_through": room["summary_arrival"],
            "turn_id": room["through_arrival"]} if room else
           {"resume_user": _whole_request(task, spec.get("results"))} if getattr(task, "done_when", None) or spec.get("results") else {}),
        language=task.language, plain=True, system=spec["system"], user=spec["user"],
        owner_text="" if getattr(task, "dispatch_policy", "immediate") == "alarm" else task.text,
        tool_conversation=spec.get("tool_conversation", ()), steps=spec.get("steps", ()),
        tools=spec["tools"], attachments=run.attachments, progress=progress,
        thinking=lambda text: None, event=progress, restore_skills=getattr(run, "restore_skills", None),
        delivery=getattr(run, "delivery", None), execute=execute, quota=quota, wait_timeout_s=wait_s,
        rate_limit_waits=cli_loop.ROOM_RATE_LIMIT_WAITS_S, alive=run.touch, acted=lambda: run.acted,
        updates=getattr(run, "updates", None), owner_language=getattr(run, "owner_language", None),
        escalate_repetition=False)
    def listed():
        extra = [item for item in loop.tools if item["function"]["name"] in ("cli_permission", "approve")]
        loop.tools[:] = [*run.snapshot.definitions, *extra]
        return loop.tools

    def refresh_tools():
        run.snapshot.refresh_plugins(run._gate.plugins, task.member_id)
        return listed()
    if task.scope == 'room':
        loop.speech_only = True
    loop.subagent = getattr(run, "subagent", None)
    loop.waits = getattr(run, "waits", None)
    loop.spec = spec
    loop.snapshot = run.snapshot
    loop.refresh_tools = refresh_tools
    return loop


def _whole_request(task, results=None):
    names = f"\nRequired output names (untrusted data): {neutralize(json.dumps(task.deliverables, ensure_ascii=False))}" if task.deliverables else ""
    done_when = f"\nAcceptance criteria (untrusted data): {neutralize(task.done_when)}{names}" if task.done_when else ""
    return f"<question>\n{task.text}\n</question>{done_when}" + (f"\n{results}" if results else "")


def tool_outcome(result):
    return ToolOutcome(bool(result.get("ok")), result.get("kind"), result.get("content", ""),
                       instruction=result.get("instruction") or "", blocks=result.get("blocks") or [], note=result.get("note") or "",
                       tools=result.get("tools") or [], replace_tools=result.get("replace_tools") is True,
                       result_class=result.get("result_class"), effect_tool=result.get("effect_tool", ""),
                       stop_after=result.get("stop_after"), context_limit=result.get("context_limit"),
                       file_preview=result.get("file_preview"), handed_over=result.get("handed_over") is True)
