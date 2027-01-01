import asyncio
import base64

from .agent.history import hidden_sql
from .agent.pages import is_report
from .members.library import delivered_path
from .phone_messages import side_lines, visible_member
from .phone_views import pick
from .protocol import RpcError, invalid_params
from .services.attachment_store import room_scope
from .services.generated_media import SENT


def private_file(app, key):
    owner = app._conn.execute(
        "SELECT a.scope, t.id FROM attachment_owners a JOIN agent_turns t "
        "ON a.scope='conversation:' || t.conversation_id OR a.scope='turn:' || t.id "
        "OR a.scope IN (SELECT 'task:' || id FROM worker_tasks WHERE turn_id=t.id) "
        "OR EXISTS (SELECT 1 FROM attachment_shares s WHERE s.id=a.id "
        "AND s.scope IN ('turn:' || t.id, 'conversation:' || t.conversation_id)) "
        "WHERE a.id=? AND a.scope<>'upload' AND a.result_call IS NULL AND t.scope='private' AND t.source NOT IN ('panel','side') "
        f"AND NOT {hidden_sql('t')} AND (EXISTS (SELECT 1 FROM json_each(t.attachments) WHERE value ->> '$.id'=a.id) "
        "OR EXISTS (SELECT 1 FROM agent_messages m WHERE m.turn_id=t.id AND m.kind='media' "
        f"AND {SENT} AND json_extract(CASE WHEN json_valid(m.text) THEN m.text END,'$.attachment.id')=a.id)) LIMIT 1",
        (key,),
    ).fetchone()
    if owner is None:
        raise invalid_params("unavailable attachment")
    return app.attachment_store.owned_path(key, owner[0], turn_id=owner[1])


def room_file(app, key):
    rows = app._conn.execute(
        "SELECT m.* FROM room_messages m JOIN rooms r ON r.id=m.room_id "
        "JOIN room_threads h ON h.room_id=r.id AND h.id=m.thread_id "
        "JOIN attachment_owners a ON a.id=? AND a.result_call IS NULL AND a.scope<>'upload' "
        "WHERE EXISTS (SELECT 1 FROM json_each(m.attachments) WHERE value ->> '$.id'=a.id)", (key,))
    for row in rows:
        if app.rooms._message(row)["status"] != "done":
            continue
        try:
            return app.attachment_store.owned_path(key, room_scope(row["room_id"], row["thread_id"]))
        except RpcError:
            continue
    raise invalid_params("unavailable attachment")


def side_turns(app, params):
    chat = params.get("chat_id")
    scope = params.get("member_id"), params.get("conversation_id")
    if (not visible_member(app, scope[0]) or type(scope[1]) is not int or not isinstance(chat, str) or not chat
            or app.agent.conversations.get(scope[1], scope[0])["task"]):
        raise invalid_params("unavailable side chat")
    for row in app.agent.side_chats._messages(scope, chat):
        view = row.get("turn")
        if not view or row.get("from_main") or view.get("source") != "panel":
            continue
        turn = app.agent.turn(view["id"])
        if turn and turn.lane == (*scope, chat) and app.agent.side_chats.owns(turn):
            yield row, turn


def side_file(app, key, params):
    chat = params["chat_id"]
    if "offset" not in params:
        raise invalid_params("unavailable attachment")
    for row, turn in side_turns(app, params):
        delivered = [*row.get("attachments", ())]
        if row["state"] == "done":
            delivered.extend(line["attachment"] for line in side_lines(row["turn"]) if "attachment" in line)
        if any(file.get("id") == key for file in delivered):
            return app.attachment_store.owned_path(key, f"side:{chat}", turn_id=turn.id)
    raise invalid_params("unavailable attachment")


async def download(app, method, params):
    key = params["id"]
    if "chat_id" in params:
        path = side_file(app, key, params)
    else:
        try:
            path = private_file(app, key)
        except RpcError:
            path = room_file(app, key)
    meta = app.attachment_store._metadata(path)
    size = path.stat().st_size
    if method == "attachments.info":
        return {"stored_id": key, "name": meta.get("name") or key, "mime": meta["mime"], "size": size}
    if "offset" not in params:
        return await app.call(method, params)
    return await read_range(path, meta["mime"], params)


async def read_range(path, mime, params):
    size = path.stat().st_size
    offset, length = params["offset"], params["length"]
    if type(offset) is not int or not 0 <= offset <= size or type(length) is not int or length <= 0:
        raise invalid_params("invalid attachment range")

    def read():
        with path.open("rb") as source:
            source.seek(offset)
            data = source.read(min(length, size - offset, 8 * 1024 * 1024))
        return {"size": size, "offset": offset, "mime": mime, "data": base64.b64encode(data).decode("ascii")}

    return await asyncio.to_thread(read)


def page_entry(app, item):
    page = app.agent.pages.store.get(item["id"])
    if not page or page["source"] != "html":
        return None
    return dict(pick(item, "id name kind at_ms turn_id conversation_id"),
                page={"id": page["id"], "rev": page["rev"], "kind": "report" if is_report(page) else "page"})


def delivered_files(app, member_id, identifier=None, matches=None, *, pages=False):
    paths = {}
    snapshot = app.members._library_snapshot({"member_id": member_id}, paths, complete=True)
    for item in snapshot["files"]:
        key = item["id"]
        if identifier is not None and identifier != key or matches and not matches(item["name"]):
            continue
        if not app._conn.execute(
                "SELECT 1 FROM agent_turns t WHERE t.id=? AND t.scope='private' "
                f"AND t.source NOT IN ('side','panel') AND NOT {hidden_sql('t')}", (item["turn_id"],)).fetchone():
            continue
        if item.get("open", {}).get("method") == "pages.open":
            if pages and (entry := page_entry(app, item)):
                yield entry, None
            continue
        try:
            if "attachment_id" in item:
                path = private_file(app, item["attachment_id"])
                mime = app.attachment_store._metadata(path)["mime"]
            else:
                path = delivered_path(app._conn, paths, key)
                mime = item["mime"]
            yield dict(pick(item, "id name kind at_ms turn_id conversation_id"), size=path.stat().st_size, mime=mime), path
        except (OSError, RpcError, ValueError):
            continue


async def library(app, params):
    rows = delivered_files(app, params["member_id"], params.get("id"), pages=params.get("pages") is True)
    if "id" in params:
        for item, path in rows:
            return await read_range(path, item["mime"], params)
        raise invalid_params("unavailable file")
    offset, limit = params.get("offset", 0), params.get("limit", 12)
    files = []
    for index, (item, _) in enumerate(rows):
        if index < offset:
            continue
        if len(files) == limit:
            return {"files": files, "has_more": True, "next_offset": index}
        files.append(item)
    return {"files": files, "has_more": False}
