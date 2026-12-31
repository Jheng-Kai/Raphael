from . import phone_lines, phone_reports
from .phone_search import around
from .phone_work import words
from .protocol import invalid_params
from .phone_views import pick, turn_view, waiting_permissions


BLOCKED = frozenset("owner cost revoked restart worker source_unavailable cli_rate_limited cli_quota cli_login cli_missing "
                    "cli_busy cli_error no_reply stalled rate_limit usage_limit cli_context_overflow context_overflow "
                    "cli_safety_filter safety_filter".split())


def handoff_view(app, task, *, report=False):
    row = phone_lines.handoff(task)
    if report:
        row = pick(row, "task_id member_id member_name state work_turn_id waiting_owner")
    else:
        row.update(phone_lines.integers(task, "after_room_message_id"))
        if task.get("own_work") is True:
            row["own_work"] = True
    if ((report or row.get("own_work")) and row.get("work_turn_id") and (turn := app.agent.turn(row["work_turn_id"]))
            and turn.scope == "private" and turn.source not in ("panel", "side") and turn.member_id == row["member_id"]
            and turn.conversation_id and turn.conversation_id == task.get("conversation_id")):
        row["conversation_id"] = turn.conversation_id
    return row


def blocked_view(intent):
    row = phone_lines.named(intent, "recipient_name", "id origin_message_id recipient_id")
    return {**row, "state": "blocked", "reason": intent["reason"] if intent.get("reason") in BLOCKED else "worker"}


def room_view(room):
    return dict(pick(room, "id name member_ids membership_state preview preview_member_id last_at unread unread_kind waiting"),
                is_team=bool(room["is_team"]))


def directory(room):
    ids = {str(key) for key in room["member_ids"]}
    roles = {key: role for key, role in room["roles"].items()
             if key in ids and role in ("moderator", "pro", "con", "participant")}
    responder = room["default_responder"]
    return dict(room_view(room), roles=roles, pinned=bool(room["pinned"]), hidden=bool(room["hidden"]),
                default_responder=responder if responder == "everyone" or responder in {f"member:{i}" for i in ids} else "auto",
                **phone_lines.integers(room, "group_id"))


def room_board(reply):
    rows = []
    for task in reply.get("board", ()):
        if type(task.get("member_id")) is not int:
            continue
        row = phone_lines.named(task, "member_name", "member_id waiting_owner")
        row.update(state=phone_lines.task_state(task), title=words(task.get("title")))
        rows.append(row)
    decisions = [text for entry in reply.get("decisions", ()) if (text := words(entry.get("text")))]
    return {"work": rows, "decisions": decisions, "count": len(reply.get("handoffs", ()))}


def validate(method, params):
    if method == "rooms.create":
        if (set(params) - {"request_id", "name", "member_ids", "group_id", "default_responder"}
                or "group_id" in params and type(params["group_id"]) is not int):
            raise invalid_params("unexpected group fields")
    elif method == "rooms.update":
        fields = set(params) - {"room_id"}
        if not (fields and fields <= {"name", "member_ids", "default_responder"}
                or fields in ({"roles"}, {"hidden"}, {"pinned"})
                or fields == {"unread"} and params.get("unread") is True
                or fields <= {"read", "read_through"} and params.get("read") is True):
            raise invalid_params("unexpected group fields")


def message_view(app, row, approvals):
    message = pick(row, "id arrival_id room_id thread_id member_id text created status reactions reply_count reply_thread_id")
    message["attachments"] = [pick(item, "id name mime size") for item in row["attachments"]]
    if row.get("origin_message_id") is not None:
        message.update(phone_lines.integers(row, "origin_message_id"))
    if row.get("kind") == "wrapup":
        message["kind"] = "wrapup"
    if row.get("kind") == "report" and row.get("report"):
        message["report"] = handoff_view(app, row["report"], report=True)
        if files := [file for file, _ in phone_reports.deliveries(row)]:
            message["report"]["files"] = files
    if "member_reactions" in row:
        message["member_reactions"] = [pick(item, "emoji member_id name") for item in row["member_reactions"]]
    if ref := row.get("reply_reference"):
        message["reply_reference"] = pick(ref, "message_id author_member_id unavailable")
        if ref.get("passage"):
            message["reply_reference"]["passage"] = pick(ref["passage"], "author text")
    if turn := row.get("turn"):
        view = turn_view(turn, app.agent._gate, app.agent._confirmations.pending, approvals)
        message.update(pick(view, "permissions drafts owner_questions cards steps failure waiting_at_card"))
        if row["member_id"] is not None and row["status"] in ("running", "done"):
            if row["status"] == "running":
                progress = [item["text"] for item in view["messages"] if item["kind"] == "progress"]
                if progress and (words := phone_lines.name(progress[-1])):
                    message["progress"] = words
            if replies := [item["text"] for item in view["messages"] if item["kind"] == "reply"]:
                message["replies"] = replies
            if media := [item for item in view["messages"] if item["kind"] == "media"]:
                message["media"] = media
    return message


def page_view(app, reply, approvals):
    page = {"parent": message_view(app, reply["parent"], approvals) if reply.get("parent") else None,
            "oldest": len(reply["messages"]) <= 100,
            "messages": [message_view(app, row, approvals) for row in reply["messages"][-100:]]}
    if exchange := reply.get("exchange"):
        page["exchange"] = pick(exchange, "origin_message_id state")
        if blocked := [blocked_view(row) for row in exchange.get("reply_intents", ()) if row["state"] == "blocked"]:
            page["exchange"]["reply_intents"] = blocked
    if reply.get("handoffs"):
        page["handoffs"] = [handoff_view(app, task) for task in reply["handoffs"]]
    if reply.get("board") or reply.get("decisions"):
        page["board"] = room_board(reply)
    return page


async def rooms(app, method, params):
    validate(method, params)
    if method == "rooms.messages" and "around_id" in params:
        params = around(app, params)
    reply = await app.rooms._messages(params, page_size=101) if method == "rooms.messages" else await app.call(method, params)
    if method == "rooms.list":
        return {"rooms": [dict(directory(room), root_thread_id=app.rooms._thread(room),
                               **pick(room, "read_message_id first_unread_id")) for room in reply["rooms"]]}
    if method in ("rooms.create", "rooms.update"):
        return {"room": room_view(reply["room"])}
    if method == "rooms.messages":
        return page_view(app, reply, waiting_permissions(app))
    return pick(reply, {"rooms.stop": "stopped", "rooms.react": "ok", "rooms.thread_open": "thread_id",
                        "rooms.send": "message_id duplicate"}[method])
