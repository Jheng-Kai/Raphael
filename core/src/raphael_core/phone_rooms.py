from .phone_search import around
from .phone_views import pick, turn_view, waiting_permissions


def room_view(room):
    return dict(pick(room, "id name member_ids membership_state preview preview_member_id last_at unread unread_kind waiting"),
                is_team=bool(room["is_team"]))


def listed_room(room, root_thread_id):
    flags = {key: bool(room[key]) for key in ("pinned", "hidden") if key in room}
    return dict(room_view(room), root_thread_id=root_thread_id, **flags, **pick(room, "read_message_id first_unread_id"))


def message_view(app, row, approvals):
    message = pick(row, "id arrival_id room_id thread_id member_id text created status reactions reply_count reply_thread_id")
    message["attachments"] = [pick(item, "id name mime size") for item in row["attachments"]]
    if "member_reactions" in row:
        message["member_reactions"] = [pick(item, "emoji member_id name") for item in row["member_reactions"]]
    if ref := row.get("reply_reference"):
        message["reply_reference"] = pick(ref, "message_id author_member_id unavailable")
        if ref.get("passage"):
            message["reply_reference"]["passage"] = pick(ref["passage"], "author text")
    if turn := row.get("turn"):
        view = turn_view(turn, app.agent._gate, app.agent._confirmations.pending, approvals)
        message.update(pick(view, "permissions drafts owner_questions cards steps failure"))
    return message


async def rooms(app, method, params):
    if method == "rooms.messages" and "around_id" in params:
        params = around(app, params)
    reply = await app.rooms._messages(params, page_size=101) if method == "rooms.messages" else await app.call(method, params)
    if method == "rooms.list":
        return {"rooms": [listed_room(room, app.rooms._thread(room)) for room in reply["rooms"]]}
    if method in ("rooms.create", "rooms.update"):
        return {"room": room_view(reply["room"])}
    if method == "rooms.messages":
        approvals = waiting_permissions(app)
        page = {"parent": message_view(app, reply["parent"], approvals) if reply["parent"] else None,
                "oldest": len(reply["messages"]) <= 100,
                "messages": [message_view(app, row, approvals) for row in reply["messages"][-100:]]}
        if exchange := reply.get("exchange"):
            page["exchange"] = pick(exchange, "origin_message_id state")
        return page
    return pick(reply, {"rooms.stop": "stopped", "rooms.react": "ok", "rooms.thread_open": "thread_id",
                        "rooms.send": "message_id duplicate"}[method])
