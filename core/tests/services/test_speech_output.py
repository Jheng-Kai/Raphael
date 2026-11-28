import asyncio
import json
from types import SimpleNamespace

import pytest

from raphael_core.services.attachment_store import AttachmentStore
from raphael_core.services.generation_tools import SPEECH_KEY, GenerationTools
from raphael_core.computer.local_tools import command_scope
from raphael_core.computer.vm_tools import VmTools
from raphael_core.services.speech_output import EDGE_VOICES, SpeechOutput, speech_chunks, mp3_stream_frames
from raphael_core.ui_languages import LANGUAGES


@pytest.fixture
def output(tmp_path):
    settings = {"speech_provider": "edge", "speech_edge_voice": "", "speech_openai_voice": ""}
    calls = []
    keys = {"value": None}

    async def fake(text, voice, key):
        calls.append((text, voice, key))
        await asyncio.sleep(0)
        return b"ID3synthetic"

    service = SpeechOutput(AttachmentStore(tmp_path), settings, lambda: "zh-TW",
                           lambda: keys["value"], edge=fake, openai=fake)
    return service, settings, calls, keys


async def test_speech_defaults_language_and_cache(output):
    service, _, calls, _ = output
    assert set(EDGE_VOICES) == set(LANGUAGES)
    assert service.status()["provider"] == "edge"
    first, repeat = await asyncio.gather(service.say({"text": "你好"}), service.say({"text": "你好"}))
    assert first == repeat
    assert calls == [("你好", "zh-TW-HsiaoChenNeural", None)]
    assert (await service.attachments.open_path({"id": first["id"]}))["mime"] == "audio/mpeg"
    reopened = SpeechOutput(service.attachments, service.settings, service.language, service.openai_key)
    assert await reopened.say({"text": "你好"}) == first
    assert await service.say({"text": "你好", "voice": "ja-JP-NanamiNeural"}) != first
    assert len(calls) == 2


async def test_speech_provider_availability_and_named_failures(output):
    service, settings, calls, keys = output
    assert list(service.status()["providers"]) == ["edge"]
    settings["speech_provider"] = "openai"
    assert await service.say({"text": "Hello"}) == {"error": "missing_secret"}
    keys["value"] = "private-test-key"
    assert set(service.status()["providers"]) == {"edge", "openai"}
    result = await service.say({"text": "Hello"})
    assert calls == [("Hello", "alloy", keys["value"])]
    assert keys["value"] not in json.dumps([service.status(), result])
    assert await service.say({"text": "Hello", "voice": "unknown"}) == {"error": "bad_voice"}

    async def fail(*args):
        raise RuntimeError(keys["value"])

    service.backends["openai"] = fail
    assert await service.say({"text": "Try again"}) == {"error": "provider_refused"}

    async def offline(*args):
        raise TimeoutError

    service.backends["openai"] = offline
    assert await service.say({"text": "Try again"}) == {"error": "network"}


def test_speech_chunks_keep_every_word():
    text = "First sentence. " + "字" * 9000 + "\nAnd the ending."
    parts = list(speech_chunks(text))
    assert "".join(parts) == text
    assert all(len(part) <= 2000 for part in parts)


async def test_openai_joins_all_mp3_chunks(output):
    service, settings, calls, keys = output
    settings["speech_provider"], keys["value"] = "openai", "synthetic"
    id3 = b"ID3\x04\x00\x00\x00\x00\x00\x01x"
    frame = b"\xff\xfb\x90\x00" + bytes(32) + b"Xing" + bytes(377)

    async def encode(text, voice, key):
        calls.append(text)
        return id3 + frame

    service.backends["openai"] = encode
    text = "字" * 5000
    audio = await service.say({"text": text})
    assert "".join(calls) == text
    assert service.attachments.path(audio["id"]).read_bytes() == frame.replace(b"Xing", bytes(4)) * 3
    assert mp3_stream_frames(frame) == frame.replace(b"Xing", bytes(4))


async def test_member_speech_tool_places_audio_in_its_workspace(output, tmp_path):
    service, _, calls, _ = output
    workspace = tmp_path / "member-7"
    vm = SimpleNamespace(enabled=False, local_folders=lambda member: (tmp_path / f"member-{member}", None))
    computer = VmTools(None, vm, attachments=service.attachments)
    tools = GenerationTools(SimpleNamespace(offered_for=lambda member: []), SimpleNamespace(),
                            speech=service, speech_file=computer.place_speech_file)
    tools.choices_for = lambda *args: []
    assert SPEECH_KEY in {tool.key for tool in tools.offered_for(7)}
    assert not (await tools.call(SPEECH_KEY, {"text": "Hello"}, approver="none")).ok
    assert not calls
    with command_scope((None, False, True, "", False, 7)):
        result = await tools.call(SPEECH_KEY, {"text": "Hello"}, approver="auto")
        another = await tools.call(SPEECH_KEY, {"text": "Hello"}, approver="auto")
    assert result.ok and another.ok
    assert json.loads(result.text) == {"path": str(workspace / "speech.mp3")}
    assert json.loads(another.text) == {"path": str(workspace / "speech (2).mp3")}
    assert (workspace / "speech.mp3").read_bytes() == b"ID3synthetic"
    assert len(calls) == 1
