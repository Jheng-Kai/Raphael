import json
import asyncio
import sqlite3

import pytest

from harness_kit import cli_send

from raphael_core.agent.conversations import Conversations
from raphael_core.brain.db import connect
from raphael_core.brain.openrouter import ChatTurn
from raphael_core.protocol import INVALID_PARAMS, RpcError
from .test_service import make_rig  # noqa: F401
from .test_narration import chat, send


@pytest.mark.parametrize("effort", ("low", "medium", "high", "none"))
async def test_spoken_api_answers_use_the_effort_of_the_selected_model(make_rig, client, effort):
    rig = make_rig()
    rig.settings.set("agent_model", f"openai/model?effort={effort}")
    client.chats.append(chat("Hello."))
    await rig.ask("Hello")
    assert client.chat_calls[-1]["reasoning_effort"] == effort


def test_an_old_database_keeps_one_main_conversation_for_raphael(tmp_path):
    from raphael_core.brain import db
    path = tmp_path / "v27.db"
    with sqlite3.connect(path) as raw:
        for version in range(1, 28):
            step = db._MIGRATIONS[version]
            step(raw) if callable(step) else raw.executescript(step)
        raw.execute("UPDATE conversations SET title='Formal' WHERE id=1")
    conn = connect(path)
    try:
        store = Conversations(conn)
        assert store.get(1)["title"] == "Formal" and store.get(1)["kind"] == "standard"
        assert [(row["id"], row["kind"]) for row in store.list(0)] == [(1, "standard")]
        assert store.resolve(0) == 1
        assert conn.execute("SELECT COUNT(*) FROM conversations WHERE kind = 'quick'").fetchone()[0] == 0
    finally:
        conn.close()


async def test_a_spoken_question_is_written_to_raphaels_one_conversation_and_reads_what_was_typed_there(make_rig, client):
    notices = []
    rig = make_rig(notify=lambda method, params: notices.append((method, params)))
    main = rig.service.conversations.main()
    rig.seed("typed earlier", "private project", conversation_id=main)
    for n in range(2):
        client.chats.extend([chat("", send("Noon")), chat("Private.")])
        result = await rig.call("agent.ask", {"session_id": f"spoken-{n}", "text": f"question {n}",
            "ui_language": "en", "source": "voice"})
        assert result["status"] == "done"
    assert [t.question for t in rig.history.list(conversation_id=main)] == ["question 1", "question 0", "typed earlier"]
    assert "typed earlier" in json.dumps(client.chat_calls[0]) and "question 0" in json.dumps(client.chat_calls[-1])
    assert not client.json_calls
    progress = [p for m, p in notices if m == "agent.progress"]
    assert len(progress) == 2
    assert progress[0]["text"] == rig.history.messages([result["turn_id"]])[result["turn_id"]][0]["text"]
    assert [(c["id"], c["kind"]) for c in (await rig.call("conversations.list"))["conversations"]] == [(main, "standard")]
    assert rig.conn.execute("SELECT COUNT(*) FROM conversations WHERE kind = 'quick'").fetchone()[0] == 0


async def test_overlay_retains_full_spoken_history_below_half_window(make_rig, client):
    rig = make_rig()
    spoken = rig.service.conversations.main(0)
    for n in range(12):
        rig.seed(f"spoken-seed-{n:02}", "Earlier answer", conversation_id=spoken)
    client.chats.append(chat('{"text":"Hello","prefix":"Answer"}'))
    await rig.call("agent.ask", {"session_id": "overlay", "text": "Hello", "ui_language": "en", "source": "voice"})
    prompt = json.dumps(client.chat_calls[-1])
    assert "spoken-seed-00" in prompt
    assert "spoken-seed-05" in prompt
    assert "spoken-seed-06" in prompt and "spoken-seed-11" in prompt
    assert client.chat_calls[-1]["reasoning_effort"] == "none"


@pytest.mark.parametrize("source", ["voice", "app"])
async def test_spoken_cli_passes_effort_rebuilds_a_legacy_session_then_resumes(make_rig, client, tmp_path, monkeypatch, source):
    from raphael_core.agent.cli.discovery import CliBrains
    from raphael_core.agent.cli.drivers import Event
    from raphael_core.agent.cli import loop as production

    calls = []

    class Driver:
        def __init__(self, *args, **kwargs):
            self.effort = kwargs["effort"]

        async def run(self, **kwargs):
            calls.append({**kwargs, "effort": self.effort})
            yield Event("session", "new-native-session")
            await cli_send(kwargs, "Spoken answer.")
            yield Event("final", "Private.")

        async def interrupt(self):
            pass

    monkeypatch.setattr(production, "Driver", Driver)
    brains = CliBrains(home=tmp_path, environ={}, commands={"codex": ["never-spawn"]})
    monkeypatch.setattr(brains, "available", lambda *args, **kwargs: True)
    brains._models["codex"] = [{"id": "cli:codex:fast", "reasoning_efforts": ["low", "medium"]}]
    rig = make_rig(cli_brains=brains)
    spoken = rig.service.conversations.main(0)
    rig.settings.set("agent_model", "cli:codex:fast?effort=low")
    for n in range(12):
        rig.seed(f"spoken-seed-{n:02}", "Earlier answer", conversation_id=spoken)
    model = "cli:codex:fast?effort=low"
    rig.service._cli_sessions.put(0, model, "unbounded-native-history", spoken)
    result = await rig.call("agent.ask", {"session_id": "cli", "text": "Hello", "ui_language": "en", "source": source,
        "conversation_id": spoken})
    assert result["text"] == "Spoken answer."
    assert calls[0]["session"] is None and calls[0]["effort"] == "low"
    assert "spoken-seed-00" in calls[0]["user"]
    assert "spoken-seed-11" in calls[0]["user"]
    assert rig.service._cli_sessions.get(0, model, spoken) == "new-native-session"
    await rig.call("agent.ask", {"session_id": "cli-next", "text": "Continue", "ui_language": "en", "source": source,
        "conversation_id": spoken})
    assert calls[1]["session"] == "new-native-session" and calls[1]["effort"] == "low"
    assert "spoken-seed-00" not in calls[1]["user"] and "spoken-seed-11" not in calls[1]["user"]
    assert not client.json_calls


async def test_spoken_and_typed_cli_turns_share_one_model_effort_and_session(make_rig, client, tmp_path, monkeypatch):
    from raphael_core.agent.cli.discovery import CliBrains
    from raphael_core.agent.cli.drivers import Event
    from raphael_core.agent.cli import loop as production

    runs = []

    class Driver:
        def __init__(self, *args, model, effort, **kwargs):
            self.model, self.effort = model, effort

        async def run(self, *, session, **kwargs):
            runs.append((self.model, self.effort, session))
            yield Event("model", self.model)
            yield Event("session", session or f"thread-{len(runs)}")
            await cli_send(kwargs, "Answer.")
            yield Event("final", "Private.")

        async def interrupt(self):
            pass

    monkeypatch.setattr(production, "Driver", Driver)
    brains = CliBrains(home=tmp_path, environ={}, commands={"codex": ["never-spawn"]})
    monkeypatch.setattr(brains, "available", lambda *args, **kwargs: True)
    brains._models["codex"] = [{"id": "cli:codex:fast", "reasoning_efforts": ["low", "medium"]},
                               {"id": "cli:codex:deep", "reasoning_efforts": ["high"]}]
    rig = make_rig(cli_brains=brains)
    rig.settings.set("agent_model", "cli:codex:deep?effort=high")
    main = rig.service.conversations.main()
    for n in range(2):
        await rig.call("agent.ask", asking(session=f"spoken-{n}", source="voice"))
        await rig.call("agent.ask", asking(session=f"formal-{n}", source="app", conversation_id=main))
    assert runs == [("deep", "high", None)] + [("deep", "high", "thread-1")] * 3
    turns = rig.history.list(conversation_id=main)
    assert {turn.model for turn in turns} == {"cli:codex:deep?effort=high"}
    assert rig.service._cli_sessions.get(0, "cli:codex:deep?effort=high", main) == "thread-1"


def answered(text):
    return lambda **kwargs: ChatTurn(json.dumps({"prefix": "Answer", "text": text}), [], kwargs["model"], .001, 10, 10, 1)


def asking(**params):
    return {"session_id": params.pop("session", "s"), "text": params.pop("text", "hello"), "ui_language": "en", **params}


@pytest.mark.parametrize("source", ["voice", "app"])
async def test_a_wrong_conversation_is_refused_and_nothing_runs(make_rig, client, source):
    rig = make_rig()
    main = rig.service.conversations.main()
    with pytest.raises(RpcError) as refused:
        await rig.call("agent.ask", asking(source=source, conversation_id=999999))
    assert refused.value.code == INVALID_PARAMS
    assert client.chat_calls == []
    assert rig.history.list(conversation_id=main) == []


@pytest.mark.parametrize("params", [{}, {"source": "voice"}, {"source": "overlay"}, {"source": "app"}])
async def test_a_spoken_question_to_raphael_names_no_conversation_id_because_there_is_one_conversation(make_rig, client, params):
    rig = make_rig()
    client.chats.append(chat('{"text":"Hello.","prefix":"Answer"}'))
    reply = await rig.call("agent.ask", asking(**params))
    assert reply["status"] == "done"
    assert [turn.id for turn in rig.history.list(conversation_id=rig.service.conversations.main())] == [reply["turn_id"]]


async def test_stop_ends_a_spoken_question_in_its_place_and_its_late_answer_writes_nothing(make_rig, client):
    rig = make_rig()
    formal = rig.service.conversations.main()
    rig.seed("FORMAL_SENTINEL", "Formal answer", conversation_id=formal)
    entered, answer = asyncio.Event(), asyncio.Event()

    async def slow(**kwargs):
        entered.set()
        await answer.wait()
        return answered("LATE_ANSWER")(**kwargs)

    client.chats = [slow]
    asked = asyncio.ensure_future(rig.call("agent.ask", asking(session="spoken-stop", source="voice")))
    await asyncio.wait_for(entered.wait(), 5)
    result = await rig.call("agent.history.stop", {"session_id": "spoken-stop", "member_id": 0})
    assert result["stopped"] and [draft["text"] for draft in result["returned"]] == ["hello"]
    answer.set()
    reply = await asyncio.wait_for(asked, 5)
    await asyncio.sleep(0)
    [earlier] = rig.history.list(conversation_id=formal)
    assert reply["turn_id"] == 0
    assert "LATE_ANSWER" not in json.dumps(await rig.turns())
    assert earlier.question == "FORMAL_SENTINEL" and earlier.text == "Formal answer"


async def test_a_restart_keeps_the_conversation_and_its_context(make_rig, client):
    before = make_rig()
    client.chats.append(answered("BEFORE_RESTART"))
    first = await before.call("agent.ask", asking(session="before", source="voice"))
    after = make_rig()
    client.chats.append(answered("After restart"))
    second = await after.call("agent.ask", asking(session="after", source="voice"))
    main = after.service.conversations.main()
    assert main == before.service.conversations.main()
    assert [turn.id for turn in after.history.list(conversation_id=main)] == [second["turn_id"], first["turn_id"]]
    assert "BEFORE_RESTART" in json.dumps(client.chat_calls[-1])
