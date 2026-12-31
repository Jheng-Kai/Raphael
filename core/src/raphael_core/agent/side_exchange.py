import asyncio
import json

from ..protocol import BUSY, RpcError
from ..worker.loop import ToolOutcome
from .colleague_notes import consulted

SIDE_CHAT, MAIN_CHAT = -1, -2


def reply(sender, **data):
    return ToolOutcome(True, content=json.dumps({"from": sender, **data}, ensure_ascii=False), keep_file=False)


def exchange_record(item):
    return {"from": "Main conversation" if item["from_main"] else "Person", "question": item["question"],
            **({"quote": item["quote"]} if item.get("quote") else {}),
            "files": [file["name"] for file in item["attachments"]], "state": item["state"],
            "answer": item["answer"] if item["state"] == "done" else None}


def failed(state):
    kind = "stopped" if state == "stopped" else "failed"
    return ToolOutcome(False, kind, f"The other conversation {kind}. There is no answer.")


def state_of(view, waiting):
    if waiting:
        return "waiting"
    task = view.get("task") or {}
    state = task.get("state") or view["status"]
    if state in ("running", "queued", "resuming"):
        return "running"
    if state in ("cancelled", "expired", "interrupted", "stopped"):
        return "stopped"
    return "done" if state == "done" else "failed"


def _key(chat, row=""):
    return f"side:{chat}:{row}"


def asked_main(agent, conversation, chat):
    from .side_waiting import turn_cards

    found, conn = {}, agent._conn
    start = _key(chat)
    ids = [row[0] for row in conn.execute(
        "SELECT id FROM agent_turns WHERE conversation_id=? AND scope='exchange' AND route='exchange'"
        " AND session_id>=? AND session_id<? ORDER BY id", (conversation, start, start[:-1] + ";"))]
    turns = agent._history.get_many(ids)
    for view in agent._turn_views([turns[key] for key in ids]) if ids else ():
        turn = turns[key := view["id"]]
        state = state_of(view, turn_cards(conn, agent._now_ms(), key).fetchone())
        found.setdefault(int(turn.session_id.split(":")[2]), []).append(
            consulted(0, key, MAIN_CHAT, "", SIDE_CHAT, "confirm" if state == "waiting" else state, turn.created_at_ms, turn.question, turn.detail or turn.text))
    return found


def asked_side(row):
    return consulted(row["from_main"], -row["id"], SIDE_CHAT, "", MAIN_CHAT, row["state"], row["at_ms"], row["question"], row["answer"])


async def ask_main(chats, ask, args):
    from .side_answer import prepare

    message = args.get("message")
    if not isinstance(message, str) or not message.strip() or len(message) > 16000 or args.keys() - {"message"}:
        return ToolOutcome(False, "bad_arguments")
    request, _ = prepare(chats.agent, ask.speaker.id, ask.conversation_id, message.strip(), [], ask.side.chat, [], False, None, relay=True)
    request.row = ask.side.row
    chats.hand_over(request)
    return reply("Main conversation", state="started", answer="It is on it and answers the owner there, not here.")


async def consult(chats, ask, args):
    if ask.side:
        return await ask_main(chats, ask, args)
    scope = dict(member_id=ask.speaker.id, conversation_id=ask.conversation_id)
    if not isinstance(args, dict) or args.keys() - {"message", "chat_id"}:
        return ToolOutcome(False, "bad_arguments")
    if not args:
        return reply("Side chat", **await chats.list(scope))
    chat = args.get("chat_id")
    if not isinstance(chat, str) or not chat:
        return ToolOutcome(False, "bad_arguments")
    scope["chat_id"] = chat
    try:
        if "message" not in args:
            messages = chats._messages(chats._scope(scope), chat)
            return reply("Side chat", messages=[exchange_record(m) for m in messages])
        entry = await chats.start({**scope, "question": args["message"]}, from_main=ask.turn_id)
        task = chats.running[entry["id"]]
        await asyncio.wait([task])
        result = next((item for item in chats._messages(chats._scope(scope), chat) if item["id"] == entry["id"]), None)
        if result and result["state"] == "waiting":
            return reply("Side chat", waiting="owner")
        if not result or result["state"] != "done":
            return failed(result["state"] if result else "stopped")
        return reply("Side chat", answer=result["answer"])
    except RpcError as error:
        return ToolOutcome(False, "busy" if error.code == BUSY else "bad_arguments", str(error))
