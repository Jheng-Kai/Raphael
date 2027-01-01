import hashlib
import json
import re

from . import phone_lines
from .agent import interruption
from .agent.history import hidden_sql
from .agent.phone_questions import contains_secret
from .agent.side_place import SidePlace, panel_id
from .phone_views import message_view, page_cards, pick
from .protocol import invalid_params
from .services.attachment_store import turn_scope


METHODS = ("messages.control", "messages.revise", "messages.suggest")
FEATURES = [*METHODS, "side.attachments", "mentions.apps", "composer.history", "agent.history.subagent", "rooms.options", "rooms.board", "rooms.report_file",
            "usage.allowances", "members.set_fast", "pages.read", "exchanges.read", "secrets.save"]
OWNERS = ("app", "phone", "voice", "continuation")
UNAVAILABLE = "message unavailable"


def stamp(turn_id, session):
    return hashlib.sha256(f"{turn_id}:{session}".encode()).hexdigest()


def reference(row, *, side=False):
    if (not row.get("session_id") or not row.get("id") or row.get("setup")
            or row.get("route") in ("greeting", "exchange", "worker", "delegate")
            or not side and (row.get("scope") != "private" or row.get("source") not in OWNERS)):
        return {}
    return {"revision": stamp(row["id"], row["session_id"])}


def side_lines(view):
    for message in phone_lines.sent_messages(view):
        if message.get("kind") not in ("reply", "media", "event"):
            continue
        line = message_view(message, view["route"])
        if line and (line["kind"] in ("reply", "media") or "next_step" in line):
            yield pick(line, "kind seq at_ms text attachment media next_step open_computer title_key")


def side_versions(agent, view, chat):
    turn = agent.turn(view["id"])
    if not turn or turn.chat_id != chat or not agent.side_chats.owns(turn):
        return {}
    count = agent._history.version_counts([turn.id]).get(turn.id, 1)
    if count < 2:
        return {}
    previous = []
    for number in range(1, count):
        old = agent._history.version_view(turn, number, count, agent.pages.store.shown_in([turn.id], number).get(turn.id, ()))
        if (not old or old["source"] != "panel" or panel_id(old["session_id"]) != chat
                or old["route"] == "exchange"):
            continue
        item = pick(old, "version created_at_ms question status quote")
        item["attachments"] = [pick(file, "id name mime size") for file in old["attachments"]]
        if old["status"] == "done":
            item.update(text=old["text"], messages=list(side_lines(old)))
        if cards := page_cards(old):
            item["cards"] = cards
        previous.append(item)
    return {"version": count, "versions": count, "previous": previous} if previous else {}


def last_owner(app, turn):
    if turn.chat_id:
        row = app._conn.execute(
            "SELECT t.id FROM agent_side_chat s JOIN agent_turns t ON s.turn_id=t.id "
            "WHERE t.member_id=? AND t.conversation_id=? AND s.chat_id=? AND s.from_main=0 "
            "AND t.source='panel' AND t.status<>'withdrawn' ORDER BY s.id DESC LIMIT 1",
            (turn.member_id, turn.conversation_id, turn.chat_id)).fetchone()
    else:
        row = app._conn.execute(
            "SELECT t.id FROM agent_turns t WHERE t.scope='private' AND t.member_id=? AND t.conversation_id=? "
            "AND t.source IN ('app','phone','voice','continuation') AND t.route NOT IN ('greeting','exchange','worker','delegate') "
            f"AND NOT {hidden_sql('t')} AND (trim(t.question)<>'' OR t.attachments<>'[]' OR t.source='continuation') "
            "ORDER BY COALESCE((SELECT json_extract(payload_json,'$.read_id') FROM agent_inbox WHERE turn_id=t.id),t.id) DESC,t.id DESC LIMIT 1",
            (turn.member_id, turn.conversation_id)).fetchone()
    return row is not None and row[0] == turn.id


def visible_member(app, member):
    return type(member) is int and (member == 0 or app._conn.execute(
        "SELECT 1 FROM members WHERE id=? AND hidden=0", (member,)).fetchone() is not None)


def target(app, params):
    member = params.get("member_id")
    conversation = params.get("conversation_id")
    key, chat = params.get("turn_id"), params.get("chat_id")
    if (not visible_member(app, member) or type(key) is not int or type(conversation) is not int
            or chat is not None and (not isinstance(chat, str) or not re.fullmatch("[a-f0-9]{32}", chat))):
        raise invalid_params(UNAVAILABLE)
    agent = app.agent
    if agent.conversations.get(conversation, member)["task"]:
        raise invalid_params(UNAVAILABLE)
    turn = agent.turn(key)
    if (not turn or turn.status == "withdrawn" or not turn.session_id
            or turn.member_id != member or turn.conversation_id != conversation or turn.chat_id != chat
            or stamp(key, turn.session_id) != params.get("revision")
            or turn.route in ("greeting", "exchange", "worker", "delegate")
            or not turn.in_chat):
        raise invalid_params(UNAVAILABLE)
    if chat:
        if not agent.side_chats.owns(turn) or not app._conn.execute(
                "SELECT 1 FROM agent_side_chat WHERE turn_id=? AND chat_id=? AND member_id=? AND conversation_id=? AND from_main=0",
                (key, chat, member, conversation)).fetchone():
            raise invalid_params(UNAVAILABLE)
    elif (turn.scope != "private" or turn.source not in OWNERS or not app._conn.execute(
            f"SELECT 1 FROM agent_turns t WHERE id=? AND NOT {hidden_sql('t')}", (key,)).fetchone()):
        raise invalid_params(UNAVAILABLE)
    return turn


def exact(params, extra):
    if set(params) - {"member_id", "conversation_id", "chat_id", "turn_id", "revision", *extra}:
        raise invalid_params(UNAVAILABLE)


def queued(agent, turn):
    row = agent._inbox.get(turn.id)
    return row is not None and row["state"] in ("queued", "steering")


async def control(app, params):
    exact(params, ["action"])
    turn = target(app, params)
    action, agent = params.get("action"), app.agent
    args = dict(turn_id=turn.id, member_id=turn.member_id, session_id=turn.session_id)
    waiting = queued(agent, turn)
    inbox = agent._inbox.get(turn.id)
    active = waiting or turn.status in ("running", "confirm") or (turn.status == "queued" and inbox and inbox["state"] == "started")
    if action == "send_now" and waiting:
        result = await app.call("agent.history.send_now", args)
        return {"sent": result["sent"]}
    if action == "take_back" and active:
        result = await app.call("agent.history.retract", args)
        return {"taken": bool(result.get("deleted")), "read": bool(result.get("read"))}
    if action == "stop" and active:
        result = await app.call("agent.history.stop", args)
        return {"stopped": result["stopped"], "returned": [item["turn_id"] for item in result.get("returned", ())
                                                            if type(item.get("turn_id")) is int]}
    raise invalid_params(UNAVAILABLE)


async def revise(app, params, peer):
    action = params.get("action")
    exact(params, ["action", "request_id"] + (["text", "keep"] if action == "edit" else []))
    request = params.get("request_id")
    if (action not in ("edit", "regenerate", "continue") or not isinstance(request, str)
            or not re.fullmatch("[a-zA-Z0-9_-]{1,128}", request)):
        raise invalid_params(UNAVAILABLE)
    agent = app.agent
    identity = json.dumps([peer, request, params.get("revision"), params.get("member_id"), params.get("conversation_id"),
                           params.get("chat_id"), params.get("turn_id")], separators=(",", ":"))
    identifier = hashlib.sha256(identity.encode()).hexdigest()
    chat = params.get("chat_id")
    session = f"panel:{chat}:{identifier}" if chat else "phone-" + identifier[:56]
    if again := agent.redelivered(session + "#" + identifier):
        return {"turn_id": again["turn_id"], "redelivered": True}
    turn = target(app, params)
    if (not last_owner(app, turn) or queued(agent, turn)
            or action == "regenerate" and turn.status in ("running", "confirm")):
        raise invalid_params(UNAVAILABLE)
    place = replacing = resumption = None
    if action == "continue":
        if not interruption.can_continue(turn):
            raise invalid_params(UNAVAILABLE)
        text, quote, files, resumption = await agent._continued(turn.id, turn.member_id, turn.conversation_id, chat)
        target(app, params)
    else:
        if turn.source == "continuation" or not (turn.question.strip() or turn.attachments):
            raise invalid_params(UNAVAILABLE)
        place, replacing = agent._replaced(turn.id, turn.member_id, turn.conversation_id, chat)
        text, quote = params.get("text") if action == "edit" else turn.question, turn.quote
        items = turn.attachments or []
        keep = params.get("keep", list(range(len(items))))
        if (not isinstance(text, str) or len(text) > (16000 if chat else 100000)
                or not isinstance(keep, list) or len(keep) > 20
                or not all(type(i) is int and 0 <= i < len(items) for i in keep)
                or keep != sorted(set(keep)) or not (text.strip() or keep)):
            raise invalid_params(UNAVAILABLE)
        files = [app.attachment_store.resolve_owned(
            {"stored_id": items[i]["id"], "name": items[i]["name"]}, turn_scope(turn), turn_id=turn.id) for i in keep]
    result = await agent.ask(session, text, agent._owner_language() or "en", "phone", attachments=files,
                             member_id=turn.member_id, conversation_id=turn.conversation_id, quote=quote,
                             place=place, replacing_session=replacing, resumption=resumption, channel_message=identifier,
                             side=SidePlace(chat=chat, conversation_id=turn.conversation_id, edited=place is not None) if chat else None)
    return {"turn_id": result["turn_id"], "redelivered": bool(result.get("redelivered"))}


async def suggest(app, params):
    exact(params, [])
    turn = target(app, params)
    if turn.status != "done" or not app.agent._prediction_eligible(turn):
        return {"text": ""}
    answer = await app.call("agent.predict_next", {"turn_id": turn.id})
    text = answer.get("text")
    return {"text": text if isinstance(text, str) and len(text) <= 80 and len(text.splitlines()) == 1
            and not contains_secret(text) and app.agent.turn(turn.id) == turn else ""}


async def call(app, method, params, peer):
    if method == "messages.control":
        return await control(app, params)
    if method == "messages.revise":
        return await revise(app, params, peer)
    if method == "messages.suggest":
        return await suggest(app, params)
    raise invalid_params(UNAVAILABLE)


def sent(app, params):
    member, room = params.get("member_id"), params.get("room_id")
    if set(params) == {"member_id"} and visible_member(app, member):
        rows = app._conn.execute(
            "SELECT t.question FROM agent_turns t JOIN conversations c ON c.id=t.conversation_id AND c.member_id=t.member_id "
            "WHERE c.task=0 AND t.member_id=? AND t.scope='private' AND t.source IN ('app','phone') "
            "AND t.status<>'withdrawn' AND t.route NOT IN ('draft','greeting','exchange','worker','delegate') "
            f"AND trim(t.question)<>'' AND NOT {hidden_sql('t')} ORDER BY t.created_at_ms DESC,t.id DESC LIMIT 200", (member,))
    elif set(params) == {"room_id"} and type(room) is int and app._conn.execute(
            "SELECT 1 FROM rooms WHERE id=? AND hidden=0", (room,)).fetchone():
        rows = app._conn.execute(
            "SELECT m.text FROM room_messages m JOIN room_threads h ON h.id=m.thread_id AND h.room_id=m.room_id "
            "WHERE m.room_id=? AND m.member_id IS NULL AND trim(m.text)<>'' ORDER BY m.created DESC,m.id DESC LIMIT 200",
            (room,))
    else:
        raise invalid_params(UNAVAILABLE)
    texts, size = [], 0
    for row in rows:
        text = row[0]
        if not text or contains_secret(text) or texts and texts[-1] == text:
            continue
        size += len(text.encode("utf-8"))
        if size > 512 * 1024 or len(texts) >= 50:
            break
        texts.append(text)
    return {"texts": texts}
