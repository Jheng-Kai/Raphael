import json

from ..background.tasks import FINAL_STATES, forget_request
from ..protocol import BUSY, RpcError, invalid_params
from ..services.attachment_store import turn_scope
from ..services.attachments import AttachmentError
from .card_context import PLATFORMS
from .history import silent_sql
from .side_place import lane_sql, sent_here

def candidate(turn, side_sent=()):
    return ((turn.scope == "private" and turn.source in ("app", "voice") or turn.id in side_sent)
            and turn.status not in ("queued", "withdrawn") and not turn.steering
            and turn.route not in ("owner_input", "greeting", "routine", "draft")
            and not turn.session_id.startswith(("setup-", "page-", "proactive:"))
            and bool(turn.question.strip() or turn.attachments))


_IN_CHAT = "SELECT turn_id FROM agent_side_chat WHERE conversation_id=? AND chat_id=? AND turn_id IS NOT NULL"


def cut(conn, turn):
    place, args = (f"t.id IN ({_IN_CHAT})", (turn.conversation_id, turn.chat_id)) if turn.chat_id else (
        "t.conversation_id=? AND t.scope IN ('private','exchange') AND t.source!='panel'", (turn.conversation_id,))
    return conn.execute(
        "SELECT t.id,t.source,t.status,t.scope,t.peer_id,COALESCE(json_extract(i.payload_json,'$.read_id'),t.id) AS position"
        " FROM agent_turns t LEFT JOIN agent_inbox i ON i.turn_id=t.id"
        f" WHERE {place} AND position>=? AND NOT {silent_sql('t')} ORDER BY position",
        (*args, turn.read_id or turn.id)).fetchall()


def rewind_blocker(service, turn, rows):
    from ..background.service import BackgroundService
    conn = service._conn
    member, conversation = turn.member_id, turn.conversation_id
    scope, chat = turn.lane, turn.chat_id
    queued, queued_args = lane_sql(scope)
    all_of, all_args = (_IN_CHAT, (conversation, chat)) if chat else ("SELECT id FROM agent_turns WHERE conversation_id=?", (conversation,))
    cards, card_args = (f"turn_id IN ({_IN_CHAT})", (conversation, chat)) if chat else ("conversation_id=?", (conversation,))
    if (service._busy_with_owner(scope) or service.computer_scope_busy(member, conversation, chat)
            or any(t.lane == scope and not task.done() for t, task in service._predictions.values())
            or not chat and service._conversation_of(member, conversation).folding()):
        return "running"
    if conn.execute(f"SELECT 1 FROM agent_inbox WHERE {queued} AND state!='terminal'", queued_args).fetchone():
        return "queued"
    ids = json.dumps([row["id"] for row in rows])
    if any(row["source"] in PLATFORMS or row["scope"] == "exchange" and row["source"] not in ("side", "panel") for row in rows) or conn.execute(
            "WITH cut(id) AS (SELECT value FROM json_each(?))"
            " SELECT 1 FROM channel_receipts WHERE turn_id IN cut"
            " UNION ALL SELECT 1 FROM member_template_cards WHERE turn_id IN cut"
            " UNION ALL SELECT 1 FROM routine_runs WHERE turn_id IN cut"
            " UNION ALL SELECT 1 FROM proactive_tasks WHERE plan_turn_id IN cut OR run_turn_id IN cut OR report_turn_id IN cut"
            " UNION ALL SELECT 1 FROM worker_tasks WHERE source_turn_id IN cut AND member_id IS NOT ?"
            " UNION ALL SELECT 1 FROM email_drafts WHERE (origin_turn_id IN cut) <> (turn_id IN cut)"
            " UNION ALL SELECT 1 FROM room_messages WHERE turn_id IN cut"
            " UNION ALL SELECT 1 FROM room_reply_intents WHERE turn_id IN cut"
            " UNION ALL SELECT 1 FROM room_exchanges WHERE active_turn IN cut"
            " UNION ALL SELECT 1 FROM agent_turns x JOIN agent_turns s ON s.id=x.source_turn_id"
            " WHERE (x.id IN cut OR s.id IN cut) AND x.conversation_id IS NOT s.conversation_id"
            " UNION ALL SELECT 1 FROM worker_tasks w JOIN agent_turns d ON d.id=w.turn_id JOIN agent_turns s ON s.id=w.source_turn_id"
            " WHERE (d.id IN cut OR s.id IN cut) AND d.conversation_id IS NOT s.conversation_id"
            " UNION ALL SELECT 1 FROM email_drafts WHERE (origin_turn_id IN cut OR turn_id IN cut)"
            " AND (conversation_id IS NOT ? OR holder_id<>author_id)",
            (ids, member, conversation)).fetchone():
        return "shared"
    if (not chat and service._card_waits(scope) or conn.execute(
            f"WITH here(id) AS ({all_of})"
            " SELECT 1 FROM owner_questions WHERE turn_id IN here AND result IS NULL"
            " UNION ALL SELECT 1 FROM worker_questions q JOIN worker_tasks w ON q.task_id=w.id"
            " WHERE w.turn_id IN here AND q.state='waiting'"
            " UNION ALL SELECT 1 FROM agent_turns WHERE id IN here AND status='confirm' AND ? IS NOT NULL"
            f" UNION ALL SELECT 1 FROM permission_cards WHERE {cards} AND state='pending'"
            f" UNION ALL SELECT 1 FROM secret_cards WHERE {cards} AND state IN ('pending','failed','saved','resuming')"
            f" UNION ALL SELECT 1 FROM connect_cards WHERE {cards} AND state IN ('pending','authorizing','failed')"
            f" UNION ALL SELECT 1 FROM handback_cards WHERE {cards} AND state IN ('control','returning')"
            " UNION ALL SELECT 1 FROM messaging_pairing_cards WHERE turn_id IN here AND state='pending' AND expires_at_ms>?"
            " UNION ALL SELECT 1 FROM connection_proposals WHERE turn_id IN here AND state NOT IN ('enabled','cancelled')"
            " UNION ALL SELECT 1 FROM email_drafts WHERE (origin_turn_id IN here OR turn_id IN here)"
            " AND (state='sending' OR state='draft' AND offer_state='pending')"
            " UNION ALL SELECT 1 FROM task_outbox WHERE destination_turn_id IN here AND delivered_at_ms IS NULL"
            " UNION ALL SELECT 1 FROM channel_receipts WHERE turn_id IN here AND state='pending'"
            " UNION ALL SELECT 1 FROM tool_effects WHERE turn_id IN here AND state IN ('approved','started')",
            (*all_args, chat, *card_args * 4, service._now_ms())).fetchone()):
        return "card"
    if conn.execute("SELECT 1 FROM worker_tasks WHERE dispatch_policy='alarm' AND state='queued' "
                    "AND idempotency_key LIKE 'command:%' AND json_extract(schedule_provenance,'$.conversation_id')=?"
                    " AND (? IS NULL OR json_extract(schedule_provenance,'$.chat_id')=?)",
                    (conversation, chat, chat)).fetchone():
        return "background"
    if service._background_busy(scope) or conn.execute(
            "SELECT 1 FROM worker_tasks w JOIN agent_turns t ON t.id IN (w.turn_id,w.source_turn_id)"
            f" WHERE t.id IN ({all_of}) AND w.state NOT IN ({','.join('?' * len(FINAL_STATES))}) AND NOT {silent_sql('t')}",
            (*all_args, *FINAL_STATES)).fetchone():
        return "background"
    if conn.execute(f"SELECT 1 FROM agent_turns WHERE id IN ({all_of}) AND status='running'"
                    f" AND NOT {silent_sql('agent_turns')}", all_args).fetchone():
        return "running"
    if conn.execute("SELECT 1 FROM worker_tasks WHERE dispatch_policy='alarm' AND state='queued' AND idempotency_key=?",
                    (BackgroundService._alarm_key(turn),)).fetchone():
        return "reminder"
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
    service._confirmation_cards.expire_due()
    for cards in (service._cards, service._secret_cards, service._handbacks):
        if cards is not None:
            cards.store.expire_due()
    with conn:
        if not conn.in_transaction:
            conn.execute("BEGIN IMMEDIATE")
        if (any(type(params.get(key)) is not int for key in ("member_id", "conversation_id", "turn_id", "expected_last_turn_id"))
                or type(params.get("expected_last_position")) is not int):
            raise invalid_params("the conversation and both turns are required")
        member, conversation = params["member_id"], params["conversation_id"]
        service.conversations.get(conversation, member)
        turn = service._history.get(params["turn_id"])
        chat = turn and turn.chat_id
        side_sent = sent_here(conn, [turn.id]) if chat else set()
        if not turn or turn.member_id != member or turn.conversation_id != conversation or not candidate(turn, side_sent):
            raise invalid_params("choose an earlier owner message")
        rows = cut(conn, turn)
        tail = [row for row in rows if row["status"] != "withdrawn" and (chat or row["scope"] == "private" or row["peer_id"] is not None)]
        visible = [row["id"] for row in tail]
        reason = rewind_blocker(service, turn, rows)
        if not reason and (visible[-1], tail[-1]["position"]) != (params["expected_last_turn_id"], params["expected_last_position"]):
            reason = "changed"
        if reason:
            raise RpcError(BUSY, reason, {"reason": reason})
        if chat:
            side_sent = sent_here(conn, visible)
        if not any(candidate(service._history.get(key), side_sent) for key in reversed(visible[1:])):
            raise invalid_params("choose an earlier owner message")
        draft = draft_for(service, turn)
        removed = json.dumps([row["id"] for row in rows])
        conn.execute("UPDATE worker_tasks SET text='' WHERE source_turn_id IN (SELECT value FROM json_each(?))", (removed,))
        conn.execute("DELETE FROM member_unread WHERE conversation_id=? AND unread_from IN (SELECT value FROM json_each(?))",
                     (conversation, removed))
        if not chat:
            service.side_chats.clear(member, conversation, since=turn.read_id or turn.id)
        for row in rows:
            forget_request(conn, row["id"])
            service._history._delete(row["id"])
        if chat:
            service.side_chats.cut(turn, [row["id"] for row in rows])
        else:
            _forget_main(service, member, conversation)
    for key in visible:
        service._predictions.pop(key, None)
    if chat:
        for key in visible:
            service.side_chats.tell(key, member, conversation, chat)
    else:
        service._conversations_changed(member)
    return {"draft": draft}


def _forget_main(service, member, conversation):
    conn = service._conn
    service._conversation_of(member, conversation).clear_summary(in_transaction=True)
    conn.execute("DELETE FROM conversation_context_summaries WHERE conversation_id=?", (conversation,))
    service._forget_cli_thread(conversation, in_transaction=True)
    if not conn.execute("SELECT 1 FROM agent_turns WHERE conversation_id=? AND trim(question)<>''", (conversation,)).fetchone():
        conn.execute("UPDATE conversations SET title='' WHERE id=?", (conversation,))
    service._gate.clear_conversation((member, conversation))
