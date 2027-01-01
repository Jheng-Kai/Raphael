import asyncio
import contextlib
import hashlib
import json
import platform
from pathlib import Path

from . import keychain, phone_exchanges, phone_messages, phone_pages, phone_reports, phone_secrets, phone_work
from .agent.history import hidden_sql
from .agent.phone_questions import PHONE, background_card, contains_secret, draft_allowed
from .protocol import RpcError, invalid_params
from .phone_files import download, library
from .phone_lines import command_count
from .phone_members import capabilities, edit_member, routines
from .phone_models import models
from .phone_rooms import rooms
from .phone_search import older_turns, removed, search
from .phone_tasks import tasks
from .phone_usage import allowances
from .phone_voice import Recordings
from .phone_viewer import Views
from .phone_views import desktop, failure_view, members_view, owner_view, page_cards, pick, turn_view, waiting_permissions


SETTINGS = json.loads(Path(__file__).with_name("phone_settings.json").read_text(encoding="utf-8"))
SHARED = {key for key, place in SETTINGS["core"].items() if place == "shared"}


async def read(params):
    value = await asyncio.to_thread(keychain.DOOR.sealed_phone)
    return json.loads(value) if value is not None else None


async def write(params):
    await asyncio.to_thread(keychain.DOOR.sealed_phone, json.dumps(params, allow_nan=False))
    return {}


def admission(app, result):
    turn = app.agent.turn(result["turn_id"])
    return dict(pick(result, "turn_id redelivered"), conversation_id=turn.conversation_id if turn else None)


def private(app, turn_id):
    turn = app.agent.turn(turn_id)
    return turn if turn and turn.scope == "private" and turn.source not in ("panel", "side") else None


def place(app, turn_id, room_id):
    if room_id is None:
        turn = private(app, turn_id)
        return {"conversation_id": turn.conversation_id} if turn else None
    turn = app.agent.turn(turn_id)
    if not turn or turn.scope != "room" or turn.room_id != room_id:
        return None
    thread = app._conn.execute(
        "SELECT h.id FROM room_threads h JOIN rooms r ON h.room_id=r.id WHERE r.id=? "
        "AND (? IS NULL OR h.id=?) ORDER BY h.id LIMIT 1", (room_id, turn.thread_id, turn.thread_id)).fetchone()
    return {"room_id": room_id, "thread_id": thread[0]} if thread else None


def waiting(app):
    background = app.background
    for item in background.owner_questions.pending():
        if (location := place(app, item["turn_id"], item["room_id"])) is not None:
            yield {**location, **owner_view(item)}
    for item in background.waiting_questions():
        paused = background._paused[item["task_id"]]
        if (location := place(app, paused.pending.turn_id, item.get("room_id"))) is None:
            continue
        if permission := background_card(item, paused, background._gate):
            yield {**location, **pick(item, "id task_id member_id tier created_at_ms expires_at_ms"), "permission": permission}
        else:
            yield {**location, **desktop("cards.waiting")}


async def stop(app, params):
    turn = private(app, params["turn_id"])
    if not turn:
        raise invalid_params("no private turn")
    visible = dict(app._conn.execute(
        "SELECT t.id,t.question FROM agent_turns t JOIN agent_inbox i ON i.turn_id=t.id "
        "WHERE t.member_id=? AND t.conversation_id=? AND t.scope='private' AND t.source NOT IN ('panel','side') "
        f"AND NOT {hidden_sql('t')} AND (t.id=? OR i.steered_into=? OR i.state!='terminal')",
        (turn.member_id, turn.conversation_id, turn.id, turn.id)))
    result = await app.call("agent.history.stop", params)
    returned = []
    for item in result.get("returned", []):
        identifier = item.get("turn_id")
        if identifier not in visible:
            continue
        draft = {"turn_id": identifier, "text": visible[identifier]}
        if item.get("quote"):
            draft["quote"] = pick(item["quote"], "author text")
        if item.get("attachments"):
            draft["attachments"] = [pick(file, "name mime") for file in item["attachments"]]
        returned.append(draft)
    return {**pick(result, "stopped"), **({"returned": returned} if returned else {})}


def history_view(agent, row, approvals):
    result = turn_view(row, agent._gate, agent._confirmations.pending, approvals)
    result.update(phone_messages.reference(row))
    phone_work.describe(row, result)
    versions = result.get("versions", 1)
    if versions > 1 and row["scope"] == "private" and (turn := agent.turn(row["id"])):
        previous = []
        for number in range(1, versions):
            old = agent._history.version_view(
                turn, number, versions, agent.pages.store.shown_in([row["id"]], number).get(row["id"], ()))
            if not old or old["source"] in ("side", "panel", "member", "worker") or old["route"] == "exchange":
                continue
            view = turn_view(old)
            previous.append(pick(view, "version created_at_ms source question route text status quote attachments messages cards failure"))
        if previous:
            result["previous"] = previous
    return result


async def history_page(app, params):
    if "around_id" in params and not private(app, params["around_id"]):
        raise invalid_params("no private turn")
    while True:
        result = await app.call("agent.history.list", params)
        approvals = waiting_permissions(app)
        turns = [history_view(app.agent, row, approvals) for row in result["turns"]
                 if row["source"] != "panel" and
                 (row["scope"] == "private" and row["source"] != "side" or
                  row["scope"] == "exchange" and row.get("peer_id") is not None and
                  (row["source"] != "side" or row["peer_id"] == row["member_id"]))]
        if "around_id" in params and not any(row["id"] == params["around_id"] for row in turns):
            raise invalid_params("no visible turn")
        if result.get("delta"):
            paging = pick(result, "delta has_more next_after_id")
            present = {turn["id"] for turn in turns}
            paging["removed_ids"] = [key for key in dict.fromkeys(params.get("turn_ids", ())) if key not in present]
            break
        paging = older_turns(app, params, result["turns"])
        if turns or paging["oldest"] or "around_id" in params:
            break
        params = {**params, "before_id": paging["next_before_id"]}
    return {**paging, "turns": turns, **command_count(result)}


class Remote:
    def __init__(self, app):
        self.app = app
        self.uploads = {}
        self.recordings = Recordings(app)
        self.views = Views(app)
        app.register("remote.read", read)
        app.register("remote.write", write)
        app.register("remote.call", self.call)

    async def aclose(self):
        for connection in list(self.views.active):
            await self.views.close(connection)
        for connection in list(self.recordings.active):
            await self.recordings.close(connection)

    def require_upload(self, key, peer):
        row = self.app._conn.execute("SELECT scope FROM attachment_owners WHERE id=?", (key,)).fetchone()
        if not row or row[0] != "upload" or self.uploads.get(key) != peer:
            raise invalid_params("unavailable attachment")

    async def call(self, request):
        method, params, peer = request["method"], request["params"], request["peer"]
        app = self.app
        connection = (peer, request.get("connection"))
        if method == "exchanges.read":
            return phone_exchanges.read(app, params)
        if method in phone_secrets.METHODS:
            return await phone_secrets.call(app, method, params)
        if method == "rooms.report_file":
            return await phone_reports.read(app, params)
        if method == "agent.history.subagent":
            return await phone_work.read(app, params)
        if method == "composer.history":
            return phone_messages.sent(app, params)
        if method in phone_messages.METHODS:
            return await phone_messages.call(app, method, params, peer)
        if method == "link.closed":
            await asyncio.gather(self.recordings.close(connection), self.views.close(connection))
            for token in [key for key, owner in self.uploads.items() if owner == connection]:
                del self.uploads[token]
                with contextlib.suppress(RpcError):
                    await app.call("attachments.upload", {"action": "abort", "token": token})
            return {}
        if method in ("viewer.open", "viewer.renew", "viewer.close", "viewer.frame", "viewer.control", "viewer.input"):
            return await self.views.call(connection, method, params)
        if method in ("settings.get", "settings.set"):
            if method == "settings.set" and (set(params) != {"key", "value"} or params["key"] not in SHARED):
                raise invalid_params("not a shared setting")
            if method == "settings.get" and params:
                raise invalid_params("unexpected settings fields")
            result = await app.call(method, params)
            return {"settings": {key: result["settings"][key] for key in SHARED}, "computer": platform.node().split(".")[0],
                    **({"features": phone_messages.FEATURES} if method == "settings.get" else {})}
        if method == "voice.transcribe":
            return await self.recordings.call(connection, params)
        if method == "agent.history.side.list":
            result = await app.agent.side_chats.list(params, replies=True)
            return {"chats": [pick(row, "chat_id question at_ms quote reply_count") for row in result["chats"]]}
        if method == "agent.history.side.read":
            result = await app.call(method, params)
            messages = []
            for row in result["messages"]:
                item = pick(row, "id at_ms question state from_main quote")
                item["attachments"] = [pick(file, "id name size mime") for file in row["attachments"]]
                item["answer"] = row["answer"] if row["state"] == "done" else ""
                phone_exchanges.side_line(app, row, item)
                if row["state"] == "waiting":
                    item.update(desktop("cards.waiting"))
                if view := row.get("turn"):
                    if cards := page_cards(view):
                        item["cards"] = cards
                    if not row.get("from_main") and view.get("source") == "panel":
                        item.update(phone_messages.reference(view, side=True))
                        item.update(pick(view, "status unfinished_cause steering queue_seq"), **failure_view(view))
                        item["turn_id"] = view["id"]
                        item.update(phone_messages.side_versions(app.agent, view, params["chat_id"]))
                        if row["state"] == "done" and (lines := list(phone_messages.side_lines(view))):
                            item["messages"] = lines
                    if row["state"] == "done":
                        spoken = [m["at_ms"] for m in view.get("messages", ())
                                  if m["kind"] == "reply" and type(m.get("at_ms")) is int]
                        if spoken:
                            item["answered_at_ms"] = max(spoken)
                messages.append(item)
            return {"messages": messages, "reply_count": sum(row["state"] == "done" for row in messages)}
        if method in ("agent_ask_text", "rooms.send", "rooms.create", "agent.history.side.ask"):
            identifier = hashlib.sha256((peer + ":" + params["request_id"]).encode()).hexdigest()
            if method == "agent.history.side.ask":
                if set(params) - {"member_id", "conversation_id", "question", "request_id", "quote", "chat_id", "attachments"}:
                    raise invalid_params("unexpected side fields")
                chat = params.get("chat_id") or identifier[:32]
                seen = app.agent.redelivered(f"panel:{chat}:{identifier}#{identifier}")
                if not seen:
                    for item in params.get("attachments", []):
                        self.require_upload(item["stored_id"], peer)
                result = await app.agent.side_chats.ask({**params, "request_id": identifier}, source="phone")
                if not seen:
                    for item in params.get("attachments", []):
                        self.uploads.pop(item["stored_id"], None)
                return pick(result, "chat_id id at_ms")
            if method == "rooms.create":
                return await rooms(app, method, {**params, "request_id": identifier})
            session = "phone-" + identifier[:56]
            if method == "rooms.send":
                existing = app._conn.execute("SELECT id FROM room_messages WHERE room_id=? AND request_id=?",
                                             (params["room_id"], identifier)).fetchone()
                if existing:
                    return {"message_id": existing[0], "duplicate": True}
            elif again := app.agent.redelivered(session + "#" + identifier):
                return admission(app, again)
            for item in params.get("attachments", []):
                self.require_upload(item["stored_id"], peer)
            language = app.agent._owner_language() or "en"
            if method == "rooms.send":
                reply = await rooms(app, method, {**params, "request_id": identifier, "ui_language": language})
            else:
                result = await app.call("agent.ask", {**pick(params, "text member_id conversation_id attachments quote"),
                    "source": "phone", "ui_language": language, "session_id": session, "channel_message": identifier})
                reply = admission(app, result)
            for item in params.get("attachments", []):
                self.uploads.pop(item["stored_id"], None)
            return reply
        if method in ("rooms.list", "rooms.messages", "rooms.update", "rooms.react", "rooms.thread_open", "rooms.stop"):
            return await rooms(app, method, params)
        if method == "attachments.upload":
            token = params.get("token")
            if params["action"] != "begin" and self.uploads.get(token) != connection:
                raise invalid_params("unavailable upload")
            result = await app.call(method, params)
            if params["action"] == "begin":
                self.uploads[result["token"]] = connection
            elif params["action"] in ("finish", "abort"):
                del self.uploads[token]
                if "stored_id" in result:
                    self.uploads[result["stored_id"]] = peer
            return result
        if method == "pages.read":
            return await phone_pages.read(app, params)
        if method == "pages.state":
            return await phone_pages.keep_state(app, params)
        if method in ("attachments.info", "attachments.get"):
            return await download(app, method, params)
        if method in ("members.library", "members.library_file"):
            return await library(app, params)
        if method in ("routines.list", "routines.create", "routines.update", "routines.run"):
            return await routines(app, method, params)
        if method in ("members.models", "members.set_model", "members.set_fast"):
            return await models(app, method, params)
        if method == "usage.allowances":
            return await allowances(app, params)
        if method == "members.skills.list":
            return await capabilities(app, params["member_id"])
        if method == "members.set_avatar":
            key = params["stored_id"]
            self.require_upload(key, peer)
            reply = await edit_member(app, method, params)
            self.uploads.pop(key, None)
            return reply
        if method in ("members.create", "members.update"):
            return await edit_member(app, method, params)
        if method == "members.list":
            return members_view(await app.call(method, params))
        if method == "conversations.list":
            result = await app.call(method, params)
            rows = [pick(row, "id member_id title updated_at_ms turn_count") for row in result["conversations"]]
            await self.views.mark_available(params["member_id"], rows)
            return {"conversations": rows}
        if method == "cache.removed":
            return removed(app, params)
        if method in ("proactive.overview", "proactive.task", "proactive.task_finish", "proactive.proposal_start",
                      "proactive.proposal_like", "proactive.proposal_skip", "proactive.proposal_dismiss",
                      "proactive.step_assign", "proactive.step_answer"):
            return await tasks(app, method, params, waiting(app))
        if method == "messages.search":
            return await search(app, params)
        if method == "agent.history.list":
            return await history_page(app, params)
        if method in ("members.picture", "members.read", "members.unread"):
            return await app.call(method, params)
        if method == "agent.react":
            if not private(app, params["turn_id"]):
                raise invalid_params("no private message")
            return pick(await app.call(method, params), "ok")
        if method == "agent.history.stop":
            return await stop(app, params)
        if method == "background.waiting.list":
            return {"waiting": list(waiting(app))}
        if method == "owner_questions.answer":
            if not contains_secret(params.get("answer")) and any(q.get("id") == params["id"] and q.get("kind") == "ask_owner" for q in waiting(app)):
                return await app.call(method, params)
        if method in ("integrations.draft_send", "integrations.draft_discard"):
            draft = app.drafts.store.get(params["id"])
            turn = app.agent.turn(draft.turn_id) if draft else None
            if (not turn or place(app, draft.turn_id, turn.room_id) is None or draft.offer_state == "pending"
                    or not draft_allowed(draft) or draft.digest != params.get("digest")
                    or set(params) != {"id", "digest"}):
                raise invalid_params("open on computer")
            if method == "integrations.draft_send":
                return pick(await app.drafts._send(params, phone=True), "sent")
            return pick(await app.call(method, params), "discarded")
        if method == "background.answer":
            if any(q.get("id") == params["question_id"] and q.get("task_id") == params["task_id"] and "tier" in q for q in waiting(app)):
                return await app.background._answer({**params, "source": PHONE})
        raise invalid_params("open on computer")
