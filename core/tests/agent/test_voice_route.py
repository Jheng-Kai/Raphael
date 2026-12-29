import asyncio
import json

import httpx
import pytest

from raphael_core.brain.openrouter import OpenRouterError

from .test_narration import chat
from .test_service import make_rig  # noqa: F401


async def test_voice_sees_the_main_conversation(make_rig, client):
    rig = make_rig()
    rig.seed("Earlier example", "The earlier explanation.")
    client.chats.append(chat(json.dumps({"prefix": "Answer", "text": "Here is the pronunciation.", "detail": ""})))
    result = await rig.ask("Read this example", language="en")
    assert result["text"] == "Here is the pronunciation."
    [current, previous] = await rig.turns()
    assert current["status"] == "done" and current["route"] == "answer"
    assert previous["text"] == "The earlier explanation."
    assert "Earlier example" in client.chat_calls[0]["messages"][1]["content"]


@pytest.mark.parametrize("error", [TimeoutError(), OpenRouterError(0, "timeout", "slow")])
async def test_a_voice_model_timeout_uses_the_timeout_phrase(make_rig, client, error, monkeypatch):
    async def no_wait(_):
        pass
    monkeypatch.setattr("raphael_core.agent.narration.asyncio.sleep", no_wait)
    rig = make_rig()
    client.chats.extend([error] * 4)
    result = await rig.ask("Read this example", language="en")
    assert result["text"] == "openai/gpt-6-luna took too long to respond. Try again later."
    [turn] = await rig.turns()
    assert turn["status"] == "error" and turn["route"] == "answer"


@pytest.mark.parametrize("connection", [
    OpenRouterError(0, "network", "unreachable"), ConnectionError("unreachable"),
    httpx.ConnectError("unreachable"),
])
async def test_a_voice_connection_failure_is_retried(make_rig, client, connection, monkeypatch):
    async def no_wait(_):
        pass
    monkeypatch.setattr("raphael_core.agent.narration.asyncio.sleep", no_wait)
    rig = make_rig()
    client.chats.extend([connection] * 4)
    result = await rig.ask("Read this example", language="en")
    assert result["text"] == "openai/gpt-6-luna cannot connect right now. Check your network and try again."
    assert len(client.chat_calls) == 4


async def test_spoken_work_takes_as_long_as_typed_work(make_rig, client, monkeypatch):
    rig = make_rig()
    started, finish = asyncio.Event(), asyncio.Event()

    async def work(**kwargs):
        started.set()
        await finish.wait()
        return chat("Here is an example.")

    client.chats.append(work)
    spoken = asyncio.create_task(rig.ask("Explain this sentence", language="en"))
    await asyncio.wait_for(started.wait(), 2)
    rig.clock.now += 3600
    rig.wall.now += 3600_000
    loop = asyncio.get_running_loop()
    now = loop.time
    monkeypatch.setattr(loop, "time", lambda: now() + 3600)
    await asyncio.sleep(0.01)
    assert not spoken.done()
    finish.set()
    assert (await spoken)["text"] == "Here is an example."


def test_a_failure_names_a_model_as_the_owner_knows_it(make_rig):
    rig = make_rig()
    name = rig.service._model_name
    rig.service._cli_brains._models["codex"] = [{"id": "cli:codex:gpt-6.1-sol", "name": "GPT-6.1-Sol"}]
    assert name("cli:codex:gpt-6.1-sol?effort=high") == "GPT-6.1-Sol"
    assert name("cli:codex:unlisted?effort=high") == "Codex CLI"
    assert name("@chatgpt:gpt-6-sol?effort=low") == "gpt-6-sol"
    assert name("openai/gpt-6-luna") == "openai/gpt-6-luna"


async def test_spoken_questions_use_the_main_conversation_prompt_tools_and_model(make_rig, client):
    from .test_narration import send

    notices = []
    rig = make_rig(notify=lambda method, params: notices.append((method, params)))
    rig.settings.set("agent_model", "openai/gpt-6-luna?effort=high")
    main = rig.service.conversations.main()
    rig.seed("Earlier work", "The project is ready.", conversation_id=main)
    for session, address in (("hotkey", {}), ("composer", {"conversation_id": main})):
        client.chats.extend([chat("", send("Starting."), call_id="open"), chat("", send("Finished."), call_id="close"), chat("Private.")])
        result = await rig.call("agent.ask", {"session_id": session, "text": "Read the project", "ui_language": "en",
                                             "source": "voice", **address})
        assert result["messages"] == ["Starting.", "Finished."]
        turn = rig.history.get(result["turn_id"])
        assert (turn.source, turn.member_id, turn.conversation_id) == ("voice", 0, main)
        assert [p["text"] for m, p in notices if m == "agent.progress" and p["session_id"] == session] == result["messages"]
        payload = json.loads(rig.service._inbox.get(turn.id)["payload_json"])
        assert "quick" not in payload
    one, two = client.chat_calls[::3]
    assert one["tools"] == two["tools"] and any(tool["function"]["name"] == "send_message" for tool in one["tools"])
    assert one["messages"][0] == two["messages"][0]
    assert "Earlier work" in str(one["messages"]) and "Finished." in str(two["messages"])
    assert one["model"] == two["model"] == rig.settings.get("agent_model")
    assert one["reasoning_effort"] == two["reasoning_effort"] == "high"


async def test_a_spoken_command_in_manual_mode_waits_on_the_conversation_card(make_rig, client, conn):
    from .test_local_command_flow import rig_with_command, COMMAND
    from .test_narration import send

    rig, _, host = rig_with_command(make_rig, conn)
    rig.settings.set("action_mode", "ask")
    client.chats.extend([chat("", ("local__local_exec", {"command": COMMAND, "description": "Check the processes"})),
                         chat("", send("Done.")), chat("Private.")])
    asked = await rig.call("agent.ask", {"session_id": "spoken", "text": "Check the processes", "source": "voice", "ui_language": "en"})
    assert asked["confirm"]["timeout_ms"] == 0
    card = rig.service._confirmation_cards.get(asked["confirm"]["id"])
    assert card.conversation_id == rig.service.conversations.main() and card.state == "pending"
    assert not card.context_only and not host.execute.called
    assert (await rig.confirm(card.id))["text"] == "Done."
    host.execute.assert_awaited_once()


async def test_a_queued_spoken_message_from_an_older_version_runs_in_the_main_conversation(make_rig, client):
    rig = make_rig()
    rig.service.activity.turns_allowed.clear()
    received = await rig.call("agent.ask", {"session_id": "old", "text": "Continue", "source": "voice", "ui_language": "en"})
    assert received["status"] == "queued"
    identifier = received["turn_id"]
    rig.service._queued_asks.clear()
    row = rig.service._inbox.get(identifier)
    payload = {**json.loads(row["payload_json"]), "quick": True}
    with rig.conn:
        rig.conn.execute("UPDATE agent_inbox SET payload_json=? WHERE turn_id=?", (json.dumps(payload), identifier))
    client.chats.append(chat("Ready."))
    rig.service.activity.turns_allowed.set()
    await asyncio.gather(*rig.service._drains.values())
    turn = rig.history.get(identifier)
    assert turn.conversation_id == rig.service.conversations.main()
    assert turn.status == "done" and turn.text == "Ready."
    assert client.chat_calls[0]["reasoning_effort"] == "none"


async def test_spoken_history_shows_the_saved_desktop_step_and_handback_after_restart(make_rig, conn):
    from raphael_core.agent.steps import Step
    from raphael_core.computer.handback import HandbackCards

    cards = HandbackCards(conn)
    rig = make_rig(handbacks=cards)
    main = rig.service.conversations.main()
    turn = rig.history.add(session_id="older", question="Check the document", route="operate",
                           prefix="Answer", text="The document is open.", status="done", source="voice",
                           member_id=0, conversation_id=main)
    rig.history.add_steps(turn, [Step("computer", "click", "Browser", "ok", 5)])
    card = cards.store.open(turn_id=turn, member_id=0, conversation_id=main, run_id="previous",
                            reason="sign_in", app="Browser", language="en", note="Sign in here.")
    cards.store.move(card.id, "returning")
    cards.store.move(card.id, "done", note="Sign in here.")
    restarted = make_rig(handbacks=HandbackCards(conn))
    [view] = await restarted.turns(conversation_id=main)
    assert view["route"] == "operate" and view["text"] == "The document is open."
    [step] = view["steps"]
    assert (step["kind"], step["tool"], step["server"], step["outcome"]) == ("computer", "click", "Browser", "ok")
    [handed] = view["computers"]
    assert (handed["state"], handed["app"], handed["note"]) == ("done", "Browser", "Sign in here.")
