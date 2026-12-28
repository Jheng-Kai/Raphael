import asyncio
import json
from contextvars import Context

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


def _key(chat, row=""):
    return f"side:{chat}:{row}"


def asked_main(conn, history, conversation, chat):
    found = {}
    start = _key(chat)
    ids = [row[0] for row in conn.execute(
        "SELECT id FROM agent_turns WHERE conversation_id=? AND scope='exchange' AND route='exchange'"
        " AND session_id>=? AND session_id<? ORDER BY id", (conversation, start, start[:-1] + ";"))]
    turns = history.get_many(ids)
    for key in ids:
        turn = turns[key]
        found.setdefault(int(turn.session_id.split(":")[2]), []).append(
            consulted(0, key, MAIN_CHAT, "", SIDE_CHAT, turn.status, turn.created_at_ms, turn.question, turn.detail or turn.text))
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
    task = asyncio.create_task(chats.execute(request), context=Context())
    try:
        result = await task
    except asyncio.CancelledError:
        if asyncio.current_task().cancelling():
            raise
        return failed("stopped")
    finally:
        chats.exchanged(request.row)
    if result.get("status") == "confirm":
        return reply("Main conversation", waiting="approval")
    if result.get("status") == "done" and result.get("turn_id"):
        turn = chats.agent.turn(result["turn_id"])
        if turn and turn.status == "done":
            if turn.route == "delegate":
                return reply("Main conversation", waiting="question")
            return reply("Main conversation", answer=turn.detail or turn.text)
    return failed("failed" if result.get("turn_id") else "stopped")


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
