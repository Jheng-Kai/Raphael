import asyncio
import base64
import json
from types import SimpleNamespace

import pytest

from raphael_core.agent.cli import loop as cli
from raphael_core.agent.cli.drivers import Event
from raphael_core.brain.settings import SettingsStore

from .test_service import make_rig, until  # noqa: F401
from .test_narration import chat, typed

QUEUED_ANSWER_S = 10


async def blocked_cli(make_rig, monkeypatch, tmp_path, brain="codex"):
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
                yield Event("final", f"Answer {len(calls)}")
            finally:
                active -= 1

    monkeypatch.setattr(cli, "Driver", Driver)
    rig = make_rig()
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
        assert [t["question"] for t in reversed(await rig.turns())] == ["Request A", "Request B", "Request C"]
        release.set()
        assert (await first)["text"] == "Answer 1"
        await until(lambda: len(calls) == 2 and not rig.service._drains)
        assert rig.service.turn(b["turn_id"]).text == "Answer 2"
        assert calls[1]["user"].index("Request B") < calls[1]["user"].index("Request C")
        assert rig.service._inbox.get(c["turn_id"])["outcome"] == "steered"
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
        assert len(calls) == (1 if accepted else 2)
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
                                  text="Earlier answer", status="done", source="app")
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
        stopped = await rig.call("agent.history.stop", dict(session_id="spoken"))
        assert stopped["returned"] == [dict(session_id="spoken", text="My transcript", attachments=[], quote=quote)]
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
