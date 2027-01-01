from . import phone_lines, phone_pages
from .agent.history import hidden_sql
from .phone_messages import visible_member
from .protocol import invalid_params


REASONS = ("missing_artifact", "artifact_changed", "work_without_action", "artifact_unreadable",
           "missing_terminal", "child_work_incomplete", "cancelled")
UNAVAILABLE = "unavailable exchange"


def detail(task):
    item = {**phone_lines.integers(task, "task_id work_turn_id"),
            "request": (task.get("request") or "").strip(), "result": "", "files": []}
    if task.get("inform_only"):
        return item
    if task["state"] == "done":
        item["result"] = (task.get("result") or "").strip()
        for evidence in task.get("evidence", ()):
            uri = evidence.get("uri")
            if evidence.get("kind") == "artifact" and isinstance(uri, str):
                name = phone_lines.name(uri.replace("\\", "/").split("/")[-1])
                if name and name not in (".", "..") and ":" not in name:
                    item["files"].append(name)
    elif task.get("reason") in REASONS:
        item["reason"] = task["reason"]
    return item


def exchange(turn, messages, work_id):
    replies = [m["text"].strip() for m in messages if m["kind"] == "reply" and m["text"].strip()]
    answer = "\n\n".join(replies) or turn.text.strip()
    done = turn.status not in ("running", "queued", "confirm") and bool(answer)
    return detail(dict(work_turn_id=work_id, request=turn.question, result=answer, state="done" if done else "failed",
                       inform_only=turn.route in ("note", "note_read"), reason="cancelled" if turn.status == "cancelled" else None))


def side_line(app, row, item):
    if row["from_main"]:
        item.update(question="", answer="", source="main", work_turn_id=-row["id"])
        source = app._conn.execute("SELECT from_main FROM agent_side_chat WHERE id=?", (row["id"],)).fetchone()
        if source:
            item["turn_id"] = source[0]
        count = int(bool(row["question"])) + int(row["state"] == "done" and bool(row["answer"]))
        item["exchange"] = dict(state=row["state"], count=count)
    elif row.get("handoffs"):
        item["handoffs"] = [dict(phone_lines.handoff(task), source="side") for task in row["handoffs"]]


def handoff(app, task):
    if app._conn.execute(
            f"SELECT 1 FROM agent_turns t WHERE t.id IN (?,?) AND {hidden_sql('t')}",
            (task.get("source_turn_id"), task.get("work_turn_id"))).fetchone():
        raise invalid_params(UNAVAILABLE)
    return detail(task)


def private(app, member, conversation, ids):
    if not visible_member(app, member):
        raise invalid_params(UNAVAILABLE)
    app.agent.conversations.get(conversation, member)
    turns = app.agent._history.get_many(ids)
    if any(key not in turns or turns[key].lane != (member, conversation)
           or not phone_pages.in_history(app, key) for key in ids):
        raise invalid_params(UNAVAILABLE)
    for view in app.agent._turn_views([turns[key] for key in ids]):
        turn = turns[view["id"]]
        if turn.scope == "exchange":
            if "exchange" not in phone_lines.receipt(view):
                raise invalid_params(UNAVAILABLE)
            yield exchange(turn, view["messages"], turn.id)
            continue
        hands = [task for task in view.get("handoffs", ()) if not task.get("own_work")]
        if phone_lines.delegated(turn.route, turn.peer_id, member) and view["question"].strip():
            yield exchange(turn, view["messages"], turn.id)
        elif not hands:
            raise invalid_params(UNAVAILABLE)
        for task in hands:
            yield handoff(app, task)


def room(app, params, ids):
    group = app.rooms._room(params)
    thread = app.rooms._thread(group, params.get("thread_id"))
    if group["hidden"]:
        raise invalid_params(UNAVAILABLE)
    tasks = {task["task_id"]: task for task in app.background.handoff_views(room_id=group["id"], thread_id=thread)
             if not task.get("own_work")}
    for key in ids:
        if key not in tasks:
            raise invalid_params(UNAVAILABLE)
        yield handoff(app, tasks[key])


def read(app, params):
    private_chat = set(params) == {"member_id", "conversation_id", "turn_ids"}
    field = "turn_ids" if private_chat else "task_ids"
    ids = params.get(field)
    if (not private_chat and set(params) not in ({"room_id", "task_ids"}, {"room_id", "thread_id", "task_ids"})
            or not isinstance(ids, list) or not 1 <= len(ids) <= 30
            or any(type(i) is not int or not 0 < i < 2**63 for i in ids)
            or any(type(i) is not int or not (0 if k == "member_id" else 1) <= i < 2**63
                   for k, i in params.items() if k != field)):
        raise invalid_params(UNAVAILABLE)
    keys = list(dict.fromkeys(ids))
    items = (private(app, params["member_id"], params["conversation_id"], keys) if private_chat
             else room(app, params, keys))
    return {"exchanges": list(items)}
