"""The services inside the whole core: their methods are the app's, the assistant and the worker
stand on them, and a message from a chat app hands its files on to `agent.ask`. With the fake LLM
every service is offline."""

from types import SimpleNamespace

import pytest

from raphael_core.app import App
from raphael_core.brain.providers.clients import model_info
from raphael_core.services.attachments import checked

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


@pytest.fixture
async def app(tmp_path):
    made = App(data_dir=tmp_path, fake_llm=True, load_kit=lambda: SimpleNamespace())
    yield made
    await made.aclose()


async def test_the_services_methods_are_registered(app):
    assert {"services.status", "services.set_key", "services.clear_key", "links.preview"} <= set(app.methods())
    status = await app.call("services.status", {})
    assert status["search"]["service"] == "openrouter"
    await app.call("services.set_key", {"service": "brave", "key": "a-key"})
    status = await app.call("services.status", {})
    brave = next(o for o in status["search"]["options"] if o["id"] == "brave")
    assert brave["has_key"] is True and "a-key" not in str(status)


async def test_speech_output_uses_owner_settings_and_attachment_media(app):
    async def synthesize(text, voice, key):
        assert (text, voice, key) == ("Hello", "nova", "synthetic-owner-key")
        return b"ID3synthetic"

    assert "speech.say" in app.methods()
    status = (await app.call("services.status", {}))["speech"]
    assert status["provider"] == "edge" and list(status["providers"]) == ["edge"]
    await app.call("settings.set", {"key": "speech_provider", "value": "openai"})
    assert await app.call("speech.say", {"text": "Hello"}) == {"error": "missing_secret"}
    await app.call("services.set_key", {"service": "openai", "key": "synthetic-owner-key"})
    await app.call("settings.set", {"key": "speech_openai_voice", "value": "nova"})
    app.speech_output.backends["openai"] = synthesize
    spoken = await app.call("speech.say", {"text": "Hello"})
    assert set(spoken) == {"id"}
    assert (await app.call("attachments.get", spoken))["mime"] == "audio/mpeg"
    status = (await app.call("services.status", {}))["speech"]
    assert "openai" in status["providers"]
    assert "synthetic-owner-key" not in str(status)


async def test_new_members_skip_a_disconnected_saved_model(app):
    app.keys.clear()
    app.providers.cli_brains.commands = {}
    app.providers.settings.set("agent_model", "openai/gpt-6-luna")
    without_source = (await app.call("members.create", {"name": "Without a source"}))["member"]
    assert without_source["model"] == ""
    assert app.agent._read_settings(app.members.speaker(without_source["id"])).model == ""

    source = (await app.call("providers.add", {"kind": "ollama"}))["provider"]["id"]
    app.providers._models[source] = [
        model_info({"id": "eligible-first"}, kind="ollama"),
        model_info({"id": "recommended", "is_default": True}, kind="ollama"),
    ]
    chosen = (await app.call("members.create", {"name": "Connected source"}))["member"]
    assert chosen["model"] == f"@{source}:recommended"
    assert app.providers.settings.get("agent_model") == "openai/gpt-6-luna"

    app.providers.settings.set("agent_model", f"@{source}:eligible-first?effort=high")
    inherited = (await app.call("members.create", {"name": "Inherits the answer model"}))["member"]
    assert inherited["model"] == f"@{source}:eligible-first?effort=high"

    app.providers.settings.set("agent_model", "@disconnected:old")
    app.keys.set("connected")
    app.providers._models["openrouter"] = [{"id": "media-only", "media": ["image"]}]
    fallback = (await app.call("members.create", {"name": "OpenRouter source"}))["member"]
    assert fallback["model"] == "openai/gpt-6-luna"


async def test_the_assistant_and_the_worker_stand_on_the_same_services(app):
    assert app.agent._tools.services is app.services
    assert app.background._tools.services is app.services


async def test_a_photo_from_a_chat_is_asked_about_with_its_file_and_lands_in_the_history(app):
    photo = checked("photo.png", "image/png", PNG)
    # The words put in the owner's place follow the conversation's own language, never the window's.
    await app._ask_from_messaging("telegram:42", "早安", "zh-TW", "telegram")
    text = await app._ask_from_messaging("telegram:42", "", "zh-TW", "telegram", attachments=[photo])
    assert text.strip()
    turn = max((await app.call("agent.history.list", {}))["turns"], key=lambda item: item["id"])
    assert turn["question"] == "看這個"
    (file,) = turn["attachments"]
    assert (file["name"], file["mime"], file["size"]) == ("photo.png", "image/png", len(PNG))
    stored = await app.call("attachments.get", {"id": file["id"]})
    assert stored["mime"] == "image/png" and stored["data"]
    assert [s["tool"] for s in turn["steps"]] == ["read_attachment"]


async def test_an_address_in_a_request_reaches_no_network_with_the_fake_llm(app):
    await app.call(
        "agent.ask",
        {"session_id": "s", "text": "看 https://example.com/", "ui_language": "en", "source": "app"},
    )
    (turn,) = (await app.call("agent.history.list", {}))["turns"]
    (step,) = turn["steps"]
    assert (step["tool"], step["outcome"], step["reason"]) == ("web_read", "error", "network")
