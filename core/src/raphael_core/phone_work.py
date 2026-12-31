import re

from . import phone_lines
from .agent.history import hidden_sql
from .agent.phone_questions import contains_secret
from .brain.model_ref import CODEX_ONLY_EFFORTS, EFFORTS, short_name
from .phone_messages import stamp, visible_member
from .phone_models import display_name
from .phone_views import pick, step_view
from .protocol import invalid_params


def reference(turn_id, session_id, kind, key):
    return stamp(turn_id, f"{session_id}:{kind}:{key}")


def tracked(messages, member):
    native = {}
    for event in messages:
        if event["kind"] != "event" or '"subagent"' not in event["text"]:
            continue
        data = phone_lines.record(event)
        key, name = data.get("key"), phone_lines.name(data.get("name"))
        if (data.get("type") == "subagent" and isinstance(key, str) and key and name
                and type(data.get("member_id")) is int and data["member_id"] == member
                and data.get("state") in ("running", "done", "failed", "interrupted")):
            native.setdefault(key, (event["at_ms"], name))
    return native


def describe(turn, result):
    if not result.get("delegates") or turn.get("scope") != "private" or not turn.get("session_id"):
        return
    native = tracked(turn["messages"], turn["member_id"])
    for item in result["delegates"]:
        if "task_id" in item:
            item["work_ref"] = reference(turn["id"], turn["session_id"], "task_id", item["task_id"])
            continue
        identity = item.get("created_at_ms"), item.get("name")
        found = [key for key, pair in native.items() if pair == identity]
        if found:
            key = found[0]
            native.pop(key)
            item["work_ref"] = reference(turn["id"], turn["session_id"], "key", key)


def target(app, params):
    member, conversation, key = (params.get(k) for k in ("member_id", "conversation_id", "turn_id"))
    token = params.get("work_ref")
    if (set(params) != {"member_id", "conversation_id", "turn_id", "work_ref"}
            or not isinstance(token, str) or not re.fullmatch(r"[a-f0-9]{64}", token)
            or any(type(i) is not int or i < 0 or i >= 2**63 for i in (member, conversation, key))
            or not visible_member(app, member) or not conversation or not key):
        raise invalid_params("no subagent")
    turn = app.agent.turn(key)
    if (not turn or not turn.owner_chat or turn.scope != "private" or turn.source in ("panel", "side")
            or turn.member_id != member or turn.conversation_id != conversation
            or not app._conn.execute(f"SELECT 1 FROM agent_turns t WHERE t.id=? AND NOT {hidden_sql('t')}", (key,)).fetchone()
            or app.agent.conversations.get(conversation, member)["task"]):
        raise invalid_params("no subagent")
    rows = app._conn.execute("SELECT id FROM worker_tasks WHERE source_turn_id=? AND mode='delegate' "
                             "AND scope='private' AND member_id=? AND session_id=?", (key, member, turn.session_id))
    for row in rows:
        if reference(key, turn.session_id, "task_id", row[0]) == token:
            return turn, {"task_id": row[0]}
    for name in tracked(app.agent._history.messages([key]).get(key, []), member):
        if reference(key, turn.session_id, "key", name) == token:
            return turn, {"key": name}
    raise invalid_params("no subagent")


def words(value):
    return value if isinstance(value, str) and not contains_secret(value) else ""


def visible_steps(app, steps):
    for step in steps:
        if step.get("kind") in ("progress", "reply") and "text" in step:
            if text := words(step["text"]):
                yield {"kind": step["kind"], "text": text}
            continue
        if "outcome" not in step or not (view := step_view(step, app.agent._gate)):
            continue
        if not all(phone_lines.name(v) for v in view.get("params", {}).values()):
            continue
        row = pick(view, "title_key params at_ms outcome reason_key")
        if row.get("outcome") in ("ok", "error", "denied", "in_progress"):
            yield row


async def read(app, params):
    turn, selected = target(app, params)
    detail = await app.call("agent.history.subagent", dict(conversation_id=turn.conversation_id,
                                                          turn_id=turn.id, **selected))
    current, checked = target(app, params)
    if (turn.session_id != current.session_id or selected != checked or detail.get("member_id") != turn.member_id
            or detail.get("source_turn_id") != turn.id or any(detail.get(k) != v for k, v in selected.items())):
        raise invalid_params("no subagent")
    state = phone_lines.task_state(detail)
    result = dict(params, state=state, waiting_owner=int(bool(detail.get("waiting_owner"))),
                  steps=list(visible_steps(app, detail.get("steps", ()))))
    for key in ("goal", "context", "report"):
        if key == "report" and state != "done":
            continue
        if text := words(detail.get(key)):
            result[key] = text
    if detail.get("reason") in ("limit_time", "timeout", "restart", "shutdown", "cancelled", "missing_terminal"):
        result["end"] = detail["reason"]
    ref, _, effort = (detail.get("model") or "").partition("?effort=")
    if ref and (name := phone_lines.name(detail.get("model_name") or short_name(ref))):
        result["model_name"] = display_name(name, ref)
        if effort and effort in (*EFFORTS, *CODEX_ONLY_EFFORTS, "persistent"):
            result["effort"] = effort
    return result
