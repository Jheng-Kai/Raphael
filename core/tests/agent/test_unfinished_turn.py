import asyncio
import json

import pytest

from raphael_core.agent.cli.drivers import Event
from raphael_core.agent.effects import Effect
from raphael_core.agent.history import AgentHistory
from raphael_core.agent.inbox import AgentInbox
from raphael_core.agent.interruption import transcript
from raphael_core.agent.permissions import PermissionCards
from raphael_core.agent.service import _Ask
from raphael_core.agent.steps import Step
from raphael_core.brain.openrouter import OpenRouterError
from raphael_core.failures import Failure
from raphael_core.integrations.client import CallOutcome
from raphael_core.memory import tool_events
from raphael_core.protocol import RpcError
from raphael_core.retry_utils import Outage
from raphael_core.services.attachment_store import AttachmentStore
from raphael_core.services.attachments import checked
from raphael_core.worker.tool_results import ResultClass
from .test_cli_recovery import recovery_rig
from .test_narration import chat, send, use
from .test_permission_cards import finished, owner, typed
from .test_plugins import plugins
from .test_service import make_rig


QUESTION = "Check the delivery record."
RESUME = "First check what was already done. Do not redo finished work. Write in the language you use with the owner."


def retry(rig, turn, **fields):
    return rig.call("agent.ask", {"session_id": "again", "source": "app", "ui_language": "en", "text": "",
                                  "resume_turn_id": turn, **fields})


@pytest.mark.parametrize(("kind", "cause"), [
    ("network", "connection"), ("timeout", "connection"), ("server", "service"), ("overloaded", "service"),
    ("usage_limit", None), ("credits", None), ("auth_expired", None), ("cli_stopped", None),
    ("payload_too_large", "service"), ("content_policy", "service"),
])
async def test_the_failure_keeps_its_kind_and_names_the_interruption(make_rig, kind, cause):
    rig = make_rig()
    turn = rig.history.add(session_id="first", question=QUESTION, text="Provider detail", prefix="", route="answer",
                           status="error", failure={"kind": kind, "provider": "openrouter"})
    [view] = await rig.turns()
    assert view["id"] == turn and view["failure"]["kind"] == kind and view["text"] == "Provider detail"
    assert view.get("unfinished_cause") == cause


async def test_only_work_left_running_or_waiting_at_restart_is_marked_closed(make_rig):
    rig = make_rig()
    ids = [rig.seed(QUESTION, "", status=status) for status in ("running", "confirm", "expired", "cancelled")]
    restarted = make_rig()
    causes = {row["id"]: row.get("unfinished_cause") for row in await restarted.turns()}
    assert [causes[key] for key in ids] == ["closed", "closed", None, None]


async def test_an_owner_stop_just_before_shutdown_stays_silent(make_rig, client):
    rig = make_rig()
    entered = asyncio.Event()
    stopping = asyncio.Event()

    async def wait_for_stop(**kwargs):
        entered.set()
        try:
            await asyncio.Future()
        except asyncio.CancelledError:
            stopping.set()
            await asyncio.Future()

    client.chats = [wait_for_stop]
    request = asyncio.create_task(typed(rig, QUESTION))
    try:
        await asyncio.wait_for(entered.wait(), 5)
        await rig.call("agent.cancel", {"session_id": "live"})
        await asyncio.wait_for(stopping.wait(), 5)
        await asyncio.wait_for(rig.service.aclose(), 5)
        [turn] = await make_rig().turns()
        assert turn["status"] == "cancelled" and "unfinished_cause" not in turn
    finally:
        request.cancel()
        await asyncio.gather(request, return_exceptions=True)


async def test_a_previously_recovered_inbox_turn_keeps_its_known_restart_cause(make_rig):
    rig = make_rig()
    scope = (0, rig.service.conversations.main(0))
    ask = _Ask("original", QUESTION, "en", conversation_id=scope[1], source="app")
    row, _ = rig.service._inbox.admit(ask, {"text": QUESTION, "language": "en"})
    rig.service._inbox.claim(scope)
    rig.history.resolve(row["turn_id"], prefix="", text="", status="expired", cost_usd=0)
    rig.service._inbox.settle(row["turn_id"], "lost")
    assert (await make_rig().turns())[0].get("unfinished_cause") == "closed"


async def test_settling_a_dispatch_receipt_does_not_finish_the_interrupted_conversation(make_rig):
    first = make_rig()
    turn = first.seed(QUESTION, "", status="running")
    restarted = make_rig()
    restarted.service._restore_effect_status(Effect(turn, "save", "note", "digest"), ResultClass.DONE)
    [view] = await restarted.turns()
    assert view.get("unfinished_cause") == "closed"


async def test_try_again_uses_the_committed_reply_and_tool_result_in_a_new_turn(make_rig, client):
    rig = make_rig()
    turn = rig.seed(QUESTION, "", status="running")
    rig.history.add_message(turn, "reply", "I found the depot.")
    tool_events.record(rig.conn, turn, "lookup", "tracking_lookup", {"parcel": "17"}, "Delivered at noon.", ok=True)
    restarted = make_rig()
    client.chats = [chat('{"prefix":"Answer","text":"It arrived.","detail":""}')]
    result = await retry(restarted, turn)
    sent = client.chat_calls[-1]["messages"]
    assert QUESTION in str(sent) and "I found the depot." in str(sent)
    call = next(message["tool_calls"][0] for message in sent if message.get("tool_calls"))
    assert call["function"]["name"] == "tracking_lookup" and json.loads(call["function"]["arguments"]) == {"parcel": "17"}
    assert any(m.get("tool_call_id") == call["id"] and "Delivered at noon." in m["content"] for m in sent)
    assert RESUME in sent[-1]["content"]
    assert result["turn_id"] != turn
    new, old = await restarted.turns()
    assert new["conversation_id"] == old["conversation_id"] and old["id"] == turn
    assert [row["question"] for row in (old, new)] == [QUESTION, ""]
    with pytest.raises(RpcError):
        await retry(restarted, turn, session_id="stale")


async def test_a_retry_keeps_the_original_file_and_rejects_another_conversation(make_rig, client, conn, tmp_path):
    store = AttachmentStore(tmp_path / "files", conn=conn)
    rig = make_rig(attachment_store=store)
    saved = store.save(checked("parcel.txt", "text/plain", b"Parcel number 7902"), ownership="upload")
    turn = rig.history.add(session_id="parcel", question="Check this parcel.", route="answer", prefix="", text="",
                           status="running", source="app", attachments=[saved.metadata()])
    origin = rig.history.get(turn)
    with conn:
        store.claim_inputs([saved], f"conversation:{origin.conversation_id}", turn)
    rig.history.add_message(turn, "reply", "I found the depot.")
    restarted = make_rig(attachment_store=store)
    other = restarted.service.conversations.main(1)
    with pytest.raises(RpcError):
        await retry(restarted, turn, conversation_id=other, member_id=1)
    assert not client.chat_calls
    client.chats = [finished("Confirmed.")]
    await retry(restarted, turn, conversation_id=origin.conversation_id)
    assert "Parcel number 7902" in str(client.chat_calls[-1]["messages"])
    assert rig.history.get(turn).attachments == [saved.metadata()]


async def test_a_model_failure_after_a_tool_keeps_its_result_for_try_again(make_rig, client, monkeypatch):
    from raphael_core.agent import narration

    monkeypatch.setattr(narration, "Outage", lambda *args, **kwargs: Outage((0,), (), patient_ok=False))
    rig = make_rig()
    client.chats = [chat("Checking the clock.", ("local_time", {}))]
    chat_tools = client.chat_tools

    async def fail_after_tool(**kwargs):
        if client.chats:
            return await chat_tools(**kwargs)
        raise OpenRouterError(503, "server", "Service unavailable")

    with monkeypatch.context() as outage:
        outage.setattr(client, "chat_tools", fail_after_tool)
        result = await typed(rig, "Check the clock.")
    [view] = await rig.turns()
    assert view.get("unfinished_cause") == "service" and view["failure"]["kind"] == "server", (view["status"], view["failure"], view["text"])
    client.chats = [finished("Confirmed.")]
    await retry(rig, result["turn_id"])
    sent = client.chat_calls[-1]["messages"]
    assert any(m.get("tool_calls", [{}])[0].get("function", {}).get("name") == "local_time" for m in sent)
    assert any(m["role"] == "tool" and "date" in m["content"] for m in sent)
    assert sent[-1]["content"] == RESUME


async def test_a_message_read_during_the_failed_turn_leaves_try_again_in_place_and_is_carried_by_it(make_rig, client, monkeypatch):
    from raphael_core.agent import narration

    monkeypatch.setattr(narration, "Outage", lambda *args, **kwargs: Outage((0,), (), patient_ok=False))
    rig = make_rig()
    monkeypatch.setattr(tool_events, "wall_clock_ms", rig.service._inbox.now_ms)
    started, release = asyncio.Event(), asyncio.Event()

    async def slow(**kwargs):
        started.set()
        await release.wait()
        return chat("Checking the clock.", ("local_time", {}))

    client.chats = [slow]
    chat_tools = client.chat_tools

    async def fail_after_tool(**kwargs):
        if client.chats:
            return await chat_tools(**kwargs)
        client.chat_calls.append(kwargs)
        raise OpenRouterError(503, "server", "Service unavailable")

    added = "Leave the public interface unchanged."
    with monkeypatch.context() as outage:
        outage.setattr(client, "chat_tools", fail_after_tool)
        work = asyncio.create_task(typed(rig, "Check the clock."))
        await asyncio.wait_for(started.wait(), 2)
        read = await rig.call("agent.ask", {"session_id": "added", "text": added, "ui_language": "en", "source": "app",
                                            "quote": {"text": "The second paragraph", "author": "Raphael"}})
        release.set()
        failed = await work
    assert read["steered"] and added in str(client.chat_calls[-1]["messages"])
    newest, view = await rig.turns()
    assert (newest["id"], newest["route"]) == (read["turn_id"], "owner_input")
    assert view["id"] == failed["turn_id"] and view["unfinished_cause"] == "service"
    client.chats = [finished("Confirmed.")]
    await retry(rig, failed["turn_id"])
    sent = client.chat_calls[-1]["messages"]
    place = next(n for n, message in enumerate(sent) if message["role"] == "user" and added in str(message["content"]))
    assert str(sent).count(added) == 1 and "The second paragraph" in sent[place]["content"] and "owner_ticket" not in sent[place]
    assert sent[place - 1]["role"] == "tool" and "date" in sent[place - 1]["content"]
    assert sent[-1]["content"] == RESUME
    with pytest.raises(RpcError):
        await retry(rig, failed["turn_id"], session_id="stale")


def test_a_retry_tells_each_message_where_it_was_read_even_within_one_moment(conn, monkeypatch):
    def moment():
        return 1_000

    monkeypatch.setattr(tool_events, "wall_clock_ms", moment)
    history = AgentHistory(conn, moment)
    inbox = AgentInbox(conn, history, moment)
    work = history.add(session_id="live", question="Send the parcel note", route="answer", prefix="", text="", status="running", source="app")

    def read(words):
        added = history.add(session_id=words, question=words, route="answer", prefix="", text="", status="queued",
                            source="app", admission=json.dumps({"text": words}))
        assert inbox.transfer(added) and inbox.settle_steer(added, work)

    history.add_message(work, "progress", "I will send it.")
    tool_events.record(conn, work, "call-1", "outbox", {}, "One draft", ok=True)
    read("Hold it")
    history.add_message(work, "progress", "Holding.")
    read("Now send it")
    history.add_message(work, "progress", "Sending.")
    said = [message["content"] for message in transcript(conn, [history.get(work)]) if message["content"]]
    assert "One draft" in said.pop(1)
    assert said == ["I will send it.", "Hold it", "Holding.", "Now send it", "Sending."]


async def test_written_progress_before_the_first_tool_is_kept(make_rig, client):
    rig = make_rig()
    turn = rig.seed(QUESTION, "", status="running")
    rig.history.add_message(turn, "progress", "I located the parcel.")
    restarted = make_rig()
    client.chats = [finished("Confirmed.")]
    await retry(restarted, turn)
    sent = client.chat_calls[-1]["messages"]
    assert any(m["role"] == "assistant" and "I located the parcel." in m["content"] for m in sent)
    assert sent[-1]["content"] == RESUME


async def test_a_retry_before_any_progress_asks_the_original_question(make_rig, client):
    rig = make_rig()
    turn = rig.history.add(session_id="first", question=QUESTION, text="The service failed.", prefix="", route="answer",
                           status="error", failure={"kind": "server", "provider": "openrouter"})
    rig.history.add_message(turn, "reply", "The service failed.")
    waiting = Failure("server", "server").waiting("Test provider", "en", 5)
    rig.history.add_message(turn, "progress", waiting)
    client.chats = [chat('{"prefix":"Answer","text":"It arrived.","detail":""}')]
    new = await retry(rig, turn)
    sent = str(client.chat_calls[-1]["messages"])
    assert QUESTION in sent and RESUME not in sent and "The service failed." not in sent and waiting not in sent
    assert new["turn_id"] != turn and rig.history.get(turn).text == "The service failed."
    assert sum(t["question"] == QUESTION for t in await rig.turns()) == 1


async def test_a_continuation_that_needed_signin_can_resume_after_signin(make_rig, client):
    rig = make_rig()
    turn = rig.seed(QUESTION, "", status="running")
    rig.history.add_message(turn, "reply", "I found the depot.")
    restarted = make_rig()
    client.chats = [finished("Checking.")]
    again = (await retry(restarted, turn))["turn_id"]
    restarted.history.resolve(again, prefix="", text="Sign in again", status="error", cost_usd=0,
                              failure={"kind": "auth_expired", "provider": "cli:claude", "cause": "expired"})
    latest = (await restarted.turns())[0]
    assert latest["failure"]["cause"] == "expired" and "unfinished_cause" not in latest
    client.chats = [finished("Confirmed.")]
    await retry(restarted, again, session_id="signed-in")
    assert "I found the depot." in str(client.chat_calls[-1]["messages"])


async def test_another_interruption_keeps_earlier_progress_and_steps_without_a_result(make_rig, client):
    rig = make_rig()
    turn = rig.seed(QUESTION, "", status="running")
    rig.history.add_message(turn, "progress", "I located the parcel.")
    rig.history.add_steps(turn, [Step("tool", "parcel_lookup", "depot", "timeout", 200)])
    restarted = make_rig()
    client.chats = [finished("The depot is checking.")]
    again = (await retry(restarted, turn))["turn_id"]
    restarted.history.resolve(again, prefix="", text="Disconnected", status="error", cost_usd=0,
                              failure={"kind": "network", "provider": "openrouter"})
    client.chats = [finished("Confirmed.")]
    await retry(restarted, again, session_id="last")
    sent = client.chat_calls[-1]["messages"]
    assert all(text in str(sent) for text in (QUESTION, "I located the parcel.", "parcel_lookup", "timeout", "The depot is checking."))
    assert "Disconnected" not in str(sent) and sent[-1]["content"] == RESUME


@pytest.mark.parametrize("prior_checkpoint", [False, True])
async def test_an_interrupted_cli_can_continue_its_session_before_a_context_checkpoint(monkeypatch, tmp_path, prior_checkpoint):
    async def play(loop, attempt):
        yield Event("final", "It arrived.")

    rig = recovery_rig(monkeypatch, tmp_path, play, owner_text=QUESTION, resume_user=QUESTION,
                       interrupted_turn=7, turn_id=8, tool_conversation=[
                           {"role": "assistant", "tool_calls": [{"id": "read", "function": {"name": "lookup", "arguments": "{}"}}]},
                           {"role": "tool", "tool_call_id": "read", "content": "Delivered."}])
    rig.loop.sessions.put(5, rig.loop.model, "kept-session", 7)
    if prior_checkpoint:
        rig.loop.sessions.put_context(5, rig.loop.model, "kept-session", {"turn": 6}, 7)
    await rig.loop.run()
    assert rig.calls[0]["session"] == "kept-session"
    assert all(part in rig.calls[0]["user"] for part in (QUESTION, "Delivered.", RESUME))


@pytest.mark.parametrize("different_brain", [False, True])
async def test_a_cli_without_the_old_session_gets_the_committed_record_and_resume_note(monkeypatch, tmp_path, different_brain):
    async def play(loop, attempt):
        yield Event("final", "It arrived.")

    previous = [{"role": "assistant", "content": "The parcel was delivered at noon."}]
    rig = recovery_rig(monkeypatch, tmp_path, play, owner_text=QUESTION, resume_user=QUESTION,
                       interrupted_turn=7, tool_conversation=previous, interrupted_model="other-model" if different_brain else None)
    if different_brain:
        rig.loop.sessions.put(5, rig.loop.model, "other-session", 7)
    await rig.loop.run()
    assert rig.calls[0]["session"] is None and RESUME in rig.calls[0]["user"]
    assert previous[0]["content"] in rig.calls[0]["user"]


async def test_a_native_tool_in_the_interrupted_session_counts_as_progress(monkeypatch, tmp_path):
    async def play(loop, attempt):
        yield Event("session", "native-session")
        yield Event("tool_start", data={"id": "read", "name": "Read"})
        yield Event("tool_end", data={"id": "read", "ok": True})
        yield Event("error", "invalid_request")

    rig = recovery_rig(monkeypatch, tmp_path, play, owner_text=QUESTION, resume_user=QUESTION, turn_id=7)
    await rig.loop.run()

    async def finish(loop, attempt):
        yield Event("final", "It arrived.")

    resumed = recovery_rig(monkeypatch, tmp_path, finish, sessions=rig.loop.sessions, owner_text=QUESTION,
                           resume_user=QUESTION, interrupted_turn=7, turn_id=8)
    await resumed.loop.run()
    assert resumed.calls[0]["session"] == "native-session" and resumed.calls[0]["user"] == RESUME


async def test_try_again_replays_a_completed_write_and_asks_again_for_the_pending_one(owner, plugins, client, make_rig, monkeypatch):
    await plugins.connect(note="T2")
    written = []

    async def write(server, tool, arguments, **kwargs):
        written.append(arguments["text"])
        return CallOutcome(f"Saved entry {len(written)}.", False)

    monkeypatch.setattr(plugins.hub._connector, "call_tool", write)
    first = chat("", use("Notes__note", {"text": "first"}))
    second = chat("", use("Notes__note", {"text": "second"}))
    client.chats = [first, second]
    asked = await typed(owner.rig)
    waiting = await owner.confirm(asked)
    old_card = waiting["confirm"]["id"]
    assert written == ["first"]
    restarted = make_rig(plugins=plugins.hub, gate=owner.gate, permissions=PermissionCards(owner.conn))
    client.chats = [first, second, finished("Both saved.")]
    new = await retry(restarted, asked["turn_id"])
    assert written == ["first"] and new["confirm"]["id"] != old_card
    assert new["turn_id"] != asked["turn_id"]
    assert "Saved entry 1." in str(client.chat_calls[-1]["messages"])
    await restarted.confirm(new["confirm"]["id"])
    assert written == ["first", "second"]


async def test_resuming_after_restart_does_not_send_the_committed_message_again(make_rig, client):
    rig = make_rig()
    turn = rig.seed(QUESTION, "", status="running")
    rig.history.add_message(turn, "reply", "I found the depot.")
    restarted = make_rig()
    client.chats = [chat("Private.", send("I found the depot."), send("It arrived.")), chat("Private again.")]
    await retry(restarted, turn)
    turns = await restarted.turns()
    assert len(turns) == 2
    assert [m["text"] for row in reversed(turns) for m in row["messages"] if m["kind"] == "reply"] == [
        "I found the depot.", "It arrived."]
