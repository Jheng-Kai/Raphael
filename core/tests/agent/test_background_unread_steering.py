import asyncio
import json
from types import SimpleNamespace

import pytest

from raphael_core.agent.cli import loop as cli
from raphael_core.agent.cli.drivers import Event
from raphael_core.brain.openrouter import OpenRouterError
from raphael_core.worker.loop import ToolOutcome

from .test_service import make_rig  # noqa: F401
from .test_narration import typed
from .test_owner_questions import wired  # noqa: F401
from .test_unread_steering import answer, settled
from background.conftest import call, calls, plugins, report, turn, until, use  # noqa: F401


def start_task(agent, background, model="fake/model"):
    origin = agent.history.add(session_id="work", question="Plan the visit", route="delegate", prefix="", text="",
                               status="running", source="app", conversation_id=agent.service.conversations.main())
    task_id = background.service.submit(session_id="work", text="Plan the visit", language="en", model=model)
    background.service.attach_turn(task_id, origin)
    return origin, task_id


def api_task(background, way):
    state = SimpleNamespace(started=asyncio.Event(), release=asyncio.Event())

    async def thinking(**kwargs):
        state.started.set()
        await state.release.wait()
        if way == "failed":
            raise OpenRouterError(400, "bad_request", "The request was refused")
        return turn("I need your date.", [call("ask_owner", {"question": "Which day?", "options": ["Monday", "Tuesday"]}, "q1")])

    background.client.replies = [thinking]
    return state


def cli_task(agent, background, monkeypatch, tmp_path, *, reads=False, way="answered"):
    state = SimpleNamespace(started=asyncio.Event(), release=asyncio.Event(), finish=asyncio.Event(), results=[], sent=[])

    class Driver:
        def __init__(self, *args, **kwargs):
            pass

        async def interrupt(self):
            pass

        async def steer(self, text, *, queued=None, identifier=None):
            state.sent.append(text)
            if queued is not None:
                queued.set_result(None)
            return True

        async def run(self, **kwargs):
            loop = next(iter(background.service._cli_loops.values()))
            if way == "handed off" and not state.started.is_set():
                async def handoff(identifier, name, arguments):
                    return ToolOutcome(True, "handoff", '{"task_id": 99, "state": "queued"}')
                loop.execute = handoff
                await loop._tool("h1", "handoff", {"member_id": 1, "request": "Draft the poster", "stage_id": "poster",
                                                   "done_when": "A draft exists"})
            state.started.set()
            await state.release.wait()
            if reads:
                async def execute(identifier, name, arguments):
                    return ToolOutcome(True, content="12:00")
                loop.execute = execute
                state.results.append(await loop._tool("t1", "local_time", {}))
                await state.finish.wait()
                await loop._tool("answer", "send_message", {"message": "The visit is planned."})
            elif loop.delivery:
                loop.delivery.send("answer", {"message": "The visit is planned."})
            yield Event("final", "Private.")

    monkeypatch.setattr(cli, "Driver", Driver)
    brains = agent.service._cli_brains
    brains.home = tmp_path
    monkeypatch.setattr(brains, "command", lambda name: ["fake"])
    monkeypatch.setattr(brains, "available", lambda *a, **k: True)
    background.service.use_cli(brains)
    return state


@pytest.mark.parametrize(("brain", "way"), [("api", "failed"), ("api", "stopped"), ("api", "asked the owner"),
                                            ("api", "worker gone"), ("cli", "answered"), ("cli", "stopped"),
                                            ("cli", "handed off")])
async def test_words_a_background_task_never_read_become_their_own_turn(wired, client, monkeypatch, tmp_path, brain, way):
    agent, background = wired
    state = api_task(background, way) if brain == "api" else cli_task(agent, background, monkeypatch, tmp_path, way=way)
    origin, task_id = start_task(agent, background, "fake/model" if brain == "api" else "cli:claude:fake")
    await asyncio.wait_for(state.started.wait(), 5)
    client.chats = [answer("Answer to B")]
    said = await asyncio.wait_for(typed(agent, "Request B"), 2)
    assert said["steered"] is True
    assert agent.service._inbox.get(said["turn_id"])["state"] == "steering"
    if way == "stopped":
        await background.rpc.call("worker.cancel", {"task_id": task_id})
    elif way == "worker gone":
        background.links.last.kill()
    state.release.set()
    await until(lambda: settled(agent, said["turn_id"]) and not agent.service._drains)
    if way != "handed off":
        assert background.task(task_id).state != "running"
    assert agent.service._inbox.get(said["turn_id"])["outcome"] == "completed"
    reply = agent.service.turn(said["turn_id"])
    assert (reply.status, reply.route, reply.text) == ("done", "answer", "Answer to B")
    assert len(client.chat_calls) == 1 and "Request B" in str(client.chat_calls[0]["messages"])
    assert "Request B" not in str(background.client.chat_calls)
    assert not background.service.words_held()
    if way == "asked the owner":
        assert [question["state"] for question in background.service.owner_questions.for_turn(origin)] == ["asked"]


async def test_words_said_during_a_background_final_reply_are_read_and_the_reply_already_written_is_shown(wired, client):
    agent, background = wired
    started, release = asyncio.Event(), asyncio.Event()

    async def finishing(**kwargs):
        started.set()
        await release.wait()
        return turn("", [call("send_message", {"message": "The visit is on Sunday."}, "first")])

    background.client.replies = [finishing, turn("", [call("send_message", {"message": "The visit is on Monday."}, "second")]), turn("Private.")]
    origin, task_id = start_task(agent, background)
    await asyncio.wait_for(started.wait(), 5)
    said = await asyncio.wait_for(typed(agent, "Make it Monday"), 2)
    assert said["steered"] is True
    release.set()
    await until(lambda: background.task(task_id).state == "done")
    assert "Make it Monday" in str(background.client.chat_calls[1]["messages"])
    shown = [m["text"] for m in agent.history.messages([origin])[origin] if m["kind"] == "reply"]
    assert len(shown) == 2 and "Sunday" in shown[0] and "Monday" in shown[1]


async def test_send_now_leaves_drained_words_with_the_worker(wired, client, monkeypatch):
    import json

    agent, background = wired
    started, release = asyncio.Event(), asyncio.Event()
    held = []

    async def thinking(**kwargs):
        started.set()
        await release.wait()
        return turn("Checking the time.", [call("local_time", {}, "t1")])

    background.client.replies = [thinking, report("The visit is planned.")]
    client.chats = [answer("Duplicate answer")]
    _, task_id = start_task(agent, background)
    await asyncio.wait_for(started.wait(), 5)
    said = await typed(agent, "Use the new date.")
    assert said["steered"]
    link = background.links.last
    write = link.worker_peer._write

    def delay_chat(line):
        request = json.loads(line)
        if request.get("method") == "host.chat":
            held.append(line)
        else:
            write(line)

    with monkeypatch.context() as wire:
        wire.setattr(link.worker_peer, "_write", delay_chat)
        release.set()
        await until(lambda: held)
        sent = await agent.call("agent.history.send_now", {"session_id": "live", "member_id": 0, "turn_id": said["turn_id"]})
    for line in held:
        write(line)
    await until(lambda: background.task(task_id).state == "done" and not agent.service._drains)
    assert sent == {"sent": False}
    assert agent.service._inbox.get(said["turn_id"])["outcome"] == "steered"
    assert sum(message.get("content") == "Use the new date."
               for message in background.client.chat_calls[1]["messages"]) == 1
    assert not client.chat_calls
    assert not background.service.words_held()


async def test_steer_survives_core_exit_between_read_and_chat(wired, make_rig, client, monkeypatch):
    import json

    agent, background = wired
    started, release = asyncio.Event(), asyncio.Event()
    held = []
    correction = "Use the new date."

    async def thinking(**kwargs):
        started.set()
        await release.wait()
        return turn("Checking the time.", [call("local_time", {}, "t1")])

    background.client.replies = [thinking, report("The visit is planned.")]
    client.chats = [answer("Recovered the correction.")]
    _, task_id = start_task(agent, background)
    await asyncio.wait_for(started.wait(), 5)
    said = await typed(agent, correction)
    assert said["steered"]
    link = background.links.last
    write = link.worker_peer._write

    def hold_chat(line):
        if json.loads(line).get("method") == "host.chat":
            held.append(line)
        else:
            write(line)

    with monkeypatch.context() as wire:
        wire.setattr(link.worker_peer, "_write", hold_chat)
        release.set()
        await until(lambda: held)
        assert agent.service._inbox.get(said["turn_id"])["state"] == "steering"
        restarted = make_rig()
        restarted.service.start()
        await until(lambda: not restarted.service._drains)
    assert restarted.service._inbox.get(said["turn_id"])["outcome"] == "completed"
    assert len(client.chat_calls) == 1 and correction in str(client.chat_calls[0]["messages"])
    assert restarted.service.turn(said["turn_id"]).text == "Recovered the correction."


@pytest.mark.parametrize("brain", ["api", "cli"])
async def test_words_a_background_task_reads_are_settled_once_and_a_restart_never_runs_them(wired, make_rig, client, monkeypatch,
                                                                                           tmp_path, brain):
    agent, background = wired
    if brain == "api":
        state = SimpleNamespace(started=asyncio.Event(), release=asyncio.Event(), finish=asyncio.Event(), read=asyncio.Event())

        async def thinking(**kwargs):
            state.started.set()
            await state.release.wait()
            return turn("Checking the time.", [call("local_time", {}, "t1")])

        async def reading(**kwargs):
            state.read.set()
            await state.finish.wait()
            return report("The visit is planned for noon.")

        background.client.replies = [thinking, reading]
    else:
        state = cli_task(agent, background, monkeypatch, tmp_path, reads=True)
    origin, task_id = start_task(agent, background, "fake/model" if brain == "api" else "cli:claude:fake")
    try:
        await asyncio.wait_for(state.started.wait(), 5)
        said = await asyncio.wait_for(typed(agent, "Request R"), 2)
        assert said["steered"] is True
        state.release.set()
        if brain == "api":
            await asyncio.wait_for(state.read.wait(), 5)
            assert "Request R" in str(background.client.chat_calls[1]["messages"])
        else:
            await until(lambda: state.results)
            assert state.sent == [f"{cli.APP_NOW}\n{cli.HANDOVER}\n\n{cli.OWNER_NOW}\nRequest R"]
        row = agent.service._inbox.get(said["turn_id"])
        assert (row["state"], row["outcome"]) == ("terminal", "steered")
        state.finish.set()
        await until(lambda: background.task(task_id).state == "done" and not agent.service._drains)
        restarted = make_rig()
        assert restarted.service._inbox.get(said["turn_id"])["outcome"] == "steered"
        assert restarted.service.turn(said["turn_id"]).route == "owner_input"
        restarted.service.start()
        assert not restarted.service._drains
    finally:
        state.release.set()
        state.finish.set()
    await until(lambda: background.task(task_id).state == "done")
    await until(lambda: not agent.service._drains)
    assert agent.service._inbox.get(said["turn_id"])["outcome"] == "steered"
    assert agent.service.turn(said["turn_id"]).route == "owner_input"
    assert client.chat_calls == []


@pytest.mark.parametrize("failure", ["exception", "stop", "conversation_stop"])
async def test_native_steer_send_failure_returns_the_words(wired, client, monkeypatch, tmp_path, failure):
    from raphael_core.brain.settings import SettingsStore

    agent, background = wired
    tool_started, tool_finished, sending, finish = (asyncio.Event() for _ in range(4))
    send_reply = asyncio.get_running_loop().create_future()

    class Driver:
        def __init__(self, *args, **kwargs):
            pass

        async def run(self, **kwargs):
            yield Event("turn", "turn-1")
            yield Event("tool_start", data={"id": "command", "name": "commandExecution"})
            tool_started.set()
            await tool_finished.wait()
            yield Event("tool_end", data={"id": "command", "ok": True})
            await finish.wait()
            yield Event("final", "The visit is planned.")

        async def steer(self, text):
            sending.set()
            return await send_reply

        async def interrupt(self):
            send_reply.cancel()

    monkeypatch.setattr(cli, "Driver", Driver)
    brains = agent.service._cli_brains
    brains.home = tmp_path
    monkeypatch.setattr(brains, "command", lambda name: ["fake"])
    monkeypatch.setattr(brains, "available", lambda *args, **kwargs: True)
    background.service.use_cli(brains)
    client.chats = [answer("Recovered the correction.")]
    first = None
    if failure == "conversation_stop":
        SettingsStore(agent.conn).set("agent_model", "cli:codex:fake")
        first = asyncio.create_task(typed(agent, "Plan the visit."))
    else:
        _, task_id = start_task(agent, background, "cli:codex:fake")
    await asyncio.wait_for(tool_started.wait(), 5)
    said = await typed(agent, "Use the new date.")
    assert said["steered"]
    tool_finished.set()
    await asyncio.wait_for(sending.wait(), 5)
    if first is not None:
        stopped = await agent.call("agent.history.stop", {"session_id": "live"})
        await asyncio.gather(first, return_exceptions=True)
        assert "Use the new date." in [item["text"] for item in stopped.get("returned", [])]
        await until(lambda: not agent.service._drains)
        assert agent.service._inbox.get(said["turn_id"])["outcome"] == "cancelled"
        assert not client.chat_calls
        return
    loop = background.service._cli_loops[task_id]
    if failure == "stop":
        await background.rpc.call("worker.cancel", {"task_id": task_id})
    else:
        send_reply.set_exception(TimeoutError("No steer response"))
    await asyncio.gather(loop._steer_flush, return_exceptions=True)
    if failure == "exception":
        assert agent.service._inbox.get(said["turn_id"])["state"] == "queued" and not client.chat_calls
    finish.set()
    await until(lambda: background.task(task_id).state in ("cancelled", "done") and settled(agent, said["turn_id"])
                and not agent.service._drains)
    assert agent.service._inbox.get(said["turn_id"])["outcome"] == "completed"
    assert agent.history.get(said["turn_id"]).text == "Recovered the correction."
    assert len(client.chat_calls) == 1


async def test_stop_returns_a_native_steer_in_flight_on_a_background_task(wired, client, monkeypatch, tmp_path):
    agent, background = wired
    tool_started, tool_finished, sending = (asyncio.Event() for _ in range(3))
    send_reply = asyncio.get_running_loop().create_future()

    class Driver:
        def __init__(self, *args, **kwargs):
            pass

        async def run(self, **kwargs):
            yield Event("turn", "turn-1")
            yield Event("tool_start", data={"id": "command", "name": "commandExecution"})
            tool_started.set()
            await tool_finished.wait()
            yield Event("tool_end", data={"id": "command", "ok": True})
            await asyncio.Event().wait()

        async def steer(self, text):
            sending.set()
            return await send_reply

        async def interrupt(self):
            send_reply.cancel()

    monkeypatch.setattr(cli, "Driver", Driver)
    brains = agent.service._cli_brains
    brains.home = tmp_path
    monkeypatch.setattr(brains, "command", lambda name: ["fake"])
    monkeypatch.setattr(brains, "available", lambda *args, **kwargs: True)
    background.service.use_cli(brains)
    client.chats = [answer("This must not run after Stop.")]
    origin, task_id = start_task(agent, background, "cli:codex:fake")
    await asyncio.wait_for(tool_started.wait(), 5)
    said = await typed(agent, "Use the new date.")
    assert said["steered"]
    tool_finished.set()
    await asyncio.wait_for(sending.wait(), 5)

    stopped = await agent.call("agent.history.stop", {"session_id": "work"})
    await until(lambda: background.task(task_id).state in ("cancelled", "interrupted", "failed", "done"))
    await asyncio.sleep(0.2)

    assert [item["text"] for item in stopped.get("returned", [])] == ["Use the new date."]
    assert agent.service._inbox.get(said["turn_id"])["outcome"] == "cancelled"
    assert not agent.service._drains
    assert not client.chat_calls


async def test_a_task_waiting_for_a_yes_keeps_the_words_and_reads_them_when_it_goes_on(wired, client, plugins):
    agent, background = wired
    agent.settings.set("action_mode", "ask")
    await plugins.connect(note="T2")
    started, release = asyncio.Event(), asyncio.Event()

    async def thinking(**kwargs):
        started.set()
        await release.wait()
        return turn("Noting it.", [use("Notes__note", {"text": "The visit"}, "c1")])

    background.client.replies = [thinking, report("Noted, for Monday.")]
    origin, task_id = start_task(agent, background)
    await asyncio.wait_for(started.wait(), 5)
    said = await asyncio.wait_for(typed(agent, "Make it Monday"), 2)
    assert said["steered"] is True
    release.set()
    await until(lambda: background.task(task_id).state == "waiting")
    assert agent.service._inbox.get(said["turn_id"])["state"] == "steering"
    assert background.service.words_held() == {said["turn_id"]}
    [question] = [params for method, params in background.notifications if method == "background.question"]
    await background.rpc.call("background.answer", {"task_id": task_id, "question_id": question["question_id"], "approved": True})
    await until(lambda: background.task(task_id).state == "done")
    assert "Make it Monday" in str(background.client.chat_calls[1]["messages"])
    assert agent.service._inbox.get(said["turn_id"])["outcome"] == "steered"
    assert agent.service.turn(said["turn_id"]).route == "owner_input"
    assert not client.chat_calls and not background.service.words_held()


async def test_a_message_typed_while_a_background_card_waits_says_no_to_it_and_the_task_goes_on_with_it(wired, client, plugins, calls):
    agent, background = wired
    agent.settings.set("action_mode", "ask")
    await plugins.connect(note="T2")
    background.client.replies = [turn("Noting it.", [use("Notes__note", {"text": "The visit"}, "c1")]),
                                 report("Planned without a note.")]
    origin, task_id = start_task(agent, background)
    await until(lambda: background.task(task_id).state == "waiting")
    said = await asyncio.wait_for(typed(agent, "Do not note it, just plan"), 2)
    assert said["steered"] is True
    await until(lambda: background.task(task_id).state == "done")
    states = [(params["question_id"], params["state"]) for method, params in background.notifications if method == "background.question"]
    assert [state for _, state in states] == ["waiting", "denied"] and len({question for question, _ in states}) == 1
    assert calls == []
    assert "Do not note it, just plan" in str(background.client.chat_calls[1]["messages"])
    assert agent.service._inbox.get(said["turn_id"])["outcome"] == "steered"
    assert not client.chat_calls and not background.service.words_held()


async def test_send_now_takes_words_back_from_the_background_task_that_holds_them(wired, client):
    agent, background = wired
    started, release = asyncio.Event(), asyncio.Event()

    async def thinking(**kwargs):
        started.set()
        await release.wait()
        return report("The visit is planned.")

    background.client.replies = [thinking]
    origin, task_id = start_task(agent, background)
    await asyncio.wait_for(started.wait(), 5)
    client.chats = [answer("Answer to B")]
    said = await asyncio.wait_for(typed(agent, "Request B"), 2)
    assert said["steered"] is True
    sent = await agent.call("agent.history.send_now", {"session_id": "live", "member_id": 0, "turn_id": said["turn_id"]})
    assert sent == {"sent": True, "stopped": True}
    assert background.task(task_id).state == "cancelled"
    await until(lambda: settled(agent, said["turn_id"]) and not agent.service._drains)
    assert agent.service._inbox.get(said["turn_id"])["outcome"] == "completed"
    assert agent.service.turn(said["turn_id"]).text == "Answer to B"
    assert "Request B" not in str(background.client.chat_calls)


async def test_a_background_member_that_goes_on_after_handing_work_over_keeps_the_corrections_it_read(wired, monkeypatch, tmp_path):
    agent, background = wired
    service, seen = background.service, []
    origin, task_id = start_task(agent, background, "cli:claude:fake")
    task = service._store.get(task_id)
    said = agent.service._inbox
    correction = agent.history.add(session_id="said", question="Use this instead", route="answer", prefix="", text="", status="queued", source="app",
                                   conversation_id=agent.service.conversations.main(), request_id="said",
                                   admission=json.dumps({"text": "Use this instead", "quote": {"text": "July 8", "author": "Owner"}}))
    assert said.transfer(correction) and said.settle_steer(correction, origin)

    async def carry(task, run, spec):
        seen.append(service._cli_loops[task.id])

    monkeypatch.setattr(service, "_carry_cli", carry)
    run = SimpleNamespace(model="cli:claude:fake", reopen=lambda: None, ledger=None, attachments=(), touch=lambda: None, snapshot=None, tool=None)
    service._handoff_runs[task_id] = (run, {"system": "persona", "user": "Plan the visit", "tools": []}, [])
    await service._execute_scoped(task)
    assert seen[0].user.count("Use this instead") == 1 and "July 8" in seen[0].user
    [words] = seen[0]._continuation_steers
    assert "July 8" in words and words.endswith("Use this instead")


async def test_a_private_worker_publishes_the_line_after_owner_input_once(wired):
    agent, background = wired
    started, release = asyncio.Event(), asyncio.Event()

    async def first(**kwargs):
        started.set()
        await release.wait()
        return turn("", [call("local_time", {}, "first")])

    background.client.replies = [first, turn("", [call("send_message", {"message": "Monday works."}, "update"),
                                                   call("local_time", {}, "next")]),
                                 turn("", [call("send_message", {"message": "Leave at nine."}, "end")]), turn("Private.")]
    origin, task_id = start_task(agent, background)
    await asyncio.wait_for(started.wait(), 5)
    await typed(agent, "Use Monday")
    release.set()
    await until(lambda: background.task(task_id).state == "done")
    assert [str(request["messages"]).count(cli.HANDOVER) for request in background.client.chat_calls] == [0, 1, 0, 0]
    lines = [m["text"] for m in agent.history.messages([origin])[origin] if m["kind"] == "reply"]
    assert len(lines) == 2 and "Monday works." in lines[0] and "Leave at nine." in lines[1]
