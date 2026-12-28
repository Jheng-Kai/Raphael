import asyncio
import json

import httpx
import pytest

from agent.conftest import FakeActions
from agent.test_narration import chat, send, use
from agent.test_service import Rig
from background.conftest import Rig as BackgroundRig, calls, plugins, report, until  # noqa: F401
from raphael_core.agent.cli.drivers import Driver, Event
from raphael_core.agent.harness_tools import DEFINITIONS
from raphael_core.protocol import INVALID_PARAMS, RpcError
from .test_answering import Team, client, live_said  # noqa: F401
from .test_cli_brains import CODEX_CHAT, fake_brain

FIRST_CARD = {"question": "What should I take on first?", "options": ["Mail", "Schedule and reminders", "Research"], "free_text": True}
TASK_CARD = {"question": "Which first task?", "options": ["Sort today's mail", "Draft replies"], "free_text": True}
ANSWER = "Mail: keep my inbox answered every day"


@pytest.fixture
async def chain(conn, tmp_path, client, plugins):
    team = Team(conn, tmp_path)
    background = BackgroundRig(conn, plugins)
    rig = Rig(conn, client, FakeActions(), team=team.members, memory=team.memory, background=background.service,
              plugins=plugins.hub, gate=background.gate)
    rig.settings.set("worker_cost_cap_usd", 1.0)
    background.service.use_team(team.members, rig.service.team_tool)
    background.service.use_owner_tools(rig.service.background_owner_tool)
    background.service.owner_questions.on_cancel = rig.service.cancel_owner_card
    team.members.register(rig.rpc)
    team.members.store.create_member(name="Lead", role="Chief of staff")
    rig.background, rig.team = background, team
    yield rig
    await rig.aclose()
    await background.close()
    await team.memory.aclose()


async def greet(rig, client, *, name="Mia", line="Hi, I'm Mia, your new colleague.", card=FIRST_CARD, language="en", **fields):
    client.chats.append(chat("", send(line), ("ask_owner", card)))
    new = (await rig.call("members.create", {"name": name, "greet": True, "ui_language": language, **fields}))["member"]
    [turn] = await rig.turns(member_id=new["id"])
    await until(lambda: rig.history.get(turn["id"]).status != "running")
    return new, (await rig.turns(member_id=new["id"]))[0]


async def answer(rig, question, text):
    return await rig.background.rpc.call("owner_questions.answer", {"id": question["id"], "answer": text})


async def say(rig, text, member_id):
    rig.said = getattr(rig, "said", 0) + 1
    return await rig.call("agent.ask", {"session_id": f"owner-{rig.said}", "text": text, "ui_language": "en", "source": "app", "member_id": member_id})


async def setup_turn(rig, member_id, count=2):
    await until(lambda: len(rig.conn.execute("SELECT id FROM agent_turns WHERE member_id=?", (member_id,)).fetchall()) >= count)
    turns = await rig.turns(member_id=member_id)
    return next(turn for turn in turns if turn["session_id"].startswith("setup-"))


def step_view(turns, turn_id):
    return next(turn for turn in turns if turn["id"] == turn_id)


def offered(call):
    return [item["function"]["name"] for item in call["tools"]]


async def test_the_greeting_is_the_members_own_line_with_one_question_card(chain, client):
    rig = chain
    new, turn = await greet(rig, client)
    assert (turn["route"], turn["source"], turn["status"], turn["question"], turn["text"]) == ("greeting", "greeting", "done", "", "Hi, I'm Mia, your new colleague.")
    assert [item["text"] for item in turn["messages"] if item["kind"] == "reply"] == ["Hi, I'm Mia, your new colleague."]
    [question] = turn["owner_questions"]
    assert (question["kind"], question["state"], question["question"], question["options"], question["free_text"]) == (
        "ask_owner", "asked", FIRST_CARD["question"], FIRST_CARD["options"], True)
    assert turn["task"]["state"] == "waiting"
    [line] = [item for item in turn["messages"] if item["kind"] == "reply"]
    assert question["created_at_ms"] >= line["at_ms"]
    assert rig.background.task(question["task_id"]).text == ""
    assert offered(client.chat_calls[0]) == ["ask_owner", "send_message"]
    system = client.chat_calls[0]["messages"][0]["content"]
    assert "then ask_owner once" in system and "<new_member" not in system
    assert not client.chat_calls[0]["fallbacks"]
    page = await rig.call("agent.history.list", {"member_id": new["id"]})
    assert [item["id"] for item in page["pending_questions"]] == [question["id"]]


async def test_no_question_card_is_shown_when_the_owner_wrote_during_the_greeting(chain, client):
    rig = chain
    release, entered = asyncio.Event(), asyncio.Event()

    async def writes(**kwargs):
        entered.set()
        await release.wait()
        return chat("", send("Hi, I'm Mia."), ("ask_owner", FIRST_CARD))

    client.chats.extend([writes, live_said("Which mail first?")])
    new = (await rig.call("members.create", {"name": "Mia", "greet": True}))["member"]
    await asyncio.wait_for(entered.wait(), 1)
    [turn] = await rig.turns(member_id=new["id"])
    asked = await say(rig, "Help me with my mail", new["id"])
    release.set()
    await until(lambda: rig.history.get(asked["turn_id"]).status == "done")
    greeting = step_view(await rig.turns(member_id=new["id"]), turn["id"])
    assert (greeting["status"], greeting["text"]) == ("done", "Hi, I'm Mia.")
    assert not rig.background.service.owner_questions.for_turn(turn["id"]) and not rig.background.service.owner_questions.pending()


async def test_the_card_is_the_everyday_question_card_and_nothing_else_is_offered(chain, client):
    rig = chain
    client.chats.append(chat("Hello.", ("self_check", {})))
    new = (await rig.call("members.create", {"name": "Mia", "greet": True}))["member"]
    [turn] = await rig.turns(member_id=new["id"])
    await until(lambda: rig.history.get(turn["id"]).status == "error")
    assert offered(client.chat_calls[0]) == ["ask_owner", "send_message"]
    assert not rig.background.service.owner_questions.for_turn(turn["id"])
    assert rig.history.get(turn["id"]).text != "Hello."


@pytest.mark.parametrize("card", [{"question": ""}, {"question": "Which?", "options": ["a", "a"]}, {"question": "Which?", "options": list("abcde")}])
async def test_a_card_the_question_tool_refuses_is_no_card(chain, client, card):
    rig = chain
    client.chats.append(chat("", send("Hello."), ("ask_owner", card)))
    new = (await rig.call("members.create", {"name": "Mia", "greet": True}))["member"]
    [turn] = await rig.turns(member_id=new["id"])
    await until(lambda: len(client.chat_calls) >= 2 or rig.history.get(turn["id"]).status == "error")
    assert not rig.background.service.owner_questions.for_turn(turn["id"])


async def test_a_card_without_the_members_words_is_sent_back_and_the_greeting_goes_on(chain, client):
    rig = chain
    client.chats.append(chat("", ("ask_owner", FIRST_CARD)))
    client.chats.append(chat("", send("Hi, I'm Mia, your new colleague."), ("ask_owner", FIRST_CARD)))
    new = (await rig.call("members.create", {"name": "Mia", "greet": True}))["member"]
    [turn] = await rig.turns(member_id=new["id"])
    await until(lambda: rig.history.get(turn["id"]).status == "done")
    [saved] = await rig.turns(member_id=new["id"])
    assert saved["text"] == "Hi, I'm Mia, your new colleague." and [item["state"] for item in saved["owner_questions"]] == ["asked"]
    assert len(client.chat_calls) == 2
    sent_back = [m["content"] for m in client.chat_calls[1]["messages"] if m["role"] == "tool"]
    assert len(sent_back) == 1 and "send_message" in sent_back[0]


async def test_the_greeting_and_the_ordinary_question_use_separate_tools_in_one_call(chain, client):
    rig = chain
    new, turn = await greet(rig, client, line="Hi, I'm Mia, your new colleague.")
    assert (turn["status"], turn["text"], len(client.chat_calls)) == ("done", "Hi, I'm Mia, your new colleague.", 1)
    [question] = turn["owner_questions"]
    assert question["state"] == "asked" and question["options"] == FIRST_CARD["options"] and "words" not in question
    schema = client.chat_calls[0]["tools"][0]["function"]["parameters"]
    assert schema == DEFINITIONS["ask_owner"]["parameters"] and "words" not in DEFINITIONS["ask_owner"]["parameters"]["properties"]


async def test_a_card_without_the_members_words_is_a_failed_greeting_that_is_written_again(chain, client):
    rig = chain
    client.chats += [chat("", ("ask_owner", FIRST_CARD)) for _ in range(3)]
    new = (await rig.call("members.create", {"name": "Mia", "greet": True}))["member"]
    [turn] = await rig.turns(member_id=new["id"])
    await until(lambda: rig.history.get(turn["id"]).status == "error")
    assert len(client.chat_calls) == 3
    assert not rig.background.service.owner_questions.for_turn(turn["id"])
    assert rig.conn.execute("SELECT count(*) FROM worker_tasks WHERE state='waiting'").fetchone()[0] == 0
    client.chats.append(chat("", send("Hi again, I'm Mia."), ("ask_owner", FIRST_CARD)))
    retry = await rig.call("members.greet", {"id": new["id"]})
    await until(lambda: rig.history.get(retry["turn_id"]).status == "done")
    [saved] = await rig.turns(member_id=new["id"])
    assert saved["id"] == retry["turn_id"] and saved["text"] == "Hi again, I'm Mia." and saved["owner_questions"][0]["state"] == "asked"


async def test_a_greeting_that_failed_is_written_again_with_its_card(chain, client):
    rig = chain
    client.chats.append(RuntimeError("synthetic brain failure"))
    new = (await rig.call("members.create", {"name": "Mia", "greet": True}))["member"]
    [turn] = await rig.turns(member_id=new["id"])
    await until(lambda: rig.history.get(turn["id"]).status == "error")
    client.chats.append(chat("", send("I'm Mia."), ("ask_owner", FIRST_CARD)))
    retry = await rig.call("members.greet", {"id": new["id"]})
    await until(lambda: rig.history.get(retry["turn_id"]).status == "done")
    [saved] = await rig.turns(member_id=new["id"])
    assert saved["text"] == "I'm Mia." and [item["state"] for item in saved["owner_questions"]] == ["asked"]


async def test_a_model_that_only_writes_a_line_still_greets(chain, client):
    rig = chain
    client.chats.append(chat("Hi, I'm Mia."))
    new = (await rig.call("members.create", {"name": "Mia", "greet": True}))["member"]
    [turn] = await rig.turns(member_id=new["id"])
    await until(lambda: rig.history.get(turn["id"]).status == "done")
    saved = rig.history.get(turn["id"])
    assert saved.text == "Hi, I'm Mia." and not rig.background.service.owner_questions.for_turn(turn["id"])


async def test_what_is_known_goes_into_the_greeting_for_the_options(chain, client):
    rig = chain
    rig.team.members.store.create_member(name="Calendar", role="Manage appointments")
    rig.team.members._connections = lambda: [{"name": "Gmail", "enabled": True, "state": "ready"},
                                             {"name": "Offline", "enabled": True, "state": "unreadable"}]
    rig.settings.set("owner_about", "I run the Filia project")
    await greet(rig, client)
    system = client.chat_calls[0]["messages"][0]["content"]
    for known in ("Manage appointments", "Gmail", "Filia"):
        assert known in system
    assert "Offline" not in system
    assert "gaps in other members' roles" in system and "mail, schedule and reminders, research, documents" in system


async def test_a_cli_brain_greets_with_its_line_and_the_one_card(chain, monkeypatch):
    rig = chain
    seen = {}

    async def run(driver, **kwargs):
        seen["system"], seen["no_tools"] = kwargs["system"], kwargs["no_tools"]
        assert await kwargs["permission"]({"method": "synthetic_action"}) == "deny"
        async with httpx.AsyncClient(headers={"Authorization": "Bearer " + kwargs["token"]}, trust_env=False) as http:
            async def rpc(method, params):
                reply = (await http.post(kwargs["endpoint"], json={"jsonrpc": "2.0", "id": method, "method": method, "params": params})).json()
                return reply.get("result") or {"isError": True, **reply}
            seen["tools"] = [tool["name"] for tool in (await rpc("tools/list", {}))["tools"]]
            seen["other"] = await rpc("tools/call", {"name": "local_time", "arguments": {}})
            yield Event("session", "synthetic-greeting-session")
            line = "Hi, I'm Mia, your new colleague."
            await rpc("tools/call", {"name": "send_message", "arguments": {"message": line}})
            await rpc("tools/call", {"name": "ask_owner", "arguments": FIRST_CARD})

    monkeypatch.setattr(rig.service._cli_brains, "command", lambda name: ["unused-test-boundary"])
    monkeypatch.setattr(rig.service._cli_brains, "available", lambda *args, **kwargs: True)
    monkeypatch.setattr(Driver, "run", run)
    new = (await rig.call("members.create", {"name": "Mia", "greet": True, "model": "cli:codex:test", "ui_language": "en"}))["member"]
    [turn] = await rig.turns(member_id=new["id"])
    await until(lambda: rig.history.get(turn["id"]).status == "done")
    [saved] = await rig.turns(member_id=new["id"])
    assert seen["no_tools"] is True and seen["tools"] == ["ask_owner", "send_message"] and seen["other"]["isError"] is True
    assert saved["text"] == "Hi, I'm Mia, your new colleague." and saved["route"] == "greeting"
    [question] = saved["owner_questions"]
    assert question["state"] == "asked" and question["options"] == FIRST_CARD["options"]
    assert saved["task"]["state"] == "waiting"
    assert not rig.service._cli_loops


CODEX_CARD_FIRST = CODEX_CHAT + '''import json, os, sys, urllib.request
from pathlib import Path
def send(value): print(json.dumps(value), flush=True)
url = json.loads(next(arg for arg in sys.argv if arg.startswith("mcp_servers.raphael.url=")).partition("=")[2])
headers = {"Authorization": "Bearer " + os.environ["RAPHAEL_MCP_TOKEN"], "Content-Type": "application/json"}
def ask():
    send({"method": "item/started", "params": {"item": {"id": "call", "type": "mcpToolCall", "server": "raphael", "tool": "ask_owner"}}})
    packet = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "ask_owner", "arguments": CARD}}
    request = urllib.request.Request(url, data=json.dumps(packet).encode(), headers=headers)
    return json.load(urllib.request.urlopen(request, timeout=30))["result"]
for line in sys.stdin:
    msg = json.loads(line)
    method = msg.get("method")
    if method in ("initialize", "account/login/start"):
        send({"jsonrpc": "2.0", "id": msg["id"], "result": {}})
    elif method == "thread/start":
        send({"jsonrpc": "2.0", "id": msg["id"], "result": {"thread": {"id": "greeting-thread"}}})
    elif method == "turn/start":
        send({"jsonrpc": "2.0", "id": msg["id"], "result": {"turn": {"id": "turn"}}})
        send({"method": "turn/started", "params": {"turn": {"id": "turn"}}})
        first = ask()
        Path(RECORD).write_text(json.dumps(first), encoding="utf-8")
        if first["isError"]:
            chat_message("greeting-thread", "Hi, I'm Mia, your new colleague.")
            if AGAIN:
                ask()
        send({"method": "turn/completed", "params": {"turn": {"status": "completed"}}})
        break
'''


@pytest.mark.parametrize("again", [True, False])
async def test_a_codex_that_calls_the_card_before_any_words_still_greets(chain, tmp_path, again):
    rig = chain
    record = tmp_path / "first-call.json"
    fake_brain(rig, tmp_path, CODEX_CARD_FIRST.replace("CARD", repr(FIRST_CARD)).replace("RECORD", repr(str(record))).replace("AGAIN", repr(again)), name="codex")
    new = (await rig.call("members.create", {"name": "Mia", "greet": True, "model": "cli:codex:test", "ui_language": "en"}))["member"]
    [turn] = await rig.turns(member_id=new["id"])
    await until(lambda: rig.history.get(turn["id"]).status != "running", timeout=30)
    [saved] = await rig.turns(member_id=new["id"])
    assert saved["status"] == "done" and saved["text"] == "Hi, I'm Mia, your new colleague."
    assert "send_message" in json.loads(record.read_text(encoding="utf-8"))["content"][0]["text"]
    if again:
        [question] = saved["owner_questions"]
        assert question["state"] == "asked" and question["options"] == FIRST_CARD["options"] and saved["task"]["state"] == "waiting"
    else:
        assert not saved.get("owner_questions")
    assert not rig.service._cli_loops


async def test_a_cli_member_goes_through_the_same_steps(chain, monkeypatch):
    rig = chain
    runs = []

    async def run(driver, **kwargs):
        runs.append(kwargs)
        async with httpx.AsyncClient(headers={"Authorization": "Bearer " + kwargs["token"]}, trust_env=False) as http:
            async def rpc(method, params):
                reply = (await http.post(kwargs["endpoint"], json={"jsonrpc": "2.0", "id": method, "method": method, "params": params})).json()
                return reply.get("result") or {"isError": True, **reply}
            yield Event("session", f"synthetic-session-{len(runs)}")
            if len(runs) == 1:
                await rpc("tools/call", {"name": "send_message", "arguments": {"message": "Hi, I'm Mia, your new colleague."}})
                await rpc("tools/call", {"name": "ask_owner", "arguments": FIRST_CARD})
            else:
                assert "set_my_job" in [tool["name"] for tool in (await rpc("tools/list", {}))["tools"]]
                saved = await rpc("tools/call", {"name": "set_my_job", "arguments": {"role": "Inbox colleague", "instructions": "Answer my mail daily"}})
                assert saved["isError"] is False
                await rpc("tools/call", {"name": "send_message", "arguments": {"message": "Got it, I keep your inbox answered."}})
                await rpc("tools/call", {"name": "ask_owner", "arguments": TASK_CARD})

    monkeypatch.setattr(rig.service._cli_brains, "command", lambda name: ["unused-test-boundary"])
    monkeypatch.setattr(rig.service._cli_brains, "available", lambda *args, **kwargs: True)
    monkeypatch.setattr(Driver, "run", run)
    new = (await rig.call("members.create", {"name": "Mia", "greet": True, "model": "cli:codex:test", "ui_language": "en"}))["member"]
    [turn] = await rig.turns(member_id=new["id"])
    await until(lambda: rig.history.get(turn["id"]).status == "done")
    [first] = (await rig.turns(member_id=new["id"]))[0]["owner_questions"]
    await answer(rig, first, ANSWER)
    step = await setup_turn(rig, new["id"])
    await until(lambda: rig.history.get(step["id"]).status == "done")
    step = step_view(await rig.turns(member_id=new["id"]), step["id"])
    assert rig.team.members.store.member(new["id"]).role == "Inbox colleague"
    assert "<new_member_setup>" in runs[1]["user"] and FIRST_CARD["question"] in runs[1]["user"] and not runs[1].get("no_tools")
    assert [item["text"] for item in step["messages"] if item["kind"] == "reply"] == ["Got it, I keep your inbox answered."]
    assert any(item["kind"] == "event" and json.loads(item["text"]) == {"type": "job_set", "name": "Inbox colleague"} for item in step["messages"])
    [second] = step["owner_questions"]
    assert second["state"] == "asked" and second["question"] == TASK_CARD["question"]
    assert not rig.service._cli_loops


@pytest.mark.parametrize("brain", ["claude", "codex"])
async def test_words_typed_under_a_cli_members_first_card_answer_it(chain, monkeypatch, brain):
    rig = chain
    runs = []

    async def run(driver, **kwargs):
        runs.append(kwargs)
        async with httpx.AsyncClient(headers={"Authorization": "Bearer " + kwargs["token"]}, trust_env=False) as http:
            async def rpc(method, params):
                reply = (await http.post(kwargs["endpoint"], json={"jsonrpc": "2.0", "id": method, "method": method, "params": params})).json()
                return reply.get("result") or {"isError": True, **reply}
            yield Event("session", f"synthetic-session-{len(runs)}")
            if len(runs) == 1:
                await rpc("tools/call", {"name": "send_message", "arguments": {"message": "Hi, I'm Mia, your new colleague."}})
                await rpc("tools/call", {"name": "ask_owner", "arguments": FIRST_CARD})
            else:
                await rpc("tools/call", {"name": "send_message", "arguments": {"message": "Got it, mail first."}})
                await rpc("tools/call", {"name": "ask_owner", "arguments": TASK_CARD})

    monkeypatch.setattr(rig.service._cli_brains, "command", lambda name: ["unused-test-boundary"])
    monkeypatch.setattr(rig.service._cli_brains, "available", lambda *args, **kwargs: True)
    monkeypatch.setattr(Driver, "run", run)
    new = (await rig.call("members.create", {"name": "Mia", "greet": True, "model": f"cli:{brain}:test", "ui_language": "en"}))["member"]
    [turn] = await rig.turns(member_id=new["id"])
    await until(lambda: rig.history.get(turn["id"]).status == "done")
    result = await say(rig, ANSWER, new["id"])
    assert result["steered"] is True
    first = next(item for item in await rig.turns(member_id=new["id"]) if item["id"] == turn["id"])
    assert [(q["state"], q["result"]["answer"], q["result"]["by"]) for q in first["owner_questions"]] == [("answered", ANSWER, "message")]
    step = await setup_turn(rig, new["id"], count=3)
    await until(lambda: rig.history.get(step["id"]).status == "done")
    assert step["setup"] is True and step["question"] == ANSWER and FIRST_CARD["question"] in runs[1]["user"]
    assert [q["question"] for q in rig.background.service.owner_questions.pending()] == [TASK_CARD["question"]]


async def test_the_answer_starts_a_turn_that_saves_the_job_says_so_and_asks_the_first_task(chain, client):
    rig = chain
    new, turn = await greet(rig, client)
    [question] = turn["owner_questions"]
    client.chats += [chat("", ("set_my_job", {"role": "Inbox colleague", "instructions": "Keep my inbox answered every day"})),
                     chat("", send("Got it, I keep your inbox answered."), ("ask_owner", TASK_CARD))]
    await answer(rig, question, ANSWER)
    step = await setup_turn(rig, new["id"])
    await until(lambda: rig.history.get(step["id"]).status == "done")
    step = next(item for item in await rig.turns(member_id=new["id"]) if item["id"] == step["id"])
    saved = rig.team.members.store.member(new["id"])
    assert (saved.role, saved.instructions) == ("Inbox colleague", "Keep my inbox answered every day")
    events = [json.loads(item["text"]) for item in step["messages"] if item["kind"] == "event" and item["text"].startswith("{")]
    assert {"type": "job_set", "name": "Inbox colleague"} in events
    assert [item["text"] for item in step["messages"] if item["kind"] == "reply"] == ["Got it, I keep your inbox answered."]
    [second] = step["owner_questions"]
    assert (second["state"], second["question"], second["options"]) == ("asked", TASK_CARD["question"], TASK_CARD["options"])
    first = next(item for item in await rig.turns(member_id=new["id"]) if item["id"] == turn["id"])
    assert [(q["state"], q["result"]["answer"]) for q in first["owner_questions"]] == [("answered", ANSWER)]
    assert first["task"]["state"] == "done" and first["text"] == "Hi, I'm Mia, your new colleague."
    assert step["setup"] is True and step["question"] == ANSWER
    call = client.chat_calls[1]
    assert "set_my_job" in offered(call) and "have no job yet" in call["messages"][0]["content"]
    told = call["messages"][-1]["content"]
    assert "<new_member_setup>" in told and FIRST_CARD["question"] in told and "<new_member_step>" not in told
    assert "ask_owner" in offered(call)
    assert [item["id"] for item in (await rig.call("agent.history.list", {"member_id": new["id"]}))["pending_questions"]] == [second["id"]]


async def test_the_first_task_answer_starts_that_task(chain, client):
    rig = chain
    new, turn = await greet(rig, client)
    client.chats += [chat("", ("set_my_job", {"role": "Inbox colleague", "instructions": "Keep my inbox answered"})),
                     chat("", send("Inbox it is."), ("ask_owner", TASK_CARD))]
    await answer(rig, turn["owner_questions"][0], ANSWER)
    step = await setup_turn(rig, new["id"])
    await until(lambda: rig.history.get(step["id"]).status == "done")
    [second] = next(item for item in await rig.turns(member_id=new["id"]) if item["id"] == step["id"])["owner_questions"]
    rig.background.client.replies = [report("Sorted today's mail.")]
    await answer(rig, second, "Sort today's mail")
    await until(lambda: rig.background.task(second["task_id"]).state in ("done", "failed", "limit"))
    assert rig.background.task(second["task_id"]).state == "done"
    assert "Sort today's mail" in rig.background.client.chat_calls[-1]["messages"][-1]["content"]
    turns = await rig.turns(member_id=new["id"])
    assert len(turns) == 2


async def test_a_clear_job_and_task_in_the_answer_collapse_the_steps(chain, client):
    rig = chain
    new, turn = await greet(rig, client)
    client.chats += [chat("", ("set_my_job", {"role": "Inbox colleague", "instructions": "Answer my mail daily"})),
                     chat("Your job is the inbox; I'm sorting today's mail now.")]
    await answer(rig, turn["owner_questions"][0], "Answer my mail every day, start with today's inbox")
    step = await setup_turn(rig, new["id"])
    await until(lambda: rig.history.get(step["id"]).status == "done")
    step = next(item for item in await rig.turns(member_id=new["id"]) if item["id"] == step["id"])
    assert not step.get("owner_questions") and step["text"] == "Your job is the inbox; I'm sorting today's mail now."
    assert rig.team.members.store.member(new["id"]).role == "Inbox colleague"
    assert "clear job and a clear first task" in client.chat_calls[1]["messages"][-1]["content"]


async def test_a_member_made_with_a_job_only_answers_its_card(chain, client):
    rig = chain
    new, turn = await greet(rig, client, role="Researcher", instructions="Find clear answers")
    client.chats += [chat("Starting with the market report.")]
    await answer(rig, turn["owner_questions"][0], "Research the market")
    step = await setup_turn(rig, new["id"])
    await until(lambda: rig.history.get(step["id"]).status == "done")
    call = client.chat_calls[1]
    assert "set_my_job" not in offered(call) and "have no job yet" not in call["messages"][0]["content"]
    told = call["messages"][-1]["content"]
    assert "<new_member_setup>" in told and "act on it" in told and "Research the market" in told
    assert rig.team.members.store.member(new["id"]).role == "Researcher"


async def test_a_one_off_answer_saves_nothing_and_is_just_answered(chain, client):
    rig = chain
    new, turn = await greet(rig, client)
    client.chats.append(chat("It is ten past four."))
    await answer(rig, turn["owner_questions"][0], "What time is it?")
    step = await setup_turn(rig, new["id"])
    await until(lambda: rig.history.get(step["id"]).status == "done")
    assert not rig.team.members.store.member(new["id"]).role
    assert not step_view(await rig.turns(member_id=new["id"]), step["id"]).get("owner_questions")


async def test_words_typed_under_the_first_card_answer_it_and_a_question_is_just_answered(chain, client):
    rig = chain
    new, turn = await greet(rig, client)
    client.chats.append(chat("I can sort mail, plan your day or look things up."))
    result = await say(rig, "What can you do?", new["id"])
    assert result["steered"] is True
    step = await setup_turn(rig, new["id"], count=3)
    await until(lambda: rig.history.get(step["id"]).status == "done")
    first = next(item for item in await rig.turns(member_id=new["id"]) if item["id"] == turn["id"])
    assert [(q["state"], q["result"]["by"]) for q in first["owner_questions"]] == [("answered", "message")] and first["task"]["state"] == "done"
    step = step_view(await rig.turns(member_id=new["id"]), step["id"])
    assert step["question"] == "What can you do?" and step["text"] == "I can sort mail, plan your day or look things up."
    assert not rig.team.members.store.member(new["id"]).role and not step.get("owner_questions")
    assert not rig.background.service.owner_questions.pending()
    with pytest.raises(RpcError) as caught:
        await rig.call("members.greet", {"id": new["id"]})
    assert caught.value.code == INVALID_PARAMS


async def test_a_skipped_first_card_ends_the_set_up_and_several_choices_are_one_answer(chain, client):
    rig = chain
    new, turn = await greet(rig, client, card={**FIRST_CARD, "skip": True, "multiple": True})
    [question] = turn["owner_questions"]
    calls = len(client.chat_calls)
    await rig.background.rpc.call("owner_questions.answer", {"id": question["id"], "skip": True})
    await asyncio.sleep(0.1)
    [first] = await rig.turns(member_id=new["id"])
    assert first["task"]["state"] == "done" and len(client.chat_calls) == calls and not rig.team.members.store.member(new["id"]).role
    other, again = await greet(rig, client, name="Noa", card={**FIRST_CARD, "multiple": True})
    client.chats += [chat("Both noted.")]
    await answer(rig, again["owner_questions"][0], ["Mail", "Research"])
    step = await setup_turn(rig, other["id"])
    await until(lambda: rig.history.get(step["id"]).status == "done")
    assert step_view(await rig.turns(member_id=other["id"]), step["id"])["question"] == "Mail; Research"


async def test_closing_the_card_ends_the_set_up_quietly(chain, client):
    rig = chain
    new, turn = await greet(rig, client)
    calls = len(client.chat_calls)
    await answer(rig, turn["owner_questions"][0], None)
    await asyncio.sleep(0.1)
    [first] = await rig.turns(member_id=new["id"])
    assert [q["state"] for q in first["owner_questions"]] == ["cancelled"]
    assert first["task"]["state"] == "done" and first["text"] == "Hi, I'm Mia, your new colleague."
    assert len(client.chat_calls) == calls and not rig.team.members.store.member(new["id"]).role
    assert not rig.background.service.owner_questions.pending()


@pytest.mark.parametrize("request_text,name", [
    ("Call yourself Jia and answer my mail daily", "Jia"),
    ("call yourself jarvis", "Jarvis"),
    ("請叫自己 jarvis，幫我處理信箱", "Jarvis"),
])
async def test_a_new_name_given_in_the_answer_is_taken_with_the_rename_path_and_a_line(chain, client, request_text, name):
    rig = chain
    rig.settings.set("action_mode", "bypass")
    new, turn = await greet(rig, client)
    client.chats += [chat("", use("member_update", {"id": new["id"], "name": name})),
                     chat("", ("set_my_job", {"role": "Inbox colleague", "instructions": "Answer my mail daily"})),
                     chat("", send(f"{name} here, the inbox is mine."), ("ask_owner", TASK_CARD))]
    await answer(rig, turn["owner_questions"][0], request_text)
    step = await setup_turn(rig, new["id"])
    await until(lambda: rig.history.get(step["id"]).status == "done")
    step = next(item for item in await rig.turns(member_id=new["id"]) if item["id"] == step["id"])
    assert rig.team.members.store.member(new["id"]).name == name
    lines = [json.loads(item["text"]) for item in step["messages"] if item["kind"] == "event" and item["text"].startswith("{")]
    assert {"type": "renamed", "name": name, "text": "Renamed to " + name} in lines


async def test_a_setup_rename_waits_for_manual_approval(chain, client):
    rig = chain
    rig.settings.set("action_mode", "ask")
    new, turn = await greet(rig, client)
    client.chats += [chat("", use("member_update", {"id": new["id"], "name": "Jarvis"})),
                     live_said("Ready for review."), live_said("My name is now Jarvis.")]
    await answer(rig, turn["owner_questions"][0], "call yourself jarvis")
    step = await setup_turn(rig, new["id"])
    await until(lambda: rig.history.get(step["id"]).status != "running")
    assert rig.history.get(step["id"]).status == "confirm"
    assert rig.team.members.store.member(new["id"]).name == "Mia"
    [identifier] = rig.service._followups
    await rig.confirm(identifier)
    assert rig.team.members.store.member(new["id"]).name == "Jarvis"


async def test_a_set_up_turn_that_needs_a_yes_asks_the_app_and_later_ones_go_to_whoever_said_yes(chain, client, plugins, calls):
    rig = chain
    await plugins.connect(note="T2")
    rig.settings.set("action_mode", "ask")
    told = []
    rig.service._notify = lambda method, params: told.append(params) if method == "agent.asked" else None
    new, turn = await greet(rig, client)
    client.chats += [chat("I will save it.", use("Notes__note", {"text": "first"})),
                     chat("And this one.", use("Notes__note", {"text": "second"})), chat("Saved both.")]
    await answer(rig, turn["owner_questions"][0], "Save two notes")
    step = await setup_turn(rig, new["id"])
    await until(lambda: told)
    [asked] = told
    assert (asked["status"], asked["turn_id"], asked["session_id"], asked["member_id"], asked["conversation_id"]) == (
        "confirm", step["id"], step["session_id"], new["id"], rig.service.conversations.main(new["id"]))
    card = rig.service._confirmation_cards.get(asked["confirm"]["id"])
    assert (card.turn_id, card.state) == (step["id"], "pending")
    second = await rig.confirm(asked["confirm"]["id"])
    assert second["status"] == "confirm" and second["turn_id"] == step["id"]
    done = await rig.confirm(second["confirm"]["id"])
    assert done["status"] == "done" and len(calls) == 2 and len(told) == 1


async def test_setup_instructs_the_member_to_keep_its_name_without_a_new_one(chain, client):
    rig = chain
    rig.settings.set("action_mode", "bypass")
    new, turn = await greet(rig, client)
    client.chats += [chat("", ("set_my_job", {"role": "Inbox colleague", "instructions": "Answer my mail daily"})),
                     chat("", send("Staying Mia."), ("ask_owner", TASK_CARD))]
    await answer(rig, turn["owner_questions"][0], "Answer my mail daily")
    step = await setup_turn(rig, new["id"])
    await until(lambda: rig.history.get(step["id"]).status == "done")
    assert rig.team.members.store.member(new["id"]).name == "Mia"
    assert "Your name stays as it is unless the answer gives you a new one" in client.chat_calls[1]["messages"][-1]["content"]
    from raphael_core.agent.team_admin import LEADERSHIP
    assert all(LEADERSHIP not in message["content"] for message in client.chat_calls[1]["messages"])


async def test_a_missing_app_is_asked_once_and_then_the_first_task(chain, client, tmp_path):
    from test_connect_cards import Rig as Connectors, GoogleFixture
    rig = chain
    rig.settings.set("action_mode", "bypass")
    connectors = Connectors(tmp_path, rig.conn, GoogleFixture("setup-chain"))
    await connectors.configure()
    rig.service._cards = connectors.cards
    connectors.cards.resume = rig.service.resume_turn
    try:
        new, turn = await greet(rig, client)
        client.chats += [chat("", ("set_my_job", {"role": "Inbox colleague", "instructions": "Answer my mail daily"})),
                         chat("", ("find_app", {"query": "gmail"})),
                         chat("Mail needs your Gmail.", ("connect_app", {"app": "gmail"}))]
        await answer(rig, turn["owner_questions"][0], "Answer my mail daily")
        step = await setup_turn(rig, new["id"])
        await until(lambda: rig.history.get(step["id"]).status != "running" and rig.history.get(step["id"]).text)
        step = next(item for item in await rig.turns(member_id=new["id"]) if item["id"] == step["id"])
        [shown] = step["connectors"]
        assert shown["app"] == "gmail" and shown["state"] == "pending" and step["setup"] is True
        assert not step.get("owner_questions")
        client.chats += [chat("", send("The mail is connected."), ("ask_owner", TASK_CARD))]
        await connectors.connect(connectors.cards.store.get(shown["id"]))
        await until(lambda: any(item.source == "connector" for item in rig.history.list(member_id=new["id"])))
        resumed = next(item for item in rig.history.list(member_id=new["id"]) if item.source == "connector")
        await until(lambda: rig.history.get(resumed.id).status != "running")
        told = client.chat_calls[-1]["messages"][-1]["content"]
        assert "<new_member_setup>" in told and "has connected the app you asked for" in told
        [card] = next(item for item in await rig.turns(member_id=new["id"]) if item["id"] == resumed.id)["owner_questions"]
        assert card["question"] == TASK_CARD["question"] and card["state"] == "asked"
    finally:
        await connectors.cards.aclose()


async def test_a_restart_keeps_the_card_and_the_chain_goes_on_from_the_answer(chain, client, conn, plugins):
    rig = chain
    new, turn = await greet(rig, client)
    [question] = turn["owner_questions"]
    background = BackgroundRig(conn, plugins)
    restarted = Rig(conn, client, FakeActions(), team=rig.team.members, memory=rig.team.memory, background=background.service,
                    plugins=plugins.hub, gate=background.gate)
    try:
        background.service.use_team(rig.team.members, restarted.service.team_tool)
        background.service.use_owner_tools(restarted.service.background_owner_tool)
        restarted.service.start()
        assert background.task(question["task_id"]).state == "waiting"
        pending = (await restarted.call("agent.history.list", {"member_id": new["id"]}))["pending_questions"]
        assert [item["id"] for item in pending] == [question["id"]] and not client.chat_calls[1:]
        client.chats += [chat("", ("set_my_job", {"role": "Inbox colleague", "instructions": "Answer my mail daily"})),
                         chat("", send("On it."), ("ask_owner", TASK_CARD))]
        await background.rpc.call("owner_questions.answer", {"id": question["id"], "answer": ANSWER})
        step = await setup_turn(restarted, new["id"])
        await until(lambda: restarted.history.get(step["id"]).status == "done")
        assert background.task(question["task_id"]).state == "done"
        assert rig.team.members.store.member(new["id"]).role == "Inbox colleague"
        [second] = step_view(await restarted.turns(member_id=new["id"]), step["id"])["owner_questions"]
        assert second["question"] == TASK_CARD["question"] and second["state"] == "asked"
    finally:
        await restarted.aclose()
        await background.close()


async def test_an_answer_given_while_the_member_is_out_in_a_task_is_carried_on_once_it_is_back(chain, client):
    rig = chain
    new, turn = await greet(rig, client)
    [question] = turn["owner_questions"]
    service, reached, go = rig.background.service, asyncio.Event(), asyncio.Event()

    async def at_work(**_kwargs):
        reached.set()
        await go.wait()
        return report("Three lists collected.")

    rig.background.client.replies = [at_work]
    step = service.submit(
        session_id="proactive:1:1:1:0", text="Collect the sample lists", language="en", model="fake/model", member_id=new["id"],
        prepare_routine_turn=lambda: rig.history.add(
            session_id="proactive:1:1:1:0", question="Collect the sample lists", route="routine", prefix="", text="",
            status="running", source="routine", member_id=0, peer_id=new["id"],
            conversation_id=rig.service.conversations.main(0), in_transaction=True))
    await asyncio.wait_for(reached.wait(), 30)
    client.chats += [chat("", ("set_my_job", {"role": "Inbox colleague", "instructions": "Answer my mail daily"})),
                     chat("", send("On it."), ("ask_owner", TASK_CARD))]
    await answer(rig, question, ANSWER)
    await asyncio.sleep(0.1)
    assert service.out(new["id"]) and len(await rig.turns(member_id=new["id"])) == 1 and len(client.chat_calls) == 1
    assert rig.background.task(question["task_id"]).state == "waiting"
    go.set()
    setup = await setup_turn(rig, new["id"])
    await until(lambda: rig.history.get(setup["id"]).status == "done")
    assert rig.background.task(step).state == "done" and rig.background.task(question["task_id"]).state == "done"
    assert rig.team.members.store.member(new["id"]).role == "Inbox colleague"


async def test_an_answer_given_before_the_agent_took_over_is_carried_on_when_it_does(chain, client):
    rig = chain
    new, turn = await greet(rig, client)
    [question] = turn["owner_questions"]
    service = rig.background.service
    service._setup = None
    await answer(rig, question, ANSWER)
    assert rig.background.task(question["task_id"]).state == "waiting" and len(client.chat_calls) == 1
    client.chats += [chat("", ("set_my_job", {"role": "Inbox colleague", "instructions": "Answer my mail daily"})),
                     chat("", send("On it."), ("ask_owner", TASK_CARD))]
    service.use_setup(rig.service.begin_setup)
    service.recover_owner_waits()
    step = await setup_turn(rig, new["id"])
    await until(lambda: rig.history.get(step["id"]).status == "done")
    assert rig.team.members.store.member(new["id"]).role == "Inbox colleague"
    assert rig.background.task(question["task_id"]).state == "done"
    service.recover_owner_waits()
    assert len(client.chat_calls) == 3


def test_the_question_tool_says_when_to_ask_in_the_words_of_the_rule():
    from raphael_core.agent.harness_tools import DEFINITIONS
    text = DEFINITIONS["ask_owner"]["description"]
    assert "fits two to four choices" in text and "decide the rest yourself" in text and "never ask what the app or you can find out" in text
    assert "One card at a time" in text and "Prefer deciding routine details" not in text


async def test_the_exchange_and_task_of_each_handoff_count_as_one_finished_job(chain, client):
    from datetime import timezone

    from background.test_handoff import WRITTEN_REPORT, args
    from raphael_core.agent.speaker import RAPHAEL
    from raphael_core.home_digest import _ended
    from raphael_core.members import team_work

    background = chain.background
    background.wall.now = chain.wall.now
    new, welcome = await greet(chain, client, name="Writer", role="Editor")
    [pending] = welcome["owner_questions"]
    member = chain.team.members.store.member(new["id"])
    roster = {"groups": [], "members": [{"id": 0, "name": "Lead", "role": "Lead", "group_id": None},
                                        {"id": member.id, "name": member.name, "role": "Editor", "group_id": None}]}

    def snapshot():
        result = team_work.read(chain.conn, roster, timezone.utc, background.wall.now + 100, member_id=member.id, days=2)
        return result["members"][0]

    before = snapshot()
    expected = set()
    for count in (1, 2):
        source = chain.seed("Check the figures", "", status="running")
        background.client.replies = [report(WRITTEN_REPORT + "\n<handback>Figures checked.</handback>")]
        accepted = background.service.handoff(RAPHAEL, args(member, request="Check the figures", stage_id=f"figures-{count}"),
                                              source_turn_id=source, language="en")
        task = accepted.data["task_id"]
        await until(lambda: background.task(task).state == "done" and task not in background.service._active, timeout=10)
        done = background.task(task)
        assert done.state == "done" and len(background.client.chat_calls) == count
        assert chain.conn.execute("SELECT COUNT(*) FROM task_outbox WHERE task_id=? AND type='result'"
                                  " AND disposition='delivered'", (task,)).fetchone()[0] == 1
        expected.add(done.turn_id)
        rows = [row for row in _ended(chain.conn, 0, background.wall.now + 101) if row["member_id"] == member.id]
        assert {row["turn_id"] for row in rows} == expected and len(rows) == count
        after = snapshot()
        assert after["finished"]["count"] == before["finished"]["count"] + count
        assert [edge["count"] for edge in after["received_from"]] == [count]
        assert background.service.owner_questions.get(pending["id"])["state"] == "asked"
