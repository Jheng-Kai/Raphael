import asyncio
import inspect
import json
import re

import pytest
from harness_kit import cli_send

from raphael_core.agent import rewind as going_back
from raphael_core.agent.cli import loop as cli
from raphael_core.agent.cli.drivers import Event
from raphael_core.agent.drafts import DraftStore
from raphael_core.app import App
from raphael_core.background.tasks import TaskStore
from raphael_core.brain.clis import CLI_IDS
from raphael_core.computer.handback import HandbackStore
from raphael_core.connectors.cards import CardStore, ConnectorCards
from raphael_core.connectors.secret_cards import SecretCardStore
from raphael_core.protocol import BUSY, INVALID_PARAMS, RpcError
from raphael_core.services.attachment_store import AttachmentStore
from second_conversation import another_conversation
from .conftest import unseen_run
from .test_conversation_cleanup import exchange
from .test_narration import chat, typed
from .test_service import make_rig, until


def rewind(rig, turn, last, position=None, conversation=None):
    seen = position if position is not None else rig.history.get(last).read_id or last
    return rig.call("agent.history.rewind", dict(member_id=0, conversation_id=conversation or rig.service.conversations.main(),
                                                turn_id=turn, expected_last_turn_id=last, expected_last_position=seen))


def draft(rig, turn):
    return DraftStore(rig.conn, rig.wall).create(author_id=0, turn_id=turn, conversation_id=rig.service.conversations.main(),
        language="en", send_via="", to="", cc="", subject="Subject", body="Body", offer_to=None)


async def test_rewind_returns_a_readable_draft_and_keeps_spend_and_earlier_work(make_rig, client, conn, tmp_path):
    store = AttachmentStore(tmp_path, conn)
    events = []
    rig = make_rig(attachment_store=store, notify=lambda method, data: events.append((method, data)))
    cid = rig.service.conversations.main()
    kept = rig.seed("Earlier", "Keep this")
    quote = {"text": "A line", "author": "Writer"}
    client.chats = [chat("First reply"), chat("Second reply")]
    target = (await rig.call("agent.ask", dict(session_id="first", text="Read", ui_language="en", source="app",
        quote=quote, attachments=[dict(name="sample.txt", mime="text/plain", data="YWJj")])))["turn_id"]
    await until(lambda: not rig.service._drains)
    files = rig.history.get(target).attachments
    last = rig.seed("Later", "Later reply")
    draft(rig, last)
    rig.service.pages.store.write(turn_id=last, member_id=0, conversation_id=cid, title="Page", html="<p>Example</p>")
    tasks = TaskStore(conn, rig.wall)
    task = tasks.create(turn_id=last, session_id="old", text="Removed work", language="en")
    with conn:
        conn.execute("UPDATE worker_tasks SET state='done',finished_at_ms=?,cost_usd=1 WHERE id=?", (rig.wall(), task))
        conn.execute("UPDATE agent_inbox SET payload_json=json_set(payload_json,'$.draft_text','Original') WHERE turn_id=?", (target,))
        conn.execute("INSERT INTO conversation_context_summaries VALUES (?, 'Old', ?, 0)", (cid, last))
        conn.execute("INSERT INTO member_unread(member_id,conversation_id,unread_from) VALUES (0,?,?)", (cid, last))
    rig.service._conversation._save("Old summary", last)
    rig.service._gate._edits.add((0, cid))
    spent = rig.spent()
    assert tasks.for_brief(0, 5) and spent
    result = await rewind(rig, target, last)
    assert result == {"draft": {"text": "Original", "attachments": files, "quote": quote}}
    assert events[-2:] == [("conversations.changed", {"member_id": 0}), ("agent.turn", {"turn_id": 0, "member_id": 0})]
    assert [turn.id for turn in rig.history.list(limit=10)] == [kept]
    assert not rig.service._conversation.summary().text and (0, cid) not in rig.service._gate._edits
    for table in ("conversation_context_summaries", "pages", "email_drafts", "email_draft_versions", "member_unread"):
        assert not conn.execute(f"SELECT 1 FROM {table}").fetchone()
    assert rig.spent() == spent and tasks.get(task).cost_usd == 1 and not tasks.for_brief(0, 5)
    sent = await rig.call("agent.ask", dict(session_id="again", text="Read again", ui_language="en", source="app",
        attachments=[{"name": files[0]["name"], "stored_id": files[0]["id"]}]))
    assert sent["status"] == "done" and store.path(rig.history.get(sent["turn_id"]).attachments[0]["id"]).read_bytes() == b"abc"


@pytest.mark.parametrize("brain", [None, *CLI_IDS])
async def test_after_restart_the_next_request_has_only_kept_history(make_rig, client, monkeypatch, tmp_path, brain):
    rig = make_rig()
    rig.seed("Visible question", "Visible answer")
    target = rig.seed("Removed question", "Removed answer")
    last = rig.seed("Discarded question", "Discarded answer")
    calls = []

    async def run(driver, **kwargs):
        calls.append(kwargs)
        yield Event("session", "new")
        await cli_send(kwargs, "Ready.")
        yield Event("final", "Private.")

    if brain:
        model = f"cli:{brain}"
        rig.settings.set("agent_model", model)
        rig.service._cli_sessions.put(0, model, "old")
        assert rig.service._cli_sessions.get(0, model) == "old"
        monkeypatch.setattr(cli.Driver, "run", run)
    await rewind(rig, target, last)
    await rig.aclose()
    rig = make_rig()
    rig.service._cli_brains.home = tmp_path
    monkeypatch.setattr(rig.service._cli_brains, "command", lambda name: ["fake"])
    monkeypatch.setattr(rig.service._cli_brains, "available", lambda *a, **kw: True)
    client.chats = [chat("Ready."), chat("Done.")]
    for text in ("Fresh request", "Another request"):
        assert (await typed(rig, text))["status"] == "done"
        await until(lambda: not rig.service._drains)
    if brain:
        assert not calls[0]["session"]
        first, second = [call["user"] for call in calls]
    else:
        first, second = [str(call["messages"]) for call in client.chat_calls]
    assert "Visible question" in first and "Visible answer" in first and "Fresh request" in first
    assert "Removed" not in first and "Discarded" not in first and "Removed" not in second


@pytest.mark.parametrize("case,reason", [
    ("running", "running"), ("prediction", "running"), ("queued", "queued"), ("steering", "queued"),
    ("secret", "card"), ("connect", "card"), ("handback", "card"), ("question", "card"),
    ("started", "queued"), ("card", "card"), ("handed", "shared"), ("background", "background"), ("handoff", "shared"), ("exchange", "shared"),
    ("received", "shared"), ("reminder", "reminder"), ("receipt", "shared"), ("telegram", "shared"),
    ("consulted", "shared"), ("consulted-task", "shared"), ("outgoing", "shared"), ("exchanged", "shared"), ("template", "shared"),
    ("room-message", "shared"), ("routine", "shared"), ("pairing", "card"), ("proposal", "card"), ("sending", "card"), ("outbox", "card"),
    ("member-task", "shared"), ("revised", "shared"), ("offer", "card"), ("folding", "running"), ("retrying", "card"), ("effect", "card"),
])
async def test_rewind_refuses_unsettled_work_without_changes(make_rig, conn, case, reason):
    rig = make_rig()
    cid = rig.service.conversations.main()
    before = rig.seed("Kept", "Z")
    target = rig.seed("First", "A")
    rig.seed("Another owner message", "Answer")
    last = rig.seed("Last", "B")
    scope = (0, cid)
    if case == "running":
        rig.service._inflight_scopes["busy"] = scope
    if case == "exchange":
        exchange(rig.history, conversation_id=another_conversation(conn), source_turn_id=target, status="running")
    if case == "prediction":
        rig.service._predictions[last] = (rig.history.get(last), asyncio.get_running_loop().create_future())
    card = dict(turn_id=last, conversation_id=cid, member_id=0, language="en")
    if case == "secret":
        SecretCardStore(conn, rig.wall).open(**card, server_id="app", kind="env", secret="key", name="Key")
    if case == "connect":
        CardStore(conn, rig.wall).open(**card, app="notes", reconnect=False)
    if case == "handback":
        HandbackStore(conn, rig.wall).open(**card, run_id="run", reason="help", app="notes")
    if case == "question":
        task = TaskStore(conn, rig.wall).create(session_id="task", language="en", text="Work", turn_id=last)
        conn.execute("INSERT INTO owner_questions(id,task_id,turn_id,member_id,kind,payload,created_at_ms)"
                     " VALUES('question',?,?,0,'ask_owner','{}',1)", (task, last))
    if case == "card":
        rig.service._confirmation_cards.open(card_id="ask", turn_id=last, member_id=0, conversation_id=cid,
            source="run", kind="tool", service="", tool="write", summary="", reason="", digest="", always=False, language="en", wait_ms=10000)
    if case in ("handed", "received"):
        draft(rig, last)
    if case in ("sending", "revised", "offer"):
        draft(rig, before)
    if case == "folding":
        rig.service._conversation_of(0, cid)._folding = asyncio.get_running_loop().create_future()
    if case == "exchanged":
        exchange(rig.history, conversation_id=cid)
    with conn:
        if case == "handed":
            conn.execute("UPDATE email_drafts SET conversation_id=99, holder_id=2, turn_id=99")
        if case == "sending":
            conn.execute("UPDATE email_drafts SET state='sending'")
        if case == "revised":
            conn.execute("UPDATE email_drafts SET turn_id=?", (last,))
        if case == "offer":
            conn.execute("UPDATE email_drafts SET offer_to=2, offer_state='pending'")
        if case == "member-task":
            task = TaskStore(conn, rig.wall).create(session_id="handed", language="en", text="Review the report", turn_id=None)
            conn.execute("UPDATE worker_tasks SET source_turn_id=?, member_id=2, state='done' WHERE id=?", (last, task))
        if case == "template":
            conn.execute("INSERT INTO member_template_cards(id,turn_id,member_id,template,findings,avatar,state)"
                         " VALUES('template',?,0,'{}','[]','','draft')", (last,))
        if case == "pairing":
            conn.execute("INSERT INTO messaging_pairing_cards(id,turn_id,account,platform,member_id,code,who,expires_at_ms,state)"
                         " VALUES('pairing',?,'account','telegram',0,'123','Ann',?,'pending')", (before, rig.wall() + 60000))
        if case == "proposal":
            conn.execute("INSERT INTO connection_proposals(id,turn_id,member_id,conversation_id,language,server_id,fields,state)"
                         " VALUES('proposal',?,0,?,'en','notes','{}','draft')", (before, cid))
        if case == "outbox":
            task = TaskStore(conn, rig.wall).create(session_id="done", language="en", text="Work", turn_id=None)
            conn.execute("UPDATE worker_tasks SET state='done' WHERE id=?", (task,))
            conn.execute("INSERT INTO task_outbox(event_id,task_id,type,destination_turn_id,created_at_ms) VALUES('event',?,'result',?,0)",
                         (task, before))
        if case == "routine":
            routine = conn.execute("INSERT INTO routines(member_id,title,prompt,schedule,created_at_ms) VALUES(0,'Daily','Check','{}',1)").lastrowid
            conn.execute("INSERT INTO routine_runs(routine_id,started,status,turn_id) VALUES(?,1,'done',?)", (routine, last))
        if case == "room-message":
            room = conn.execute("INSERT INTO rooms(name,created) VALUES('Room',1)").lastrowid
            conn.execute("INSERT INTO room_messages(room_id,member_id,text,created,turn_id) VALUES(?,0,'Hi',1,?)", (room, last))
        if case == "outgoing":
            writer = rig.history.add(session_id="writer", question="Write it", prefix="", text="", status="failed", route="answer",
                                     conversation_id=another_conversation(conn))
            task = TaskStore(conn, rig.wall).create(session_id="handed", language="en", text="Write it", turn_id=writer)
            conn.execute("UPDATE worker_tasks SET source_turn_id=?, state='failed' WHERE id=?", (last, task))
        if case in ("received", "consulted", "consulted-task"):
            origin = rig.history.add(session_id="origin", question="Write it", prefix="", text="", status="done", route="answer",
                                     conversation_id=another_conversation(conn))
        if case == "received":
            conn.execute("UPDATE email_drafts SET author_id=2, origin_turn_id=?", (origin,))
        if case == "consulted":
            conn.execute("UPDATE agent_turns SET source_turn_id=? WHERE id=?", (origin, last))
        if case == "consulted-task":
            task = TaskStore(conn, rig.wall).create(session_id="asked", language="en", text="Question", turn_id=last)
            conn.execute("UPDATE worker_tasks SET source_turn_id=?, state='done' WHERE id=?", (origin, task))
        if case in ("queued", "steering", "started"):
            conn.execute("INSERT INTO agent_inbox(turn_id,request_id,member_id,conversation_id,seq,state,payload_json,created_at_ms)"
                         " VALUES (?,'waiting',0,?,1,?,'{}',0)", (last, cid, case))
        if case in ("background", "handoff", "reminder"):
            task = TaskStore(conn, rig.wall).create(session_id="task", language="en", text="Work", turn_id=target if case == "background" else None)
            if case == "handoff":
                conn.execute("UPDATE worker_tasks SET source_turn_id=?, member_id=2, state='waiting' WHERE id=?", (last, task))
            if case == "reminder":
                conn.execute("UPDATE worker_tasks SET dispatch_policy='alarm',idempotency_key=?,schedule_provenance=? WHERE id=?",
                             (f"alarm:0:conversation:{cid}", json.dumps({"conversation_id": cid}), task))
        if case == "receipt":
            rig.service.channel_receipts.claim("sent", last)
        if case == "retrying":
            rig.service.channel_receipts.claim("retry", before)
        if case == "effect":
            conn.execute("INSERT INTO tool_effects(turn_key,call_id,turn_id,tool,digest,state) VALUES ('turn','call',?,'notes','d','started')",
                         (before,))
        if case == "telegram":
            conn.execute("UPDATE agent_turns SET source='telegram' WHERE id=?", (last,))
    changes = conn.total_changes
    with pytest.raises(RpcError) as error:
        await rewind(rig, target, last)
    assert error.value.code == BUSY and error.value.message == reason == error.value.data["reason"]
    assert conn.total_changes == changes and rig.history.get(target) and rig.history.get(last)
    page = await rig.call("agent.history.list", {"around_id": target, "limit": 1})
    assert page["turns"][-1]["rewind_candidate"]


@pytest.mark.parametrize("case", ["queued", "steering", "steered", "routine", "room", "page", "setup", "last", "stale", "edited", "gone", "missing"])
async def test_rewind_rejects_ineligible_or_changed_messages(make_rig, conn, case):
    rig = make_rig()
    target = rig.seed("First", "A")
    last = rig.seed("Last", "B")
    seen = rig.history.get(last).read_id or last
    if case == "gone":
        middle, last = last, rig.seed("Third", "C")
        seen = rig.history.get(last).read_id or last
        await rewind(rig, middle, last)
    with conn:
        if case == "edited":
            conn.execute("INSERT INTO agent_inbox(turn_id,request_id,member_id,conversation_id,seq,state,payload_json,created_at_ms)"
                         " VALUES (?,'edit',0,?,1,'terminal',?,0)", (last, rig.service.conversations.main(), json.dumps({"read_id": 99})))
        if case in ("queued", "steering", "steered"):
            conn.execute("UPDATE agent_turns SET status=?,route=? WHERE id=?",
                         ("queued" if case == "queued" else "done", "answer" if case == "queued" else "owner_input", target))
        if case == "routine":
            conn.execute("UPDATE agent_turns SET source='routine' WHERE id=?", (target,))
        if case == "room":
            room = conn.execute("INSERT INTO rooms(name,created) VALUES('Room',1)").lastrowid
            thread = conn.execute("INSERT INTO room_threads(room_id,created) VALUES(?,1)", (room,)).lastrowid
            target = rig.history.add(session_id="room", question="Message", prefix="", route="room", text="Reply",
                                     scope="room", room_id=room, thread_id=thread, status="done")
        if case in ("page", "setup"):
            conn.execute("UPDATE agent_turns SET session_id=? WHERE id=?", (case + "-example", target))
        if case == "missing":
            conn.execute("UPDATE agent_turns SET attachments=? WHERE id=?", ('[{"name":"lost","mime":"text/plain"}]', target))
    with pytest.raises(RpcError) as error:
        await rewind(rig, last if case == "last" else target, target if case == "stale" else last, None if case == "stale" else seen)
    changed = case in ("stale", "edited", "gone")
    assert error.value.code == (BUSY if changed else INVALID_PARAMS) and (error.value.message == "changed") == changed
    assert rig.history.get(target) and (case == "gone" or rig.history.get(last))


async def test_a_busy_conversation_gives_its_reason_even_when_the_app_saw_another_order(make_rig, conn):
    rig = make_rig()
    cid = rig.service.conversations.main()
    target, middle, last = (rig.seed(text, "Answer") for text in ("First", "Second", "Third"))
    with conn:
        conn.execute("INSERT INTO agent_inbox(turn_id,request_id,member_id,conversation_id,seq,state,payload_json,created_at_ms)"
                     " VALUES (?,'waiting',0,?,1,'queued','{}',0)", (last, cid))
    with pytest.raises(RpcError) as error:
        await rewind(rig, target, middle)
    assert error.value.code == BUSY and error.value.data["reason"] == "queued"


async def test_rewind_follows_send_now_read_order_and_keeps_lines_of_earlier_turns(make_rig, conn):
    rig = make_rig()
    scope = (0, rig.service.conversations.main())

    def admit(question):
        return rig.history.add(session_id=question, question=question, prefix="", text="", status="done", route="answer",
                               source="app", admission="{}")

    last, target, kept = map(admit, ("Last", "Middle", "First"))
    inbox = rig.service._inbox
    for turn in (kept, target, last):
        assert inbox.promote(turn) and inbox.claim(scope)["turn_id"] == turn
        inbox.settle(turn, "completed")
    rig.history.add_message(kept, "reply", "Late reply")
    await rewind(rig, target, last)
    assert [row["id"] for row in await rig.turns()] == [kept]
    assert rig.history.messages([kept])[kept][0]["text"] == "Late reply"


async def test_rewind_rolls_back_the_whole_cut_on_failure(make_rig, conn):
    rig = make_rig()
    target, last = rig.seed("First", "A"), rig.seed("Last", "B")
    rig.service._conversation._save("Remember", last)
    conn.execute("CREATE TRIGGER fail_reset BEFORE INSERT ON agent_cli_generations BEGIN SELECT RAISE(ABORT,'reset'); END")
    with pytest.raises(RpcError, match="reset"):
        await rewind(rig, target, last)
    assert rig.history.get(target) and rig.history.get(last) and rig.service._conversation.summary().text == "Remember"


async def test_every_column_that_points_at_a_message_is_decided_for_going_back(make_rig, conn):
    make_rig()
    checked = {"agent_inbox.turn_id", "agent_turns.source_turn_id", "routine_runs.turn_id", "channel_receipts.turn_id", "connect_cards.turn_id",
               "connection_proposals.turn_id", "email_drafts.origin_turn_id", "email_drafts.turn_id", "handback_cards.turn_id",
               "member_template_cards.turn_id", "messaging_pairing_cards.turn_id", "owner_questions.turn_id", "permission_cards.turn_id",
               "room_exchanges.active_turn", "room_messages.turn_id", "room_reply_intents.turn_id", "secret_cards.turn_id",
               "proactive_tasks.plan_turn_id", "proactive_tasks.report_turn_id", "proactive_tasks.run_turn_id",
               "task_outbox.destination_turn_id", "worker_tasks.source_turn_id", "worker_tasks.turn_id"}
    removed_or_kept = {"agent_side_chat.through_turn", "agent_side_chat.turn_id", "agent_messages.after_turn_id", "agent_messages.turn_id", "agent_steps.turn_id", "agent_turn_versions.turn_id",
                       "computer_suggestions.turn_id", "conversation_context_summaries.through_turn_id", "agent_inbox.steered_into",
                       "attachment_owners.source_turn", "member_unread.unread_from", "run_metrics.run_id",
                       "conversation_summaries.through_turn_id", "message_reactions.turn_id", "messaging_card_accounts.turn_id",
                       "owner_questions.after_turn_id", "pages.turn_id", "room_exchange_turns.turn_id",
                       "scope_migrations.turn_id", "spend.turn_id", "tool_effects.turn_id", "turn_tool_events.turn_id",
                       "voice_call_turns.turn_id", "voice_calls.summary_id"}
    pointing = {"agent_inbox.steered_into", "member_unread.unread_from", "run_metrics.run_id"}
    for (table,) in conn.execute("SELECT name FROM sqlite_master WHERE type='table'"):
        refers = {row["from"] for row in conn.execute(f"PRAGMA foreign_key_list('{table}')") if row["table"] == "agent_turns"}
        pointing |= {f"{table}.{column['name']}" for column in conn.execute(f"PRAGMA table_info('{table}')") if column["name"] in refers
                     or (column["type"] == "INTEGER" and re.search(r"turn(_id)?$", column["name"]) and table != "agent_turns_fts")}
    assert all(conn.execute(f"SELECT 1 FROM pragma_table_info('{table}') WHERE name=?", (column,)).fetchone()
               for table, column in (("agent_inbox", "steered_into"), ("member_unread", "unread_from"), ("run_metrics", "run_id")))
    assert pointing == checked | removed_or_kept and not checked & removed_or_kept
    source = inspect.getsource(going_back)
    assert [column for column in checked if column.split(".")[0] not in source] == []


@pytest.mark.parametrize("pointer", ["plan_turn_id", "run_turn_id", "report_turn_id"])
async def test_a_task_of_raphaels_keeps_its_start_its_list_and_its_result(make_rig, conn, pointer):
    rig = make_rig()
    task = rig.service.conversations.create_task("Compare prices")
    start, target, held, last = (rig.history.add(session_id=session, question=question, prefix="", text="Answer", status="done",
        route="answer", source="app", conversation_id=task) for session, question in (
            ("proactive:1:run", "Start"), ("a", "Use another list"), ("b", "Shorter"), ("c", "Thanks")))
    with conn:
        conn.execute(f"INSERT INTO proactive_tasks(title,conversation_id,{pointer},created_at_ms) VALUES ('Compare prices',?,?,0)", (task, held))
    with pytest.raises(RpcError) as error:
        await rewind(rig, target, last, conversation=task)
    assert error.value.message == "shared" and rig.history.get(target) and rig.history.get(held)
    with conn:
        conn.execute(f"UPDATE proactive_tasks SET {pointer}=?", (start,))
    with pytest.raises(RpcError) as error:
        await rewind(rig, start, last, conversation=task)
    assert error.value.code == INVALID_PARAMS and not going_back.candidate(rig.history.get(start))
    await rewind(rig, target, last, conversation=task)
    assert rig.history.get(start) and not any(rig.history.get(turn) for turn in (target, held, last))


async def test_cancelling_a_message_the_member_already_read_keeps_it(make_rig, conn):
    rig = make_rig()
    host = rig.seed("Working", "Answer")
    steer = rig.history.add(session_id="steer", question="Also this", prefix="", text="", status="done", route="owner_input", source="app")
    with conn:
        conn.execute("INSERT INTO agent_inbox(turn_id,request_id,member_id,conversation_id,seq,state,outcome,steered_into,payload_json,"
                     "created_at_ms) VALUES (?,'steer',0,?,1,'terminal','steered',?,'{}',0)", (steer, rig.service.conversations.main(), host))
    assert await rig.call("agent.history.retract", {"member_id": 0, "session_id": "steer", "turn_id": steer}) == {"deleted": 0, "read": True}
    assert rig.history.get(steer) and rig.history.get(host)


@pytest.mark.parametrize("state", ["running", "withdrawn"])
async def test_a_routine_run_the_owner_is_shown_nothing_of_never_holds_going_back(make_rig, conn, state):
    rig = make_rig()
    kept, target, last = rig.seed("Kept", "Z"), rig.seed("First", "A"), rig.seed("Last", "B")
    quiet = rig.history.add(session_id="routine:1", question="Patrol", route="routine", prefix="", text="", status=state,
                            source="routine", conversation_id=rig.service.conversations.main())
    unseen_run(conn, quiet)
    assert (await rewind(rig, target, last))["draft"]["text"] == "First"
    assert [turn.id for turn in rig.history.list(limit=10)] == [kept] and rig.history.get(quiet)


async def test_expired_cards_do_not_hold_going_back(make_rig, conn):
    rig = make_rig()
    cid = rig.service.conversations.main()
    before = rig.seed("Kept", "Z")
    target, last = rig.seed("First", "A"), rig.seed("Last", "B")
    rig.service._cards = ConnectorCards(conn, None, None, now_ms=rig.wall)
    rig.service._cards.store.open(turn_id=before, member_id=0, conversation_id=cid, language="en", app="gmail", reconnect=False)
    with pytest.raises(RpcError) as error:
        await rewind(rig, target, last)
    assert error.value.message == "card"
    rig.wall.now += 26 * 3_600_000
    await rewind(rig, target, last)
    assert rig.history.get(before) and not rig.history.get(target)


async def test_the_running_app_goes_back_with_its_own_cards(tmp_path):
    app = App(data_dir=tmp_path, fake_llm=True)
    try:
        cid = app.agent.conversations.main()
        kept, target, last = [app.agent._history.add(session_id=text, question=text, route="answer", prefix="", text="Done", status="done",
                                                     source="app", conversation_id=cid) for text in ("Kept", "First", "Last")]
        went = await app.call("agent.history.rewind", dict(member_id=0, conversation_id=cid, turn_id=target,
                                                           expected_last_turn_id=last, expected_last_position=last))
        assert went["draft"]["text"] == "First" and [turn.id for turn in app.agent._history.list(limit=10)] == [kept]
    finally:
        await app.aclose()


@pytest.mark.parametrize("case", ["first", "edited", "greeting"])
async def test_going_back_to_the_first_message_clears_the_title_made_from_it(make_rig, conn, case):
    rig = make_rig()
    cid = rig.service.conversations.main()
    if case == "greeting":
        rig.seed("", "Hello")
    first, last = rig.seed("Confidential project Bluejay", "A"), rig.seed("Later", "B")
    rig.service.conversations.touch(cid, "Confidential project Bluejay")
    if case == "edited":
        conn.execute("UPDATE agent_turns SET question='Revised request' WHERE id=?", (first,))
    await rewind(rig, first, last)
    assert rig.service.conversations.get(cid, 0)["title"] == ""


async def test_going_back_to_a_later_message_keeps_the_title(make_rig, conn):
    rig = make_rig()
    cid = rig.service.conversations.main()
    rig.seed("Plan the trip", "A")
    later, last = rig.seed("Later", "B"), rig.seed("Last", "C")
    rig.service.conversations.touch(cid, "Plan the trip")
    await rewind(rig, later, last)
    assert rig.service.conversations.get(cid, 0)["title"] == "Plan the trip"
