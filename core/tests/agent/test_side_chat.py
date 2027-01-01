import asyncio
import json
import uuid
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from background.conftest import calls, plugins
from members.test_fixed_tools import mcp
from members.test_answering import Team, member
from raphael_core.agent.actions import action_scope
from raphael_core.agent.cli.drivers import Driver, Event
from raphael_core.agent.cli.process import Child
from raphael_core.agent.conversations import Conversations
from raphael_core.agent.narration import NarratedLoop
from raphael_core.agent.persona import phrase
from raphael_core.agent.quotes import quoted_words
from raphael_core.agent.side_chat import SideChats
from raphael_core.agent.side_exchange import MAIN_CHAT, SIDE_CHAT
from raphael_core.brain.clis import CLI_IDS
from raphael_core.brain.openrouter import OpenRouterError
from raphael_core.memory import tool_events
from raphael_core.memory.conversation import turn_text
from raphael_core.protocol import RpcError
from raphael_core.services.attachment_store import AttachmentStore

from .test_earlier_files import ask as file_ask
from .test_narration import chat, send, typed, use
from .test_owner_questions import wired
from .test_permission_cards import owner
from .test_rewind import rewind
from .test_send_message import cli_brain, final
from .test_service import make_rig, prediction_reply, seed_prediction_turn, until


async def side(rig, action, **values):
    if action == "ask":
        values.setdefault("request_id", uuid.uuid4().hex)
    return await rig.call("agent.history.side." + action, {"member_id": 0, **values})


def busy(rig, key):
    return any(len(place) == 3 and place[2] == key for place in rig.service._drains)


async def settled(rig, key):
    await until(lambda: not busy(rig, key))


async def stop(rig, key, row, member_id=0):
    turn = next(item for item in await read(rig, key, member_id=member_id) if item["id"] == row)["turn"]
    return await rig.call("agent.history.stop", {"member_id": member_id, "session_id": turn["session_id"],
                                                 "turn_id": turn["id"]})


async def ask(rig, question, **scope):
    opened = await side(rig, "ask", question=question, **scope)
    await settled(rig, opened["chat_id"])
    return opened["chat_id"]


async def read(rig, key, **scope):
    return (await side(rig, "read", chat_id=key, **scope))["messages"]


async def test_private_side_question_sees_live_work_and_stays_out_of_the_main_turn(make_rig, client, conn):
    events = []
    rig = make_rig(notify=lambda *args: events.append(args))
    release = asyncio.Event()

    async def main(**kwargs):
        await release.wait()
        return chat("", send("The plan is ready."))

    rig.seed("Earlier exchange", "The word was delta.")
    client.chats = [main, chat("It means change."), chat("Here it is four."), chat("Private.")]
    running = asyncio.create_task(typed(rig, "Compare plans"))
    await until(lambda: client.chat_calls)
    turn = rig.history.last_id()
    tool_events.record(conn, turn, "one", "read_file", {}, "Running observation", ok=True)
    events.clear()
    try:
        with action_scope(rig.history, turn, "en", "read_file", {}, words=("Checking file B", "Checked file B")):
            key = await ask(rig, "What is delta?")
        assert "Checking file B" in str(client.chat_calls[1]["messages"])
        assert await ask(rig, "How much?", chat_id=key) == key
        assert [m["answer"] for m in await read(rig, key)] == ["It means change.", "Here it is four."]
        request = client.chat_calls[2]
        assert request["tools"] == client.chat_calls[0]["tools"]
        assert all(line in str(request["messages"]) for line in
                   ("Earlier exchange", "Compare plans", "Running observation", "What is delta?", "It means change.", "How much?"))
        assert events and {event[1]["chat_id"] for event in events} == {key} and not running.done()
        assert rig.history.latest_request(0, rig.service.conversations.main()).id == turn
        assert not conn.execute("SELECT 1 FROM agent_turns_fts WHERE rowid>?", (turn,)).fetchone()
        assert not conn.execute("SELECT 1 FROM member_unread").fetchall()
    finally:
        release.set()
        result = await running
    assert result["text"] == "The plan is ready."
    assert "What is delta?" not in str(client.chat_calls[-1]["messages"])
    assert "It means change." not in str(await rig.call("agent.history.list", {}))
    assert "It means change." not in str(await rig.call("agent.history.search", {"query": "change"}))


async def test_a_side_question_sees_what_still_waits_to_start_in_main(make_rig, client):
    from raphael_core.agent.side_answer import _context
    rig = make_rig()
    rig.seed("Compare plans", "The second one.")
    [turn] = rig.history.after(0, limit=9, member_id=0, conversation_id=rig.service.conversations.main())
    assert _context(rig.service, [replace(turn, status="queued", text="")]) == 'Waiting to start: "Compare plans"'
    assert "Waiting to start" not in _context(rig.service, [turn])


async def test_side_chat_uses_member_identity_and_model_and_delivers_only_here(make_rig, client, conn, tmp_path):
    team = Team(conn, tmp_path)
    store = AttachmentStore(tmp_path, conn)
    rig = make_rig(team=team.members, attachment_store=store)
    try:
        who = member(team, name="Scholar", role="Tutor", instructions="Explain with a diagram.", model="chosen/model")
        rig.seed("Other member", "Private material")
        client.chats = [chat("", send("Injected")), chat("Explanation")]
        key = await ask(rig, "Term?", member_id=who.id, attachments=wires(SHEET))
        first = client.chat_calls[0]
        assert first["model"] == "chosen/model"
        assert {"find_tools", "use_tool", "read_attachment", "send_message", "ask_owner", "delegate_task"} <= {
            t["function"]["name"] for t in first["tools"]}
        assert all(text in str(first["messages"]) for text in ("Scholar", "Tutor", "Explain with a diagram.", "Term?"))
        assert "Private material" not in str(first["messages"])
        [row] = await read(rig, key, member_id=who.id)
        assert row["answer"] == "Injected"
        file_id = row["attachments"][0]["id"]
        assert store.owned_path(file_id, "side:" + key).read_bytes() == SHEET[-1]
        assert [m["text"] for m in row["turn"]["messages"] if m["kind"] == "reply"] == ["Injected"]
        assert not conn.execute("SELECT 1 FROM agent_messages WHERE turn_id!=?", (row["turn"]["id"],)).fetchall()
        assert (await side(rig, "list"))["chats"] == []
        with pytest.raises(RpcError):
            await read(rig, key)
        team.members.store.delete_member(who.id)
        assert not conn.execute("SELECT 1 FROM agent_side_chat").fetchall()
        with pytest.raises(RpcError):
            store.owned_path(file_id, "side:" + key)
    finally:
        await team.memory.aclose()


@pytest.mark.parametrize("brain", CLI_IDS)
async def test_each_fallback_starts_fresh_with_shared_tools_and_a_separate_session(make_rig, monkeypatch, brain):
    rig = make_rig()
    cid = rig.service.conversations.main()
    sessions = rig.service._cli_sessions
    heard = []

    async def run(driver, **args):
        loop = args["permission"].__self__
        refused = await args["permission"]({"tool_name": "mcp__other__find_tools"})
        assert await args["permission"]({"tool_name": "mcp__raphael__find_tools"}) == "once"
        checked = await loop._tool("check", "local_time", {})
        assert checked.ok and checked.content
        attempted = await loop._tool("one", "send_message", {"message": "Injected"})
        heard.append((driver.ephemeral, args, loop._mcp_tools(), refused, attempted.ok))
        yield Event("session", "separate")
        for event in final("Side reply"):
            yield event

    cli_brain(rig, monkeypatch, brain, run)
    model = rig.settings.get("agent_model")
    sessions.put(0, model, "main", cid)
    gate = sessions.locks.setdefault((0, cid), asyncio.Lock())
    async with gate:
        key = await ask(rig, "While busy")
        await ask(rig, "More", chat_id=key)
    assert len(heard) == 2
    for ephemeral, args, tools, refused, accepted in heard:
        assert ephemeral and args["endpoint"] and not args.get("no_tools") and tools and accepted and refused == "deny"
        assert args["session"] is None and args["cwd"] is not None and not args.get("project")
    assert "Injected" in heard[1][1]["user"]
    assert sessions.get(0, model, cid) == "main"
    assert [m["answer"] for m in await read(rig, key)] == ["Injected", "Injected"]
    assert not rig.history.list()


@pytest.mark.parametrize("brain", CLI_IDS)
async def test_stopping_a_side_program_keeps_the_busy_main_session(make_rig, monkeypatch, brain):
    rig = make_rig()
    started, released = asyncio.Event(), asyncio.Event()

    async def run(driver, **args):
        try:
            yield Event("session", "side")
            started.set()
            await asyncio.Event().wait()
        finally:
            released.set()

    cli_brain(rig, monkeypatch, brain, run)
    cid = rig.service.conversations.main()
    sessions = rig.service._cli_sessions
    model = rig.settings.get("agent_model")
    sessions.put(0, model, "main", cid)
    lock = sessions.locks.setdefault((0, cid), asyncio.Lock())
    async with lock:
        opened = await side(rig, "ask", question="Where?")
        await until(started.is_set)
        result = await stop(rig, opened["chat_id"], opened["id"])
        assert result["stopped"] and [item["text"] for item in result["returned"]] == ["Where?"]
        await until(released.is_set)
        assert lock.locked() and sessions.get(0, model, cid) == "main"
    assert await read(rig, opened["chat_id"]) == []
    assert not rig.history.list()


@pytest.mark.parametrize("brain", CLI_IDS)
@pytest.mark.parametrize("endpoint", ["", "http://127.0.0.1:1/mcp"])
async def test_a_disposable_process_has_only_its_own_tool_server_and_discards_its_files(brain, endpoint, monkeypatch, tmp_path):
    driver = Driver(brain, ["scripted"], home=tmp_path, environ={"HOME": str(tmp_path)})
    driver.ephemeral = True
    monkeypatch.setattr(Child, "start", AsyncMock())
    roots = []

    async def stream(current, launch):
        root = Path(launch.root)
        roots.append(root)
        assert Path(launch.cwd).is_relative_to(root)
        assert launch.session is None and bool(launch.native_search) == bool(endpoint)
        assert not any(arg.startswith(("--resume", "--conversation")) for arg in launch.command)
        if not endpoint:
            assert not any(arg.startswith(("--allow-tool=", "--allowedTools", "--approve-mcps", "mcp_servers."))
                           for arg in launch.command)
        if "--tools" in launch.command:
            assert launch.command[launch.command.index("--tools") + 1] == ("WebSearch" if endpoint else "")
            assert "--no-session-persistence" in launch.command
        for config in root.rglob("*mcp*.json"):
            servers = json.loads(config.read_text(encoding="utf-8"))["mcpServers"]
            assert list(servers) == (["raphael"] if endpoint else [])
            if endpoint:
                assert endpoint in str(servers["raphael"])
        yield Event("final", "Side answer")

    monkeypatch.setattr(driver.brain, "stream", stream)
    events = [event async for event in driver.run(user="A side question", system="Be brief", endpoint=endpoint, token="",
                                                  permission=None, no_tools=not endpoint, native_search=True)]
    assert events[-1].text == "Side answer"
    assert len(roots) == 1 and not roots[0].exists()


async def test_stopping_one_side_answer_leaves_other_answers_and_main_work_alone(make_rig, client):
    rig = make_rig()
    release = asyncio.Event()

    async def hold(**kwargs):
        await release.wait()
        return chat("Released")

    client.chats = [hold, hold, hold]
    main = asyncio.create_task(typed(rig, "Main work"))
    await until(lambda: client.chat_calls)
    one = await side(rig, "ask", question="First")
    two = await side(rig, "ask", question="Second")
    await until(lambda: len(client.chat_calls) == 3)
    try:
        watching = asyncio.create_task(side(rig, "read", chat_id=one["chat_id"], wait_id=one["id"]))
        await asyncio.sleep(0)
        assert not watching.done()
        assert (await stop(rig, one["chat_id"], one["id"]))["stopped"]
        await settled(rig, one["chat_id"])
        assert busy(rig, two["chat_id"])
        await watching
        assert await read(rig, one["chat_id"]) == []
        assert not main.done()
    finally:
        release.set()
        assert (await main)["text"] == "Released"
    await settled(rig, two["chat_id"])
    assert (await read(rig, two["chat_id"]))[0]["answer"] == "Released"


async def test_side_chats_are_saved_ordered_and_scoped_to_their_private_conversation(make_rig, client, conn):
    rig = make_rig()
    background = rig.service._background
    background.forget_member = AsyncMock()
    task = rig.service.conversations.create_task("Plan")
    background.command_lines = lambda cid: {"commands": [{"id": 5, "description": "Waiting for checks"}]} if cid == task else {}
    rig.seed("Task question", "Only in task", conversation_id=task)
    client.chats = [chat("One"), chat("Two"), chat("Three"), chat("Four")]
    before = rig.service.conversations.list(0, tasks=True)
    a = await ask(rig, "First")
    b = await ask(rig, "Second")
    await ask(rig, "Updated", chat_id=a)
    assert "Only in task" not in str(client.chat_calls[-1]["messages"])
    assert "Waiting for checks" not in str(client.chat_calls[-1]["messages"])
    c = await ask(rig, "Separate", conversation_id=task)
    assert "Only in task" in str(client.chat_calls[-1]["messages"])
    assert "Waiting for checks" in str(client.chat_calls[-1]["messages"])
    assert "Updated" not in str(client.chat_calls[-1]["messages"])
    assert rig.service.conversations.list(0, tasks=True) == before
    reopened = SideChats(rig.service)
    listing = await reopened.list({"member_id": 0})
    assert [(row["chat_id"], row["question"]) for row in listing["chats"]] == [(a, "First"), (b, "Second")]
    for method in ("read", "delete", "stop", "ask"):
        with pytest.raises(RpcError):
            await side(rig, method, chat_id=c, question="Cross")
    for scope in ("room_id", "thread_id", "peer_id"):
        with pytest.raises(RpcError):
            await side(rig, "ask", question="Outside", **{scope: 1})
    await rig.call("conversations.clear", {"id": task})
    assert (await side(rig, "list", conversation_id=task))["chats"] == []
    assert (await read(rig, a))[1]["answer"] == "Three"
    await side(rig, "delete", chat_id=b)
    assert len((await side(rig, "list"))["chats"]) == 1
    await rig.call("agent.history.clear", {"member_id": 0})
    assert (await side(rig, "list"))["chats"] == []


async def test_rewind_removes_only_side_questions_that_could_see_discarded_work(make_rig, client):
    rig = make_rig()
    client.chats = [chat("Keep"), chat("Forget"), chat("Discard")]
    seed_prediction_turn(rig, "Earlier")
    a = await ask(rig, "Clarify")
    first = seed_prediction_turn(rig, "Removed")
    await ask(rig, "Later", chat_id=a)
    last = seed_prediction_turn(rig, "More")
    await ask(rig, "Only later")
    await rewind(rig, first, last)
    assert [m["answer"] for m in await read(rig, a)] == ["Keep"]
    assert [item["chat_id"] for item in (await side(rig, "list"))["chats"]] == [a]


async def test_side_chat_recovers_an_interrupted_question_and_keeps_earlier_answers(make_rig, client, conn):
    rig = make_rig()
    client.chats = [chat("Earlier"), chat("Before restart")]
    key = await ask(rig, "Saved")
    await ask(rig, "Last", chat_id=key)
    with conn:
        conn.execute("UPDATE agent_side_chat SET state='running',answer='',turn_id=NULL WHERE question='Last'")
    recovered = SideChats(rig.service)
    params = {"member_id": 0, "chat_id": key}
    first, question = (await recovered.read(params))["messages"]
    assert first["answer"] == "Earlier" and first["question"] == "Saved"
    assert question["question"] == "Last" and question["state"] == "stopped"
    assert not question["answer"] and not recovered.running and len(client.chat_calls) == 2
    assert not rig.history.list()


async def test_deleting_a_running_side_chat_cancels_it_and_cannot_restore_it(make_rig, client):
    rig = make_rig()
    cancelled = asyncio.Event()

    async def waiting(**kwargs):
        try:
            await asyncio.Event().wait()
        finally:
            cancelled.set()

    client.chats = [waiting]
    side_chat = await side(rig, "ask", question="Unfinished")
    await until(lambda: client.chat_calls)
    await side(rig, "delete", chat_id=side_chat["chat_id"])
    await until(lambda: cancelled.is_set() and not rig.service.side_chats.running)
    assert (await side(rig, "list"))["chats"] == []


async def test_side_chat_obeys_the_spending_limit_and_rejects_an_empty_question(make_rig, client):
    rig = make_rig()
    with pytest.raises(RpcError):
        await side(rig, "ask", question=" ")
    assert (await side(rig, "list"))["chats"] == []
    rig.settings.set("monthly_limit_usd", 1)
    rig.spend.record(purpose="agent", model="m", cost_usd=1.0, prompt_tokens=1, completion_tokens=1)
    key = await ask(rig, "Can you explain?")
    [question] = await read(rig, key)
    assert question["state"] == "failed" and question["answer"]
    assert not client.chat_calls and not rig.history.list()


@pytest.mark.parametrize("working", [False, True])
async def test_api_side_question_appends_to_the_exact_main_request_without_changing_the_next_turn(make_rig, client, working):
    rig = make_rig()
    resume = asyncio.Event()

    async def main(**kwargs):
        await resume.wait()
        return chat("", send("On the record."))

    client.chats = [main]
    job = asyncio.create_task(typed(rig, "Main topic"))
    await until(lambda: client.chat_calls)
    if not working:
        client.chats.append(chat("Main closing."))
        resume.set()
        await job
    rig.settings.set("next_message_prediction", False)
    client.chats.append(prediction_reply("Private explanation.", cache_read=904))
    previous = client.chat_calls[-1]
    try:
        key = await ask(rig, "Explain on the side.")
        assert (await read(rig, key))[0]["answer"] == "Private explanation."
        assert rig.conn.execute("SELECT count(*) FROM spend WHERE cache_read_tokens=904 AND job='chat'").fetchone()[0] == 1
        branch = client.chat_calls[-1]
        assert branch.keys() == previous.keys() and "tool_choice" not in branch
        assert {k: (previous[k], branch[k]) for k in previous if k != "messages" and previous[k] != branch[k]} == {}
        length = len(previous["messages"])
        assert branch["messages"][:length] == previous["messages"]
        assert "Explain on the side." in branch["messages"][-1]["content"]
        assert "not interrupted" in branch["messages"][-1]["content"]
        assert len(branch["messages"]) == length + (1 if working else 2)
        if not working:
            assert branch["messages"][-2]["content"] == "Main closing."
    finally:
        if working:
            client.chats.append(chat("Main closing."))
            resume.set()
            await job
    client.chats += [chat("", send("Next.")), chat("Done.")]
    await typed(rig, "Continue here")
    later = str(client.chat_calls[-1]["messages"])
    assert "On the record." in later and "Explain on the side." not in later and "Private explanation." not in later


@pytest.mark.parametrize("brain", ["claude", "codex"])
@pytest.mark.parametrize("working", [False, True])
async def test_native_branch_keeps_the_main_launch_session_and_next_turn(make_rig, monkeypatch, brain, working):
    rig = make_rig()
    session = "raphael-codex-v1:original" if brain == "codex" else "original"
    launched, resume = asyncio.Event(), asyncio.Event()
    seen = []

    async def run(driver, **args):
        loop = args["permission"].__self__
        seen.append((driver.ephemeral, driver.model, driver.fast, driver.effort, args["system"],
                     list(loop._mcp_tools()), args["cwd"], driver.limits, args.get("compact_at"),
                     args.get("native_search"), args.get("prompt_suggestions"), args.get("project"),
                     args["user"], args["session"]))
        if driver.ephemeral:
            yield Event("session", "scratch")
            yield Event("final", "Separate answer.")
            return
        yield Event("session", session)
        launched.set()
        await resume.wait()
        name, args = send("Main answer.")
        await loop._tool("send", name, args)
        yield Event("final", "Main closing.")

    cli_brain(rig, monkeypatch, brain, run)
    rig.settings.set("agent_model", f"cli:{brain}:fake?effort=low")
    monkeypatch.setattr(rig.service._cli_brains, "fast_for", lambda *_: True)
    job = asyncio.create_task(typed(rig, "Main question"))
    await until(launched.is_set)
    if not working:
        resume.set()
        await job
    sessions = rig.service._cli_sessions
    conversation = rig.service.conversations.main()
    model = rig.settings.get("agent_model")
    before = sessions.get_context(0, model, session, conversation)
    try:
        key = await ask(rig, "Explain privately")
        assert (await read(rig, key))[0]["answer"] == "Separate answer."
        main, branch = seen
        assert not main[0] and branch[0] and branch[-1] == session
        assert main[1:-2] == branch[1:-2]
        assert branch[2:4] == (True, "low")
        assert "Explain privately" in branch[-2] and "Main question" not in branch[-2]
        assert sessions.get(0, model, conversation) == session
        assert sessions.get_context(0, model, session, conversation) == before
        assert job.done() != working
    finally:
        resume.set()
        await job
    await typed(rig, "Continue main")
    assert seen[-1][:-2] == main[:-2]
    assert seen[-1][-1] == session and "privately" not in seen[-1][-2]


async def test_a_side_fork_never_resumes_or_starts_a_turn_on_the_original_thread():
    for result in ({"thread": {"id": "branch"}}, {"thread": {"id": "main"}}, None):
        driver = Driver("codex", [], model="example", effort="low", fast=True)
        driver.ephemeral = True
        driver.child = SimpleNamespace(send=AsyncMock(), cwd=".")
        driver._read = AsyncMock(side_effect=[
            {"id": 1, "result": {}}, {"id": 2, **({"result": result} if result else {"error": {"message": "no fork"}})},
            {"method": "turn/completed", "params": {"turn": {"status": "completed"}}}])
        events = [event async for event in driver._rpc("question", "instructions", "", "", "main", None)]
        sent = {call.args[0]["method"]: call.args[0]["params"] for call in driver.child.send.await_args_list}
        assert "thread/resume" not in sent and "thread/start" not in sent
        fork = sent["thread/fork"]
        assert fork["ephemeral"] and fork["excludeTurns"] and fork["threadId"] == "main"
        assert fork["developerInstructions"] == "instructions" and fork["serviceTier"] == "priority"
        if result and result["thread"]["id"] == "branch":
            assert sent["turn/start"]["threadId"] == "branch" and sent["turn/start"]["effort"] == "low"
        else:
            assert "turn/start" not in sent and events[-1].kind == "error"


async def test_a_side_process_resumes_only_with_a_disposable_fork(monkeypatch, tmp_path):
    driver = Driver("claude", ["fake"], model="chosen", effort="low", home=tmp_path)
    driver.ephemeral = True
    monkeypatch.setattr(Child, "start", AsyncMock())
    commands = []

    async def stream(current, launch):
        commands.append(launch.command)
        yield Event("final", "Side answer")

    monkeypatch.setattr(driver.brain, "stream", stream)
    events = [event async for event in driver.run(user="Side question", system="Main system", endpoint="local",
                                                  session="main", token="temporary", permission=None)]
    assert events[-1].text == "Side answer"
    [command] = commands
    assert command[command.index("--resume") + 1] == "main"
    assert "--fork-session" in command and "--no-session-persistence" in command


@pytest.mark.parametrize("brain", ["claude", "codex"])
async def test_a_failed_branch_uses_the_conversation_picture_once_and_keeps_the_session(make_rig, monkeypatch, brain):
    rig = make_rig()
    records = []

    async def run(driver, **args):
        if not driver.ephemeral:
            yield Event("session", "kept")
            name, message = send("Important fact.")
            await args["permission"].__self__._tool("main", name, message)
            yield Event("final", "")
            return
        records.append((args["user"], args["session"]))
        if args["session"]:
            yield Event("error", "invalid_request", {"reason": "branch unavailable"})
        else:
            yield Event("final", "Read from history.")

    cli_brain(rig, monkeypatch, brain, run)
    await typed(rig, "Keep this")
    key = await ask(rig, "What was it?")
    assert (await read(rig, key))[0]["answer"] == "Read from history."
    assert [session for text, session in records] == ["kept", None]
    assert "Important fact." in records[-1][0]
    assert rig.service._cli_sessions.get(0, rig.settings.get("agent_model")) == "kept"


def wires(*files):
    return file_ask("files", "", files)["attachments"]


SHEET = ("sheet.txt", "text/plain", b"Part number 42")
PHOTO = ("test.png", "image/png", b"\x89PNG\r\n\x1a\nsample")


async def test_a_file_only_side_question_keeps_its_files_and_reads_only_here_and_in_its_main_chat(make_rig, conn, client, tmp_path):
    store = AttachmentStore(tmp_path, conn)
    rig = make_rig(attachment_store=store)
    client.chats = [chat("", send("Noted.")), chat(""), chat("Elsewhere."), chat("", ("read_attachment", {"index": 1})),
                    chat("Read."), chat("", ("read_attachment", {"index": 2}), ("read_attachment", {"index": 3})),
                    chat("Together.")]
    await rig.call("agent.ask", file_ask("keep", "Here", [("main.txt", "text/plain", b"Main data")]))
    other = await ask(rig, "Private", attachments=wires(("other.txt", "text/plain", b"Hidden data")))
    key = await ask(rig, "", attachments=wires(SHEET, PHOTO))
    first = client.chat_calls[-2]["messages"][-1]["content"]
    assert first[-1]["type"] == "image_url" and first[-1]["image_url"]["url"].startswith("data:image/png;base64,")
    assert "Part number 42" in str(client.chat_calls[-1]["messages"][-1])
    first, = await read(rig, key)
    assert first["question"] == "" and [item["name"] for item in first["attachments"]] == ["sheet.txt", "test.png"]
    assert (await side(rig, "list"))["chats"][0]["question"] == "sheet.txt"
    file_id = first["attachments"][0]["id"]
    assert store.owned_path(file_id, "side:" + key).read_bytes() == SHEET[-1]
    with pytest.raises(RpcError):
        store.owned_path(file_id, "side:" + other)
    with pytest.raises(RpcError):
        store.owned_path(file_id, "conversation:" + str(rig.service.conversations.main()))
    await ask(rig, "Read the earlier files", chat_id=key)
    received = str(client.chat_calls[-1]["messages"])
    assert "Main data" in received and "other.txt" not in received and "Hidden data" not in received
    await side(rig, "delete", chat_id=key)
    with pytest.raises(RpcError):
        store.owned_path(file_id, "side:" + key)


async def test_side_passages_use_the_main_quote_contract_and_survive_the_next_question(make_rig, client):
    rig = make_rig()
    client.chats = [chat("First."), chat("Next.")]
    quote = {"text": "Keep <this> as data", "author": "Writer"}
    key = await ask(rig, "Explain", quote=quote)
    assert quoted_words(quote, "Explain") in client.chat_calls[-1]["messages"][-1]["content"]
    [row] = (await SideChats(rig.service).read({"member_id": 0, "chat_id": key}))["messages"]
    assert row["quote"] == quote and row["question"] == "Explain"
    await ask(rig, "More?", chat_id=key)
    assert quote["text"] in client.chat_calls[-1]["messages"][-1]["content"]
    for question, bad in (("", quote), ("OK", {}), ("OK", {**quote, "text": "x" * 20_001}),
                          ("OK", {**quote, "author": "x" * 257})):
        with pytest.raises(RpcError):
            await side(rig, "ask", question=question, quote=bad)
    assert len(client.chat_calls) == 2


async def test_side_files_survive_the_original_table_and_release_on_rewind_and_clear(make_rig, conn, client, tmp_path):
    conn.execute("CREATE TABLE agent_side_chat (id INTEGER PRIMARY KEY AUTOINCREMENT,conversation_id INTEGER NOT NULL "
                 "REFERENCES conversations(id) ON DELETE CASCADE,member_id INTEGER NOT NULL,chat_id TEXT NOT NULL,"
                 "through_turn INTEGER NOT NULL,at_ms INTEGER NOT NULL,question TEXT NOT NULL,"
                 "answer TEXT NOT NULL DEFAULT '',state TEXT NOT NULL)")
    cid = Conversations(conn).main()
    with conn:
        conn.execute("INSERT INTO agent_side_chat(conversation_id,member_id,chat_id,through_turn,at_ms,question,answer,state)"
                     " VALUES (?,0,'old',0,1,'Old','Earlier','done')", (cid,))
    store = AttachmentStore(tmp_path, conn)
    rig = make_rig(attachment_store=store)
    [old] = await read(rig, "old")
    assert old["attachments"] == [] and old["answer"] == "Earlier" and old.get("quote") is None
    client.chats = [chat("First."), chat("Next.")]
    quote = {"text": "A value", "author": "Me"}
    await ask(rig, "", chat_id="old", attachments=wires(SHEET), quote=quote)
    assert (await read(rig, "old"))[-1]["quote"] == quote
    first = (await read(rig, "old"))[-1]["attachments"][0]["id"]
    turn = seed_prediction_turn(rig, "Discard")
    await ask(rig, "", chat_id="old", attachments=wires(PHOTO))
    last = (await read(rig, "old"))[-1]["attachments"][0]["id"]
    await rewind(rig, turn, seed_prediction_turn(rig, "Later"))
    assert len(await read(rig, "old")) == 2 and store.owned_path(first, "side:old")
    with pytest.raises(RpcError):
        store.owned_path(last, "side:old")
    await rig.call("conversations.clear", {"id": cid})
    with pytest.raises(RpcError):
        store.owned_path(first, "side:old")


async def test_side_files_and_reply_use_the_scoped_tool_server(make_rig, conn, tmp_path, monkeypatch):
    rig = make_rig(attachment_store=AttachmentStore(tmp_path, conn))
    checks = []

    async def run(driver, **args):
        http, rpc = mcp(args["endpoint"], args["token"])
        async with http:
            result = await rpc("tools/call", {"name": "read_attachment", "arguments": {"index": 1}})
            action = await rpc("tools/call", {"name": "local_time", "arguments": {}})
            decision = await rpc("tools/call", {"name": "approve", "arguments": {"tool_name": "mcp__other__tool"}})
            sent = await rpc("tools/call", {"name": "send_message", "arguments": {"message": "Separate result."}})
            checks.append((args["images"][0].data, result, action, decision, sent))
        yield Event("final", "Private note.")

    cli_brain(rig, monkeypatch, "claude", run)
    key = await ask(rig, "", attachments=wires(SHEET, PHOTO))
    assert (await read(rig, key))[0]["answer"] == "Separate result."
    [(image, result, action, decision, sent)] = checks
    assert image == PHOTO[-1] and "Part number 42" in str(result)
    assert not action["isError"] and action["content"]
    assert json.loads(decision["content"][0]["text"])["behavior"] == "deny"
    assert not sent["isError"] and not await rig.turns()
    [saved] = await read(rig, key)
    assert {"read_attachment", "local_time"} <= {item["tool"] for item in saved["turn"]["steps"]}


def forward(message="Check the source"):
    return chat("", use("ask_main", {"message": message}))


def passed(request):
    words = str([m["content"] for m in request["messages"] if m["role"] == "user"])
    return words.rfind("Your side chat passed this on") > words.rfind("This is a side question")


def said(text):
    return [chat("", send(text)), chat("")]


def apart(client, side, main):
    scripts = {False: list(side), True: list(main)}

    async def answer(**request):
        item = scripts[passed(request)].pop(0)
        if isinstance(item, Exception):
            raise item
        return await item(**request) if callable(item) else item

    client.chats += [answer] * (len(side) + len(main))
    return scripts


def waiting_rows(rig):
    return rig.conn.execute("SELECT turn_id FROM agent_inbox WHERE json_extract(payload_json,'$.passed_on') AND state!='terminal'").fetchall()


async def handed(rig):
    await until(lambda: not waiting_rows(rig))


async def line(rig, key, entry=0):
    return [(view["request"], view["state"]) for view in (await read(rig, key))[entry]["handoffs"]]


def working(release, *then):
    async def answer(**kwargs):
        await release.wait()
        return then[0] if then else chat("", ("local_time", {}))
    return answer


def tool_lines(request):
    return "\n".join(m["content"] for m in request["messages"] if m["role"] == "tool")


async def test_a_request_passed_to_an_idle_main_conversation_starts_there_and_never_holds_the_side_answer(make_rig, client):
    events = []
    rig = make_rig(notify=lambda *args: events.append(args))
    release = asyncio.Event()
    apart(client, [chat("", ("find_tools", {"query": "ask_main"})), forward(), chat("Passed on."), chat("Sunny.")],
          [working(release, chat("", send("Source verified."))), chat("")])
    key = await ask(rig, "Is the draft reliable?")
    [entry] = await read(rig, key)
    assert entry["state"] == "done" and entry["answer"] == "Passed on."
    assert "ask_main" in tool_lines(client.chat_calls[1])
    assert await line(rig, key) == [("Check the source", "running")]
    await ask(rig, "And the weather?", chat_id=key)
    assert (await read(rig, key))[-1]["answer"] == "Sunny."
    events.clear()
    release.set()
    await handed(rig)
    told = [params for name, params in events if name == "agent.turn"]
    assert any(params.get("chat_id") == key for params in told) and any("chat_id" not in params for params in told)
    asked = [call for call in client.chat_calls if passed(call)]
    assert "Is the draft reliable?" not in str(asked[0]["messages"]) and "grants no approval" in str(asked[0]["messages"])
    assert all("Source verified." not in tool_lines(call) for call in client.chat_calls if not passed(call))
    [turn] = await rig.turns()
    assert (turn["source"], turn["scope"], turn["route"], turn["question"]) == ("side", "private", "answer", "Check the source")
    assert turn["text"] == "Source verified." and "Passed on." not in str(turn)
    [view] = (await read(rig, key))[0]["handoffs"]
    assert (view["from_member_id"], view["member_id"]) == (SIDE_CHAT, MAIN_CHAT)
    assert (view["request"], view["result"], view["state"]) == ("Check the source", "Source verified.", "done")
    client.chats = said("As I said, it is verified.")
    await typed(rig, "What did you find?")
    assert "Check the source" in str(client.chat_calls[-1]["messages"]) and "Source verified." in str(client.chat_calls[-1]["messages"])


async def test_a_side_chat_does_its_own_work_and_passes_on_only_what_the_owner_says_to(make_rig, client):
    rig = make_rig()
    client.chats = [chat("", ("find_tools", {"query": "main conversation"})), chat("The answer.")]
    key = await ask(rig, "Compare the two drafts")
    request = str(client.chat_calls[0]["messages"][-1])
    assert "Do what the owner asks here yourself, in this chat." in request
    assert "Only when they say to hand something over to the main conversation, tell it or keep it there" in request
    assert "only when the owner says to hand it over, tell it or keep it there" in tool_lines(client.chat_calls[1])
    assert not await rig.turns()
    assert not (await read(rig, key))[0].get("handoffs")


async def test_main_can_find_list_read_and_ask_its_side_chat_but_cannot_be_called_back(make_rig, client, conn):
    rig = make_rig()
    client.chats = [chat("First private answer.")]
    key = await ask(rig, "Private question")
    client.chats += [
        chat("", ("find_tools", {"query": "side_chats"})), chat("", use("side_chats", {})),
        chat("", use("side_chats", {"chat_id": key})),
        chat("", use("side_chats", {"chat_id": key, "message": "Summarize it."})),
        forward("Do not relay this"), chat("Not sent."), chat("", send("Private summary.")), chat(""),
        chat("", send("I have the summary.")), chat(""),
    ]
    result = await typed(rig, "Check the side discussion")
    assert result["text"] == "I have the summary."
    assert "side_chats" in tool_lines(client.chat_calls[2])
    assert key in tool_lines(client.chat_calls[3])
    assert "First private answer." in tool_lines(client.chat_calls[4])
    assert "Summarize it." in str(client.chat_calls[5]["messages"][-1])
    assert "Not sent." in tool_lines(client.chat_calls[6]) and not (await rig.turns())[0].get("peer_id")
    assert "Private summary." in tool_lines(client.chat_calls[9])
    first, last = await read(rig, key)
    assert last["from_main"] and not first["from_main"]
    assert (last["question"], last["answer"]) == ("Summarize it.", "Private summary.")
    [turn] = await rig.turns()
    [view] = turn.pop("handoffs")
    assert (view["from_member_id"], view["member_id"], view["work_turn_id"]) == (MAIN_CHAT, SIDE_CHAT, -last["id"])
    assert (view["request"], view["result"], view["state"]) == ("Summarize it.", "Private summary.", "done")
    assert "Private summary." not in str(turn)
    assert "Private summary." not in str(tool_events.read(conn, turn["id"]))


async def test_a_busy_main_conversation_finishes_its_work_and_then_takes_up_what_was_passed_on(make_rig, client):
    rig = make_rig()
    resume = asyncio.Event()
    client.chats = [chat("", send("Already sent.")), working(resume)]
    task = asyncio.create_task(typed(rig, "First topic"))
    await until(lambda: len(client.chat_calls) >= 2)
    client.chats = [forward("Check the source"), chat("Side explanation."), forward("Then the sums"), chat("Also passed.")]
    try:
        first = await ask(rig, "Pass this on")
        second = await ask(rig, "And this")
        assert (await read(rig, first))[0]["answer"] == "Side explanation."
        assert "after the work it is doing now" in tool_lines(client.chat_calls[3])
        assert await line(rig, first) == [("Check the source", "queued")] and await line(rig, second) == [("Then the sums", "queued")]
        joined = await typed(rig, "Mind the tone")
        assert joined["steered"] and not task.done()
        client.chats = [*said("Main result."), *said("New finding."), *said("The sums add up.")]
        calls = len(client.chat_calls)
    finally:
        resume.set()
        result = await task
    assert result["text"] == "Already sent.\n\nMain result."
    await handed(rig)
    work = client.chat_calls[calls:]
    assert ["Check the source" in str(call["messages"]) for call in work[:3]] == [False, False, True]
    assert "Mind the tone" in str(work[0]["messages"]) and "Then the sums" not in str(work[3]["messages"])
    assert [(turn["question"], turn["text"], turn["status"]) for turn in await rig.turns() if turn["source"] == "side"] == [
        ("Then the sums", "The sums add up.", "done"), ("Check the source", "New finding.", "done")]
    assert await line(rig, first) == [("Check the source", "done")] and await line(rig, second) == [("Then the sums", "done")]


async def test_what_was_passed_on_waits_for_a_card_in_main_and_never_answers_it(owner, client, calls):
    await owner.plugins.connect(note="T2")
    rig = owner.rig
    client.chats = [chat("", use("Notes__note", {"text": "Example"})), forward("Check the source"), chat("Passed on.")]
    await typed(rig, "Save a note")
    [turn] = await rig.turns()
    [card] = turn["permissions"]
    key = await ask(rig, "Pass this on")
    assert await line(rig, key) == [("Check the source", "queued")]
    assert (await rig.turns())[-1]["permissions"][0]["state"] == "pending" and calls == []
    client.chats = [*said("Saved."), *said("Source verified.")]
    rig.clock.now += 1
    await rig.confirm(card["id"])
    await handed(rig)
    assert calls == ["note"] and await line(rig, key) == [("Check the source", "done")]


async def test_what_was_passed_on_survives_a_restart(tmp_path, client):
    from contextlib import closing
    from raphael_core.brain.db import connect
    from .test_service import Rig
    path = tmp_path / "conversation.sqlite3"
    client.chats = [working(asyncio.Event()), forward("Check the source"), chat("Passed on.")]
    with closing(connect(path)) as conn:
        rig = Rig(conn, client)
        main = asyncio.create_task(typed(rig, "Main work"))
        await until(lambda: client.chat_calls)
        key = await ask(rig, "Pass this on")
        assert await line(rig, key) == [("Check the source", "queued")]
        main.cancel()
        await asyncio.gather(main, return_exceptions=True)
        await rig.aclose()
    client.chats = said("Source verified.")
    with closing(connect(path)) as conn:
        rig = Rig(conn, client)
        try:
            rig.service.start()
            await handed(rig)
            assert passed(client.chat_calls[-1]) and await line(rig, key) == [("Check the source", "done")]
            assert next(turn for turn in await rig.turns() if turn["source"] == "side")["text"] == "Source verified."
        finally:
            await rig.aclose()


async def test_files_of_the_side_chat_go_along_by_their_index(make_rig, conn, client, tmp_path):
    store = AttachmentStore(tmp_path, conn)
    rig = make_rig(attachment_store=store)
    client.chats = said("Seen.")
    await rig.call("agent.ask", file_ask("earlier", "Look", [("main.txt", "text/plain", b"Main data")]))
    asked = len(client.chat_calls)
    apart(client, [chat("", use("ask_main", {"message": "Keep this list", "files": [3]})),
                   chat("", use("ask_main", {"message": "Keep this list", "files": [1, 2]})), chat("Passed on.")], said("Noted."))
    key = await ask(rig, "Hand this file over", attachments=wires(SHEET))
    await handed(rig)
    assert "Name the files by their index" in tool_lines(client.chat_calls[asked + 1])
    turn = (await rig.turns())[0]
    assert [file["name"] for file in turn["attachments"]] == ["sheet.txt", "main.txt"]
    assert store.owned_path(turn["attachments"][0]["id"], f"conversation:{turn['conversation_id']}").read_bytes() == SHEET[-1]
    assert "Part number 42" in str(next(call for call in client.chat_calls if passed(call))["messages"])
    await side(rig, "delete", chat_id=key)
    assert store.owned_path(turn["attachments"][0]["id"], f"conversation:{turn['conversation_id']}").read_bytes() == SHEET[-1]


async def test_a_waiting_question_in_main_does_not_hold_the_side_answer_back(wired, client):
    rig, background = wired
    client.chats = [chat("", ("ask_owner", {"question": "Which day?", "options": ["Monday", "Tuesday"]}))]
    apart(client, [forward("Check the address"), chat("Nothing changed there.")], said("It is the same address."))
    asyncio.create_task(typed(rig, "Arrange a visit"))
    await until(lambda: rig.conn.execute("SELECT 1 FROM owner_questions").fetchone())
    key = await ask(rig, "Is the address right?")
    assert (await read(rig, key))[0]["answer"] == "Nothing changed there."
    await handed(rig)
    main = next(turn for turn in await rig.turns() if turn["source"] != "side")
    [question] = main["owner_questions"]
    assert question["state"] == "asked" and background.task(question["task_id"]).state == "waiting"
    assert await line(rig, key) == [("Check the address", "done")]


async def test_stopping_or_deleting_a_side_chat_leaves_what_it_passed_on_and_main_stops_one_work_at_a_time(make_rig, client):
    rig = make_rig()
    never = asyncio.Event()
    client.chats = [working(never)]
    main = asyncio.create_task(typed(rig, "Main work"))
    await until(lambda: client.chat_calls)
    client.chats = [forward(), working(never), forward("Then this"), chat("Passed on."), forward("At last"), chat("Passed on.")]
    entry = await side(rig, "ask", question="Follow this up")
    await until(lambda: len(client.chat_calls) == 3)

    async def states():
        return {turn["question"]: turn["status"] for turn in await rig.turns()}

    async def end(question, **also):
        turn = next(turn for turn in await rig.turns() if turn["question"] == question)
        return await rig.call("agent.history.stop", {"member_id": 0, "session_id": turn["session_id"], "turn_id": turn["id"], **also})

    assert await line(rig, entry["chat_id"]) == [("Check the source", "queued")]
    assert (await stop(rig, entry["chat_id"], entry["id"]))["stopped"]
    await settled(rig, entry["chat_id"])
    key = await ask(rig, "One more")
    await side(rig, "delete", chat_id=key)
    kept = await ask(rig, "And this")
    assert await states() == {"Main work": "running", "Check the source": "queued", "Then this": "queued", "At last": "queued"}
    assert not main.done()
    client.chats = [working(never), *said("Done as well."), working(never)]
    assert [item["text"] for item in (await end("Main work"))["returned"]] == ["Main work"]
    await until(lambda: len(client.chat_calls) == 8)
    assert passed(client.chat_calls[-1]) and (await states())["Check the source"] == "running"
    with pytest.raises(RpcError):
        await end("Check the source", member_id=5)
    assert "returned" not in await end("Check the source")
    await until(lambda: len(client.chat_calls) == 11)
    assert await states() == {"Check the source": "cancelled", "Then this": "done", "At last": "running"}
    await end("At last")
    await handed(rig)
    assert await line(rig, kept) == [("At last", "failed")]
    await asyncio.gather(main, return_exceptions=True)


async def test_main_can_look_up_the_side_chat_that_passed_something_on(make_rig, client):
    rig = make_rig()
    client.chats = [chat("Previously.")]
    key = await ask(rig, "Private")
    apart(client, [forward(), chat("Handled.")], [chat("", use("side_chats", {"chat_id": key})), *said("I handled it.")])
    await ask(rig, "Please check", chat_id=key)
    await handed(rig)
    assert any("Previously." in tool_lines(call) for call in client.chat_calls if passed(call))
    assert len(await read(rig, key)) == 2 and len(await rig.turns()) == 1


async def test_what_was_passed_on_is_not_the_owners_own_message(make_rig, client):
    rig = make_rig()
    apart(client, [forward(), chat("Passed on.")], said("Source verified."))
    await ask(rig, "Pass this on")
    await handed(rig)
    [turn] = await rig.turns()
    with pytest.raises(RpcError):
        await rig.call("agent.ask", {"session_id": "again", "text": "Other words", "language": "en", "source": "app",
                                     "replace_turn_id": turn["id"]})
    assert (await rig.turns())[0]["question"] == "Check the source"


async def test_side_and_main_exchange_through_the_same_command_line_tool_server(make_rig, monkeypatch):
    rig = make_rig()
    seen = []

    async def run(driver, **args):
        http, rpc = mcp(args["endpoint"], args["token"])
        async with http:
            if "Side question:" in args["user"]:
                found = await rpc("tools/call", {"name": "find_tools", "arguments": {"query": "ask_main"}})
                reply = await rpc("tools/call", {"name": "use_tool", "arguments": {
                    "name": "ask_main", "arguments": {"message": "Check the original."}}})
                seen.append((found, reply))
                yield Event("final", "The side result.")
            else:
                yield Event("final", "The original is ready.")

    cli_brain(rig, monkeypatch, "codex", run)
    key = await ask(rig, "Question")
    [(found, result)] = seen
    assert "ask_main" in str(found) and not result["isError"]
    assert "started" in str(result) and "The original is ready." not in str(result)
    await handed(rig)
    [entry] = await read(rig, key)
    assert entry["answer"] == "The side result." and entry["handoffs"][0]["result"] == "The original is ready."
    [turn] = await rig.turns()
    assert turn["question"] == "Check the original." and turn["source"] == "side"


async def test_a_side_request_completes_only_the_branch_of_an_unfinished_tool_call(make_rig, client, monkeypatch):
    rig = make_rig()
    entered, release = asyncio.Event(), asyncio.Event()
    start = asyncio.Event()
    real = NarratedLoop.tool

    async def first(**kwargs):
        await start.wait()
        return chat("", ("local_time", {}))

    async def in_progress(loop, call_id, name, args):
        if call_id == "second":
            entered.set()
            await release.wait()
        return await real(loop, call_id, name, args)

    monkeypatch.setattr(NarratedLoop, "tool", in_progress)
    client.chats = [first, chat("", ("local_time", {}), call_id="second"), chat("It is still running."),
                    chat("", send("The answer.")), chat("")]
    job = asyncio.create_task(typed(rig, "Check the time."))
    try:
        await until(lambda: client.chat_calls)
        await typed(rig, "Also double check.")
        start.set()
        await until(entered.is_set)
        key = await ask(rig, "Is it still running?")
        assert (await read(rig, key))[0]["answer"] == "It is still running."
        first_request, branch = client.chat_calls[1:3]
        prefix = first_request["messages"]
        assert branch["messages"][:-3] == prefix
        step, result, question = branch["messages"][-3:]
        assert step["tool_calls"][0]["id"] == result["tool_call_id"] == "second"
        assert result["role"] == "tool" and question["role"] == "user"
        assert "Is it still running?" in question["content"]
    finally:
        start.set()
        release.set()
        await job
    assert "It is still running." not in str(client.chat_calls[-1]["messages"])
    assert result["content"] not in tool_lines(client.chat_calls[-1])


async def test_a_rejected_api_branch_retries_using_only_the_history_picture(make_rig, client):
    rig = make_rig()
    client.chats = [chat("", send("Shared fact.")), chat("Private closing."),
                    OpenRouterError(400, "invalid_request", "Context unavailable"), chat("Separate reply.")]
    await typed(rig, "Main question")
    key = await ask(rig, "What did it mean?")
    assert (await read(rig, key))[0]["answer"] == "Separate reply."
    assert len(client.chat_calls) == 4
    branch, fresh = client.chat_calls[-2:]
    assert "Private closing." in str(branch["messages"])
    assert "Private closing." not in str(fresh["messages"])
    assert "Shared fact." in str(fresh["messages"])
    assert "cache_session" not in fresh


async def test_an_action_passed_on_waits_for_approval_in_the_main_conversation(owner, client, calls):
    await owner.plugins.connect(note="T2")
    apart(client, [forward("Save this."), chat("Passed on.")], [chat("", use("Notes__note", {"text": "Example"}))])
    key = await ask(owner.rig, "Can you save it?")
    await handed(owner.rig)
    [turn] = await owner.rig.turns()
    assert calls == [] and turn["source"] == "side" and turn["permissions"][0]["state"] == "pending"
    [answer] = await read(owner.rig, key)
    assert answer["state"] == "done" and answer["answer"] == "Passed on."
    assert answer["handoffs"][0]["state"] == "waiting"


async def test_a_question_of_handed_over_work_waits_on_its_line_until_it_is_answered_in_main(wired, client):
    from background.conftest import report
    rig, background = wired
    apart(client, [forward("Book a table."), chat("Passed on.")],
          [chat("", ("ask_owner", {"question": "Which day?", "options": ["Monday", "Tuesday"]}))])
    key = await ask(rig, "Have it book a table")
    await handed(rig)
    [entry] = await read(rig, key)
    assert entry["state"] == "done" and [view["state"] for view in entry["handoffs"]] == ["waiting"]
    [turn] = await rig.turns()
    [question] = turn["owner_questions"]
    background.client.replies = [report("Booked for Monday.")]
    await background.rpc.call("owner_questions.answer", {"id": question["id"], "answer": "Monday"})
    await until(lambda: background.task(question["task_id"]).state == "done")
    [entry] = await read(rig, key)
    [view] = entry["handoffs"]
    assert view["state"] == "done" and "Booked for Monday." in view["result"]


async def test_a_failure_of_handed_over_work_shows_on_its_line_in_the_side_chat(make_rig, client):
    rig = make_rig()
    apart(client, [forward(), chat("Passed on.")], [OpenRouterError(401, "auth", "Unavailable")])
    key = await ask(rig, "Check it")
    await handed(rig)
    [entry] = await read(rig, key)
    assert entry["answer"] == "Passed on." and [view["state"] for view in entry["handoffs"]] == ["failed"]


@pytest.mark.parametrize("brain", CLI_IDS)
async def test_a_busy_command_line_member_answers_its_side_chat_apart_and_takes_up_what_it_passed_on_in_its_own_session(
        make_rig, monkeypatch, brain):
    rig = make_rig()
    release, ready = asyncio.Event(), asyncio.Event()
    users, results, resumed = [], [], []

    async def run(driver, **args):
        loop = args["permission"].__self__
        if "Side question:" in args["user"]:
            results.append(await loop._tool("relay", *use("ask_main", {"message": "Side request."})))
            yield Event("final", "Side answer.")
            return
        users.append(args["user"])
        resumed.append(args.get("session"))
        yield Event("session", "main-session")
        if len(users) == 1:
            ready.set()
            await release.wait()
        await loop._tool("say", *send(f"Main answer {len(users)}."))
        yield Event("final", "")

    cli_brain(rig, monkeypatch, brain, run)
    job = asyncio.create_task(typed(rig, "First request."))
    try:
        await until(ready.is_set)
        key = await ask(rig, "Please check")
        assert not job.done() and len(users) == 1
        [result] = results
        assert result.ok and "after the work it is doing now" in result.content
        assert (await read(rig, key))[0]["answer"] == "Side answer." and await line(rig, key) == [("Side request.", "queued")]
    finally:
        release.set()
        assert (await job)["text"] == "Main answer 1."
    await handed(rig)
    assert len(users) == 2 and "Side request." in users[1] and "Your side chat passed this on" in users[1]
    assert resumed == [None, "main-session"] and await line(rig, key) == [("Side request.", "done")]


async def test_a_side_branch_runs_main_tools_and_rejects_unlisted_actions(make_rig, client):
    rig = make_rig()
    client.chats = [
        chat("", send("Ready.")), chat("Private close."),
        chat("", ("local_time", {}), ("run_unknown", {})),
        chat("", send("I checked the time.")), chat(""),
    ]
    await typed(rig)
    key = await ask(rig, "Check here.")
    assert client.chat_calls[2]["tools"] == client.chat_calls[1]["tools"]
    results = [m["content"] for m in client.chat_calls[3]["messages"][-2:] if m["role"] == "tool"]
    assert len(results) == 2 and "time" in results[0] and "find_tools" in results[1]
    [saved] = await read(rig, key)
    assert saved["answer"] == "I checked the time."
    assert [(step["tool"], step["outcome"]) for step in saved["turn"]["steps"]] == [("local_time", "ok")]
    assert (await rig.turns())[0]["steps"] == []


async def test_a_model_change_uses_the_picture_and_omits_the_earlier_private_close(make_rig, client):
    rig = make_rig()
    client.chats = [chat("", send("A visible answer.")), chat("Private close."), chat("New model.")]
    await typed(rig)
    rig.settings.set("agent_model", "chosen/other")
    key = await ask(rig, "What does it mean?")
    assert (await read(rig, key))[0]["answer"] == "New model."
    request = client.chat_calls[-1]
    assert request["model"] == "chosen/other"
    assert "A visible answer." in str(request["messages"])
    assert "Private close." not in str(request["messages"])


async def test_a_separate_task_chat_grants_no_access_and_its_deletion_releases_its_files(make_rig, conn, client, tmp_path):
    store = AttachmentStore(tmp_path, conn)
    rig = make_rig(attachment_store=store)
    task = rig.service.conversations.create_task("Plan")
    client.chats = [chat("Private."), chat("", ("find_tools", {"query": "side_chats"})),
                    chat("", use("side_chats", {})), chat("", send("No chats here.")), chat("")]
    key = await ask(rig, "Other question", conversation_id=task, attachments=wires(SHEET))
    [item] = await read(rig, key, conversation_id=task)
    file_id = item["attachments"][0]["id"]
    assert store.owned_path(file_id, "side:" + key).read_bytes() == SHEET[-1]
    await typed(rig)
    assert '"name": "side_chats"' not in tool_lines(client.chat_calls[2])
    assert key not in tool_lines(client.chat_calls[3])
    with conn:
        conn.execute("DELETE FROM conversations WHERE id=?", (task,))
    assert not conn.execute("SELECT 1 FROM agent_side_chat WHERE chat_id=?", (key,)).fetchone()
    with pytest.raises(RpcError):
        store.owned_path(file_id, "side:" + key)


@pytest.mark.parametrize("feature,item", [("vision", PHOTO), ("pdf", ("paper.pdf", "application/pdf", b"%PDF-test"))])
async def test_a_side_file_uses_the_private_conversation_reading_switch_before_the_model(make_rig, client, conn, tmp_path,
                                                                                       feature, item):
    rig = make_rig(attachment_store=AttachmentStore(tmp_path, conn))
    rig.service._tools.services = SimpleNamespace(enabled=lambda name: name != feature)
    key = await ask(rig, "", attachments=wires(item))
    [row] = await read(rig, key)
    assert not client.chat_calls and row["state"] == "failed"
    assert row["answer"] == phrase(rig.service.language, feature + "_off")


@pytest.mark.parametrize("passed_on", [False, True])
async def test_a_deletion_waits_for_its_own_press_where_it_is_done_and_finishes_there(make_rig, client, conn, tmp_path, passed_on):
    from raphael_core.agent.permissions import PermissionCards
    from raphael_core.agent.typed_permission import check
    team = Team(conn, tmp_path)
    events = []
    rig = make_rig(team=team.members, permissions=PermissionCards(conn), notify=lambda *args: events.append(args))
    team.members.register(rig.rpc)
    rig.settings.set("action_mode", "direct")
    try:
        targets = [member(team, name=title) for title in ("Assistant A", "Assistant B")]
        work = [
            chat("", ("find_tools", {"query": "member_delete"})),
            chat("", *[use("member_delete", {"id": target.id}) for target in targets]),
            chat("", send("I found both assistants.")), chat(""), chat("", send("Both removed.")), chat(""),
        ]
        if passed_on:
            apart(client, [forward("Remove both assistants."), chat("Passed on.")], work)
        else:
            client.chats = work
        key = await ask(rig, "Remove the two assistants.")
        await handed(rig)
        [saved] = await read(rig, key)
        [notice] = [params for method, params in events if method == "agent.asked"]
        confirm = notice["confirm"]
        assert confirm["tier"] == "T3" and confirm.get("chat_id") == (None if passed_on else key)
        assert all(team.members.member_exists(target.id) for target in targets)
        rig.settings.set("raphael_notify", True)
        team.members._notify = lambda method, data: events.append((method, data))
        if passed_on:
            [turn] = await rig.turns()
            assert turn["source"] == "side" and turn["status"] == "confirm"
            assert saved["state"] == "done" and await line(rig, key) == [("Remove both assistants.", "waiting")]
        else:
            turn = saved["turn"]
            assert saved["state"] == "waiting" and turn["status"] == "confirm" and not await rig.turns()
            assert (await side(rig, "list"))["chats"][0]["waiting"] == "permission"
            [card] = turn["permissions"]
            assert card["id"] == confirm["id"] and card["state"] == "pending" and not card["always"]
            assert card["explain"] == "永久刪除這個角色和它的所有資料：「Assistant A」、「Assistant B」"
            assert all(target.name in card["summary"] for target in targets)
            assert card["after_seq"] == turn["messages"][-1]["seq"]
        team.members.turn_arrived(turn["id"])
        team.members.turn_arrived(turn["id"])
        [waiting] = team.members._waiting_cards()[0]
        assert waiting["id"] == confirm["id"] and waiting.get("chat_id") == (None if passed_on else key)
        [notice] = [data for method, data in events if method == "member.notice" and data["kind"] == "needs_input"]
        assert notice.get("chat_id") == (None if passed_on else key)
        rig.clock.now += 1
        if not passed_on:
            assert check(rig.service, dict(id=card["id"], member_id=0, language="en", digest=card["digest"],
                                           armed=True, chat_id=key))[1] == "hold"
        await rig.confirm(confirm["id"])
        assert not any(team.members.member_exists(target.id) for target in targets)
        reviewed = (await read(rig, key))[0]
        result = (await rig.turns())[0] if passed_on else reviewed["turn"]
        assert result["status"] == "done"
        assert [m["text"] for m in result["messages"] if m["kind"] == "reply"] == ["I found both assistants.", "Both removed."]
        assert reviewed["state"] == "done" and not (await side(rig, "list"))["chats"][0].get("waiting")
        assert all(view["state"] == "done" for view in reviewed["handoffs"])
    finally:
        await team.memory.aclose()


async def test_side_plan_shows_the_batch_and_resumes_with_the_approved_results(make_rig, client, conn, tmp_path):
    from raphael_core.management import publish
    team = Team(conn, tmp_path)
    rig = make_rig(team=team.members)
    team.members.register(rig.rpc)
    rig.settings.set("action_mode", "plan")
    try:
        other = member(team, name="Reader")
        client.chats = [chat("", use(*publish("member_skills_list", {"member_id": other.id}))),
                        chat("I need approval."), chat("I checked the list.")]
        key = await ask(rig, "Check the skills")
        [saved] = await read(rig, key)
        assert saved["state"] == "waiting"
        [card] = saved["turn"]["permissions"]
        assert other.name in card["summary"]
        await rig.confirm(card["id"])
        assert "management_changes" in str(client.chat_calls[-1]["messages"])
        assert (await read(rig, key))[0]["state"] == "done" and not await rig.turns()
    finally:
        await team.memory.aclose()


async def test_side_typed_permission_belongs_only_to_its_chat_and_uses_the_shared_judge(owner, client, calls, monkeypatch):
    from raphael_core.agent import permission_decision
    from .test_permission_cards import judgment
    judge = AsyncMock(return_value=judgment("allow"))
    monkeypatch.setattr(permission_decision, "model_json", judge)
    await owner.plugins.connect(note="T2")
    rig = owner.rig
    client.chats = [chat("", use("Notes__note", {"text": value})) for value in ("main", "panel")] + [chat("Saved.")]
    main = await typed(rig)
    key = await ask(rig, "Save my note.")
    [saved] = await read(rig, key)
    assert saved["state"] == "waiting" and not calls
    [card] = saved["turn"]["permissions"]
    params = dict(chat_id=key, member_id=0, id=card["id"], digest=card["digest"], language="en", text="Yes, please.", armed=True)
    assert (await rig.call("agent.permission_input", params))["route"] == "hold"
    rig.clock.now += 1
    token = await rig.call("agent.permission_input", params)
    assert token["route"] == "ask" and judge.await_count == 2
    await rig.call("agent.confirm", dict(id=card["id"], approved=True, typed={"token": token["token"]}))
    assert (await rig.call("agent.permission_input", dict(settle=token["token"])))["route"] == "answered"
    assert calls == ["note"]
    assert "Yes, please." in str(await read(rig, key)) and "Yes, please." not in str(client.chat_calls)
    assert len(await rig.turns()) == 1 and owner.cards_of(main["turn_id"])[0].state == "pending"
    await owner.confirm(main, False)


@pytest.mark.parametrize("delete", [False, True])
async def test_stopping_or_deleting_a_waiting_side_chat_leaves_the_main_card_alone(owner, client, calls, delete):
    await owner.plugins.connect(note="T2")
    rig = owner.rig
    client.chats = [chat("", use("Notes__note", {"text": value})) for value in ("main", "panel")]
    main = await typed(rig)
    key = await ask(rig, "Save another note.")
    [entry] = await read(rig, key)
    assert entry["state"] == "waiting"
    [card] = entry["turn"]["permissions"]
    if delete:
        assert (await side(rig, "delete", chat_id=key))["deleted"]
        assert not (await side(rig, "list"))["chats"] and not rig.history.get(entry["turn"]["id"])
    else:
        result = await stop(rig, key, entry["id"])
        assert result["stopped"] and [item["text"] for item in result["returned"]] == ["Save another note."]
        assert await read(rig, key) == []
    assert not rig.service._confirmations.pending(card["id"]) and not calls
    assert owner.cards_of(main["turn_id"])[0].state == "pending"
    await owner.confirm(main, False)


async def test_a_side_choice_survives_reopening_and_its_answer_stays_in_the_panel(wired, client):
    from background.conftest import report
    rig, background = wired
    client.chats = [chat("", ("ask_owner", {"question": "Which day?", "options": ["Monday", "Tuesday"]}))]
    key = await ask(rig, "Schedule a meeting")
    rig.service.side_chats = SideChats(rig.service)
    params = dict(member_id=0, chat_id=key)
    [waiting] = (await rig.service.side_chats.read(params))["messages"]
    assert waiting["state"] == "waiting"
    [question] = waiting["turn"]["owner_questions"]
    assert question["options"] == ["Monday", "Tuesday"] and question["state"] == "asked"
    assert not (await rig.call("agent.history.list", {}))["pending_questions"]
    background.client.replies = [report("Monday chosen.")]
    await background.rpc.call("owner_questions.answer", {"id": question["id"], "answer": "Monday"})
    await until(lambda: background.task(question["task_id"]).state == "done")
    [done] = (await rig.service.side_chats.read(params))["messages"]
    assert done["state"] == "done" and done["turn"]["owner_questions"][0]["state"] == "answered"
    assert "Monday chosen." in str(done) and not await rig.turns()


async def test_reading_the_panel_settles_an_expired_permission_without_opening_the_main_thread(owner, client, calls):
    await owner.plugins.connect(note="T2")
    rig = owner.rig
    client.chats = [chat("", use("Notes__note", {"text": "Note"}))]
    key = await ask(rig, "Save this.")
    [entry] = await read(rig, key)
    [card] = entry["turn"]["permissions"]
    rig.service._confirmations.pending(card["id"]).wait_s = 0
    [expired] = await read(rig, key)
    assert expired["turn"]["permissions"][0]["state"] == "expired"
    assert expired["state"] != "waiting" and not calls
    assert "waiting" not in (await side(rig, "list"))["chats"][0]


async def test_a_side_permission_expires_like_the_main_one_after_restart(owner, client, calls):
    await owner.plugins.connect(note="T2")
    rig = owner.rig
    client.chats = [chat("", use("Notes__note", {"text": "Note"}))]
    key = await ask(rig, "Save this.")
    [waiting] = await read(rig, key)
    assert waiting["state"] == "waiting"
    await rig.service.aclose()
    from raphael_core.agent.permissions import PermissionCards
    from .test_service import Rig
    resumed = Rig(rig.conn, client, permissions=PermissionCards(rig.conn))
    try:
        [reopened] = await read(resumed, key)
        assert reopened["state"] != "waiting"
        assert reopened["turn"]["permissions"][0]["state"] != "pending" and not calls
        assert not await resumed.turns()
    finally:
        await resumed.aclose()


async def test_a_command_line_side_answer_can_delete_only_after_the_same_press(make_rig, monkeypatch, conn, tmp_path):
    team = Team(conn, tmp_path)
    rig = make_rig(team=team.members)
    team.members.register(rig.rpc)
    rig.settings.set("action_mode", "direct")
    person = member(team, name="Analyst")
    launches = []

    async def run(driver, **args):
        launches.append((driver.ephemeral, args["session"]))
        if len(launches) == 1:
            http, rpc = mcp(args["endpoint"], args["token"])
            async with http:
                found = await rpc("tools/call", {"name": "find_tools", "arguments": {"query": "member_delete"}})
                assert "member_delete" in str(found)
                requested = await rpc("tools/call", {"name": "use_tool", "arguments": {
                    "name": "member_delete", "arguments": {"id": person.id}}})
                assert not requested["isError"]
                yield Event("final", "")
        else:
            yield Event("final", "The assistant was removed.")

    cli_brain(rig, monkeypatch, "claude", run)
    try:
        key = await ask(rig, "Remove the analyst.")
        [saved] = await read(rig, key)
        [card] = saved["turn"]["permissions"]
        assert not card["always"] and person.name in card["summary"] and team.members.member_exists(person.id)
        assert card["facts"]["action"] == "member_delete" and card["facts"]["target"] == person.name
        rig.clock.now += 1
        await rig.confirm(card["id"])
        assert not team.members.member_exists(person.id)
        [settled] = await read(rig, key)
        assert settled["turn"]["permissions"][0]["state"] == "allowed"
        assert settled["answer"] == "The assistant was removed." and not await rig.turns()
        assert launches == [(True, None), (True, None)]
    finally:
        await team.memory.aclose()


async def test_sending_words_to_a_side_choice_does_not_answer_the_main_choice(wired, client):
    from background.conftest import report
    rig, background = wired
    choices = ("ask_owner", {"question": "Which day?", "options": ["Monday", "Tuesday"]})
    client.chats = [chat("", choices), chat("", choices)]
    await typed(rig, "Arrange lunch")
    key = await ask(rig, "Arrange a meeting")
    [row] = await read(rig, key)
    [question] = row["turn"]["owner_questions"]
    background.client.replies = [report("The meeting is on Tuesday.")]
    await side(rig, "ask", chat_id=key, question="Tuesday")
    await until(lambda: background.task(question["task_id"]).state == "done")
    [row] = await read(rig, key)
    assert row["turn"]["owner_questions"][0]["result"]["answer"] == "Tuesday"
    [main] = await rig.turns()
    assert main["owner_questions"][0]["state"] == "asked" and not rig.service.side_chats.running


@pytest.mark.parametrize("delete", [False, True])
async def test_the_side_can_stop_its_own_parked_choice_and_nothing_resumes(wired, client, delete):
    rig, background = wired
    client.chats = [chat("", ("ask_owner", {"question": "Keep the notes?", "options": ["Keep", "Discard"]}))]
    key = await ask(rig, "Sort the notes")
    [row] = await read(rig, key)
    [question] = row["turn"]["owner_questions"]
    if delete:
        assert (await side(rig, "delete", chat_id=key))["deleted"]
        assert not (await side(rig, "list"))["chats"]
        assert not rig.history.get(row["turn"]["id"])
        for table in ("agent_steps", "agent_messages", "worker_tasks"):
            assert not rig.conn.execute(f"SELECT 1 FROM {table} WHERE turn_id=?", (row["turn"]["id"],)).fetchone()
    else:
        assert (await stop(rig, key, row["id"]))["stopped"]
        assert await read(rig, key) == [] and not (await side(rig, "list"))["chats"]
    assert not background.service.owner_questions.pending()
    assert background.task(question["task_id"]).state == "cancelled"
    assert not background.client.chat_calls and not await rig.turns()


async def test_a_side_delegate_shows_its_steps_and_wakes_only_the_panel(wired, client):
    from background.conftest import report
    from background.test_handoff import team_of, unused
    from raphael_core.agent.speaker import RAPHAEL
    rig, background = wired
    rig.service._team = team_of(RAPHAEL)
    background.service.use_team(rig.service._team, unused)
    background.client.replies = [report("Both match."), report("I compared both copies.")]
    client.chats = [chat("", ("delegate_task", {"goal": "Compare both copies."})), chat("", send("Comparing.")), chat("")]
    key = await ask(rig, "Check the two copies.")
    await until(lambda: len(background.client.chat_calls) == 2 and not background.service.running)
    first, last = await read(rig, key)
    turn = first["turn"]
    [child] = turn["delegates"]
    details = await background.rpc.call("agent.history.subagent", dict(
        conversation_id=turn["conversation_id"], turn_id=turn["id"], task_id=child["task_id"]))
    assert details["report"] == "Both match."
    assert last["answer"] == "I compared both copies."
    assert not await rig.turns()


async def test_saving_a_side_key_returns_to_the_panel_with_no_secret_or_reply_in_main(make_rig, client, conn, tmp_path):
    from test_secret_cards import Rig
    secret = Rig(tmp_path, conn)
    await secret.connection()
    rig = make_rig()
    rig.service._secret_cards = secret.cards
    secret.cards.resume = rig.service.resume_turn
    client.chats = [chat("", ("request_secret", {"connection": "Weather"})), chat("Please enter the key."),
                    chat("The connection is ready.")]
    before = await rig.turns()
    key = await ask(rig, "Connect the weather service.")
    [entry] = await read(rig, key)
    assert entry["state"] == "waiting"
    [card] = entry["turn"]["secrets"]
    assert (await side(rig, "list"))["chats"][0]["waiting"] == "key"
    await secret.save(secret.cards.store.get(card["id"]))
    entries = await read(rig, key)
    assert entries[-1]["answer"] == "The connection is ready."
    assert all(item["state"] == "done" for item in entries)
    assert secret.key not in str(entries) + str(client.chat_calls)
    assert await rig.turns() == before


async def test_a_side_subagent_asks_for_permission_only_in_its_own_panel(wired, client, plugins, calls):
    from background.conftest import report, turn, use as background_use
    from background.test_handoff import team_of, unused
    from raphael_core.agent.speaker import RAPHAEL
    rig, background = wired
    rig.service._team = team_of(RAPHAEL)
    background.service.use_team(rig.service._team, unused)
    rig.settings.set("action_mode", "ask")
    await plugins.connect(note="T2")
    background.client.replies = [
        turn("", [background_use("Notes__note", {"text": "Review"}, "call")]), report("Saved."),
        report("The note was saved."),
    ]
    client.chats = [chat("", ("delegate_task", {"goal": "Save the note."})), chat("Writing the note.")]
    key = await ask(rig, "Save the review")
    await until(lambda: bool(background.service._paused))
    main = await background.rpc.call("background.questions.list", {"member_id": 0})
    assert main["questions"] == [] and not calls
    [question] = (await background.rpc.call("background.questions.list", {"member_id": 0, "chat_id": key}))["questions"]
    assert (await side(rig, "list"))["chats"][0]["waiting"] == "permission"
    assert (await read(rig, key))[0]["state"] == "waiting"
    result = await background.rpc.call("background.answer", {"task_id": question["task_id"], "question_id": question["id"],
                                                            "digest": question["digest"], "approved": True})
    assert result["status"] == "approved"
    await until(lambda: len(background.client.chat_calls) == 3 and not background.service.running)
    assert calls == ["note"] and (await read(rig, key))[-1]["answer"] == "The note was saved."
    assert not await rig.turns()


async def test_a_main_command_and_side_command_hold_different_computer_leases_and_stop_separately(make_rig, client, conn, monkeypatch):
    from raphael_core.computer.vm_tools import _SCOPE
    from .test_local_command_flow import rig_with_command
    rig, hub, host = rig_with_command(make_rig, conn)
    rig.settings.set("action_mode", "bypass")
    leases = {}
    main_ready, side_ready, finish = asyncio.Event(), asyncio.Event(), asyncio.Event()
    call = hub.call

    async def observe(name, arguments, **kwargs):
        leases[arguments["command"]] = _SCOPE.get()
        return await call(name, arguments, **kwargs)

    async def execute(command, **kwargs):
        (main_ready if command == "echo first" else side_ready).set()
        await finish.wait()
        return {"exit_code": 0, "stdout": "Done", "stderr": "", "timed_out": False, "truncated": False}

    monkeypatch.setattr(hub, "call", observe)
    host.execute.side_effect = execute
    client.chats = [chat("", ("local__local_exec", {"command": command})) for command in ("echo first", "echo second")]
    main = asyncio.create_task(typed(rig, "Check the first command"))
    try:
        await asyncio.wait_for(main_ready.wait(), 3)
        entry = await side(rig, "ask", question="Check the other command")
        await asyncio.wait_for(side_ready.wait(), 3)
        assert leases["echo first"] != leases["echo second"]
        assert all(rig.service.computer_scope_busy(*key[1:]) for key in leases.values())
        assert (await stop(rig, entry["chat_id"], entry["id"]))["stopped"]
        assert not rig.service.computer_scope_busy(*leases["echo second"][1:])
        assert rig.service.computer_scope_busy(*leases["echo first"][1:]) and not main.done()
    finally:
        client.chats += [chat("", send("The first is done.")), chat("")]
        finish.set()
        await asyncio.wait_for(main, 3)
    assert (await rig.turns())[0]["text"] == "The first is done."


async def test_a_side_message_takes_reactions_in_its_panel_without_starting_a_main_turn(make_rig, client):
    rig = make_rig()
    client.chats = [chat("", send("The address is current.")), chat("")]
    key = await ask(rig, "Check this")
    [row] = await read(rig, key)
    turn = row["turn"]
    seq = str(next(line["seq"] for line in turn["messages"] if line["kind"] == "reply"))
    args = dict(member_id=0, conversation_id=turn["conversation_id"], turn_id=turn["id"], message_key=seq, emoji="🎉", active=True)
    with pytest.raises(RpcError):
        await rig.call("agent.react", args)
    await rig.call("agent.react", {**args, "chat_id": key})
    [now] = await read(rig, key)
    assert now["turn"]["reactions"][seq] == ["🎉"]
    assert not await rig.turns() and len(client.chat_calls) == 2


async def test_a_member_draft_is_reviewed_and_edited_in_the_side_chat(make_rig, client, conn, tmp_path):
    team = Team(conn, tmp_path)
    rig = make_rig(team=team.members)
    team.members.register(rig.rpc)
    rig.settings.set("action_mode", "ask")
    try:
        other = member(team, name="Reader")
        client.chats = [chat("", use("member_update", {"id": other.id, "role": "Reading"})), chat("Review"), chat("Changed.")]
        key = await ask(rig, "Update the role.")
        [row] = await read(rig, key)
        review = row["turn"]["review"]
        [draft] = review["drafts"]
        assert draft["member_id"] == other.id and draft["role"] == "Reading"
        assert team.members.store.member(other.id).role != "Reading"
        await rig.call("agent.confirm", {"id": review["id"], "approved": True, "drafts": [{**draft, "role": "Editing"}]})
        [row] = await read(rig, key)
        assert team.members.store.member(other.id).role == "Editing"
        assert row["state"] == "done" and "review" not in row["turn"]
    finally:
        await team.memory.aclose()


async def test_panel_read_waits_for_a_continuation_even_when_a_later_receipt_exists(make_rig, client):
    from raphael_core.agent.typed_permission import receipt
    rig = make_rig()
    client.chats = [chat("First answer.")]
    key = await ask(rig, "Check this.")
    [entry] = await read(rig, key)
    turn_id = entry["turn"]["id"]
    receipt(rig.service, SimpleNamespace(turn=turn_id), "Yes.")
    with rig.conn:
        rig.conn.execute("UPDATE agent_turns SET status='running' WHERE id=?", (turn_id,))
    current = await side(rig, "read", chat_id=key)
    assert current["messages"][0]["state"] == "running"
    poll = asyncio.create_task(side(rig, "read", chat_id=key, wait_id=entry["id"], seen=current["seen"]))
    await asyncio.sleep(0)
    assert not poll.done()
    with rig.conn:
        rig.conn.execute("UPDATE agent_turns SET status='done', text='Next answer.' WHERE id=?", (turn_id,))
    rig.service._turn_changed(turn_id, 0)
    changed = await asyncio.wait_for(poll, 1)
    assert changed["seen"] != current["seen"]
    assert changed["messages"][0]["state"] == "done" and changed["messages"][-1]["question"] == "Yes."


async def test_panel_pages_belong_to_their_own_chat_and_cannot_change_a_main_page(make_rig, client):
    rig = make_rig()

    def show(title):
        return chat("", ("show_page", {"title": title, "html": "<p>Original</p>"}))

    client.chats = [show("Public"), chat("", send("Ready.")), chat(""), show("Side"), chat("Ready.")]
    await typed(rig, "Show the main page.")
    [main] = await rig.turns()
    [first] = main["pages"]
    key = await ask(rig, "Show a separate page.")
    [own] = await read(rig, key)
    [second] = own["turn"]["pages"]
    assert second["title"] == "Side"
    client.chats = [chat("", ("update_page", {"page_id": first["id"], "html": "<p>Changed</p>"})),
                    chat("I can't change that page here."), chat("I can't change that page here.")]
    await ask(rig, "Change the main page.", chat_id=key)
    assert rig.service.pages.store.get(first["id"])["rev"] == 1
    assert [page["id"] for page in rig.service.pages.store.listed(0, main["conversation_id"])] == [first["id"]]
    await side(rig, "delete", chat_id=key)
    assert rig.service.pages.store.get(second["id"]) is None


async def test_a_side_page_action_places_its_permission_only_in_its_origin_panel(make_rig, client, plugins, conn):
    from raphael_core.agent.permissions import PermissionCards
    from .test_pages import app_server
    _, bought, _ = await app_server(plugins)
    rig = make_rig(plugins=plugins.hub, permissions=PermissionCards(conn))
    client.chats = [chat("", use("Shop__product", {"query": "Tea"})), chat("Choose an item.")]
    key = await ask(rig, "Find tea.")
    [entry] = await read(rig, key)
    [page] = entry["turn"]["pages"]
    rig.settings.set("action_mode", "ask")
    result = await rig.call("pages.tool_call", {"id": page["id"], "tool": "buy", "arguments": {"quantity": 2}})
    assert result["status"] == "confirm" and not bought and not await rig.turns()
    assert result["confirm"]["chat_id"] == key
    _, waiting = await read(rig, key)
    [card] = waiting["turn"]["permissions"]
    assert card["state"] == "pending" and card["tool"] == "buy"
    done = await rig.call("agent.confirm", {"id": card["id"], "approved": True, "digest": card["digest"]})
    assert done["ok"] and bought == [2] and not await rig.turns()
    assert (await read(rig, key))[-1]["turn"]["permissions"][0]["state"] == "allowed"


async def test_extra_words_with_a_typed_side_approval_reach_only_its_own_work(owner, client, calls, monkeypatch):
    from raphael_core.agent import permission_decision
    from .test_permission_cards import judgment
    monkeypatch.setattr(permission_decision, "model_json", AsyncMock(return_value=judgment("allow", True)))
    await owner.plugins.connect(note="T2")
    rig = owner.rig
    client.chats = [chat("", use("Notes__note", {"text": "panel"})), chat("", send("I also checked the name.")), chat("")]
    key = await ask(rig, "Save my note.")
    [saved] = await read(rig, key)
    [card] = saved["turn"]["permissions"]
    words = "Yes, and check the name too."
    rig.clock.now += 1
    token = await rig.call("agent.permission_input", dict(
        member_id=0, chat_id=key, id=card["id"], digest=card["digest"], language="en", text=words, armed=True))
    approval = asyncio.create_task(rig.call("agent.confirm", dict(id=card["id"], approved=True, typed={"token": token["token"]})))
    try:
        settled = await rig.call("agent.permission_input", dict(settle=token["token"]))
    finally:
        await approval
    assert settled["route"] == "answered" and calls == ["note"]
    assert any(words in str(req) and "allowed once" in str(req) for req in client.chat_calls)
    assert sum(row["question"] == words for row in await read(rig, key)) == 1
    assert not await rig.turns()


async def test_a_permission_for_a_question_from_main_stays_in_the_panel_and_updates_the_exchange(owner, client, calls):
    await owner.plugins.connect(note="T2")
    rig = owner.rig
    client.chats = [chat("I have the draft.")]
    key = await ask(rig, "Prepare a note")
    client.chats += [chat("", use("side_chats", {"chat_id": key, "message": "Save the note."})),
                     chat("", use("Notes__note", {"text": "The note"})), chat("", send("Please review the card.")), chat(""),
                     chat("", send("Saved.")), chat("")]
    await typed(rig, "Have the side chat save its note")
    _, request = await read(rig, key)
    assert request["from_main"] and request["state"] == "waiting"
    [card] = request["turn"]["permissions"]
    assert not calls
    [main] = await rig.turns()
    assert not main.get("permissions") and main["handoffs"][0]["state"] == "waiting"
    rig.clock.now += 1
    await rig.confirm(card["id"])
    assert calls == ["note"]
    assert (await read(rig, key))[-1]["state"] == "done"
    [settled] = await rig.turns()
    [exchange] = settled["handoffs"]
    assert (exchange["state"], exchange["result"]) == ("done", "Saved.")


async def test_stopping_a_panel_key_closes_only_that_card(make_rig, client, conn, tmp_path):
    from test_secret_cards import Rig
    secret = Rig(tmp_path, conn)
    await secret.connection()
    rig = make_rig()
    rig.service._secret_cards = secret.cards
    client.chats = [chat("", ("request_secret", {"connection": "Weather"})), chat("Use this key.")]
    key = await ask(rig, "Connect the weather service.")
    [entry] = await read(rig, key)
    assert entry["state"] == "waiting"
    await stop(rig, key, entry["id"])
    [updated] = await read(rig, key)
    assert updated["turn"]["secrets"][0]["state"] == "cancelled"
    assert not (await side(rig, "list"))["chats"][0].get("waiting")


async def test_only_words_typed_in_the_side_chat_count_as_the_owners_words_for_memory(make_rig, client, monkeypatch):
    rig = make_rig()
    heard = []
    judged = rig.service._memory_messages
    execute = rig.service._execute_ask

    async def watched(ask):
        result = await execute(ask)
        if ask.side or ask.passed_on:
            heard.append(judged(ask)[0])
        return result

    monkeypatch.setattr(rig.service, "_execute_ask", watched)
    apart(client, [forward("Remember the blue door."), chat("Passed on.")], [chat("", send("Noted there.")), chat("")])
    key = await ask(rig, "The office is on the third floor")
    await handed(rig)
    client.chats += [chat("", use("side_chats", {"chat_id": key, "message": "The owner likes tea."})),
                     chat("", send("Fine.")), chat(""), chat("", send("Done.")), chat("")]
    await typed(rig, "Tell the side chat")
    assert sorted(heard[:2]) == ["", "The office is on the third floor"] and heard[2:] == [""]


async def test_after_a_settled_choice_the_side_and_the_main_conversation_can_still_reach_each_other(wired, client):
    from background.conftest import report, turn, use as run_use
    rig, background = wired
    question = {"question": "Which day?", "options": ["Monday", "Tuesday"]}

    async def settle(view):
        [asked] = view["owner_questions"]
        await background.rpc.call("owner_questions.answer", {"id": asked["id"], "answer": "Monday"})
        await until(lambda: background.task(asked["task_id"]).state == "done")

    client.chats = [chat("", ("ask_owner", question)), chat("", send("Meeting noted.")), chat("")]
    key = await ask(rig, "Pick a day and tell the main conversation")
    background.client.replies = [turn("", [run_use("ask_main", {"message": "The meeting is on Monday."})]), report("Passed on.")]
    await settle((await read(rig, key))[0]["turn"])
    await handed(rig)
    [relayed] = [turn for turn in await rig.turns() if turn["source"] == "side"]
    assert relayed["question"] == "The meeting is on Monday." and relayed["text"] == "Meeting noted."
    assert "started" in str(background.client.chat_calls[-1]["messages"][-1])

    client.chats = [chat("", ("ask_owner", question)), chat("", send("It is on Monday.")), chat("")]
    await typed(rig, "Pick a day and check the side chat")
    main = next(turn for turn in await rig.turns() if turn.get("owner_questions"))
    background.client.replies = [turn("", [run_use("side_chats", {"chat_id": key, "message": "Which day?"})]), report("Checked.")]
    await settle(main)
    last = (await read(rig, key))[-1]
    assert last["from_main"] and (last["question"], last["answer"]) == ("Which day?", "It is on Monday.")
    said = lambda identifier: background.service._owner_messages(
        SimpleNamespace(source_turn_id=identifier, conversation_turn_id=identifier, schedule_provenance="{}"), True)
    assert said((await read(rig, key))[0]["turn"]["id"]) == ["Pick a day and tell the main conversation"]
    assert said(last["turn"]["id"]) == [] and said(relayed["id"]) == []
