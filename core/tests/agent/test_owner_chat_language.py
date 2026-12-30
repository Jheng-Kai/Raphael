import pytest

from raphael_core.agent.cli import loop as cli
from raphael_core.agent.cli.drivers import Event
from .test_narration import chat
from .test_service import make_rig  # noqa: F401


@pytest.mark.parametrize("source", ["telegram", "slack", "discord", "connector"])
@pytest.mark.parametrize("language", ["en", "ja"])
async def test_an_external_turn_is_told_no_interface_language(make_rig, client, source, language):
    rig = make_rig(owner_language=lambda: language)
    rig.service._last_language = "zh-TW"
    def reply(**kwargs):
        prompt = str(kwargs["messages"])
        assert "configured reply language" not in prompt and "Interface locale" not in prompt
        assert "這是什麼意思" in prompt
        return chat("Done.")
    client.chats = [reply]
    result = await rig.call("agent.ask", {"session_id": "unconfigured", "text": "這是什麼意思",
        "ui_language": language, "source": source})
    assert result["status"] == "done"


@pytest.mark.parametrize("source", ["telegram", "slack", "discord", "connector"])
async def test_the_interface_language_stays_the_windows_after_an_english_turn(make_rig, client, source):
    rig = make_rig(owner_language=lambda: "zh-TW")
    client.chats = [chat("English answer.")]
    await rig.call("agent.ask", {"session_id": "english", "text": "Answer in English", "ui_language": "en", "source": "app"})
    assert rig.service.language == "zh-TW"
    def reply(**kwargs):
        prompt = str(kwargs["messages"])
        assert "configured reply language" not in prompt and "zh-TW" not in prompt
        return chat("Owner language answer.")
    client.chats = [reply]
    result = await rig.call("agent.ask", {"session_id": "external", "text": "Continue", "ui_language": "en", "source": source})
    assert result["status"] == "done"
    assert client.chat_calls[-1]["messages"]


@pytest.mark.parametrize("source", ["app", "telegram"])
@pytest.mark.parametrize("brain", ["codex", "claude", "gemini"])
async def test_cli_text_beside_a_call_is_private_and_the_final_answer_is_shown_once(make_rig, monkeypatch, source, brain):
    rig = make_rig()
    rig.settings.set("agent_model", "cli:" + brain)
    monkeypatch.setattr(rig.service._cli_brains, "command", lambda name: ["fake"])
    monkeypatch.setattr(rig.service._cli_brains, "available", lambda *args, **kwargs: True)
    calls = []

    async def run(driver, **kwargs):
        calls.append(kwargs)
        if len(calls) == 2:
            yield Event("final", "Finished.")
            return
        line = "The source confirms the deadline."
        yield Event("text_delta", line)
        yield Event("message", line, data={"id": "public", "final": True})
        yield Event("tool_start", data={"id": "time", "name": "local_time"})
        yield Event("tool_end", data={"id": "time", "ok": True})
        yield Event("final", "Finished.")
    monkeypatch.setattr(cli.Driver, "run", run)
    result = await rig.call("agent.ask", {"session_id": "chat", "text": "Check", "ui_language": "en", "source": source})
    messages = rig.history.messages([result["turn_id"]])[result["turn_id"]]
    assert all("The source confirms the deadline." not in item["text"] for item in messages)
    assert sum("Finished." in item["text"] for item in messages) == 1
    assert len(calls) == 2 and result["status"] == "done" and result["text"] == "Finished."
