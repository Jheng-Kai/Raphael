import asyncio
import base64
import json
from types import SimpleNamespace

import pytest
from harness_kit import message_args

from raphael_core.agent.cli import loop as cli
from raphael_core.agent.cli.drivers import Event
from raphael_core.brain.settings import SettingsStore

from .test_service import claude_child, make_rig, rig, until
from .test_narration import chat, typed
from .test_owner_questions import wired
from background.conftest import plugins

QUEUED_ANSWER_S = 10


async def blocked_cli(make_rig, monkeypatch, tmp_path, brain="codex", **parts):
    started, release = asyncio.Event(), asyncio.Event()
    calls = []
    active = 0

    class Driver:
        def __init__(self, *args, **kwargs):
            pass

        async def interrupt(self):
            pass

        async def run(self, **kwargs):
            nonlocal active
            active += 1
            assert active == 1
            calls.append(kwargs)
            try:
                if len(calls) == 1:
                    yield Event("turn", "turn-1")
                    started.set()
                    await release.wait()
                [loop] = rig.service._cli_loops
                await loop._tool("answer", "send_message", message_args(f"Answer {len(calls)}"))
                yield Event("final", "Private.")
            finally:
                active -= 1

    monkeypatch.setattr(cli, "Driver", Driver)
    rig = make_rig(**parts)
    rig.service._cli_brains.home = tmp_path
    monkeypatch.setattr(rig.service._cli_brains, "command", lambda name: ["fake"])
    monkeypatch.setattr(rig.service._cli_brains, "available", lambda *a, **k: True)
    SettingsStore(rig.conn).set("agent_model", f"cli:{brain}:fake")
    first = asyncio.create_task(typed(rig, "Request A"))
    await asyncio.wait_for(started.wait(), 2)
    return rig, first, release, calls


@pytest.mark.parametrize("reserved_first", [False, True])
async def test_update_waits_for_accepted_messages_and_leaves_new_ones_queued(make_rig, client, conn, tmp_path, monkeypatch, reserved_first):
    from raphael_core.members.service import MembersService

    members = MembersService(conn, tmp_path, background=SimpleNamespace())
    rig = make_rig(team=members)
    members.register(rig.rpc)
    client.chats = [chat("Finished.")]
    restore = rig.service._restore_queued_ask
    reservations = []

    async def restore_during_update(row):
        assert row["state"] == "started" and not members.activity.running
        reservations.append((await rig.call("members.reserve_update"))["reserved"])
        return await restore(row)

    monkeypatch.setattr(rig.service, "_restore_queued_ask", restore_during_update)
    try:
        if reserved_first:
            assert (await rig.call("members.reserve_update"))["reserved"]
        answer = await typed(rig)
        turn_id = answer["turn_id"]
        if reserved_first:
            assert answer["status"] == rig.service._inbox.get(turn_id)["state"] == "queued"
            await rig.call("members.reserve_update", {"release": True})
            assert not (await rig.call("members.reserve_update"))["reserved"]
        await until(lambda: not rig.service._drains)
        assert reservations == [False]
        assert rig.service._inbox.get(turn_id)["outcome"] == "completed"
        assert rig.service.turn(turn_id).text == "Finished."
        assert (await rig.call("members.reserve_update"))["reserved"]
    finally:
        await rig.call("members.reserve_update", {"release": True})
        await members.aclose()


async def test_cli_busy_input_is_admitted_immediately_and_starts_the_next_turn_together_in_order(make_rig, monkeypatch, tmp_path):
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path)
    try:
        b = await asyncio.wait_for(typed(rig, "Request B"), QUEUED_ANSWER_S)
        c = await asyncio.wait_for(typed(rig, "Request C"), QUEUED_ANSWER_S)
        assert b["status"] == c["status"] == "queued"
        queued = list(reversed(await rig.turns()))
        assert [t["question"] for t in queued] == ["Request A", "Request B", "Request C"]
        assert queued[1]["queue_seq"] < queued[2]["queue_seq"]
        assert "read_id" not in queued[1] and "read_id" not in queued[2]
        release.set()
        assert (await first)["text"] == "Answer 1"
        await until(lambda: len(calls) == 2 and not rig.service._drains)
        assert rig.service.turn(b["turn_id"]).text == "Answer 2"
        assert calls[1]["user"].index("Request B") < calls[1]["user"].index("Request C")
        assert rig.service._inbox.get(c["turn_id"])["outcome"] == "steered"
        a, b, c = reversed(await rig.turns())
        assert a["read_id"] < c["id"] < b["read_id"] < c["read_id"]
        assert "queue_seq" not in b and "queue_seq" not in c
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


async def test_fifty_messages_have_no_cap_and_reach_the_next_turn_in_order(make_rig, monkeypatch, tmp_path):
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path)
    try:
        for n in range(1, 50):
            assert (await asyncio.wait_for(typed(rig, f"Queued request {n:02}"), QUEUED_ANSWER_S))["status"] == "queued"
        release.set()
        await first
        await until(lambda: len(calls) == 2 and not rig.service._drains, timeout=60)
        places = [calls[1]["user"].index(f"Queued request {n:02}") for n in range(1, 50)]
        assert places == sorted(places)
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


@pytest.mark.parametrize('with_id', [True, False])
async def test_withdrawn_queued_message_never_calls_the_model(make_rig, monkeypatch, tmp_path, with_id):
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path)
    try:
        reply = await asyncio.wait_for(typed(rig, "Withdraw this"), QUEUED_ANSWER_S)
        turn = rig.service.turn(reply["turn_id"])
        await rig.call("agent.history.retract", {"session_id": turn.session_id, **({'turn_id': turn.id} if with_id else {})})
        release.set()
        await first
        await until(lambda: not rig.service._drains)
        assert len(calls) == 1
        row = rig.conn.execute("SELECT state,outcome FROM agent_inbox WHERE turn_id=?", (turn.id,)).fetchone()
        assert tuple(row) == ("terminal", "cancelled")
        assert 'Withdraw this' not in rig.service._history.sent(50)
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


async def test_stop_returns_all_queued_payloads_in_order_and_does_not_drain(make_rig, monkeypatch, tmp_path):
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path)
    try:
        b = await asyncio.wait_for(typed(rig, "Second request"), QUEUED_ANSWER_S)
        attachment = {"name": "example.txt", "mime": "text/plain", "data": base64.b64encode(b"example").decode()}
        await asyncio.wait_for(rig.call("agent.ask", {"session_id": "with-file", "source": "app", "text": "Third request", "ui_language": "en", "attachments": [attachment]}), QUEUED_ANSWER_S)
        running = next(t for t in await rig.turns() if t["status"] == "running")
        stopped = await rig.call("agent.history.stop", {"session_id": running["session_id"]})
        assert [item["text"] for item in stopped["returned"]] == ["Request A", "Second request", "Third request"]
        assert stopped["returned"][2]["attachments"][0]["name"] == "example.txt"
        release.set()
        await first
        await until(lambda: not rig.service._drains)
        assert len(calls) == 1
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


@pytest.mark.parametrize('ending', ['failure', 'limit', 'cancel'])
async def test_unread_steer_survives_loop_end_as_the_next_turn(make_rig, client, ending):
    rig = make_rig()
    started, release = asyncio.Event(), asyncio.Event()

    async def failing(**kwargs):
        started.set()
        await release.wait()
        if ending == 'limit':
            from raphael_core.worker.loop import Stop
            raise Stop('limit_model')
        raise ValueError("synthetic failure")

    client.chats = [failing, *([chat("Reached the limit")] if ending == 'limit' else []), chat("Recovered addition")]
    first = asyncio.create_task(typed(rig, "Original"))
    await asyncio.wait_for(started.wait(), 2)
    assert (await typed(rig, "Important addition"))["steered"]
    if ending == 'cancel':
        await rig.call('agent.cancel', {'session_id': 'live'})
    release.set()
    await asyncio.gather(first, return_exceptions=True)
    await until(lambda: any(t.text == "Recovered addition" for t in rig.service._history.list()))
    assert "Important addition" in str(client.chat_calls[-1]["messages"])


def test_owner_input_tickets_distinguish_read_from_leftover():
    from raphael_core.worker.owner_input import OwnerInput
    inbox = OwnerInput()
    assert inbox.add("Read", ticket="one")
    assert inbox.drain() == [{"role": "user", "content": "Read"}]
    assert inbox.add("Unread", ticket="two")
    assert inbox.consumed("one")
    assert inbox.leftover() == ["two"]
    assert not inbox.consumed("two")


@pytest.mark.parametrize("refused", [False, True])
async def test_codex_steer_uses_the_active_ids_and_refusal_does_not_fail_the_turn(refused):
    from raphael_core.agent.cli.drivers import Driver
    driver = Driver("codex", ["fake"])
    packets, sent = asyncio.Queue(), []
    ready = asyncio.Event()

    async def send(packet):
        sent.append(packet)
        method = packet.get('method')
        if method == 'initialize':
            await packets.put({'id': packet['id'], 'result': {}})
        elif method == 'thread/start':
            await packets.put({'id': packet['id'], 'result': {'thread': {'id': 'thread-one'}}})
        elif method == 'turn/start':
            await packets.put({'id': packet['id'], 'result': {'turn': {'id': 'turn-one'}}})
            await packets.put({'method': 'item/started', 'params': {'item': {'type': 'mcpToolCall', 'id': 'tool', 'tool': 'local_time'}}})
        elif method == 'turn/steer':
            await packets.put({'id': packet['id'], **({'error': {'message': 'ActiveTurnNotSteerable'}} if refused else {'result': {'turnId': 'turn-one'}})})

    driver.child = SimpleNamespace(send=send, cwd='.')
    driver._read = packets.get

    async def consume():
        events = []
        async for event in driver._rpc('Original', 'Persona', '', '', None, None):
            events.append(event)
            if event.kind == 'tool_start':
                ready.set()
        return events

    task = asyncio.create_task(consume())
    try:
        await asyncio.wait_for(ready.wait(), 2)
        assert await driver.steer('New condition') is not refused
        steer = next(packet for packet in sent if packet.get('method') == 'turn/steer')
        assert steer['params'] == {'threadId': 'thread-one', 'expectedTurnId': 'turn-one', 'input': [{'type': 'text', 'text': 'New condition'}]}
        await packets.put({'method': 'item/completed', 'params': {'item': {'type': 'agentMessage', 'text': 'Original answer'}}})
        await packets.put({'method': 'turn/completed', 'params': {'turn': {'status': 'completed'}}})
        assert (await task)[-1] == Event('final', 'Original answer')
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.parametrize("answered", [True, False])
async def test_codex_steer_waits_for_codex_or_the_end_of_its_turn_never_a_clock(answered):
    from raphael_core.agent.cli.drivers import Driver
    driver = Driver("codex", ["fake"])
    packets, steers = asyncio.Queue(), []
    ready = asyncio.Event()

    async def send(packet):
        method = packet.get("method")
        if method == "initialize":
            await packets.put({"id": packet["id"], "result": {}})
        elif method == "thread/start":
            await packets.put({"id": packet["id"], "result": {"thread": {"id": "thread-one"}}})
        elif method == "turn/start":
            await packets.put({"id": packet["id"], "result": {"turn": {"id": "turn-one"}}})
            await packets.put({"method": "item/started", "params": {"item": {"type": "mcpToolCall", "id": "tool", "tool": "local_time"}}})
        elif method == "turn/steer":
            steers.append(packet)

    driver.child = SimpleNamespace(send=send, cwd=".")
    driver._read = packets.get

    async def consume():
        async for event in driver._rpc("Original", "Persona", "", "", None, None):
            if event.kind == "tool_start":
                ready.set()

    task = asyncio.create_task(consume())
    try:
        await asyncio.wait_for(ready.wait(), 2)
        steering = asyncio.create_task(driver.steer("New condition"))
        while not steers:
            await asyncio.sleep(0)
        loop = asyncio.get_running_loop()
        clock = loop.time
        loop.time = lambda: clock() + 3600
        try:
            await asyncio.sleep(0.05)
        finally:
            loop.time = clock
        assert not steering.done()
        if answered:
            await packets.put({"id": steers[0]["id"], "result": {"turnId": "turn-one"}})
        else:
            await packets.put({"method": "turn/completed", "params": {"turn": {"status": "completed"}}})
        assert await asyncio.wait_for(steering, 2) is answered
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.parametrize('accepted', [True, False])
async def test_codex_receipt_at_completion_consumes_once_or_queues_for_next_turn(make_rig, monkeypatch, tmp_path, accepted):
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path, brain='codex')
    loop = rig.service._owner_loops[(0, rig.service.conversations.main(0))]
    async def steer(text):
        release.set()
        await asyncio.sleep(0)
        return accepted
    loop.driver.steer = steer
    try:
        addition = await typed(rig, 'Next condition')
        await first
        await until(lambda: not rig.service._drains)
        assert bool(addition.get('steered')) is accepted
        row = rig.service._inbox.get(addition['turn_id'])
        assert row['outcome'] == ('steered' if accepted else 'completed')
        assert len(calls) == 2
        assert "Next condition" in calls[1]["user"]
        assert ("send_message" in calls[1]["user"]) is accepted
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


@pytest.mark.parametrize('quick', [False, True])
async def test_a_message_while_background_work_runs_in_its_conversation_joins_that_work(make_rig, quick):
    rig = make_rig()
    joined, held = [], set()

    async def steer(member_id, conversation_id, text, ticket=None):
        joined.append((member_id, conversation_id, text))
        if ticket is not None:
            held.add(ticket)
        return True

    rig.service._background.steer = steer
    rig.service._background.words_held = lambda: set(held)
    rig.service._background.joinable = lambda member_id, conversation_id: True
    params = {"session_id": "joining", "text": "Also check the second file", "ui_language": "en", "source": "app"}
    answer = await rig.call("agent.ask", {**params, "destination": "quick"} if quick else params)
    assert answer["steered"] is True
    assert [text for *_, text in joined] == ["Also check the second file"]
    assert rig.service._inbox.get(answer["turn_id"])["state"] == "steering"
    held.discard(answer["turn_id"])
    origin = rig.history.add(session_id="work", question="Check the files", route="delegate",
                             prefix="", text="", status="running", conversation_id=joined[0][1])
    rig.service._background.owner_read(answer["turn_id"], 0, origin)
    assert rig.service._inbox.get(answer["turn_id"])["outcome"] == "steered"
    assert not rig.service._drains


async def test_a_message_the_background_work_turns_down_waits_for_its_own_turn(make_rig, client):
    rig = make_rig()

    async def steer(member_id, conversation_id, text, ticket=None):
        return False

    rig.service._background.steer = steer
    client.chats = [chat("Done separately.")]
    answer = await typed(rig, "A separate question")
    assert "steered" not in answer and answer["text"] == "Done separately."
    await until(lambda: not rig.service._drains)
    assert rig.service._inbox.get(answer["turn_id"])["outcome"] == "completed"
    assert len(client.chat_calls) == 1


async def test_stop_takes_back_the_request_nothing_answered_yet_instead_of_leaving_it_cancelled(make_rig, monkeypatch, tmp_path):
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path)
    try:
        running = next(t for t in await rig.turns() if t["status"] == "running")
        stopped = await rig.call("agent.history.stop", {"session_id": running["session_id"], "member_id": 0})
        assert [item["text"] for item in stopped["returned"]] == ["Request A"]
        assert rig.history.get(running["id"]) is None
        assert not [t for t in await rig.turns() if t["question"] == "Request A"]
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


@pytest.mark.parametrize("answer", ["reply", "media", "card"])
async def test_stop_keeps_a_request_that_was_answered_or_acted_on(make_rig, monkeypatch, tmp_path, answer):
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path)
    try:
        running = next(t for t in await rig.turns() if t["status"] == "running")
        if answer == "card":
            rig.service.pages.store.write(turn_id=running["id"], member_id=0, conversation_id=running["conversation_id"], title="Plan", html="<p>Plan</p>")
        elif answer == "media":
            media = {"attachment": {"id": "a" * 32 + ".pdf", "name": "plan.pdf", "mime": "application/pdf"}}
            rig.history.add_message(running["id"], answer, json.dumps(media))
        else:
            rig.history.add_message(running["id"], answer, "Looking at it now.")
        before = next(t for t in await rig.turns() if t["id"] == running["id"])
        stopped = await rig.call("agent.history.stop", {"session_id": running["session_id"], "member_id": 0})
        assert "returned" not in stopped
        ended = next(t for t in await rig.turns() if t["id"] == running["id"])
        assert ended["status"] == "cancelled"
        assert ended["question"] == "Request A"
        assert ended["messages"] == before["messages"]
        assert ended["text"] == ("Looking at it now." if answer == "reply" else "") and not ended["prefix"]
        assert "cancel" not in json.dumps([ended["messages"], ended["text"], ended["prefix"]]).lower()
        assert "已取消" not in json.dumps(ended, ensure_ascii=False)
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


@pytest.mark.parametrize("kind", ["progress", "thinking", "event", "step", "reply"])
async def test_stop_takes_back_a_request_with_only_thinking_or_a_blank_reply(make_rig, monkeypatch, tmp_path, kind):
    from raphael_core.agent.steps import Step

    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path)
    try:
        running = next(t for t in await rig.turns() if t["status"] == "running")
        if kind == "step":
            rig.history.add_steps(running["id"], [Step(kind="tool", tool="web_search", server="Raphael", outcome="ok", ms=10)])
        else:
            rig.history.add_message(running["id"], kind, " \t\n" if kind == "reply" else "Looking at it now.")
        stopped = await rig.call("agent.history.stop", {"session_id": running["session_id"], "member_id": 0})
        assert [item["text"] for item in stopped["returned"]] == ["Request A"]
        assert rig.history.get(running["id"]) is None
        assert not [t for t in await rig.turns() if t["question"] == "Request A"]
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


async def test_stop_ignores_a_reply_and_turn_text_written_during_cancellation(make_rig, monkeypatch, tmp_path):
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path)
    try:
        running = next(t for t in await rig.turns() if t["status"] == "running")
        cancel = rig.service._cancel

        async def cancel_with_reply(params):
            result = await cancel(params)
            rig.history.add_message(running["id"], "reply", "Late reply")
            rig.history.resolve(running["id"], prefix="", text="Stop text", status="cancelled")
            return result

        monkeypatch.setattr(rig.service, "_cancel", cancel_with_reply)
        stopped = await rig.call("agent.history.stop", {"session_id": running["session_id"], "member_id": 0})
        assert [item["text"] for item in stopped["returned"]] == ["Request A"]
        assert rig.history.get(running["id"]) is None
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


async def test_retract_leaves_other_work_in_the_same_session_running(make_rig, monkeypatch, tmp_path):
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path)
    try:
        [running] = rig.history.for_session("live")
        earlier = rig.history.add(session_id="live", question="Earlier question", route="answer", prefix="",
                                  text="", status="cancelled", source="app")
        result = await rig.call("agent.history.retract", dict(session_id="live", turn_id=earlier))
        assert result == {"deleted": 1}
        assert rig.history.get(running.id).status == "running"
        release.set()
        assert (await first)["text"] == "Answer 1"
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


@pytest.mark.parametrize("text", ["Read this", ""])
async def test_stop_during_attachment_storage_returns_the_request(make_rig, tmp_path, monkeypatch, text):
    import threading
    from raphael_core.services.attachment_store import AttachmentStore
    from raphael_core.services.attachments import Attachment

    store = AttachmentStore(tmp_path)
    rig = make_rig(attachment_store=store)
    entered, release = threading.Event(), threading.Event()
    save = store.save
    def blocked(file):
        entered.set()
        assert release.wait(8)
        return save(file)
    monkeypatch.setattr(store, "save", blocked)
    quote = {"text": "Earlier", "author": "owner"}
    file = Attachment("note.txt", "text/plain", b"note")
    request = asyncio.create_task(rig.service.ask("upload", text, "en", "app", attachments=[file], quote=quote))
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        stop = asyncio.create_task(rig.call("agent.history.stop", dict(session_id="upload")))
        await until(lambda: rig.service._admitting[0].admission_stopped)
        release.set()
        [draft] = (await stop)["returned"]
        [stored] = draft.pop("attachments")
        assert store.path(stored["id"]).read_bytes() == b"note"
        assert stored["name"] == file.name
        assert draft == dict(session_id="upload", text=text, quote=quote)
        assert (await request)["turn_id"] == 0
        assert not rig.history.for_session("upload")
    finally:
        release.set()
        await asyncio.gather(request, return_exceptions=True)


def slow_skill(conn, tmp_path, monkeypatch):
    from raphael_core.members.service import MembersService

    members = MembersService(conn, tmp_path, background=SimpleNamespace())
    entered, release = asyncio.Event(), asyncio.Event()

    async def resolve(member_id, text, *, on_failure=None):
        if not text.startswith("/review"):
            return text, False
        entered.set()
        await release.wait()
        return text + "\n\nSKILL DOCUMENT", True

    monkeypatch.setattr(members, "resolve_slash_async", resolve)
    return members, entered, release


@pytest.mark.parametrize("busy", [True, False])
async def test_stop_returns_a_request_whose_skill_is_still_loading(make_rig, conn, monkeypatch, tmp_path, busy):
    members, entered, loaded = slow_skill(conn, tmp_path, monkeypatch)
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path, team=members)
    if not busy:
        release.set()
        await first
        await until(lambda: not rig.service._drains)
    asked = len(calls)
    review = asyncio.create_task(rig.call("agent.ask", {
        "session_id": "review", "source": "app", "text": "/review the patch", "ui_language": "en",
        "quote": {"text": "Earlier", "author": "owner"}}))
    try:
        await asyncio.wait_for(entered.wait(), 5)
        stopped = await rig.call("agent.history.stop", {"session_id": "live" if busy else "review"})
        assert stopped["returned"][-1] == dict(session_id="review", text="/review the patch", attachments=[],
                                               quote={"text": "Earlier", "author": "owner"})
        release.set()
        loaded.set()
        assert (await review)["turn_id"] == 0
        await asyncio.gather(first, return_exceptions=True)
        await until(lambda: not rig.service._drains)
        assert len(calls) == asked
        assert not rig.history.for_session("review")
    finally:
        release.set()
        loaded.set()
        await asyncio.gather(first, review, return_exceptions=True)
        await members.aclose()


async def test_stop_does_not_wait_for_the_skill_of_a_request_in_front_of_a_file(make_rig, conn, monkeypatch, tmp_path):
    from raphael_core.services.attachment_store import AttachmentStore

    members, entered, loaded = slow_skill(conn, tmp_path, monkeypatch)
    store = AttachmentStore(tmp_path / "files")
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path, team=members, attachment_store=store)
    file = {"name": "note.txt", "mime": "text/plain", "data": base64.b64encode(b"note").decode()}

    def say(session, text, **more):
        return rig.call("agent.ask", {"session_id": session, "source": "app", "text": text, "ui_language": "en", **more})

    review = asyncio.create_task(say("review", "/review the patch"))
    later = []
    try:
        await asyncio.wait_for(entered.wait(), 5)
        entered.clear()
        later = [asyncio.create_task(say("upload", "/review this file", attachments=[file]))]
        await until(lambda: len(rig.service._admitting) == 2)
        stopped = await asyncio.wait_for(rig.call("agent.history.stop", {"session_id": "live"}), 5)
        drafts = stopped["returned"][-2:]
        assert [draft["text"] for draft in drafts] == ["/review the patch", "/review this file"]
        assert store.path(drafts[1]["attachments"][0]["id"]).read_bytes() == b"note"
        assert [(await asyncio.wait_for(task, 5))["turn_id"] for task in (review, *later)] == [0, 0]
        later.append(asyncio.create_task(say("next", "Then write the summary")))
        assert (await asyncio.wait_for(later[1], 5))["turn_id"]
        assert not entered.is_set() and not loaded.is_set()
        assert not rig.history.for_session("review") and not rig.history.for_session("upload")
    finally:
        release.set()
        loaded.set()
        await asyncio.gather(first, review, *later, return_exceptions=True)
        await members.aclose()


async def test_cancel_lets_go_of_a_request_whose_skill_is_still_loading(make_rig, conn, monkeypatch, tmp_path):
    members, entered, loaded = slow_skill(conn, tmp_path, monkeypatch)
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path, team=members)
    review = asyncio.create_task(rig.call("agent.ask", {
        "session_id": "review", "source": "app", "text": "/review the patch", "ui_language": "en"}))
    try:
        await asyncio.wait_for(entered.wait(), 5)
        assert await rig.call("agent.history.retract", {"session_id": "review"}) == {"deleted": 1}
        assert (await asyncio.wait_for(review, 5))["turn_id"] == 0
        assert not rig.history.for_session("review")
    finally:
        release.set()
        loaded.set()
        await asyncio.gather(first, review, return_exceptions=True)
        await members.aclose()


async def test_a_later_message_does_not_overtake_a_request_whose_skill_is_still_loading(make_rig, conn, monkeypatch, tmp_path):
    members, entered, loaded = slow_skill(conn, tmp_path, monkeypatch)
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path, team=members)
    review = asyncio.create_task(typed(rig, "/review the patch"))
    try:
        await asyncio.wait_for(entered.wait(), 5)
        later = asyncio.create_task(typed(rig, "Then write the summary"))
        await asyncio.sleep(0.05)
        loaded.set()
        earlier, later = await asyncio.gather(review, later)
        rows = [rig.service._inbox.get(answer["turn_id"]) for answer in (earlier, later)]
        assert rows[0]["seq"] < rows[1]["seq"]
        assert json.loads(rows[0]["payload_json"])["draft_text"] == "/review the patch"
        release.set()
        await first
        await until(lambda: len(calls) == 2 and not rig.service._drains)
        assert calls[1]["user"].index("SKILL DOCUMENT") < calls[1]["user"].index("Then write the summary")
    finally:
        release.set()
        loaded.set()
        await asyncio.gather(first, review, return_exceptions=True)
        await members.aclose()


@pytest.mark.parametrize("cause", ["file", "storage"])
async def test_a_message_refused_before_it_has_a_turn_says_it_was_not_taken(make_rig, tmp_path, monkeypatch, cause):
    from raphael_core.protocol import RpcError
    from raphael_core.services.attachment_store import AttachmentStore

    store = AttachmentStore(tmp_path)
    rig = make_rig(attachment_store=store)
    if cause == "file":
        file = {"name": "note.txt", "mime": "text/plain", "data": "", "stored_id": "0" * 32 + ".txt"}
    else:
        file = {"name": "note.txt", "mime": "text/plain", "data": base64.b64encode(b"note").decode()}

        async def full(*args):
            raise OSError("disk is full")
        monkeypatch.setattr(store, "stage_input", full)
    with pytest.raises(RpcError) as refused:
        await rig.call("agent.ask", {"session_id": "refused", "source": "app", "text": "Read this", "ui_language": "en", "attachments": [file]})
    assert refused.value.data["admitted"] is False
    assert refused.value.message == ("Invalid params: attachment is unavailable" if cause == "file" else "the message could not be saved")
    assert not rig.history.for_session("refused")


async def test_a_message_stop_took_back_is_not_refused_as_well_when_its_file_cannot_be_saved(make_rig, tmp_path, monkeypatch):
    from raphael_core.services.attachment_store import AttachmentStore

    store = AttachmentStore(tmp_path)
    rig = make_rig(attachment_store=store)
    entered, release = asyncio.Event(), asyncio.Event()

    async def full(*args):
        entered.set()
        await release.wait()
        raise OSError("disk is full")
    monkeypatch.setattr(store, "stage_input", full)
    file = {"name": "note.txt", "mime": "text/plain", "data": base64.b64encode(b"note").decode()}
    request = asyncio.create_task(rig.call("agent.ask", {
        "session_id": "upload", "source": "app", "text": "Read this", "ui_language": "en", "attachments": [file]}))
    await asyncio.wait_for(entered.wait(), 5)
    stop = asyncio.create_task(rig.call("agent.history.stop", {"session_id": "upload"}))
    await until(lambda: rig.service._admitting[0].admission_stopped)
    release.set()
    [draft] = (await stop)["returned"]
    assert (draft["session_id"], draft["text"]) == ("upload", "Read this")
    assert (await request)["turn_id"] == 0
    assert not rig.history.for_session("upload")


async def test_a_refused_message_that_reuses_the_id_of_a_finished_one_says_it_was_not_taken(make_rig, client):
    from raphael_core.protocol import RpcError

    rig = make_rig()
    client.chats = [chat("Finished.")]
    assert (await typed(rig, "First"))["text"] == "Finished."
    await until(lambda: not rig.service._drains)
    with pytest.raises(RpcError) as refused:
        await rig.call("agent.ask", {"session_id": "live", "source": "app", "text": "Read this", "ui_language": "en",
                                     "attachments": [{"name": "note.txt", "mime": "text/plain", "data": "!!!!"}]})
    assert refused.value.data == {"kind": "data", "admitted": False}


async def test_a_message_that_failed_after_it_had_a_turn_never_says_it_was_not_taken(make_rig, monkeypatch):
    from raphael_core.protocol import RpcError

    rig = make_rig()

    async def broken(ask):
        raise RpcError(-32603, "synthetic failure")
    monkeypatch.setattr(rig.service, "_run_ask", broken)
    with pytest.raises(RpcError) as failed:
        await typed(rig, "Check this")
    assert failed.value.data is None
    assert [turn.status for turn in rig.history.for_session("live")] == ["error"]


async def test_stop_returns_formal_voice_transcript(make_rig, client):
    rig = make_rig()
    entered = asyncio.Event()
    async def thinking(**kwargs):
        entered.set()
        await asyncio.Event().wait()
    client.chats.append(thinking)
    quote = {"text": "Earlier", "author": "owner"}
    request = asyncio.create_task(rig.service.ask("spoken", "My transcript", "en", "voice", quote=quote,
                                                   conversation_id=rig.service.conversations.main(0)))
    try:
        await asyncio.wait_for(entered.wait(), 5)
        [turn] = rig.history.for_session("spoken")
        stopped = await rig.call("agent.history.stop", dict(session_id="spoken"))
        assert stopped["returned"] == [dict(turn_id=turn.id, session_id="spoken", text="My transcript", attachments=[], quote=quote)]
        assert not rig.history.for_session("spoken")
    finally:
        request.cancel()
        await asyncio.gather(request, return_exceptions=True)


async def test_platform_words_unread_by_cli_start_the_next_turn_together_and_reply_to_their_chat(make_rig, monkeypatch, tmp_path):
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path, brain="claude")
    delivered = []
    async def report(session, language, reply):
        delivered.append((session, reply["text"]))
    rig.service.report_platform_reply = report
    try:
        for words in ("Second", "Third"):
            reply = await rig.service.ask("telegram:42", words, "en", "telegram")
            assert reply["status"] == "queued"
            assert rig.service._inbox.get(reply["turn_id"])["state"] in ("steering", "queued")
        release.set()
        await first
        await until(lambda: not rig.service._drains)
        assert len(calls) == 2
        assert calls[1]["user"].index("Second") < calls[1]["user"].index("Third")
        assert delivered == [("telegram:42", "Answer 2")]
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


@pytest.mark.parametrize("kind", ["permission", "allowed", "connection", "key", "computer", "draft", "template"])
async def test_stop_only_keeps_cards_made_for_the_owner(make_rig, monkeypatch, tmp_path, kind):
    from raphael_core.agent.drafts import EmailDrafts
    from raphael_core.agent.permissions import PermissionCards
    from raphael_core.computer.handback import HandbackCards
    from raphael_core.connectors.cards import ConnectorCards
    from raphael_core.connectors.secret_cards import SecretCards
    from raphael_core.members.template_cards import TemplateCards

    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path)
    service = rig.service
    [turn] = rig.history.for_session("live")
    fields = dict(turn_id=turn.id, member_id=0, conversation_id=turn.conversation_id, language="en")
    try:
        if kind in ("permission", "allowed"):
            service._permissions = PermissionCards(rig.conn)
            service._permissions.show(**fields, card_id="check", source="ask", kind="tool", service="Notes",
                                      tool="write", summary="Write notes", reason="", digest="a" * 64, always=False, wait_ms=0)
            if kind == "allowed":
                service._permissions.answered("check", "allowed")
        elif kind == "connection":
            service._cards = ConnectorCards(rig.conn, rig.rpc, None)
            service._cards.store.open(**fields, app="notes", reconnect=False)
        elif kind == "key":
            service._secret_cards = SecretCards(rig.conn, None)
            service._secret_cards.store.open(**fields, server_id="notes", kind="key", secret="key", name="Write notes")
        elif kind == "computer":
            service._handbacks = HandbackCards(rig.conn, None)
            service._handbacks.store.open(**fields, run_id="run", reason="sign_in", app="Notes")
        elif kind == "draft":
            service._drafts = EmailDrafts(rig.conn, None, service._gate)
            service._drafts.write(author_id=0, turn_id=turn.id, conversation_id=turn.conversation_id, language="en",
                                  to="", cc="", subject="Notes", body="Here are the notes.", via=None, hand_to=None, revise=False)
        else:
            service._team = SimpleNamespace(template_cards=TemplateCards(service))
            template = {"name": "Writer", "skills": [], "routines": [], "connections": []}
            with rig.conn:
                rig.conn.execute("INSERT INTO member_template_cards (id,turn_id,member_id,template,findings,avatar,state)"
                                 " VALUES ('writer',?,0,?,'[]','','draft')", (turn.id, json.dumps(template)))
        stopped = await rig.call("agent.history.stop", {"session_id": "live"})
        if kind in ("draft", "template"):
            assert "returned" not in stopped
            assert rig.history.get(turn.id).question == "Request A"
        else:
            assert [item["text"] for item in stopped.get("returned", [])] == ["Request A"]
            assert rig.history.get(turn.id) is None
            for table in ("permission_cards", "connect_cards", "secret_cards", "handback_cards"):
                assert not rig.conn.execute(f"SELECT 1 FROM {table} WHERE turn_id=?", (turn.id,)).fetchone()
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


@pytest.mark.parametrize("kind", ["consult", "answered", "work", "delegate", "background", "question", "replied"])
async def test_stop_after_work_was_started(wired, monkeypatch, tmp_path, kind):
    from raphael_core.agent.ledger import Ledger
    from raphael_core.agent.owner_questions import ASK_OWNER, OWNER
    from raphael_core.agent.speaker import RAPHAEL, Speaker
    from raphael_core.members.store import MemberStore
    from background.test_handoff import team_of

    agent, background = wired
    worker = background.service
    monkeypatch.setattr(worker, "_ensure_pump", lambda: None)
    rig, first, release, calls = await blocked_cli(lambda: agent, monkeypatch, tmp_path)
    [turn] = rig.history.for_session("live")
    task_id = exchange = None
    try:
        if kind in ("consult", "work", "answered"):
            member = MemberStore(rig.conn).create_member(name="Writer", role="Writer")
            target = Speaker(id=member.id, name=member.name, model="fake/model")
            team = team_of(target)
            team.find = lambda name: target
            rig.service._team = team
            worker.use_team(team, rig.service.team_tool)
            args = {"request": "Review the outline"}
            if kind == "answered":
                rig.client.chats = [chat("The outline is complete.")]
                args.update(member=target.name)
            else:
                args.update(member_id=target.id, mode=kind, stage_id="review", done_when="Return the review")
            result = await rig.service.team_tool(RAPHAEL, "ask_member" if kind == "answered" else "handoff",
                                                 args, language="en", ledger=Ledger(rig.spend), session_id="live",
                                                 source_turn_id=turn.id, conversation_id=turn.conversation_id)
            assert result.ok
            task_id = result.data.get("task_id")
            exchange = rig.history.asked_from([turn.id])[turn.id][0]
        elif kind == "delegate":
            [task_id] = worker._store.accept_delegates(source=turn, parent=None, member_id=0, language="en",
                                                        pieces=[("Review the outline", "", "fake/model")])
            worker._queue.append(task_id)
        else:
            task_id = background.submit(text=turn.question, session="live")
            worker.attach_turn(task_id, turn.id)
            rig.service._inbox.settle(turn.id, "completed")
            if kind != "background":
                question = worker.owner_questions.open(background.task(task_id), ASK_OWNER, {"question": "Which day?"})
                if kind == "replied":
                    worker.owner_questions.settle(question["id"], {"answer": "Monday"}, answerer=OWNER)
        stopped = await rig.call("agent.history.stop", {"session_id": "live"})
        if task_id:
            assert background.task(task_id).state == "cancelled"
            await background.rpc.call("worker.cancel", {"task_id": task_id})
            assert background.task(task_id).state == "cancelled"
            assert not background.reports()
        if kind == "replied":
            assert "returned" not in stopped
            assert worker.owner_questions.get(question["id"])["result"] == {"answer": "Monday"}
            return
        assert [item["text"] for item in stopped.get("returned", [])] == ["Request A"]
        assert rig.history.get(turn.id) is None
        assert not worker.owner_questions.for_turn(turn.id)
        assert not rig.conn.execute("SELECT 1 FROM worker_tasks WHERE turn_id=? OR source_turn_id=?", (turn.id, turn.id)).fetchone()
        assert not rig.conn.execute("SELECT 1 FROM task_outbox WHERE destination_turn_id=?", (turn.id,)).fetchone()
        assert not rig.conn.execute("SELECT 1 FROM task_inbox WHERE event_id NOT IN (SELECT event_id FROM task_outbox)").fetchone()
        if exchange:
            kept = rig.history.get(exchange.id)
            assert kept.source_turn_id is None and kept.question == exchange.question
            assert kept.text == exchange.text and kept.status in ("cancelled", "done")
        worker._deliver_handoffs()
        assert not await rig.turns()
        rig.service._team = None
        await typed(rig, "Next question")
        assert len(calls) == 2 and "Request A" not in calls[-1]["user"] and "Review the outline" not in calls[-1]["user"]
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


async def test_stop_returns_words_read_after_a_reply_even_when_sent_before_it(make_rig, monkeypatch, tmp_path):
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path, brain="claude")
    try:
        [turn] = rig.history.for_session("live")
        loop = rig.service._owner_loops[(0, turn.conversation_id)]
        for words in ("Check the date", "Check the time"):
            assert (await typed(rig, words))["steered"]
        rig.history.add_message(turn.id, "reply", "The report is ready.")
        assert len(loop.owner_input.drain()) == 2
        await typed(rig, "Last")
        stopped = await rig.call("agent.history.stop", {"session_id": "live"})
        assert [item["text"] for item in stopped.get("returned", [])] == ["Check the date", "Check the time", "Last"]
        assert [t["question"] for t in await rig.turns()] == ["Request A"]
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


@pytest.mark.parametrize("answer", [None, "reply", "media"])
async def test_stop_returns_read_words_only_after_the_last_answer(make_rig, monkeypatch, tmp_path, answer):
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path)
    [turn] = rig.history.for_session("live")
    loop = rig.service._owner_loops[(0, turn.conversation_id)]

    async def read(text):
        return True

    loop.driver.steer = read
    try:
        rig.history.add_message(turn.id, "reply", "I started.")
        one = await typed(rig, "Check the date")
        if answer:
            rig.history.add_message(turn.id, answer, "Monday" if answer == "reply" else json.dumps({"attachment": {"name": "date.png"}}))
        two = await typed(rig, "Check the time")
        assert all(rig.service._inbox.get(item["turn_id"])["outcome"] == "steered" for item in (one, two))
        del loop.driver.steer
        await typed(rig, "Last")
        stopped = await rig.call("agent.history.stop", {"session_id": "live"})
        wanted = ["Check the time"] if answer else ["Check the date", "Check the time"]
        assert [item["text"] for item in stopped.get("returned", [])] == [*wanted, "Last"]
        assert rig.history.get(turn.id).question == "Request A"
        assert (rig.history.get(one["turn_id"]) is not None) == bool(answer)
        assert rig.history.get(two["turn_id"]) is None
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


@pytest.mark.parametrize("brain", ["claude", "codex"])
@pytest.mark.parametrize("case", ["twice", "failed", "first", "other", "missing", "compacted", "steered"])
async def test_stop_rewinds_only_the_stopped_native_turn(rig, monkeypatch, tmp_path, claude_child, brain, case):
    from raphael_core.agent.cli import drivers
    from .test_unread_steering import use_fake_cli

    use_fake_cli(rig, monkeypatch, tmp_path)
    model = f"cli:{brain}:fake"
    rig.settings.set("agent_model", model)
    rig.settings.set("next_message_prediction", False)
    monkeypatch.setattr(rig.service._cli_brains, "environ", {})
    calls, reverts, threads = [], [], []
    ready = asyncio.Event()
    packet = claude_child.packet

    async def send(child, msg):
        method = msg.get("method")
        if method == "initialize":
            packet(id=msg["id"], result={})
        elif method == "turn/steer":
            packet(id=msg["id"], result={"turnId": msg["params"]["expectedTurnId"]})
        elif method in ("thread/start", "thread/resume"):
            threads.append(msg["params"].get("threadId"))
            packet(id=msg["id"], result={"thread": {"id": "native"}})
        elif method == "thread/revert":
            reverts.append(msg["params"])
            if case == "failed":
                packet(id=msg["id"], error={"message": "Unknown turn"})
            else:
                packet(id=msg["id"], result={"thread": {"id": "native"}})
        elif msg.get("type") == "control_request":
            packet(type="control_response", response={"subtype": "error", "request_id": msg["request_id"]})
        elif method == "turn/start" or msg.get("type") == "user":
            command = claude_child.commands[-1]
            if brain == "claude" and "--resume-session-at" in command and case == "failed":
                packet(type="result", subtype="error", is_error=True, result="Unknown message UUID")
                return
            user = msg["params"]["input"][0]["text"] if method else msg["message"]["content"]
            calls.append(user)
            number = len(calls)
            if method:
                packet(id=msg["id"], result={"turn": {"id": f"native-{number}"}})
            else:
                packet(type="system", subtype="init", session_id="native")
            if "Discard" in user or "Keep this request" in user and "Continue" not in user:
                if case == "compacted":
                    if method:
                        packet(method="item/completed", params={"item": {"type": "contextCompaction"}})
                    else:
                        packet(type="system", subtype="compact_boundary")
                packet(method="waiting")
                return
            [loop] = rig.service._cli_loops
            assert loop.delivery.send(str(number), message_args("Ready.")).ok
            if method:
                packet(method="item/completed", params={"item": {"type": "agentMessage", "text": "Ready."}})
                packet(method="turn/completed", params={"turn": {"status": "completed"}})
            else:
                packet(type="assistant", uuid=f"assistant-{number}", message={"content": [{"type": "text", "text": "Ready."}]})
                packet(type="result", subtype="success", result="Ready.", session_id="native")

    read = drivers.Driver._read

    async def read_packet(driver):
        value = await read(driver)
        if value.get("method") == "waiting":
            ready.set()
        return value

    monkeypatch.setattr(drivers.Child, "cwd", str(tmp_path), raising=False)
    monkeypatch.setattr(drivers.Child, "send", send)
    monkeypatch.setattr(drivers.Driver, "_read", read_packet)
    if case != "first":
        assert (await typed(rig, "Prior record"))["text"] == "Ready."
    for _ in range(2 if case == "twice" else 1):
        ready.clear()
        work = asyncio.create_task(typed(rig, "Keep this request" if case == "steered" else "Discard"))
        try:
            await asyncio.wait_for(ready.wait(), 5)
            [turn] = [row for row in await rig.turns() if row["status"] == "running"]
            if case in ("other", "missing"):
                store = rig.service._cli_sessions
                session = store.get(0, model)
                state = store.get_context(0, model, session)
                if case == "other":
                    state["checkpoint"]["turn"] = 999
                else:
                    del state["checkpoint"]["marker"]
                store.put_context(0, model, session, state)
            if case == "steered":
                rig.history.add_message(turn["id"], "reply", "Here is the outline.")
                extra = await typed(rig, "Discard")
                loop = rig.service._owner_loops[(0, turn["conversation_id"])]
                loop.owner_input.drain()
                assert rig.service._inbox.get(extra["turn_id"])["outcome"] == "steered"
            stopped = await rig.call("agent.history.stop", {"session_id": turn["session_id"]})
            assert [draft["text"] for draft in stopped["returned"]] == ["Discard"]
        finally:
            work.cancel()
            await asyncio.gather(work, return_exceptions=True)
    assert (await typed(rig, "Continue"))["text"] == "Ready."
    assert "Discard" not in calls[-1]
    if case in ("twice", "steered"):
        assert "Prior record" not in calls[-1]
        if case == "steered":
            assert "Here is the outline." in calls[-1]
        if brain == "claude":
            for command in claude_child.commands[2:]:
                start = command.index("--resume")
                assert command[start:start + 4] == ["--resume", "native", "--resume-session-at", "assistant-1"]
        else:
            assert threads == [None] + ["native"] * (len(calls) - 1)
            assert reverts == [{"threadId": "native", "beforeTurnId": f"native-{n}"} for n in range(2, len(calls))]
        assert (await typed(rig, "Again"))["text"] == "Ready."
        assert "--resume-session-at" not in claude_child.commands[-1]
        assert "--resume" in claude_child.commands[-1] if brain == "claude" else threads[-1] == "native"
        assert len(reverts) == (len(calls) - 3 if brain == "codex" else 0)
        assert "Prior record" not in calls[-1] and "Continue" not in calls[-1]
    else:
        if case == "failed":
            assert reverts or "--resume-session-at" in claude_child.commands[-2]
        assert "--resume" not in claude_child.commands[-1]
        assert not threads or threads[-1] is None
        if case != "first":
            assert "Prior record" in calls[-1]


@pytest.mark.parametrize("covered", [True, False])
async def test_stop_clears_only_a_summary_that_includes_the_returned_message(make_rig, monkeypatch, tmp_path, covered):
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path, brain="gemini")
    [turn] = rig.history.for_session("live")
    conversation = rig.service._conversation_of(0)
    try:
        conversation._save("Earlier notes", turn.id if covered else turn.id - 1)
        store = rig.service._cli_sessions
        store.put(0, "cli:gemini:fake", "native")
        store.put_context(0, "cli:gemini:fake", "native", {"turn": turn.id})
        stopped = await rig.call("agent.history.stop", {"session_id": "live"})
        assert [draft["text"] for draft in stopped["returned"]] == ["Request A"]
        assert conversation.summary().text == ("" if covered else "Earlier notes")
        await typed(rig, "Continue")
        assert calls[-1]["session"] is None
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


async def test_stop_leaves_another_work_item_and_receipt_in_a_shared_session(wired, monkeypatch, tmp_path):
    agent, background = wired
    monkeypatch.setattr(background.service, "_ensure_pump", lambda: None)
    rig, first, release, calls = await blocked_cli(lambda: agent, monkeypatch, tmp_path)
    [turn] = rig.history.for_session("live")
    earlier = rig.history.add(session_id="live", question="Earlier request", route="answer", prefix="", text="Kept",
                              status="done", source="app", conversation_id=turn.conversation_id)
    task = background.submit(session="live")
    background.service.attach_turn(task, earlier)
    receipts = rig.service._inbox.receipts
    with rig.conn:
        receipts.claim("earlier", earlier)
        receipts.claim("stopped", turn.id)
    try:
        stopped = await rig.call("agent.history.stop", {"session_id": "live", "turn_id": turn.id})
        assert [item["turn_id"] for item in stopped["returned"]] == [turn.id]
        assert rig.history.get(earlier).text == "Kept"
        assert background.task(task).state == "queued" and background.task(task).reason is None
        assert receipts.of_turn(turn.id) is None and receipts.of_turn(earlier)["channel_key"] == "earlier"
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


async def test_stop_returns_the_request_parked_at_the_owners_question(wired, client):
    rig, background = wired
    client.chats = [chat("", ("ask_owner", {"question": "Which day?", "options": ["Monday", "Tuesday"]}))]
    await typed(rig, "Arrange a visit")
    [turn] = await rig.turns()
    assert turn["owner_questions"][0]["state"] == "asked"
    stopped = await rig.call("agent.history.stop", {"session_id": "live"})
    await background.rpc.call("worker.cancel", {"task_id": turn["task"]["id"]})
    assert [draft["text"] for draft in stopped.get("returned", [])] == ["Arrange a visit"]
    assert not await rig.turns() and not background.service.owner_questions.pending()


async def test_stop_returns_the_request_at_a_live_permission(make_rig, plugins, client, conn):
    from .test_permission_cards import Owner, use

    owner = Owner(conn, plugins, make_rig)
    owner.rig.settings.set("action_mode", "ask")
    await plugins.connect(note="T2")
    client.chats = [chat("", use("Notes__note", {"text": "Outline"}))]
    asked = await typed(owner.rig, "Save the outline")
    [card] = owner.cards_of(asked["turn_id"])
    assert card.state == "pending"
    stopped = await owner.rig.call("agent.history.stop", {"session_id": "live"})
    assert [draft["text"] for draft in stopped.get("returned", [])] == ["Save the outline"]
    assert not owner.cards_of(asked["turn_id"]) and not await owner.rig.turns()


async def test_manual_compaction_does_not_read_the_discarded_native_turn(make_rig, monkeypatch):
    from .test_compact_command import cli as select_cli, compact

    rig = make_rig()
    model = "cli:claude:fake"
    select_cli(rig, monkeypatch, model, "native")
    store = rig.service._cli_sessions
    store.put_context(0, model, "native", {"turn": 1, "rewind_at": "assistant-1"})
    calls = []

    async def run(driver, **kwargs):
        calls.append(kwargs["user"])
        yield Event("compacted", data={"post_tokens": 100})

    monkeypatch.setattr(cli.Driver, "run", run)
    await compact(rig)
    assert not calls
    assert store.get(0, model) is None


async def test_stop_drops_a_checkpoint_if_the_cli_resets_during_the_turn(make_rig, monkeypatch, tmp_path):
    from .test_unread_steering import use_fake_cli

    rig = make_rig()
    use_fake_cli(rig, monkeypatch, tmp_path)
    calls = []
    reset = asyncio.Event()

    async def run(driver, **kwargs):
        calls.append(kwargs["session"])
        yield Event("session", "native")
        if len(calls) == 2:
            yield Event("context_reset")
            reset.set()
            await asyncio.Event().wait()
        yield Event("assistant", "marker")
        [loop] = rig.service._cli_loops
        await loop._tool("answer", "send_message", message_args("Ready."))
        yield Event("final", "Private.")

    monkeypatch.setattr(cli.Driver, "run", run)
    await typed(rig, "First request")
    work = asyncio.create_task(typed(rig, "Discard"))
    try:
        await asyncio.wait_for(reset.wait(), 5)
        stopped = await rig.call("agent.history.stop", {"session_id": "live-2"})
        assert [item["text"] for item in stopped["returned"]] == ["Discard"]
        await typed(rig, "Next request")
        assert calls == [None, "native", None]
    finally:
        work.cancel()
        await asyncio.gather(work, return_exceptions=True)
