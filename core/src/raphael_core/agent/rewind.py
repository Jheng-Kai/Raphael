import json

from ..background.tasks import FINAL_STATES, forget_request
from ..protocol import BUSY, RpcError, invalid_params
from ..services.attachment_store import turn_scope
from ..services.attachments import AttachmentError
from .card_context import PLATFORMS

FILES_LEFT = ("Note from Raphael: The owner took this conversation back to an earlier message. "
              "Files changed by work after it were left as they are.")


def take_note(conn, conversation):
    if not conversation or not conn.execute("SELECT 1 FROM conversation_files_left WHERE conversation_id=?", (conversation,)).fetchone():
        return ""
    with conn:
        removed = conn.execute("DELETE FROM conversation_files_left WHERE conversation_id=?", (conversation,))
    return "\n\n" + FILES_LEFT if removed.rowcount else ""


def candidate(turn):
    return (turn.scope == "private" and turn.source in ("app", "voice")
            and turn.status not in ("queued", "withdrawn") and not turn.steering
            and turn.route not in ("owner_input", "greeting", "routine", "draft")
            and not turn.session_id.startswith(("setup-", "page-"))
            and bool(turn.question.strip() or turn.attachments))


def cut(conn, turn):
    return conn.execute(
        "SELECT t.id,t.source,t.status,t.scope,t.peer_id,COALESCE(json_extract(i.payload_json,'$.read_id'),t.id) AS position"
        " FROM agent_turns t LEFT JOIN agent_inbox i ON i.turn_id=t.id"
        " WHERE t.conversation_id=? AND t.scope IN ('private','exchange') AND position>=? ORDER BY position",
        (turn.conversation_id, turn.read_id or turn.id)).fetchall()


def rewind_blocker(service, turn, rows):
    from ..background.service import BackgroundService
    conn = service._conn
    member, conversation = scope = (turn.member_id, turn.conversation_id)
    if (service._busy_with_owner(scope) or service.computer_scope_busy(*scope)
            or any(t.conversation_id == conversation and not task.done() for t, task in service._predictions.values())):
        return "running"
    if conn.execute("SELECT 1 FROM agent_inbox WHERE member_id=? AND conversation_id=? AND state!='terminal'", scope).fetchone():
        return "queued"
    ids = json.dumps([row["id"] for row in rows])
    if (service._card_waits(scope) or conn.execute(
            "SELECT 1 FROM owner_questions q JOIN agent_turns t ON q.turn_id=t.id WHERE t.conversation_id=? AND q.result IS NULL"
            " UNION ALL SELECT 1 FROM worker_questions q JOIN worker_tasks w ON q.task_id=w.id"
            " JOIN agent_turns t ON t.id=w.turn_id WHERE t.conversation_id=? AND q.state='waiting'"
            " UNION ALL SELECT 1 FROM permission_cards WHERE conversation_id=? AND state='pending'"
            " UNION ALL SELECT 1 FROM secret_cards WHERE conversation_id=? AND state IN ('pending','failed','saved','resuming')"
            " UNION ALL SELECT 1 FROM connect_cards WHERE conversation_id=? AND state IN ('pending','authorizing','failed')"
            " UNION ALL SELECT 1 FROM handback_cards WHERE conversation_id=? AND state IN ('control','returning')"
            " UNION ALL SELECT 1 FROM email_drafts WHERE (origin_turn_id IN (SELECT value FROM json_each(?)) OR turn_id IN (SELECT value FROM json_each(?)))"
            " AND (conversation_id IS NOT ? OR holder_id<>author_id OR state='sending')",
            (conversation,) * 6 + (ids, ids, conversation)).fetchone()):
        return "card"
    if service._background_busy(scope) or conn.execute(
            "SELECT 1 FROM worker_tasks w JOIN agent_turns t ON t.id IN (w.turn_id,w.source_turn_id)"
            f" WHERE t.conversation_id=? AND w.state NOT IN ({','.join('?' * len(FINAL_STATES))})"
            " UNION ALL SELECT 1 FROM agent_turns x JOIN agent_turns t ON t.id=x.source_turn_id"
            " WHERE t.conversation_id=? AND x.scope='exchange' AND x.status IN ('running','confirm')",
            (conversation, *FINAL_STATES, conversation)).fetchone():
        return "background"
    if conn.execute("SELECT 1 FROM agent_turns WHERE conversation_id=? AND status='running'", (conversation,)).fetchone():
        return "running"
    if conn.execute("SELECT 1 FROM worker_tasks WHERE dispatch_policy='alarm' AND state='queued' AND idempotency_key=?",
                    (BackgroundService._alarm_key(turn),)).fetchone():
        return "reminder"
    if any(row["source"] in PLATFORMS for row in rows) or conn.execute(
            "SELECT 1 FROM channel_receipts WHERE turn_id IN (SELECT value FROM json_each(?))"
            " UNION ALL SELECT 1 FROM agent_turns x JOIN agent_turns s ON s.id=x.source_turn_id"
            " WHERE x.id IN (SELECT value FROM json_each(?)) AND s.conversation_id IS NOT ?"
            " UNION ALL SELECT 1 FROM worker_tasks w JOIN agent_turns s ON s.id=w.source_turn_id"
            " WHERE w.turn_id IN (SELECT value FROM json_each(?)) AND s.conversation_id IS NOT ?",
            (ids, ids, conversation, ids, conversation)).fetchone():
        return "shared"
    return None


def draft_for(service, turn):
    for file in turn.attachments or ():
        if service._attachment_store is None or not file.get("id"):
            raise invalid_params("attachment is unavailable")
        try:
            service._attachment_store.resolve_owned({"stored_id": file["id"], "name": file["name"]},
                                                    turn_scope(turn), turn_id=turn.id)
        except AttachmentError:
            raise invalid_params("attachment is unavailable") from None
    admission = service._inbox.get(turn.id)
    original = json.loads(admission["payload_json"]).get("draft_text") if admission else None
    return dict(text=turn.question if original is None else original, attachments=turn.attachments or [], quote=turn.quote)


async def rewind(service, params):
    conn = service._conn
    with conn:
        if not conn.in_transaction:
            conn.execute("BEGIN IMMEDIATE")
        if (any(type(params.get(key)) is not int for key in ("member_id", "conversation_id", "turn_id", "expected_last_turn_id"))
                or type(params.get("expected_last_position")) is not int):
            raise invalid_params("the conversation and both turns are required")
        member, conversation = params["member_id"], params["conversation_id"]
        service.conversations.get(conversation, member)
        turn = service._history.get(params["turn_id"])
        if not turn or turn.member_id != member or turn.conversation_id != conversation or not candidate(turn):
            raise invalid_params("choose an earlier owner message")
        rows = cut(conn, turn)
        tail = [row for row in rows if row["status"] != "withdrawn" and (row["scope"] == "private" or row["peer_id"] is not None)]
        visible = [row["id"] for row in tail]
        if reason := rewind_blocker(service, turn, rows):
            raise RpcError(BUSY, reason, {"reason": reason})
        if (visible[-1], tail[-1]["position"]) != (params["expected_last_turn_id"], params["expected_last_position"]) or not any(
                candidate(service._history.get(key)) for key in reversed(visible[1:])):
            raise invalid_params("the conversation has changed")
        draft = draft_for(service, turn)
        conn.execute("UPDATE worker_tasks SET text='' WHERE source_turn_id IN (SELECT value FROM json_each(?))",
                     (json.dumps([row["id"] for row in rows]),))
        for row in rows:
            forget_request(conn, row["id"])
            service._history._delete(row["id"])
        service._conversation_of(member, conversation).clear_summary(in_transaction=True)
        conn.execute("DELETE FROM conversation_context_summaries WHERE conversation_id=?", (conversation,))
        service._forget_cli_thread(conversation, in_transaction=True)
        conn.execute("INSERT OR IGNORE INTO conversation_files_left VALUES (?)", (conversation,))
        service._gate.clear_conversation((member, conversation))
    for key in visible:
        service._predictions.pop(key, None)
    service._conversations_changed(member)
    return {"draft": draft}
