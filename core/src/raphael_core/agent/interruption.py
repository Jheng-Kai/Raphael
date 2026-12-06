import json
from collections import Counter

from ..failures import is_retry_notice
from ..messaging.words import compose, plain_replies
from ..worker.guards import wrap_untrusted
from ..worker.owner_input import harness_message

CONTINUATION = "continuation"
RESUME_NOTE = "First check what was already done. Do not redo finished work."
CLOSED = '{"unfinished":"closed"}'


def cause(turn):
    if turn.scope != "private" or turn.source in ("worker", "member", "routine", "greeting", "reaction"):
        return None
    if not (turn.question or turn.attachments or turn.source == CONTINUATION):
        return None
    if turn.closed or turn.status == "interrupted":
        return "closed"
    failure = turn.failure or {}
    if turn.status != "error" or failure.get("cause"):
        return None
    if failure.get("kind") in ("network", "timeout"):
        return "connection"
    if failure.get("kind") in ("server", "overloaded", "rate_limit", "chatgpt_unavailable", "invalid_request",
                               "payload_too_large", "context_overflow", "content_policy", "refused", "not_found", "permission_denied"):
        return "service"
    return None


def can_continue(turn):
    return cause(turn) is not None or (turn.scope == "private" and turn.source == CONTINUATION and turn.status == "error")


def attempts(history, turn):
    chain = [turn]
    while turn.source == CONTINUATION and turn.source_turn_id:
        parent = history.get(turn.source_turn_id)
        if not parent or parent.id >= turn.id or parent.scope != "private" or (
                parent.member_id, parent.conversation_id) != (turn.member_id, turn.conversation_id):
            break
        chain.append(parent)
        turn = parent
    return chain[::-1]


def _tool_exchange(row):
    call_id = f"call_{row['id']}"
    args = row["redacted_args"]
    try:
        json.loads(args)
    except ValueError:
        args = json.dumps({"recorded_arguments": args})
    call = {"type": "function", "id": call_id, "function": {"name": row["tool"], "arguments": args}}
    result = wrap_untrusted(row["tool"], row["redacted_result"], ok=row["outcome"] == "ok",
                            limit=2 * len(row["redacted_result"]) + 1)
    return [{"role": "assistant", "content": None, "tool_calls": [call]},
            {"role": "tool", "tool_call_id": call_id, "content": result}]


def transcript(conn, turns):
    messages = []
    for turn in turns:
        entries = []
        events = conn.execute("SELECT id,tool,redacted_args,redacted_result,outcome,created_at_ms FROM turn_tool_events "
                              "WHERE turn_id=? ORDER BY id", (turn.id,)).fetchall()
        steps = conn.execute("SELECT tool,server,outcome,reason,at_ms FROM agent_steps WHERE turn_id=? "
                             "AND kind<>'model' ORDER BY n", (turn.id,)).fetchall()
        diagnostic = {turn.text, compose(turn.prefix, turn.text, None)} if turn.status == "error" else set()
        for row in conn.execute("SELECT at_ms,text,kind FROM agent_messages WHERE turn_id=? "
                                "AND kind IN ('reply','progress','media') ORDER BY seq", (turn.id,)):
            if row["kind"] == "progress" and is_retry_notice(plain_replies([row["text"]])[0]):
                continue
            if row["kind"] == "media":
                entries.append((row["at_ms"], [harness_message(wrap_untrusted("media", row["text"], ok=True))]))
            elif row["text"] not in diagnostic:
                entries.append((row["at_ms"], [{"role": "assistant", "content": row["text"]}]))
        recorded = Counter(row["tool"].rsplit("__", 1)[-1].rsplit("/", 1)[-1] for row in events)
        for step in steps:
            name = step["tool"].rsplit("__", 1)[-1].rsplit("/", 1)[-1]
            if recorded[name]:
                recorded[name] -= 1
                continue
            record = {key: step[key] for key in ("tool", "server", "outcome", "reason") if step[key]}
            entries.append((step["at_ms"], [harness_message(wrap_untrusted("step", json.dumps(record),
                                                                           ok=step["outcome"] == "ok"))]))
        for row in events:
            entries.append((row["created_at_ms"], _tool_exchange(row)))
        for _, group in sorted(entries, key=lambda entry: entry[0]):
            messages.extend(group)
        for receipt in conn.execute("SELECT tool,state FROM tool_effects e WHERE turn_id=? AND task_id IS NULL "
                                    "AND NOT EXISTS (SELECT 1 FROM turn_tool_events t WHERE t.turn_id=e.turn_id "
                                    "AND t.call_id=e.call_id) ORDER BY rowid", (turn.id,)):
            messages.append(harness_message(wrap_untrusted("dispatch receipt", json.dumps(dict(receipt)),
                                                          ok=receipt["state"] == "done")))
    return messages
