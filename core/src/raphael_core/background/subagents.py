import json
import re
from types import SimpleNamespace

from ..agent.actions import sentence
from ..agent.attribution import performer
from ..agent.public_events import COMPACTED_EVENT
from ..agent.steps import Step, step_view
from ..brain.model_ref import cli_name, short_name
from ..protocol import RpcError, invalid_params
from ..services.attachment_store import ID, task_scope

_FILE = re.compile(r"(?:attachment:|attachments/)(" + ID.pattern + ")")


def summary(task, paused):
    model = task.model_ref or ""
    return {
        "task_id": task.id, "source_turn_id": task.source_turn_id, "member_id": task.member_id,
        "created_at_ms": task.created_at_ms, "state": task.state, "reason": task.reason,
        "model": model, "model_name": cli_name(model) or short_name(model) if model else "",
        "waiting_owner": int(task.id in paused and paused[task.id].answer is None),
    }


def views(service, turn_ids):
    ids = sorted(set(turn_ids))
    found = {}
    for start in range(0, len(ids), 500):
        chunk = ids[start:start + 500]
        rows = service._metrics_conn.execute(
            "SELECT id, source_turn_id, member_id, created_at_ms, state, reason, model_ref FROM worker_tasks "
            f"WHERE mode='delegate' AND source_turn_id IN ({','.join('?' for _ in chunk)}) ORDER BY id", chunk)
        for row in rows:
            task = SimpleNamespace(**dict(row))
            found.setdefault(task.source_turn_id, []).append(summary(task, service._paused))
    return found


def record(service, task, kind, text):
    if task.id in service._discarded or not text.strip() or text == COMPACTED_EVENT:
        return
    current = service._store.get(task.id)
    run = service._runs.get(task.id)
    if (not current or not current.source_turn_id or current.state != "running" or current.generation != task.generation
            or not run or run.generation != task.generation or run.cancelled or run.routine_denials):
        return
    service._store.add_step(task.id, kind=kind, outcome="ok", detail=text)
    service._changed(task.id, current.state)


def transcript(steps, report, language):
    rows = []
    for step in steps:
        if step.kind in ("reply", "progress"):
            if rows and rows[-1].get("text") == step.detail:
                continue
            rows.append({"kind": step.kind, "text": step.detail})
        elif step.kind != "model" and step.outcome != "cancelled":
            view = step_view(step)
            del view["detail"]
            if step.outcome == "in_progress":
                view["present"] = sentence(step.tool, {}, language, server=step.server)[0]
            rows.append(view)
    if rows and rows[-1].get("text") == report:
        rows.pop()
    return rows


def linked_files(store, task_id, texts):
    if not store or store.conn is None:
        return []
    files = []
    for key in dict.fromkeys(key for text in texts for key in _FILE.findall(text)):
        try:
            store.owned_path(key, task_scope(task_id))
            file, = store.select([key])
        except (RpcError, OSError, ValueError):
            continue
        files.append({"id": key, "name": file["name"]})
    return files


_NATIVE = {"commandExecution": "local_exec", "webSearch": "web_search", "fileChange": "edit_file"}


def native(service, turn, key):
    if not isinstance(key, str) or not key:
        raise invalid_params("Expected a subagent key")
    events = service._metrics_conn.execute(
        "SELECT text,at_ms FROM agent_messages WHERE turn_id=? AND kind='event' AND text LIKE ? ORDER BY seq",
        (turn.id, '{"type": "subagent%'))
    head = None
    rows, tools = [], {}
    for text, at in events:
        item = json.loads(text)
        if item.get("key") != key:
            continue
        if item["type"] == "subagent":
            if item.get("member_id", performer(turn)) != performer(turn):
                raise invalid_params("Wrong member")
            if not head:
                head = {**item, "created_at_ms": at}
            head["state"] = item["state"]
        elif head and item["type"] == "subagent_item":
            if item["kind"] == "tool":
                index = tools.setdefault(item["item"], len(rows))
                tool = _NATIVE.get(item["tool"], item["tool"].rsplit("__", 1)[-1])
                step = Step("tool", tool, "Raphael" if tool == "find_tools" else None, item["outcome"], 0, at_ms=at)
                if index == len(rows):
                    rows.append(step)
                else:
                    rows[index] = step
            else:
                rows.append(Step("reply", "", None, "ok", 0, detail=item["text"], at_ms=at))
    if not head:
        raise invalid_params("No such subagent in this turn")
    if turn.status not in ("running", "confirm") and head["state"] == "running":
        head["state"] = "interrupted"
    last = next((i for i in reversed(range(len(rows))) if rows[i].kind == "reply"), None)
    report = rows.pop(last).detail if last is not None and head["state"] == "done" else ""
    return {**head, "source_turn_id": turn.id, "member_id": performer(turn), "waiting_owner": 0,
            "goal": "", "context": "", "steps": transcript(rows, "", head.get("language", "en")), "report": report, "files": []}


async def conversation(service, params):
    keys = ("conversation_id", "turn_id") if "key" in params else ("conversation_id", "turn_id", "task_id")
    if any(type(params.get(key)) is not int or not 0 < params[key] < 2**63 for key in keys):
        raise invalid_params("Expected a conversation, turn and subagent")
    turn = service._history.get(params["turn_id"])
    if not turn or turn.scope != "private" or turn.status == "withdrawn" or turn.conversation_id != params["conversation_id"]:
        raise invalid_params("No such subagent in this conversation")
    if "key" in params:
        if "task_id" in params:
            raise invalid_params("Expected only one subagent")
        return native(service, turn, params["key"])
    task = service._store.get(params["task_id"])
    if (not task or task.mode != "delegate" or task.scope != "private" or task.source_turn_id != turn.id
            or performer(turn) != task.member_id or task.session_id != turn.session_id):
        raise invalid_params("No such subagent in this conversation")
    report = task.full_report if task.state == "done" else ""
    steps = transcript(service._store.steps(task.id), report, task.language)
    texts = [task.text, task.done_when, report, *(row["text"] for row in steps if "text" in row)]
    return {**summary(task, service._paused), "goal": task.text, "context": task.done_when,
            "steps": steps, "report": report, "files": linked_files(service._attachment_store, task.id, texts)}
