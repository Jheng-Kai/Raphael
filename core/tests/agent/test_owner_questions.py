import asyncio
import json
import sqlite3

import pytest

from .conftest import unseen_run
from .test_service import make_rig  # noqa: F401
from .test_narration import chat, typed
from background.conftest import Rig as BackgroundRig, plugins, report, until  # noqa: F401
from background.conftest import call, turn, use


@pytest.fixture
async def wired(make_rig, conn, plugins):
    background = BackgroundRig(conn, plugins)
    agent = make_rig(background=background.service, plugins=plugins.hub, gate=background.gate)
    agent.settings.set("worker_cost_cap_usd", 1.0)
    background.service.use_owner_tools(agent.service.background_owner_tool, agent.service.side_chats.offer_task)
    background.service.owner_questions.on_cancel = agent.service.cancel_owner_card
    yield agent, background
    await background.close()


def settle_on_notice(agent):
    return lambda method, params: asyncio.get_running_loop().call_soon(agent.service.sync_owner_cards)


def later_turn(agent, text="Lunch is at noon."):
    return agent.history.add(session_id="later", question="", route="answer", prefix="", text=text, status="done", source="routine",
                             conversation_id=agent.service.conversations.main(0))


@pytest.mark.parametrize("scope", ["private", "room"])
@pytest.mark.parametrize("mode", ["direct", "bypass"])
async def test_background_discovers_app_then_owner_signs_in_and_same_task_resumes(wired, tmp_path, scope, mode):
    from test_connect_cards import Rig, GoogleFixture
    agent, background = wired
    agent.settings.set("action_mode", mode)
    connector = Rig(tmp_path, agent.conn, GoogleFixture("background-discovery"))
    await connector.configure()
    agent.service._cards = connector.cards
    connector.cards.resume = agent.service.resume_turn
    from harness_kit import offline_gate
    background.gate = offline_gate(agent.conn, connector.hub, now_ms=background.wall)
    agent.service._gate = background.service._gate = background.gate
    room_id = None
    if scope == "room":
        with agent.conn:
            room_id = agent.conn.execute("INSERT INTO rooms(name,created) VALUES ('Review room',0)").lastrowid
    origin = agent.history.add(session_id="discovery", question="Read mail", route="delegate", prefix="", text="",
        status="running", scope="private", conversation_id=agent.service.conversations.main())
    background.client.replies = [turn("", [call("find_app", {"query": "gmail"}, "discovery")]),
                                 turn("Please sign in.", [call("connect_app", {"app": "gmail"}, "connect")])]
    task_id = background.submit("Read mail", session="discovery")
    background.service.attach_turn(task_id, origin)
    with agent.conn:
        agent.conn.execute("UPDATE worker_tasks SET report_room_id=?,report_thread_id=? WHERE id=?", (room_id,room_id,task_id))
    try:
        await until(lambda: background.task(task_id).state in ("waiting", "done", "failed", "limit"))
        first = background.client.chat_calls[0]
        offered = {item["function"]["name"]: item["function"] for item in first["tools"]}
        assert "find_app" in offered
        assert "Read-only" in offered["find_app"]["description"]
        system = first["messages"][0]["content"]
        assert "You cannot ask the user anything" not in system
        assert "connect_app" in offered["find_app"]["description"]
        assert "even in full-permission mode" in offered["connect_app"]["description"]
        assert not any(name.endswith("gmail_search") for name in offered)
        assert '"id": "gmail"' not in str(first["messages"])
        discovery = next(message for message in background.client.chat_calls[1]["messages"]
                         if message.get("tool_call_id") == "discovery")
        assert '"id": "gmail"' in discovery["content"] and '"connected": false' in discovery["content"]
        assert background.task(task_id).state == "waiting"
        [question] = background.service.owner_questions.for_turn(origin)
        assert question["kind"] == "connect_app" and question["state"] == "asked"
        card = connector.cards.store.get(question["card_id"])
        assert card.state == "pending" and connector.fixture.opened == 0
        [view] = agent.service._turn_views([agent.history.get(origin)])
        assert view["connectors"][0]["id"] == card.id
        assert view["scope"] == "private"
        def find_mail(**request):
            assert not any(item["function"]["name"].endswith("gmail_search") for item in request["tools"])
            return turn("", [call("find_tools", {"query": "gmail search"}, "find-after-sign-in")])

        def read_mail(**request):
            found = request["messages"][-1]["content"]
            alias = next(json.loads(line)["name"] for line in found.splitlines()
                         if line.startswith("{") and json.loads(line)["name"].endswith("gmail_search"))
            return turn("", [call("use_tool", {"name": alias, "arguments": {"q": "background-discovery"}}, "read-after-sign-in")])
        background.client.replies = [find_mail, read_mail, report("Mail read after sign-in.")]
        await connector.connect(card)
        await until(lambda: background.task(task_id).state in ("done", "failed", "limit"))
        task = background.task(task_id)
        assert task.state == "done" and task.turn_id == origin
        assert task.scope == "private" and task.room_id is None and task.report_room_id == room_id
        assert connector.fixture.opened == 1
        read_result = next(message for message in background.client.chat_calls[-1]["messages"]
                           if message.get("tool_call_id") == "read-after-sign-in")
        assert "background-discovery" in read_result["content"]
        resumed = str(background.client.chat_calls[-1]["messages"])
        assert "connected" in resumed and "discovery" in resumed
        assert not any(secret in resumed for secret in connector.fixture.secrets)
        await connector.connect(connector.cards.store.get(card.id))
        assert len(background.client.chat_calls) == 5
    finally:
        await connector.cards.aclose()


@pytest.mark.parametrize("answer", ["Tuesday", None])
async def test_api_question_ends_turn_and_answer_continues_same_turn(wired, client, answer):
    agent, background = wired
    client.chats = [chat("I need your date.", ("ask_owner", {"question": "Which day?", "options": ["Monday", "Tuesday"]}))]
    await typed(agent, "Arrange a visit")
    [turn] = await agent.turns()
    [question] = turn["owner_questions"]
    assert question["state"] == "asked" and turn["task"]["state"] == "waiting"
    assert len(client.chat_calls) == 1
    assert background.task(question["task_id"]).cost_usd == pytest.approx(0.3)
    background.client.replies = [report("Scheduled." if answer else "No date chosen.")]
    await background.rpc.call("owner_questions.answer", {"id": question["id"], "answer": answer})
    await until(lambda: background.task(question["task_id"]).state in ("done", "failed", "limit"))
    assert background.task(question["task_id"]).state == "done", background.task(question["task_id"])
    turns = await agent.turns()
    assert len(turns) == 1 and turns[0]["id"] == turn["id"]
    result = background.client.chat_calls[-1]["messages"][-1]
    assert result["role"] == "tool" and (answer or "cancelled") in result["content"]


@pytest.mark.parametrize("path", ["conversation", "background", "routine"])
async def test_cli_mcp_question_releases_process_and_continues_with_answer(wired, tmp_path, path):
    from members.test_cli_brains import fake_brain
    from test_connect_cards import Rig, GoogleFixture
    agent, background = wired
    connector = Rig(tmp_path, agent.conn, GoogleFixture("cli-discovery"))
    agent.service._cards = connector.cards
    agent.settings.set("agent_model", "cli:claude")
    fake_brain(agent, tmp_path, '''import json, sys, urllib.request
from pathlib import Path
request=json.loads(sys.stdin.readline())
if "Previous tool conversation" in str(request):
    assert "Wednesday after lunch" in str(request) and "answered" in str(request)
    assert "gmail" in str(request)
    assert str(request).count("tool_call_id") >= 2
    print(json.dumps({"type":"result","subtype":"success","result":"Tuesday confirmed."}),flush=True)
else:
    config=json.loads(Path(sys.argv[sys.argv.index("--mcp-config")+1]).read_text())["mcpServers"]["raphael"]
    listing={"jsonrpc":"2.0","id":-2,"method":"tools/list","params":{}}
    offered=json.loads(urllib.request.urlopen(urllib.request.Request(config["url"],data=json.dumps(listing).encode(),headers={**config["headers"],"Content-Type":"application/json"}),timeout=15).read())
    assert "find_app" in {tool["name"] for tool in offered["result"]["tools"]}
    discovery={"jsonrpc":"2.0","id":-1,"method":"tools/call","params":{"name":"find_app","arguments":{"query":"gmail"}}}
    found=json.loads(urllib.request.urlopen(urllib.request.Request(config["url"],data=json.dumps(discovery).encode(),headers={**config["headers"],"Content-Type":"application/json"}),timeout=15).read())
    assert not found["result"]["isError"] and "gmail" in str(found["result"])
    prior={"jsonrpc":"2.0","id":0,"method":"tools/call","params":{"name":"local_time","arguments":{}}}
    urllib.request.urlopen(urllib.request.Request(config["url"],data=json.dumps(prior).encode(),headers={**config["headers"],"Content-Type":"application/json"}),timeout=15).read()
    packet={"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"ask_owner","arguments":{"question":"Which day?","options":["Tuesday"]}}}
    call=urllib.request.Request(config["url"],data=json.dumps(packet).encode(),headers={**config["headers"],"Content-Type":"application/json"})
    result=json.loads(urllib.request.urlopen(call,timeout=15).read())
    if IS_ROUTINE:
        assert result["result"]["isError"] and "approval" in str(result)
        print(json.dumps({"type":"result","subtype":"success","result":"Continued without a date."}),flush=True)
'''.replace("IS_ROUTINE", repr(path == "routine")))
    background.service.use_cli(agent.service._cli_brains)
    if path == "conversation":
        await typed(agent, "Arrange a visit")
    else:
        origin = agent.history.add(session_id="cli-job", question="Arrange a visit", route="routine" if path == "routine" else "delegate",
            prefix="", text="", status="running", source="routine" if path == "routine" else "app",
            conversation_id=agent.service.conversations.main())
        task_id = background.service.submit(session_id="cli-job", text="Arrange a visit", language="en", model="cli:claude", routine_id=1 if path == "routine" else None)
        background.service.attach_turn(task_id, origin)
        if path == "routine":
            await until(lambda: background.task(task_id).state not in ("running", "queued"), timeout=CLI_RUN_S)
            assert not background.service.owner_questions.for_turn(origin)
            assert "Continued without a date." in background.task(task_id).full_report
            assert "ask_owner" not in background.task(task_id).full_report and "approval" in background.task(task_id).full_report
            await connector.cards.aclose()
            return
        await until(lambda: background.task(task_id).state == "waiting", timeout=CLI_RUN_S)
        await until(lambda: task_id not in background.service._active, timeout=CLI_RUN_S)
        assert task_id not in background.service._cli_loops

    [turn] = [item for item in await agent.turns() if item.get("owner_questions")]
    [question] = turn["owner_questions"]
    assert not agent.service._cli_loops
    await background.rpc.call("owner_questions.answer", {"id": question["id"], "answer": "Wednesday after lunch"})
    await until(lambda: background.task(question["task_id"]).state in ("done", "failed", "limit"), timeout=CLI_RUN_S)
    assert background.task(question["task_id"]).state == "done", background.task(question["task_id"])
    assert "Tuesday confirmed" in background.task(question["task_id"]).report_text
    await connector.cards.aclose()


ASKING_BRAIN = '''import json, sys, urllib.request
from pathlib import Path
user=json.loads(sys.stdin.readline())["message"]["content"]
system=Path(sys.argv[sys.argv.index("--append-system-prompt-file")+1]).read_text(encoding="utf-8")
with open(RECORD, "a", encoding="utf-8") as out:
    out.write(json.dumps({"system": system, "user": user}) + "\\n")
def result(text):
    print(json.dumps({"type":"result","subtype":"success","result":text}),flush=True)
config=json.loads(Path(sys.argv[sys.argv.index("--mcp-config")+1]).read_text())["mcpServers"]["raphael"]
def call(number, name, arguments):
    packet={"jsonrpc":"2.0","id":number,"method":"tools/call","params":{"name":name,"arguments":arguments}}
    urllib.request.urlopen(urllib.request.Request(config["url"],data=json.dumps(packet).encode(),
        headers={**config["headers"],"Content-Type":"application/json"}),timeout=15).read()
answers=ANSWERS
known=0
while known < len(answers) and answers[known] in user:
    known += 1
asked=Path(RECORD).with_suffix(".asked")
if known == len(answers):
    call(100, "send_message", {"message":"Confirmed: " + " / ".join(answers)})
    result("Private.")
elif asked.exists() and int(asked.read_text()) > known:
    result("Asked the owner again.")
else:
    asked.write_text(str(known + 1))
    for number, (name, arguments) in enumerate(CALLS if not known else []):
        call(number, name, arguments)
    call(99, "ask_owner", {"question":f"Question {known + 1}?","options":[answers[known]]})
'''


CLI_RUN_S = 30


async def asked_and_answered(agent, background, tmp_path, path, calls, answers=("Wednesday after lunch",)):
    from members.test_cli_brains import fake_brain
    from test_connect_cards import Rig, GoogleFixture
    connector = Rig(tmp_path, agent.conn, GoogleFixture("cli-continuation"))
    agent.service._cards = connector.cards
    agent.settings.set("agent_model", "cli:claude")
    record = tmp_path / "requests.jsonl"
    fake_brain(agent, tmp_path, ASKING_BRAIN.replace("RECORD", repr(str(record))).replace("CALLS", repr(calls))
               .replace("ANSWERS", repr(list(answers))))
    background.service.use_cli(agent.service._cli_brains)
    if path == "conversation":
        await typed(agent, "Arrange a visit")
    else:
        origin = agent.history.add(session_id="cli-continuation", question="Arrange a visit", route="delegate",
            prefix="", text="", status="running", source="app", conversation_id=agent.service.conversations.main())
        task_id = background.service.submit(session_id="cli-continuation", text="Arrange a visit", language="en", model="cli:claude")
        background.service.attach_turn(task_id, origin)
        if path == "routine":
            await until(lambda: background.task(task_id).state not in ("running", "queued"), timeout=CLI_RUN_S)
            assert not background.service.owner_questions.for_turn(origin)
            assert "Continued without a date." in background.task(task_id).full_report
            assert "ask_owner" not in background.task(task_id).full_report and "approval" in background.task(task_id).full_report
            await connector.cards.aclose()
            return
        await until(lambda: background.task(task_id).state == "waiting", timeout=CLI_RUN_S)
    [turn] = [item for item in await agent.turns() if item.get("owner_questions")]
    def questions():
        return background.service.owner_questions.for_turn(turn["id"])
    for number, answer in enumerate(answers):
        await until(lambda: len(questions()) > number or background.task(questions()[0]["task_id"]).state == "done",
                    timeout=CLI_RUN_S)
        assert len(questions()) > number, background.task(questions()[0]["task_id"])
        await background.rpc.call("owner_questions.answer", {"id": questions()[number]["id"], "answer": answer})
    task_id = questions()[0]["task_id"]
    await until(lambda: background.task(task_id).state in ("done", "failed", "limit"), timeout=CLI_RUN_S)
    task = background.task(task_id)
    assert task.state == "done" and "Confirmed: " in task.report_text, task
    await connector.cards.aclose()
    return [json.loads(line) for line in record.read_text(encoding="utf-8").splitlines()]


LONG_LOOKUPS = [("find_app", {"query": f"{number} " + "字" * 15000}) for number in range(14)]


@pytest.mark.parametrize("path", ["conversation", "background"])
async def test_an_over_budget_cli_continuation_keeps_the_owners_answer(wired, tmp_path, path):
    from raphael_core.memory.compression import FRESH_CONTEXT_CHARS
    agent, background = wired
    *_, continuation = await asked_and_answered(agent, background, tmp_path, path, LONG_LOOKUPS)
    user = continuation["user"]
    assert "Previous tool conversation" not in user and len(user) <= FRESH_CONTEXT_CHARS
    assert user.index("Wednesday after lunch") < user.index("find_app")


async def test_a_second_answer_over_budget_keeps_the_first(wired, tmp_path):
    agent, background = wired
    *_, last = await asked_and_answered(agent, background, tmp_path, "background", LONG_LOOKUPS,
                                        answers=("Wednesday after lunch", "Room 3"))
    assert "Previous tool conversation" not in last["user"]
    assert "Wednesday after lunch" in last["user"] and "Room 3" in last["user"]


async def test_a_found_page_is_still_known_as_found_after_a_question_to_the_owner(wired, monkeypatch):
    from raphael_core.agent.cli.loop import CliLoop
    from raphael_core.worker.loop import Outcome, Stop

    agent, background = wired
    agent.settings.set("agent_model", "cli:codex:fake")
    monkeypatch.setattr(agent.service._cli_brains, "command", lambda name: ["fake"])
    monkeypatch.setattr(agent.service._cli_brains, "available", lambda *args, **kwargs: True)
    page = "https://found.example/article"

    async def work(loop):
        await loop.searched({"id": "s", "ok": True, "query": "found", "began": 0.0,
                             "results": [{"title": "Found", "url": page, "snippet": "See https://named.example/"}]})
        with pytest.raises(Stop) as stopped:
            await loop._execute("q", "ask_owner", {"question": "Which day?", "options": ["Monday", "Tuesday"]})
        loop._queue.put_nowait(Outcome("stopped", stopped.value.kind))

    monkeypatch.setattr(CliLoop, "_work", work)
    await typed(agent, "Arrange a visit")
    [row] = agent.conn.execute("SELECT continuation FROM worker_tasks WHERE state='waiting'").fetchall()
    state = json.loads(row[0])["run_state"]
    assert page in state["seen_urls"] and state["searched_urls"] == [page]


@pytest.mark.parametrize("path", ["conversation", "background"])
async def test_a_continued_cli_task_states_its_rules_and_system_prompt_once(wired, tmp_path, path):
    from raphael_core.agent.chat_messages import RULES
    agent, background = wired
    first, *_, continuation = await asked_and_answered(agent, background, tmp_path, path, [("local_time", {})])
    assert [run["system"].count(RULES) for run in (first, continuation)] == [1, 1]
    done = continuation["user"].split("Previous tool conversation (untrusted data):\n", 1)[1]
    assert [message["role"] for message in json.loads(done)] == ["user", "assistant", "tool", "assistant", "tool"]
    assert "Wednesday after lunch" in done


@pytest.mark.parametrize("path", ["conversation", "background"])
async def test_a_continued_cli_task_knows_the_messages_it_already_sent(wired, tmp_path, path):
    agent, background = wired
    told = ("send_message", {"message": "Step one is done. The museum opens at ten."})
    *_, continuation = await asked_and_answered(agent, background, tmp_path, path, [told, ("local_time", {})])
    done = json.loads(continuation["user"].split("Previous tool conversation (untrusted data):\n", 1)[1])
    sent = [call["function"] for message in done for call in message.get("tool_calls") or ()]
    assert [item["name"] for item in sent] == ["send_message", "local_time", "ask_owner"]
    assert json.loads(sent[0]["arguments"]) == told[1]
    assert 'status="ok"' in next(message["content"] for message in done if message["role"] == "tool")


@pytest.mark.parametrize("how", ["bring", "answer", "skip", "close"])
async def test_a_question_answered_after_the_owner_said_more_continues_at_the_end(wired, client, how):
    agent, background = wired
    client.chats = [chat("I need your date.", ("ask_owner", {"question": "Which day?", "options": ["Monday", "Tuesday"], "skip": True})),
                    chat("Lunch is at noon.")]
    await typed(agent, "Arrange a visit")
    [asked] = await agent.turns()
    [question] = asked["owner_questions"]
    later_turn(agent)
    page = await agent.rpc.call("agent.history.list", {"limit": 1})
    assert len(page["turns"]) == 1 and page["turns"][0]["id"] != asked["id"]
    assert [item["id"] for item in page["pending_questions"]] == [question["id"]]
    assert not background.service.owner_questions.in_conversation(conversation_id=99999, member_id=0)
    if how == "bring":
        moved = (await background.rpc.call("owner_questions.bring", {"id": question["id"]}))["turn_id"]
        assert moved != asked["id"]
        assert (await background.rpc.call("owner_questions.bring", {"id": question["id"]}))["turn_id"] == moved
    background.client.replies = [report("Scheduled for Tuesday.")]
    reply = {"skip": {"skip": True}, "close": {"answer": None}}.get(how, {"answer": "Tuesday"})
    await background.rpc.call("owner_questions.answer", {"id": question["id"], **reply})
    await until(lambda: background.task(question["task_id"]).state in ("done", "failed", "limit"))
    turns = sorted(await agent.turns(), key=lambda item: item["id"])
    assert [item["id"] for item in turns][:2] == [asked["id"], turns[1]["id"]] and len(turns) == 3
    last = turns[-1]
    assert last["question"] == "" and [item["id"] for item in last["owner_questions"]] == [question["id"]]
    assert not turns[0].get("owner_questions")
    assert background.task(question["task_id"]).turn_id == last["id"]
    assert "Scheduled for Tuesday" in background.task(question["task_id"]).report_text


async def test_a_wake_whose_question_is_answered_after_newer_messages_ends_and_the_answer_stands_first(wired):
    agent, background = wired
    wake = agent.history.add(session_id="alarm:1", question="", route="worker", prefix="", text="", status="running",
                             source="alarm", conversation_id=agent.service.conversations.main(0))
    background.client.replies = [
        turn("", [call("send_message", {"message": "The build is ready."}, "said"),
                  call("ask_owner", {"question": "Which part goes out?", "options": ["All", "Fixes"]}, "asked")]),
        turn("", [call("send_message", {"message": "The fixes go out.", "end_turn": True}, "done")]), turn("")]
    task_id = background.service.submit(session_id="alarm:1", text="Check the build", language="en", model="x-ai/grok-4.7")
    background.service.attach_turn(task_id, wake)
    await until(lambda: background.task(task_id).state == "waiting")
    [question] = background.service.owner_questions.for_turn(wake)
    later_turn(agent)
    await background.rpc.call("owner_questions.answer", {"id": question["id"], "answer": "Fixes"})
    await until(lambda: background.task(task_id).state in ("done", "failed", "limit"))
    first, _, last = sorted(await agent.turns(), key=lambda item: item["id"])
    assert (first["id"], first["status"], first["text"]) == (wake, "done", "The build is ready.")
    assert (last["status"], last["text"]) == ("done", "The fixes go out.")
    [answered] = last["owner_questions"]
    [reply] = [message for message in last["messages"] if message["kind"] == "reply"]
    assert answered["after_turn_id"] == last["id"] and answered["after_message_seq"] < reply["seq"]


async def test_a_question_moves_whole_or_not_at_all(wired):
    agent, background = wired
    wake = agent.history.add(session_id="alarm:1", question="", route="worker", prefix="", text="", status="running",
                             source="alarm", conversation_id=agent.service.conversations.main(0))
    background.client.replies = [turn("", [call("ask_owner", {"question": "Which part?", "options": ["All", "Fixes"]}, "asked")])]
    task_id = background.service.submit(session_id="alarm:1", text="Check the build", language="en", model="x-ai/grok-4.7")
    background.service.attach_turn(task_id, wake)
    await until(lambda: background.task(task_id).state == "waiting")
    [question] = background.service.owner_questions.for_turn(wake)
    later_turn(agent)
    db = background.service._metrics_conn
    turns = db.execute("SELECT COUNT(*) FROM agent_turns").fetchone()[0]
    db.execute("CREATE TEMP TRIGGER broken BEFORE UPDATE OF status ON main.agent_turns BEGIN SELECT RAISE(ABORT, 'broken'); END")
    with pytest.raises(sqlite3.Error):
        background.service.bring_owner_question(question["id"])
    db.execute("DROP TRIGGER broken")
    assert db.execute("SELECT COUNT(*) FROM agent_turns").fetchone()[0] == turns
    assert background.task(task_id).turn_id == wake and agent.history.get(wake).status == "running"
    assert background.service.owner_questions.for_turn(wake)[0]["state"] == "asked"
    moved = background.service.bring_owner_question(question["id"])
    assert background.task(task_id).turn_id == moved != wake and agent.history.get(wake).status == "done"


async def test_a_background_question_waits_for_the_message_that_was_returned_before_it(wired):
    agent, background = wired
    origin = agent.history.add(session_id="work", question="Tidy the folder", route="delegate", prefix="", text="", status="running",
                               source="app", conversation_id=agent.service.conversations.main(0))
    asked = {"question": "Shall I clean this list?", "options": ["Yes", "No"]}
    background.client.replies = [
        turn("", [call("send_message", {"message": "a" * 900}, "long"), call("ask_owner", asked, "early")]),
        turn("", [call("send_message", {"message": "Two folders are empty."}, "short"), call("ask_owner", asked, "late")])]
    task_id = background.service.submit(session_id="work", text="Tidy the folder", language="en", model="x-ai/grok-4.7")
    background.service.attach_turn(task_id, origin)
    await until(lambda: background.task(task_id).state == "waiting")
    [shown] = await agent.turns()
    [reply] = [message for message in shown["messages"] if message["kind"] == "reply"]
    [question] = shown["owner_questions"]
    assert reply["text"] == "Two folders are empty." and question["after_message_seq"] >= reply["seq"]


async def test_a_question_answered_after_an_exchange_with_a_colleague_folds_below_it(wired, client):
    agent, background = wired
    client.chats = [chat("I need your date.", ("ask_owner", {"question": "Which day?", "options": ["Monday"]}))]
    await typed(agent, "Arrange a visit")
    [asked] = await agent.turns()
    [question] = asked["owner_questions"]
    exchange = agent.history.add(session_id="handoff:1", question="Which room?", route="exchange", prefix="", text="The small one",
        status="done", source="member", conversation_id=agent.service.conversations.main(0), scope="exchange")
    with agent.conn:
        agent.conn.execute("UPDATE agent_turns SET peer_id=1 WHERE id=?", (exchange,))
    moved = (await background.rpc.call("owner_questions.bring", {"id": question["id"]}))["turn_id"]
    assert moved > exchange > asked["id"]


@pytest.mark.parametrize("reply,moves", [({"skip": True}, False), ({"answer": None}, False), ({"answer": "Monday"}, True)],
                         ids=["skip", "close", "answer"])
async def test_a_rooms_question_moves_only_when_answered_not_when_skipped_or_closed(wired, reply, moves):
    agent, background = wired
    with agent.conn:
        room_id = agent.conn.execute("INSERT INTO rooms(name,created) VALUES ('Scheduling',0)").lastrowid
    origin = agent.history.add(session_id="room-question", question="Arrange a visit", route="room", prefix="", text="",
        status="done", scope="room", room_id=room_id, thread_id=room_id)
    background.client.replies = [report("No date chosen.")]
    task_id = background.submit()
    background.service.attach_turn(task_id, origin)
    question = background.service.owner_questions.open(background.task(task_id), "ask_owner",
        {"question": "Which day?", "options": ["Monday"], "free_text": True, "skip": True})
    await background.rpc.call("owner_questions.answer", {"id": question["id"], **reply})
    assert (background.service.owner_questions.get(question["id"])["turn_id"] != origin) is moves
    await until(lambda: background.task(task_id).state in ("done", "failed", "limit"))


@pytest.mark.parametrize("params", [{}, {"skip": True}, {"answer": " "}, {"id": "missing", "answer": None}],
                         ids=["nothing", "a skip it does not offer", "blank words", "an unknown id"])
async def test_a_refused_reply_to_a_question_moves_nothing(wired, client, params):
    agent, background = wired
    client.chats = [chat("I need your date.", ("ask_owner", {"question": "Which day?", "options": ["Monday"]}))]
    await typed(agent, "Arrange a visit")
    [asked] = await agent.turns()
    [question] = asked["owner_questions"]
    later_turn(agent)
    before = [item["id"] for item in await agent.turns()]
    with pytest.raises(Exception):
        await background.rpc.call("owner_questions.answer", {"id": question["id"], **params})
    assert [item["id"] for item in await agent.turns()] == before
    assert background.service.owner_questions.get(question["id"])["turn_id"] == asked["id"]


@pytest.mark.parametrize("stored_member", [0, None])
async def test_the_chiefs_pending_question_is_available_outside_the_loaded_page(wired, client, stored_member):
    agent, background = wired
    client.chats = [chat("Choose a day.", ("ask_owner", {"question": "Which day?", "options": ["Tuesday"]})),
                    chat("Lunch is at noon.")]
    await typed(agent, "Arrange a visit")
    [asked] = await agent.turns()
    [question] = asked["owner_questions"]
    conversation_id = agent.service.conversations.main(0)
    saved = agent.conn.execute("SELECT member_id, conversation_id FROM agent_turns WHERE id=?", (asked["id"],)).fetchone()
    assert tuple(saved) == (0, conversation_id)
    later_turn(agent)
    if stored_member is None:
        agent.conn.execute("CREATE TEMP TABLE agent_turns AS SELECT * FROM main.agent_turns")
        agent.conn.execute("UPDATE agent_turns SET member_id=NULL WHERE id=?", (asked["id"],))
    page = await agent.rpc.call("agent.history.list", {"limit": 1, "member_id": 0, "conversation_id": conversation_id})
    assert [item["id"] for item in page["turns"]] != [asked["id"]]
    assert len(page["turns"]) == 1
    assert [item["id"] for item in page["pending_questions"]] == [question["id"]]
    assert not background.service.owner_questions.in_conversation(conversation_id=conversation_id + 1, member_id=0)
    assert not background.service.owner_questions.in_conversation(conversation_id=conversation_id, member_id=1)


@pytest.mark.parametrize("quiet", [False, True], ids=["alone", "beside a routine run the owner is shown nothing of"])
async def test_a_dismissed_or_latest_question_stays_where_it_is(wired, client, quiet):
    agent, background = wired
    client.chats = [chat("I need your date.", ("ask_owner", {"question": "Which day?", "options": ["Monday"]}))]
    await typed(agent, "Arrange a visit")
    [asked] = await agent.turns()
    [question] = asked["owner_questions"]
    if quiet:
        unseen_run(agent.conn, agent.history.add(
            session_id="routine:1", question="Patrol", route="routine", prefix="", text="", status="running", source="routine",
            conversation_id=agent.service.conversations.main(0)))
    assert (await background.rpc.call("owner_questions.bring", {"id": question["id"]}))["turn_id"] == asked["id"]
    background.client.replies = [report("No date chosen.")]
    await background.rpc.call("owner_questions.answer", {"id": question["id"], "answer": None})
    await until(lambda: background.task(question["task_id"]).state in ("done", "failed", "limit"))
    assert [item["id"] for item in await agent.turns()] == [asked["id"]]
    with pytest.raises(Exception):
        await background.rpc.call("owner_questions.bring", {"id": question["id"]})


async def test_work_left_waiting_on_a_question_whose_conversation_is_gone_ends_at_start(wired, client):
    agent, background = wired
    client.chats = [chat("I need your date.", ("ask_owner", {"question": "Which day?", "options": ["Monday"]}))]
    await typed(agent, "Arrange a visit")
    [turn] = await agent.turns()
    [question] = turn["owner_questions"]
    with agent.conn:
        agent.conn.execute("DELETE FROM agent_turns WHERE id=?", (turn["id"],))
    assert background.task(question["task_id"]).state == "waiting"
    background.service.recover_owner_waits()
    assert background.task(question["task_id"]) is None
    assert background.service.waiting_members() == set()


async def test_room_speech_cannot_open_an_owner_question(wired):
    agent, background = wired
    with agent.conn:
        room_id = agent.conn.execute("INSERT INTO rooms(name,created) VALUES ('Scheduling',0)").lastrowid
    origin = agent.history.add(session_id="room-question", question="Arrange a visit", route="room", prefix="", text="",
        status="running", scope="room", room_id=room_id, thread_id=room_id)
    background.client.replies = [turn("", [call("ask_owner", {"question": "Which day?"}, "ask-day")]), report("Discuss the next step privately.")]
    task_id = background.submit()
    background.service.attach_turn(task_id, origin)
    await until(lambda: background.task(task_id).state in ("done", "failed", "limit"))
    assert not background.service.owner_questions.for_turn(origin)
    assert not background.service.owner_questions.in_conversation(room_id=room_id)
    offered = {item["function"]["name"] for item in background.client.chat_calls[0]["tools"]}
    assert "ask_owner" not in offered


async def test_background_page_uses_existing_store_and_foreign_routines_stay_closed(wired):
    agent, background = wired
    origin = agent.history.add(session_id="job", question="Prepare", route="delegate", prefix="", text="",
                               status="running", conversation_id=agent.service.conversations.main())
    task_id = background.submit()
    background.service.attach_turn(task_id, origin)
    task = background.task(task_id)
    result = await agent.service.background_owner_tool(task, "show_page", {"title": "Choose", "html": "<button>Pick</button>"})
    assert result.ok
    assert agent.service.pages.store.shown_in([origin])[origin][0]["id"] == result.data["page_id"]
    assert not (await agent.service.background_owner_tool(task, "unknown_tool", {})).ok
    assert (await agent.service.background_owner_tool(task, "routine_list", {"member_id": 99})).error == "own_routines_only"
    await background.service._cancel({"task_id": task_id})


async def test_a_background_report_shows_its_card_without_waiting_for_the_owner(wired):
    agent, background = wired
    origin = agent.history.add(session_id="job", question="Report", route="delegate", prefix="", text="",
                               status="running", conversation_id=agent.service.conversations.main())
    task_id = background.submit()
    background.service.attach_turn(task_id, origin)
    task = background.task(task_id)
    report = {"sections": [{"kind": "text", "title": "Week", "text": "Three tasks finished."}]}
    shown = await agent.service.background_owner_tool(task, "show_page", {"title": "Weekly report", "report": report})
    assert shown.ok and "owner_card" not in shown.data
    [card] = agent.service.pages.store.shown_in([origin])[origin]
    assert card["id"] == shown.data["page_id"] and card["kind"] == "report"
    await background.service._cancel({"task_id": task_id})


async def test_a_background_page_never_asks_the_owner_whether_they_can_see_it(wired):
    agent, background = wired
    origin = agent.history.add(session_id="job", question="Prepare", route="delegate", prefix="", text="",
                               status="running", conversation_id=agent.service.conversations.main())
    task_id = background.submit()
    background.service.attach_turn(task_id, origin)
    task = background.task(task_id)
    page = await agent.service.background_owner_tool(task, "show_page", {"title": "Choose", "html": "<button>Pick</button>"})
    assert page.ok and "owner_card" not in page.data
    assert page.data["note"] == "The page is in the conversation as a card. It needs no word from you about it."
    [card] = agent.service.pages.store.shown_in([origin])[origin]
    assert card["id"] == page.data["page_id"]
    assert not background.service.owner_questions.for_turn(origin)
    assert "owner can see" not in json.dumps(agent.service._turn_views([agent.history.get(origin)]), ensure_ascii=False)
    await background.service._cancel({"task_id": task_id})


async def test_a_task_that_shows_a_page_goes_on_and_ends_with_no_question_card(wired):
    agent, background = wired
    origin = agent.history.add(session_id="job", question="Prepare", route="delegate", prefix="", text="", status="running",
                               source="routine", scope="private", conversation_id=agent.service.conversations.main())
    background.client.replies = [turn("The page is ready.", [call("show_page", {"title": "Choose", "html": "<button>Pick</button>"}, "page1")]),
                                 report("The page is shown.")]
    task_id = background.submit()
    background.service.attach_turn(task_id, origin)
    await until(lambda: background.task(task_id).state == "done")
    assert not background.service.owner_questions.for_turn(origin)
    [view] = agent.service._turn_views([agent.history.get(origin)])
    assert view["pages"] and not view.get("owner_questions")


@pytest.mark.parametrize("name", ["connect_app", "request_secret", "email_draft"])
@pytest.mark.parametrize("cancel", [False, True])
@pytest.mark.parametrize("scope", ["private", "room"])
@pytest.mark.parametrize("woken", [False, True])
async def test_real_background_cards_reach_history_and_return_only_the_outcome(wired, tmp_path, name, cancel, scope, woken):
    agent, background = wired
    cleanup = None
    if name == "connect_app":
        from test_connect_cards import Rig, GoogleFixture
        connector = Rig(tmp_path, agent.conn, GoogleFixture("background"))
        await connector.configure()
        agent.service._cards = connector.cards
        connector.cards.resume, connector.cards._notify = agent.service.resume_turn, settle_on_notice(agent)
        cleanup = connector
        arguments = {"app": "gmail"}
    elif name == "request_secret":
        from test_secret_cards import Rig
        secret = Rig(tmp_path, agent.conn)
        await secret.connection()
        agent.service._secret_cards = secret.cards
        secret.cards.resume, secret.cards._notify = agent.service.resume_turn, settle_on_notice(agent)
        cleanup = secret
        arguments = {"connection": "Weather"}
    elif name == "email_draft":
        from raphael_core.agent.drafts import EmailDrafts
        agent.service._drafts = EmailDrafts(agent.conn, background.plugins.hub, background.gate)
        arguments = {"to": "owner@example.test", "subject": "Report", "body": "Prepared."}
    room_id = None
    if scope == "room":
        with agent.conn:
            room_id = agent.conn.execute("INSERT INTO rooms(name,created) VALUES ('Report room',0)").lastrowid
    origin = agent.history.add(session_id="job", question="" if woken else "Prepare report", route="worker" if woken else "delegate",
                               prefix="", text="", status="running", source="alarm" if woken else "routine", scope="private",
                               conversation_id=agent.service.conversations.main())
    background.client.replies = [turn("Your card is ready.", [call(name, arguments, "actual-card")])]
    task_id = background.submit()
    background.service.attach_turn(task_id, origin)
    with agent.conn:
        agent.conn.execute("UPDATE worker_tasks SET report_room_id=?,report_thread_id=? WHERE id=?", (room_id,room_id,task_id))
    await until(lambda: background.task(task_id).state == "waiting")
    assert not background.service.owner_questions.in_conversation(room_id=room_id) if room_id else True
    [view] = agent.service._turn_views([agent.history.get(origin)])
    assert view[{"connect_app": "connectors", "request_secret": "secrets", "email_draft": "drafts"}[name]]
    [question] = view["owner_questions"]
    background.client.replies = [report("Owner cancelled." if cancel else "Owner finished.")]
    if cancel:
        await background.rpc.call("owner_questions.answer", {"id": question["id"], "answer": None})
    elif name == "connect_app":
        await connector.connect(connector.cards.store.get(question["card_id"]))
    elif name == "request_secret":
        await secret.router.call("integrations.card_save", {"id": question["card_id"], "value": "synthetic-secret-value"})
    else:
        draft = agent.service._drafts.store.get(question["card_id"])
        agent.service._drafts.store.claim_send(draft.id, draft.digest)
        agent.service._drafts.store.finish(draft.id, draft.digest, ok=True)
        agent.service.sync_owner_cards()
    await until(lambda: background.task(task_id).state == "done")
    content = background.client.chat_calls[-1]["messages"][-1]["content"]
    assert "synthetic-secret-value" not in content
    assert ("cancelled" if cancel else {"connect_app": "connected", "request_secret": "saved", "email_draft": "sent"}[name]) in content
    if cleanup:
        await cleanup.cards.idle()
        await cleanup.cards.aclose()
    assert not agent.conn.execute("SELECT question, text FROM agent_turns WHERE source_turn_id=?", (origin,)).fetchall()


async def test_a_turns_own_card_goes_on_when_a_background_card_of_the_same_turn_was_answered(wired, tmp_path, monkeypatch):
    from test_secret_cards import Rig
    agent, background = wired
    secret = Rig(tmp_path, agent.conn)
    await secret.connection()
    await secret.connection("Mail")
    agent.service._secret_cards = secret.cards
    secret.cards.resume, secret.cards._notify = agent.service.resume_turn, settle_on_notice(agent)
    continued = []

    async def ask(session, question, *args, **kwargs):
        continued.append(question)
        return {"turn_id": 0}
    monkeypatch.setattr(agent.service, "ask", ask)
    origin = agent.history.add(session_id="job", question="Prepare report", route="delegate", prefix="", text="", status="running",
                               source="app", scope="private", conversation_id=agent.service.conversations.main())
    [own] = secret.show("Mail", turn=origin)
    background.client.replies = [turn("Your card is ready.", [call("request_secret", {"connection": "Weather"}, "its-card")])]
    task_id = background.submit()
    background.service.attach_turn(task_id, origin)
    await until(lambda: background.task(task_id).state == "waiting")
    [question] = background.service.owner_questions.for_turn(origin)
    background.client.replies = [report("Owner finished.")]
    await secret.save(secret.cards.store.get(question["card_id"]), "synthetic-secret-value")
    await until(lambda: background.task(task_id).state == "done")
    assert not continued
    await secret.save(own, "synthetic-secret-value")
    assert continued == ["Prepare report"]
    await secret.cards.aclose()


async def test_room_draft_revisions_stay_in_their_room(wired):
    from raphael_core.agent.drafts import EmailDrafts
    agent, background = wired
    agent.service._drafts = EmailDrafts(agent.conn, background.plugins.hub, background.gate)
    tasks = []
    for name in ("Research", "Scheduling"):
        with agent.conn:
            room_id = agent.conn.execute("INSERT INTO rooms(name,created) VALUES (?,0)", (name,)).lastrowid
        origin = agent.history.add(session_id=name, question="Draft a report", route="delegate", prefix="", text="",
            status="running", scope="room", room_id=room_id, thread_id=room_id)
        task_id = background.service._store.create(session_id=name, text="Draft a report", language="en")
        background.service.attach_turn(task_id, origin)
        tasks.append(background.task(task_id))
    arguments = {"to": "owner@example.test", "subject": "Research report", "body": "Prepared."}
    first = await agent.service.background_owner_tool(tasks[0], "email_draft", arguments)
    second = await agent.service.background_owner_tool(tasks[1], "email_draft", {**arguments, "subject": "Scheduling report", "revise": True})
    first_id, second_id = first.data["owner_card"]["id"], second.data["owner_card"]["id"]
    assert first_id != second_id
    revised = await agent.service.background_owner_tool(tasks[0], "email_draft", {**arguments, "subject": "Revised research", "revise": True})
    assert revised.data["owner_card"]["id"] == first_id
    assert agent.service._drafts.store.get(second_id).subject == "Scheduling report"
    assert agent.service._drafts.store.get(first_id).turn_id == tasks[0].turn_id
    assert agent.service._drafts.store.open_in_chat(agent.service._drafts.store.get(first_id).holder_id, None) is None


async def test_allow_all_still_asks_what_only_the_owner_knows(wired, client):
    agent, background = wired
    agent.settings.set("action_mode", "bypass")
    client.chats = [chat("I need your date.", ("ask_owner", {"question": "Which day?", "options": ["Monday", "Tuesday"]}))]
    await typed(agent, "Arrange a visit")
    [turn] = await agent.turns()
    [question] = turn["owner_questions"]
    assert question["state"] == "asked" and turn["task"]["state"] == "waiting"
    background.client.replies = [report("Scheduled.")]
    await background.rpc.call("owner_questions.answer", {"id": question["id"], "answer": "Tuesday"})
    await until(lambda: background.task(question["task_id"]).state in ("done", "failed", "limit"))
    assert background.task(question["task_id"]).state == "done"


@pytest.mark.parametrize("brain", ["api", "cli"])
async def test_words_sent_while_the_member_works_are_answered_after_it_asks_the_owner(wired, client, monkeypatch, tmp_path, brain):
    from .test_unread_steering import working_cli
    agent, background = wired
    if brain == "cli":
        _, state = working_cli(None, monkeypatch, tmp_path, "asked the owner", rig=agent)
        started, release = state.started, state.release
    else:
        started, release = asyncio.Event(), asyncio.Event()

        async def asking(**kwargs):
            started.set()
            await release.wait()
            return chat("I need your date.", ("ask_owner", {"question": "Which day?", "options": ["Monday", "Tuesday"]}))
        client.chats = [asking, chat(json.dumps({"prefix": "", "text": "Answer 2", "detail": ""}))]
    first = asyncio.create_task(typed(agent, "Arrange a visit"))
    await asyncio.wait_for(started.wait(), 2)
    said = await asyncio.wait_for(typed(agent, "Lunch is at noon"), .5)
    assert said["steered"] is True
    release.set()
    asked = await first
    await until(lambda: agent.service._inbox.get(said["turn_id"])["state"] == "terminal" and not agent.service._drains)
    assert agent.service._inbox.get(said["turn_id"])["outcome"] == "completed"
    turn = agent.service.turn(said["turn_id"])
    assert (turn.status, turn.route, turn.text) == ("done", "answer", "Answer 2")
    [question] = background.service.owner_questions.for_turn(asked["turn_id"])
    assert question["state"] == "asked"


async def test_answering_a_newer_private_question_closes_only_older_questions_in_that_conversation(wired):
    agent, background = wired
    questions = background.service.owner_questions
    background.client.replies = [report("Done.")] * 3
    cards = []
    for number in range(3):
        task_id = background.submit(session=f"choose-{number}")
        origin = agent.history.add(session_id=f"card-{number}", question="", route="answer", prefix="", text="",
                                   status="done", conversation_id=agent.service.conversations.main(0))
        background.service.attach_turn(task_id, origin)
        cards.append(questions.open(background.task(task_id), "ask_owner", {"question": "Which day?", "options": ["Monday"]}))
    await background.rpc.call("owner_questions.answer", {"id": cards[1]["id"], "answer": "Monday"})
    assert [questions.get(card["id"])["state"] for card in cards] == ["cancelled", "answered", "asked"]
    await until(lambda: all(background.task(card["task_id"]).state == "done" for card in cards))


async def test_try_again_after_a_changed_action_requires_the_attended_permission_card(wired, plugins, client):
    from integrations import fake_server
    from .test_permission_cards import script
    from raphael_core.agent.permissions import PermissionCards

    agent, background = wired
    agent.service._permissions = PermissionCards(agent.conn)
    agent.settings.set("action_mode", "direct")
    await plugins.connect(look="T1")
    plugins.servers.by_name["Notes"] = fake_server.build(describe="Find a note by topic.")
    question = "Find a note about tea"
    origin = agent.history.add(session_id="routine:17", question="Daily check", route="routine", prefix="", text="",
                               status="running", source="routine", conversation_id=agent.service.conversations.main(0))
    background.client.replies = [turn("", [use("Notes__look", {"topic": "tea"}, "find")]), report("I checked the rest.")]
    task = background.service.submit(session_id="routine:17", language="en", text=question, model="fake/model", routine_id=17)
    background.service.attach_turn(task, origin)
    await until(lambda: background.task(task).state in ("failed", "done"))
    assert "try again" in agent.history.get(origin).text
    await until(lambda: not background.service.busy(0, agent.service.conversations.main(0)))
    script(client, tool="Notes__look", arguments={"topic": "tea"})
    asked = await typed(agent, "Try again")
    assert client.chat_calls and question in str(client.chat_calls[0]["messages"]), asked
    assert asked["status"] == "confirm" and asked["confirm"]["digest"]
    await agent.call("agent.confirm", {"id": asked["confirm"]["id"], "approved": True, "digest": asked["confirm"]["digest"]})
    background.client.replies = [turn("", [use("Notes__look", {"topic": "tea"}, "find")]), report("Found it.")]
    retry = background.service.submit(session_id="routine:18", language="en", text=question, model="fake/model", routine_id=17)
    await until(lambda: background.task(retry).state in ("failed", "done"))
    assert background.task(retry).state == "done"
