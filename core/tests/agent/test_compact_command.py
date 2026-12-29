import asyncio
import json
from types import SimpleNamespace

import pytest

from harness_kit import cli_send

from raphael_core.agent.cli import compact as compacting
from raphael_core.agent.cli import loop as loop_module
from raphael_core.agent.cli.drivers import Event
from raphael_core.agent.history import is_readable
from raphael_core.agent.policy import CONFIRM_TIMEOUT_S, Action, Tier
from raphael_core.agent.public_events import COMPACTED_EVENT, NOTHING_COMPACTED_EVENT
from raphael_core.brain.openrouter import Completion
from raphael_core.brain.secrets import MemoryKeyStore
from raphael_core.memory.service import MemoryService

from .test_narration import chat, typed, use
from .test_plugins import plugins, calls  # noqa: F401
from .test_service import make_rig, until  # noqa: F401


def events(rig, turn_id):
    return [item["text"] for item in rig.history.messages([turn_id]).get(turn_id, []) if item["kind"] == "event"]


def compacted(rig, turn_id):
    return [json.loads(text) for text in events(rig, turn_id)]


async def compact(rig, text=" /compact "):
    result = await rig.call("agent.ask", {"session_id": "compact", "text": text, "ui_language": "zh-TW", "source": "app"})
    return rig.history.get(result["turn_id"])


def cli(rig, monkeypatch, model, session):
    rig.settings.set("agent_model", model)
    conversation = rig.service.conversations.main(0)
    rig.service._cli_sessions.put(0, model, session, conversation)
    monkeypatch.setattr(rig.service._cli_brains, "command", lambda name: ["fake"])
    monkeypatch.setattr(rig.service._cli_brains, "available", lambda *args, **kwargs: True)
    return conversation


async def test_compact_on_a_short_conversation_says_there_is_nothing_to_summarize_and_asks_no_model(make_rig):
    rig = make_rig()
    rig.seed("你好", "你好，有什麼事？")
    turn = await compact(rig)
    assert (turn.question, turn.route, turn.status, turn.text, turn.prefix) == (" /compact ", "compact", "done", "", "")
    assert events(rig, turn.id) == [NOTHING_COMPACTED_EVENT]
    assert not is_readable(turn)
    assert rig.client.calls == 0 and rig.spent() == []


async def test_compact_summarizes_the_earlier_conversation_now_and_keeps_the_latest_turns(make_rig):
    rig = make_rig()
    seeded = [rig.seed(f"第 {number} 句", "好。") for number in range(16)]
    rig.client.replies.append(Completion(data={"summary": "Ongoing:\n- 較早的對話"}, model="openai/gpt-6-luna", cost_usd=0.0004,
                                          prompt_tokens=900, completion_tokens=60, latency_ms=800))
    turn = await compact(rig, "/COMPACT")
    summary = rig.service._conversation_of(0).summary()
    assert summary.text == "Ongoing:\n- 較早的對話" and summary.through_turn_id == seeded[5]
    assert "第 2 句" in rig.client.json_calls[0]["user"] and "第 6 句" not in rig.client.json_calls[0]["user"]
    assert compacted(rig, turn.id) == [{"type": "context_compacted"}]
    assert turn.id not in [item.id for item in rig.service._conversation_of(0).context().turns]


async def test_words_beside_compact_are_an_ordinary_message(make_rig):
    rig = make_rig()
    assert not rig.service._compacts(type("Ask", (), {"original_text": None, "text": "/compact now", "attachments": (),
                                                      "nested": False, "source": "app", "side": None})())


async def test_compact_typed_while_the_member_works_waits_for_the_turn_to_end_and_never_reaches_its_model(make_rig, client):
    rig = make_rig()
    started, release = asyncio.Event(), asyncio.Event()

    async def slow(**kwargs):
        started.set()
        await release.wait()
        return chat("Checking", ("local_time", {}))

    client.chats = [slow, chat("Report with shipping")]
    work = asyncio.create_task(typed(rig, "Write the report"))
    await asyncio.wait_for(started.wait(), 2)
    command = await rig.call("agent.ask", {"session_id": "compact", "text": " /compact ", "ui_language": "en", "source": "app"})
    assert command == {"status": "queued", "turn_id": command["turn_id"]}
    assert (await typed(rig, "Include shipping"))["steered"]
    assert rig.history.get(command["turn_id"]).status == "queued"
    release.set()
    assert (await work)["text"] == "Report with shipping"
    await until(lambda: not rig.service._drains)
    assert "Include shipping" in str(client.chat_calls[-1]["messages"])
    assert len(client.chat_calls) == 2 and "/compact" not in str(client.chat_calls)
    turn = rig.history.get(command["turn_id"])
    assert (turn.route, turn.status) == ("compact", "done") and events(rig, turn.id) == [NOTHING_COMPACTED_EVENT]


@pytest.mark.parametrize("source", ["app", "voice"])
@pytest.mark.parametrize("approved", [True, False])
async def test_compact_typed_while_a_card_waits_says_no_to_nothing_and_runs_once_the_turn_ends(make_rig, plugins, calls, client, source, approved):
    await plugins.connect(note="T2")
    rig = make_rig(plugins=plugins.hub)
    rig.settings.set("action_mode", "ask")
    client.chats = [chat("I will save the example.", use("Notes__note", {"text": "example"})), chat("The notebook is up to date.")]
    asked = await rig.call("agent.ask", {"session_id": "note", "text": "Save an example", "ui_language": "en", "source": source})
    card = asked["confirm"]["id"]
    command = await rig.call("agent.ask", {"session_id": "compact", "text": "/compact", "ui_language": "en", "source": "app"})
    await until(lambda: not rig.service._drains)
    assert command["status"] == "queued" and rig.history.get(command["turn_id"]).status == "queued"
    assert rig.service._confirmation_cards.get(card).state == "pending"
    assert rig.history.get(asked["turn_id"]).status == "confirm"
    await rig.call("agent.confirm", {"id": card, "approved": approved})
    await until(lambda: rig.history.get(command["turn_id"]).status == "done")
    assert len(calls) == approved and rig.history.get(asked["turn_id"]).status == ("done" if approved else "denied")
    assert rig.history.get(command["turn_id"]).route == "compact"
    assert "/compact" not in str(client.chat_calls)


def command_waiting_for_a_yes(rig):
    asked = rig.seed("Change the role", "", status="confirm")
    return asked, rig.service._confirmations.open("voice", asked, Action("member_update", {}), Tier.T2, "en")


@pytest.mark.parametrize("end", ["denied", "expired"])
async def test_compact_typed_while_a_command_waits_for_a_yes_runs_once_the_yes_is_settled(make_rig, end):
    rig = make_rig()
    asked, pending = command_waiting_for_a_yes(rig)
    command = await rig.call("agent.ask", {"session_id": "compact", "text": "/compact", "ui_language": "en", "source": "app"})
    await until(lambda: not rig.service._drains)
    assert command["status"] == "queued" and rig.history.get(command["turn_id"]).status == "queued"
    assert rig.history.get(asked).status == "confirm"
    if end == "expired":
        rig.clock.now += CONFIRM_TIMEOUT_S + 1
        await rig.call("agent.history.list", {"limit": 5})
    else:
        await rig.call("agent.confirm", {"id": pending.id, "approved": False})
    await until(lambda: rig.history.get(command["turn_id"]).status == "done")
    assert rig.history.get(command["turn_id"]).route == "compact"
    assert rig.history.get(asked).status == end


async def test_a_message_typed_after_a_waiting_compact_is_not_held_back_by_the_yes_it_waits_for(make_rig, client):
    rig = make_rig()
    asked, _ = command_waiting_for_a_yes(rig)
    client.chats = [chat("It is noon.")]
    command = await rig.call("agent.ask", {"session_id": "compact", "text": "/compact", "ui_language": "en", "source": "app"})
    answer = await typed(rig, "What time is it?")
    assert answer["text"] == "It is noon." and rig.history.get(asked).status == "cancelled"
    await until(lambda: rig.history.get(command["turn_id"]).status == "done")
    assert rig.history.get(command["turn_id"]).read_id > rig.history.get(answer["turn_id"]).read_id


async def test_a_finished_compact_answers_the_app_without_words_to_say(make_rig):
    rig = make_rig()
    result = await rig.call("agent.ask", {"session_id": "compact", "text": "/compact", "ui_language": "en", "source": "app"})
    assert (result["status"], result["text"], result["silent"]) == ("done", "", True)


async def test_compact_waiting_behind_a_file_is_not_handed_to_the_turn_that_starts(make_rig, client):
    from raphael_core.services.attachments import Attachment

    rig = make_rig()
    started, release = asyncio.Event(), asyncio.Event()

    async def slow(**kwargs):
        started.set()
        await release.wait()
        return chat("First done")

    client.chats = [slow, chat("File read"), chat("Never asked")]
    work = asyncio.create_task(typed(rig, "First"))
    await asyncio.wait_for(started.wait(), 2)
    await rig.service.ask("file", "Read this", "en", "app", attachments=[Attachment("sample.txt", "text/plain", b"example")])
    command = await rig.call("agent.ask", {"session_id": "compact", "text": "/compact", "ui_language": "en", "source": "app"})
    release.set()
    await work
    await until(lambda: rig.history.get(command["turn_id"]).status == "done")
    assert rig.history.get(command["turn_id"]).route == "compact"
    assert len(client.chat_calls) == 2 and "/compact" not in str(client.chat_calls)


async def test_compact_answers_no_question_the_member_asked(make_rig):
    rig = make_rig()
    said = []
    rig.service._background = SimpleNamespace(owner_questions=SimpleNamespace(
        close_for_message=lambda **fields: said.append(fields["said"]), for_turns=lambda ids: {}))
    for text in ("/compact", "Monday"):
        rig.service._close_waiting_question(SimpleNamespace(original_text=None, text=text, attachments=[], nested=False, source="app", side=None,
                                                            conversation_id=1, speaker=SimpleNamespace(id=0)))
    assert said == ["Monday"]


async def test_compact_starts_a_cli_whose_summaries_are_not_read_afresh_and_says_so(make_rig, monkeypatch):
    rig = make_rig()
    model = "cli:cursor:gpt-6-sol"
    conversation = cli(rig, monkeypatch, model, "cursor-session")

    async def run(driver, **kwargs):
        raise AssertionError("no CLI is started for a CLI whose own summaries Raphael does not read")
        yield
    monkeypatch.setattr(compacting.Driver, "run", run)
    turn = await compact(rig)
    assert rig.service._cli_sessions.get(0, model, conversation) is None
    assert compacted(rig, turn.id) == [{"type": "context_compacted"}]


async def test_compact_sends_claude_code_its_own_command_in_its_session_and_keeps_the_session(make_rig, monkeypatch):
    rig = make_rig()
    model = "cli:claude:opus"
    conversation = cli(rig, monkeypatch, model, "claude-session")
    sessions = rig.service._cli_sessions
    sessions.put_context(0, model, "claude-session", {"turn": 3, "tokens": 180_000, "estimated_tokens": 190_000}, conversation)
    sent = []

    async def run(driver, **kwargs):
        sent.append({key: kwargs[key] for key in ("user", "session", "compact", "no_tools")})
        yield Event("compacted", data={"trigger": "manual", "pre_tokens": 180_000, "post_tokens": 12_000})
        yield Event("final", "")
    monkeypatch.setattr(compacting.Driver, "run", run)
    turn = await compact(rig)
    assert sent == [{"user": "/compact", "session": "claude-session", "compact": True, "no_tools": True}]
    assert sessions.get(0, model, conversation) == "claude-session"
    assert sessions.get_context(0, model, "claude-session", conversation) == {
        "turn": 3, "tokens": 12_000, "estimated_tokens": 0, "restore_skills": True}
    assert compacted(rig, turn.id) == [{"type": "context_compacted"}]


async def test_codex_summarizes_its_thread_and_its_request_is_counted(make_rig, monkeypatch):
    rig = make_rig()
    model = "cli:codex:gpt-6-sol"
    conversation = cli(rig, monkeypatch, model, "raphael-codex-v1:thread")
    rig.service._cli_sessions.put_context(0, model, "raphael-codex-v1:thread", {"turn": 2, "tokens": 300_000}, conversation)

    async def run(driver, **kwargs):
        yield Event("usage", data={"context_tokens": 300_000, "context_window": 400_000})
        yield Event("usage", data={"request": {"input": 300_000, "output": 4_000}, "context_tokens": 21_000,
                                   "context_window": 400_000})
        yield Event("compacted", data={})
        yield Event("final", "")
    monkeypatch.setattr(compacting.Driver, "run", run)
    turn = await compact(rig)
    assert rig.service._cli_sessions.get(0, model, conversation) == "raphael-codex-v1:thread"
    assert rig.service._cli_sessions.get_context(0, model, "raphael-codex-v1:thread", conversation)["tokens"] == 0
    assert [(call["input"], call["output"]) for call in turn_calls(rig, turn)] == [(300_000, 4_000)]
    assert compacted(rig, turn.id) == [{"type": "context_compacted"}]


def turn_calls(rig, turn):
    return [dict(zip(("input", "output"), row)) for row in rig.conn.execute(
        "SELECT prompt_tokens, completion_tokens FROM spend WHERE turn_id = ?", (turn.id,))]


async def test_a_cli_that_could_not_summarize_its_session_starts_afresh_instead(make_rig, monkeypatch):
    rig = make_rig()
    model = "cli:codex:gpt-6-sol"
    conversation = cli(rig, monkeypatch, model, "raphael-codex-v1:thread")

    async def run(driver, **kwargs):
        yield Event("error", "cli_stopped", {"reason": "CLI process ended before completion"})
    monkeypatch.setattr(compacting.Driver, "run", run)
    turn = await compact(rig)
    assert rig.service._cli_sessions.get(0, model, conversation) is None
    assert compacted(rig, turn.id) == [{"type": "context_compacted"}]


async def test_a_cli_that_cannot_summarize_itself_gets_raphaels_summary_before_its_session_is_reset(make_rig, monkeypatch):
    rig = make_rig()
    seeded = [rig.seed(f"第 {number} 句", "好。") for number in range(16)]
    model = "cli:gemini:fake"
    conversation = cli(rig, monkeypatch, model, "gemini-session")
    rig.service._cli_sessions.put_context(0, model, "gemini-session", {"turn": seeded[-1], "tokens": 9600, "window": 10000}, conversation)
    rig.client.replies.append(Completion(data={"summary": "Ongoing:\n- 較早的對話"}, model="openai/gpt-6-luna", cost_usd=0.0004,
                                          prompt_tokens=900, completion_tokens=60, latency_ms=800))
    calls = []

    class Driver:
        def __init__(self, *args, **kwargs):
            pass

        async def interrupt(self):
            pass

        async def run(self, **kwargs):
            calls.append(kwargs)
            yield Event("session", "fresh-session")
            await cli_send(kwargs, "好的。")
            yield Event("final", "Private.")
    monkeypatch.setattr(loop_module, "Driver", Driver)
    result = await rig.call("agent.ask", {"session_id": "after", "text": "接著做", "ui_language": "zh-TW", "source": "app"})
    lines = rig.history.messages([result["turn_id"]]).get(result["turn_id"], [])
    shown = [item["text"] for item in lines if item["kind"] in ("progress", "event")]
    assert "正在整理對話" in shown[0] and shown[1] == COMPACTED_EVENT
    assert rig.service._conversation_of(0).summary().text == "Ongoing:\n- 較早的對話"
    assert len(calls) == 1 and calls[0]["session"] is None and "較早的對話" in calls[0]["user"]


@pytest.mark.parametrize("route", ["compact", "cli_overflow"])
async def test_forced_folds_summarize_without_background_memory(make_rig, conn, tmp_path, client, monkeypatch, route):
    memory = MemoryService(conn, tmp_path / "memory", client, MemoryKeyStore())
    rig = make_rig(memory=memory)
    rig.settings.set("memory_background", False)
    seeded = [rig.seed(f"Question {n}", "Answer") for n in range(32)]
    summary = "Decisions: the meeting moved"
    answer = Completion(data={"summary": summary}, model="synthetic", cost_usd=0, prompt_tokens=900,
                        completion_tokens=60, latency_ms=800)
    try:
        if route == "compact":
            client.replies.append(answer)
            turn = await compact(rig)
            assert events(rig, turn.id) == [COMPACTED_EVENT]
            assert [call["schema_name"] for call in client.json_calls] == ["raphael_summary"]
        else:
            model = "cli:gemini:fake"
            conversation = cli(rig, monkeypatch, model, "full")
            rig.service._cli_sessions.put_context(0, model, "full", {"turn": seeded[-1], "tokens": 9600, "window": 10000}, conversation)
            calls = []

            async def run(driver, **kwargs):
                calls.append(kwargs)
                if kwargs.get("no_tools"):
                    yield Event("final", json.dumps(answer.data))
                else:
                    yield Event("session", "fresh")
                    await cli_send(kwargs, "Done.")
                    yield Event("final", "Private.")

            monkeypatch.setattr(loop_module.Driver, "run", run)
            await rig.call("agent.ask", {"session_id": "after", "text": "Continue", "ui_language": "en", "source": "app"})
            assert len(calls) == 2 and calls[0]["no_tools"]
            assert "Question 2" in calls[0]["user"] and summary in calls[1]["user"]
            assert calls[1]["session"] is None
        assert memory.conversation.summary().text == summary
        assert memory.conversation.summary().through_turn_id == (seeded[21] if route == "compact" else seeded[22])
        assert memory.reflected_through() == 0
    finally:
        await memory.aclose()
