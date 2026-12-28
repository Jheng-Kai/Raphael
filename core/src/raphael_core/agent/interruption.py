import json
from collections import Counter
from dataclasses import replace

from ..failures import is_retry_notice
from ..messaging.words import compose, plain_replies
from ..services.generated_media import SENT
from ..worker.guards import wrap_untrusted
from ..worker.owner_input import harness_message
from .quotes import quote_context

CONTINUATION = "continuation"
EDIT_NOTE = ("\nThe latest message revises a follow-up during work. Continue the unfinished request with the revised "
             "words. Keep what you already sent and do not repeat completed actions.")
SAME_LANGUAGE = "Write in the language you use with the owner."
RESUME_NOTE = f"First check what was already done. Do not redo finished work. {SAME_LANGUAGE}"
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


def prepare(conn, history, context, ask):
    origin = ask.resume_turn_id or ask.edit_origin
    if not origin:
        return context, [], set(), None
    chain = attempts(history, history.get(origin))
    previous = transcript(conn, chain)
    resumed = {turn.id for turn in chain}
    if ask.edit_origin:
        work = [item for item in previous if item.get("tool_calls") or item["role"] == "tool" or item.get("harness_note")]
        return context, work, resumed, None
    return replace(context, turns=[turn for turn in context.turns if turn.id not in resumed]), previous, resumed, chain[-1].model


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
        steers = conn.execute("SELECT turn_id,payload_json,settled_at_ms,json_extract(payload_json,'$.read_id') AS read_id "
                              "FROM agent_inbox WHERE steered_into=? AND outcome='steered' ORDER BY read_id,seq", (turn.id,)).fetchall()

        def place(at_ms, after=None):
            return sum(after >= steer["read_id"] if after is not None and steer["read_id"] is not None
                       else at_ms > steer["settled_at_ms"] for steer in steers), at_ms

        for row in conn.execute("SELECT m.at_ms,m.text,m.kind,m.after_turn_id FROM agent_messages m "
                                "JOIN agent_turns t ON t.id=m.turn_id WHERE m.turn_id=? "
                                f"AND m.kind IN ('reply','progress','media') AND {SENT} ORDER BY m.seq", (turn.id,)):
            if row["kind"] == "progress" and is_retry_notice(plain_replies([row["text"]])[0]):
                continue
            if row["kind"] == "media":
                entries.append((place(row["at_ms"], row["after_turn_id"]), [harness_message(wrap_untrusted("media", row["text"], ok=True))]))
            elif row["text"] not in diagnostic:
                entries.append((place(row["at_ms"], row["after_turn_id"]), [{"role": "assistant", "content": row["text"]}]))
        recorded = Counter(row["tool"].rsplit("__", 1)[-1].rsplit("/", 1)[-1] for row in events)
        for step in steps:
            name = step["tool"].rsplit("__", 1)[-1].rsplit("/", 1)[-1]
            if recorded[name]:
                recorded[name] -= 1
                continue
            record = {key: step[key] for key in ("tool", "server", "outcome", "reason") if step[key]}
            entries.append((place(step["at_ms"]), [harness_message(wrap_untrusted("step", json.dumps(record),
                                                                                  ok=step["outcome"] == "ok"))]))
        for row in events:
            entries.append((place(row["created_at_ms"]), _tool_exchange(row)))
        for number, steer in enumerate(steers, 1):
            said = json.loads(steer["payload_json"])
            words = "\n".join(part for part in (quote_context(said.get("quote")), said["text"]) if part)
            entries.append(((number, 0), [{"role": "user", "content": words, "owner_ticket": steer["turn_id"]}]))
        for _, group in sorted(entries, key=lambda entry: entry[0]):
            messages.extend(group)
        for receipt in conn.execute("SELECT tool,state FROM tool_effects e WHERE turn_id=? AND task_id IS NULL "
                                    "AND NOT EXISTS (SELECT 1 FROM turn_tool_events t WHERE t.turn_id=e.turn_id "
                                    "AND t.call_id=e.call_id) ORDER BY rowid", (turn.id,)):
            messages.append(harness_message(wrap_untrusted("dispatch receipt", json.dumps(dict(receipt)),
                                                          ok=receipt["state"] == "done")))
    return messages
