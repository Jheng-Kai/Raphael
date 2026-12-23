import asyncio
import base64
import json
import sys
import wave
from types import SimpleNamespace

import httpx
import pytest

from raphael_core.brain.settings import DEFAULTS
from raphael_core.services.attachment_store import AttachmentStore
from raphael_core.services.generation_tools import SPEECH_KEY, GenerationTools
from raphael_core.computer.local_tools import command_scope
from raphael_core.services.speech_output import EDGE_VOICES, SpeechOutput, speech_chunks, mp3_stream_frames
from raphael_core.ui_languages import LANGUAGES


@pytest.fixture
def output(tmp_path):
    settings = {"speech_provider": "edge", "speech_edge_voice": "", "speech_openai_voice": ""}
    calls = []
    keys = {"value": None}

    async def fake(http, text, model, voice, key):
        calls.append((text, voice, key))
        await asyncio.sleep(0)
        return b"ID3synthetic"

    service = SpeechOutput(AttachmentStore(tmp_path), settings, lambda: "zh-TW",
                           key=lambda _: keys["value"], http=lambda: None, edge=fake)
    service.backends["openai"] = fake
    return service, settings, calls, keys


async def test_edge_collects_audio_frames_for_the_configured_language(tmp_path, monkeypatch):
    class Communicate:
        def __init__(self, text, voice):
            assert (text, voice) == ("Hello", "ja-JP-NanamiNeural")

        async def stream(self):
            yield {"type": "audio", "data": b"ID3"}
            yield {"type": "WordBoundary"}
            yield {"type": "audio", "data": b"synthetic"}

    monkeypatch.setitem(sys.modules, "edge_tts", SimpleNamespace(Communicate=Communicate))

    def unexpected(*args):
        pytest.fail("Edge uses its own stream and needs no key or HTTP client")

    service = SpeechOutput(AttachmentStore(tmp_path), DEFAULTS, lambda: "ja", key=unexpected, http=unexpected)
    result = await service.say({"text": "Hello"})
    assert service.attachments.path(result["id"]).read_bytes() == b"ID3synthetic"


async def test_speech_defaults_language_and_cache(output):
    service, _, calls, _ = output
    assert set(EDGE_VOICES) == set(LANGUAGES)
    assert service.status()["service"] == "edge"
    first, repeat = await asyncio.gather(service.say({"text": "你好"}), service.say({"text": "你好"}))
    assert first == repeat
    assert calls == [("你好", "zh-TW-HsiaoChenNeural", None)]
    assert (await service.attachments.open_path({"id": first["id"]}))["mime"] == "audio/mpeg"
    reopened = SpeechOutput(service.attachments, service.settings, service.language, key=service.key, http=service.http)
    assert await reopened.say({"text": "你好"}) == first
    assert await service.say({"text": "你好", "voice": "ja-JP-NanamiNeural"}) != first
    assert len(calls) == 2


async def test_the_free_voice_reads_each_reply_in_the_language_it_is_written_in(output):
    service, settings, calls, _ = output
    service.language = lambda: "en"
    replies = {
        "我先檢查這個資料夾裡的檔案。": "zh-TW-HsiaoChenNeural",
        "これから確認します。": "ja-JP-NanamiNeural",
        "지금 바로 확인할게요.": "ko-KR-SunHiNeural",
        "Je vais vérifier les fichiers dans ce dossier pour vous.": "fr-FR-DeniseNeural",
        "Done.": "en-US-AriaNeural",
    }
    for text in replies:
        assert "id" in await service.say({"text": text, "language": "en"})
    assert [voice for _, voice, _ in calls] == list(replies.values())
    calls.clear()
    service.language = lambda: "zh-CN"
    for text in ("我先檢查這個資料夾裡的檔案。", "好的", "Docker"):
        assert "id" in await service.say({"text": text})
    assert {voice for _, voice, _ in calls} == {"zh-CN-XiaoxiaoNeural"}
    calls.clear()
    settings["speech_edge_voice"] = "ja-JP-NanamiNeural"
    assert "id" in await service.say({"text": "Je vais vérifier les fichiers pour vous."})
    assert calls[0][1] == "ja-JP-NanamiNeural"


async def test_speech_provider_availability_and_named_failures(output, caplog):
    service, settings, calls, keys = output
    assert all(not option["has_key"] for option in service.status()["options"])
    settings["speech_provider"] = "openai"
    assert await service.say({"text": "Hello"}) == {"error": "missing_secret"}
    keys["value"] = "private-test-key"
    assert next(option for option in service.status()["options"] if option["id"] == "openai")["has_key"]
    result = await service.say({"text": "Hello"})
    assert calls == [("Hello", "alloy", keys["value"])]
    assert keys["value"] not in json.dumps([service.status(), result])
    assert await service.say({"text": "Hello", "voice": "unknown"}) == {"error": "bad_voice"}

    async def fail(*args):
        raise RuntimeError(keys["value"])

    service.backends["openai"] = fail
    with caplog.at_level("WARNING", logger="raphael_core.services.speech_output"):
        assert await service.say({"text": "Try again"}) == {"error": "provider_refused"}
    assert "RuntimeError" in caplog.text and keys["value"] not in caplog.text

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

    async def encode(http, text, model, voice, key):
        calls.append(text)
        return id3 + frame

    service.backends["openai"] = encode
    text = "字" * 5000
    audio = await service.say({"text": text})
    assert "".join(calls) == text
    assert service.attachments.path(audio["id"]).read_bytes() == frame.replace(b"Xing", bytes(4)) * 3
    assert mp3_stream_frames(frame) == frame.replace(b"Xing", bytes(4))


@pytest.mark.parametrize("provider, suffix", [("edge", "mp3"), ("gemini", "wav")])
async def test_member_speech_is_a_file_of_the_conversation_taken_with_attachment_to_computer(output, tmp_path, provider, suffix):
    from raphael_core.brain.db import connect
    from raphael_core.computer.attachment_transfer import place_attachment
    from raphael_core.services.attachment_store import attachment_access

    service, settings, calls, keys = output
    settings["speech_provider"], keys["value"] = provider, "test-key"
    if provider == "gemini":
        async def synthesize(http, text, model, voice, key):
            calls.append((text, voice, key))
            return b"\x01\x02"

        service.backends[provider] = synthesize
    workspace = tmp_path / "member-7"
    service.attachments.conn = connect(":memory:")
    tools = GenerationTools(SimpleNamespace(offered_for=lambda member: []), SimpleNamespace(),
                            speech=service)
    tools.choices_for = lambda *args: []
    assert SPEECH_KEY in {tool.key for tool in tools.offered_for(7)}
    assert not (await tools.call(SPEECH_KEY, {"text": "Hello"}, approver="none")).ok
    assert not calls
    with command_scope((None, False, True, "", False, 7)), attachment_access("conversation:7"):
        result = await tools.call(SPEECH_KEY, {"text": "Hello"}, approver="auto")
        another = await tools.call(SPEECH_KEY, {"text": "Hello"}, approver="auto")
        assert result.ok and another.ok
        assert not workspace.exists()
        payload = json.loads(result.text)
        assert payload == json.loads(another.text)
        assert payload["tool"] == "attachment_to_computer" and "path" not in payload
        file = payload["attachment"]
        assert file["name"] == f"speech.{suffix}"
        assert (await place_attachment(service.attachments, {"id": file["id"]}, workspace)).ok
    contents = (workspace / "attachments" / f"speech.{suffix}").read_bytes()
    if provider == "gemini":
        assert contents.startswith(b"RIFF") and contents.endswith(b"\x01\x02")
        assert calls == [("Hello", "Kore", "test-key")]
    else:
        assert contents == b"ID3synthetic"
    assert len(calls) == 1


@pytest.mark.parametrize("provider, host, path, header, payload", [
    ("openai", "api.openai.com", "/v1/audio/speech", ("authorization", "Bearer test-key"),
     {"model": "gpt-4o-mini-tts", "input": "Hello", "voice": "alloy", "response_format": "mp3"}),
    ("elevenlabs", "api.elevenlabs.io", "/v1/text-to-speech/21m00Tcm4TlvDq8ikWAM",
     ("xi-api-key", "test-key"), {"text": "Hello", "model_id": "eleven_flash_v2_5"}),
    ("fish_audio", "api.fish.audio", "/v1/tts", ("authorization", "Bearer test-key"),
     {"text": "Hello", "reference_id": "a" * 32, "format": "mp3"}),
    ("gemini", "generativelanguage.googleapis.com", "/v1beta/models/gemini-3.8-flash-lite-tts:generateContent",
     ("x-goog-api-key", "test-key"), {"contents": [{"parts": [{"text": "Hello"}]}], "generationConfig": {
         "responseModalities": ["AUDIO"], "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": "Kore"}}},
     }}),
])
async def test_http_speech_requests(tmp_path, provider, host, path, header, payload):
    pcm = bytes([1, 2, 3, 4])
    requests = []
    status_code = 200

    def respond(request):
        if status_code != 200:
            return httpx.Response(status_code, json={"error": {"message": "test-key"}})
        assert request.method == "POST"
        if provider == "gemini":
            payload["contents"][0]["parts"][0]["text"] = "Hello" if requests else "Hello" + " " * 1995
        requests.append(request)
        assert (request.url.host, request.url.path) == (host, path)
        assert request.headers[header[0]] == header[1]
        assert json.loads(request.content) == payload
        if provider == "elevenlabs":
            assert request.url.params["output_format"] == "mp3_44100_128"
        if provider == "fish_audio":
            assert request.headers["model"] == "s2.1-pro-free"
        if provider == "gemini":
            return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"inlineData": {
                "mimeType": "audio/L16;codec=pcm;rate=24000", "data": base64.b64encode(pcm).decode(),
            }}]}}]})
        return httpx.Response(200, content=b"ID3synthetic", headers={"content-type": "audio/mpeg"})

    settings = {**DEFAULTS, "speech_provider": provider, "speech_fish_audio_voice": "a" * 32}
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as http:
        service = SpeechOutput(AttachmentStore(tmp_path), settings, lambda: "en", key=lambda _: "test-key", http=lambda: http)
        text = "Hello" if provider != "gemini" else "Hello" + " " * 1995 + "Hello"
        result = await service.say({"text": text})
        stored = service.attachments.path(result["id"])
        assert len(requests) == (2 if provider == "gemini" else 1)
        if provider == "gemini":
            assert stored.suffix == ".wav"
            with wave.open(str(stored), "rb") as audio:
                assert (audio.getframerate(), audio.getsampwidth(), audio.getnchannels()) == (24000, 2, 1)
                assert audio.readframes(audio.getnframes()) == pcm * 2
        else:
            assert stored.suffix == ".mp3"
            assert stored.read_bytes() == b"ID3synthetic"
        if provider == "fish_audio":
            settings["speech_fish_audio_voice"] = ""
            payload.pop("reference_id")
            assert "id" in await service.say({"text": "Hello"})
        status_code = 429
        assert await service.say({"text": "Different text"}) == {"error": "rate_limit"}


async def test_a_wrong_gemini_key_is_named_as_the_key(tmp_path):
    refusal = {"error": {"code": 400, "status": "INVALID_ARGUMENT", "details": [{"reason": "API_KEY_INVALID"}]}}
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(400, json=refusal))) as http:
        service = SpeechOutput(AttachmentStore(tmp_path), {**DEFAULTS, "speech_provider": "gemini"}, lambda: "en",
                               key=lambda _: "wrong", http=lambda: http)
        assert await service.test_provider({"provider": "gemini"}) == {"error": "auth"}


async def test_elevenlabs_voice_cache_and_http_failures(tmp_path):
    calls = []
    key = "initial-key"

    def respond(request):
        calls.append(request)
        assert request.headers["xi-api-key"] == key
        if request.method == "GET":
            assert request.url.path == "/v1/voices"
            return httpx.Response(200, json={"voices": [{"voice_id": "customVoice", "name": "Narrator"}]})
        return httpx.Response(401, json={"error": {"message": key}})

    settings = {**DEFAULTS, "speech_provider": "elevenlabs"}
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as http:
        service = SpeechOutput(AttachmentStore(tmp_path), settings, lambda: "en", key=lambda _: key, http=lambda: http)
        expected = {"voices": [{"id": "customVoice", "name": "Narrator"}]}
        assert await service.list_voices({"provider": "elevenlabs"}) == expected
        assert await service.list_voices({"provider": "elevenlabs"}) == expected
        assert len(calls) == 1
        key = "rotated-key"
        assert await service.list_voices({"provider": "elevenlabs"}) == expected
        assert len(calls) == 2
        assert await service.say({"text": "Hello"}) == {"error": "auth"}
        assert await service.test_provider({"provider": "elevenlabs"}) == {"error": "auth"}


@pytest.mark.parametrize("provider, host, path, body, expected", [
    ("openai", "api.openai.com", "/v1/models",
     {"data": [{"id": "whisper-1"}, {"id": "tts-1"}, {"id": "gpt-4o-mini-tts-2026-01-01"}, {"id": "gpt-4o-mini-tts"}]},
     ["gpt-4o-mini-tts", "tts-1", "gpt-4o-mini-tts-2026-01-01"]),
    ("elevenlabs", "api.elevenlabs.io", "/v1/models",
     [{"model_id": "eleven_v3", "can_do_text_to_speech": True}, {"model_id": "scribe_v1", "can_do_text_to_speech": False},
      {"model_id": "eleven_new_v9", "can_do_text_to_speech": True}, {"model_id": "bad id", "can_do_text_to_speech": True}],
     ["eleven_v3", "eleven_new_v9"]),
    ("gemini", "generativelanguage.googleapis.com", "/v1beta/models",
     {"models": [{"name": "models/gemini-2.5-pro-preview-tts", "supportedGenerationMethods": ["generateContent"]},
                 {"name": "models/gemini-2.5-flash", "supportedGenerationMethods": ["generateContent"]},
                 {"name": "models/gemini-9-tts", "supportedGenerationMethods": ["generateContent"]},
                 {"name": "models/gemini-embed-tts", "supportedGenerationMethods": ["embedContent"]}]},
     ["gemini-2.5-pro-preview-tts", "gemini-9-tts"]),
])
async def test_a_provider_lists_its_own_speech_models_documented_first(tmp_path, provider, host, path, body, expected):
    calls = []

    def respond(request):
        calls.append(request)
        assert (request.method, request.url.host, request.url.path) == ("GET", host, path)
        assert "listed-key" in (request.headers.get("authorization", "") + request.headers.get("xi-api-key", "")
                                + request.headers.get("x-goog-api-key", ""))
        return httpx.Response(200, json=body)

    settings = {**DEFAULTS, "speech_provider": provider}
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as http:
        service = SpeechOutput(AttachmentStore(tmp_path), settings, lambda: "en", key=lambda _: "listed-key", http=lambda: http)
        listed = await service.list_models({"provider": provider})
        assert [row["id"] for row in listed["models"]] == expected
        assert await service.list_models({"provider": provider}) == listed
        assert len(calls) == 1
        settings[f"speech_{provider}_model"] = expected[-1]
        assert service.model(provider) == expected[-1]
        assert service.status()["options"][[*settings_providers()].index(provider)]["lists_models"] is True


def settings_providers():
    from raphael_core.services.tts_providers import PROVIDERS
    return PROVIDERS


async def test_a_provider_that_cannot_list_falls_back_to_its_documented_models(tmp_path):
    def respond(request):
        return httpx.Response(500)

    settings = {**DEFAULTS, "speech_provider": "openai"}
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as http:
        service = SpeechOutput(AttachmentStore(tmp_path), settings, lambda: "en", key=lambda _: "key", http=lambda: http)
        assert [row["id"] for row in (await service.list_models({"provider": "openai"}))["models"]] == ["gpt-4o-mini-tts", "tts-1", "tts-1-hd"]
        assert [row["id"] for row in (await service.list_models({"provider": "fish_audio"}))["models"]][0] == "s2.1-pro-free"
        settings["speech_fish_audio_model"] = "s9-unknown"
        assert service.model("fish_audio") == "s2.1-pro-free"
        assert await service.list_models({"provider": "nope"}) == {"error": "not_configured"}


async def test_openai_model_is_part_of_the_cache_key(tmp_path):
    models = []

    def respond(request):
        models.append(json.loads(request.content)["model"])
        return httpx.Response(200, content=b"ID3synthetic", headers={"content-type": "audio/mpeg"})

    settings = {**DEFAULTS, "speech_provider": "openai"}
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as http:
        service = SpeechOutput(AttachmentStore(tmp_path), settings, lambda: "en", key=lambda _: "key", http=lambda: http)
        await service.say({"text": "Hello"})
        settings["speech_openai_model"] = "tts-1"
        await service.say({"text": "Hello"})
        await service.say({"text": "Hello"})
    assert models == ["gpt-4o-mini-tts", "tts-1"]


async def test_speech_switch_disables_the_tool_and_direct_requests(output):
    speech, settings, calls, _ = output
    tools = GenerationTools(SimpleNamespace(offered_for=lambda member: []), SimpleNamespace(), speech=speech)
    tools.choices_for = lambda *args: []
    assert SPEECH_KEY in {tool.key for tool in tools.offered_for(7)}
    settings["speech_enabled"] = False
    assert SPEECH_KEY not in {tool.key for tool in tools.offered_for(7)}
    assert await speech.say({"text": "Hello"}) == {"error": "disabled"}
    assert not (await tools.call(SPEECH_KEY, {"text": "Hello"}, approver="auto")).ok
    assert not calls
