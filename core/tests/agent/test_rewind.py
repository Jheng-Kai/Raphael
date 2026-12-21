import asyncio
import json

import pytest

from raphael_core.agent.cli import loop as cli
from raphael_core.agent.cli.drivers import Event
from raphael_core.agent.drafts import DraftStore
from raphael_core.background.tasks import TaskStore
from raphael_core.brain.clis import CLI_IDS
from raphael_core.computer.handback import HandbackStore
from raphael_core.connectors.cards import CardStore
from raphael_core.connectors.secret_cards import SecretCardStore
from raphael_core.protocol import BUSY, INVALID_PARAMS, RpcError
from raphael_core.services.attachment_store import AttachmentStore
from second_conversation import another_conversation
from .test_conversation_cleanup import exchange
from .test_narration import chat, typed
from .test_service import make_rig, until


def rewind(rig, turn, last, position=None):
    seen = position if position is not None else rig.history.get(last).read_id or last
    return rig.call("agent.history.rewind", dict(member_id=0, conversation_id=rig.service.conversations.main(),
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
    exchanged = exchange(rig.history, conversation_id=cid)
    last = rig.seed("Later", "Later reply")
    draft(rig, last)
    rig.service.pages.store.write(turn_id=last, member_id=0, conversation_id=cid, title="Page", html="<p>Example</p>")
    tasks = TaskStore(conn, rig.wall)
    task = tasks.create(turn_id=last, session_id="old", text="Removed work", language="en")
    with conn:
        conn.execute("UPDATE worker_tasks SET state='done',finished_at_ms=?,cost_usd=1 WHERE id=?", (rig.wall(), task))
        conn.execute("UPDATE agent_inbox SET payload_json=json_set(payload_json,'$.draft_text','Original') WHERE turn_id=?", (target,))
        conn.execute("INSERT INTO conversation_context_summaries VALUES (?, 'Old', ?, 0)", (cid, last))
    rig.service._conversation._save("Old summary", last)
    rig.service._gate._edits.add((0, cid))
    spent = rig.spent()
    assert tasks.for_brief(0, 5) and spent
    result = await rewind(rig, target, last)
    assert result == {"draft": {"text": "Original", "attachments": files, "quote": quote}}
    assert events[-2:] == [("conversations.changed", {"member_id": 0}), ("agent.turn", {"turn_id": 0, "member_id": 0})]
    assert [turn.id for turn in rig.history.list(limit=10)] == [kept] and not rig.history.get(exchanged)
    assert not rig.service._conversation.summary().text and (0, cid) not in rig.service._gate._edits
    for table in ("conversation_context_summaries", "pages", "email_drafts", "email_draft_versions"):
        assert not conn.execute(f"SELECT 1 FROM {table}").fetchone()
    assert rig.spent() == spent and tasks.get(task).cost_usd == 1 and not tasks.for_brief(0, 5)
    sent = await rig.call("agent.ask", dict(session_id="again", text="Read again", ui_language="en", source="app",
        attachments=[{"name": files[0]["name"], "stored_id": files[0]["id"]}]))
    assert sent["status"] == "done" and store.path(rig.history.get(sent["turn_id"]).attachments[0]["id"]).read_bytes() == b"abc"


@pytest.mark.parametrize("brain", [None, *CLI_IDS])
async def test_after_restart_the_next_request_has_only_kept_history_and_one_file_note(make_rig, client, monkeypatch, tmp_path, brain):
    rig = make_rig()
    rig.seed("Visible question", "Visible answer")
    target = rig.seed("Removed question", "Removed answer")
    last = rig.seed("Discarded question", "Discarded answer")
    calls = []

    async def run(driver, **kwargs):
        calls.append(kwargs)
        yield Event("session", "new")
        yield Event("final", "Ready.")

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
    assert "Removed" not in first and "Discarded" not in first
    from raphael_core.agent.rewind import FILES_LEFT
    assert first.count(FILES_LEFT) == 1 and FILES_LEFT not in second


@pytest.mark.parametrize("case,reason", [
    ("running", "running"), ("prediction", "running"), ("queued", "queued"), ("steering", "queued"),
    ("secret", "card"), ("connect", "card"), ("handback", "card"), ("question", "card"),
    ("started", "queued"), ("card", "card"), ("handed", "card"), ("background", "background"), ("handoff", "background"), ("exchange", "background"),
    ("received", "card"), ("reminder", "reminder"), ("receipt", "shared"), ("telegram", "shared"),
    ("consulted", "shared"), ("consulted-task", "shared"),
])
async def test_rewind_refuses_unsettled_work_without_changes(make_rig, conn, case, reason):
    rig = make_rig()
    cid = rig.service.conversations.main()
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
    with conn:
        if case == "handed":
            conn.execute("UPDATE email_drafts SET conversation_id=99, holder_id=2, turn_id=99")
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
        if case == "telegram":
            conn.execute("UPDATE agent_turns SET source='telegram' WHERE id=?", (last,))
    before = conn.total_changes
    with pytest.raises(RpcError) as error:
        await rewind(rig, target, last)
    assert error.value.code == BUSY and error.value.message == reason == error.value.data["reason"]
    assert conn.total_changes == before and rig.history.get(target) and rig.history.get(last)
    page = await rig.call("agent.history.list", {"around_id": target, "limit": 1})
    assert page["turns"][-1]["rewind_candidate"]


@pytest.mark.parametrize("case", ["queued", "steering", "steered", "routine", "room", "page", "setup", "last", "stale", "edited", "missing"])
async def test_rewind_rejects_ineligible_or_changed_messages(make_rig, conn, case):
    rig = make_rig()
    target = rig.seed("First", "A")
    last = rig.seed("Last", "B")
    seen = rig.history.get(last).read_id or last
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
    assert error.value.code == INVALID_PARAMS and rig.history.get(target) and rig.history.get(last)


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
