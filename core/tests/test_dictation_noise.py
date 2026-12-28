import base64
import io
import json
import wave

import httpx
import pytest

from raphael_core.messaging import voice

from test_app import WORDS
from test_app import FakeEngine, dictate, loud, make_app, make_kit, openrouter_mock, wait_until  # noqa: F401

COUGH = 0.5
SAID = {1.0: "明天下午三點開會", 1.5: "記得帶合約"}
GAP = "（這段沒有聽清楚）"


def seconds_of(request) -> float:
    audio = json.loads(request.content)["input_audio"]["data"]
    with wave.open(io.BytesIO(base64.b64decode(audio))) as clip:
        return clip.getnframes() / clip.getframerate()


def cloud_hears(request):
    return httpx.Response(200, json={"text": SAID.get(seconds_of(request), ""), "usage": {"seconds": 1, "cost": 0.0001}})


def cloud_hears_a_word_in_every_part(request):
    text = SAID.get(seconds_of(request), "好")
    return httpx.Response(200, json={"text": text, "usage": {"seconds": 1, "cost": 0.0001}})


@pytest.fixture
def recording(monkeypatch):
    def local(self, samples, *, hints=(), language="auto"):
        self.kit.transcriptions.append(samples.size / 16_000)
        return SAID.get(samples.size / 16_000, "")

    monkeypatch.setattr(FakeEngine, "transcribe", local)
    return make_kit(script=[loud(1.0), loud(COUGH), loud(1.5)])


async def test_a_cough_between_two_sentences_leaves_no_mark_in_the_paste(make_app, openrouter_mock, recording):
    app = make_app(recording, fake_llm=False)
    openrouter_mock(app, cloud_hears)
    result = await dictate(app)
    assert GAP not in result["text"], result["text"]
    assert result["text"] == "明天下午三點開會記得帶合約" and not result["incomplete"]


async def test_the_same_recording_on_the_local_engine_leaves_no_mark(make_app, openrouter_mock, recording):
    app = make_app(recording, fake_llm=False)
    openrouter_mock(app, cloud_hears)
    await app.call("settings.set", {"key": "stt_engine", "value": "local"})
    result = await dictate(app)
    assert result["text"] == "明天下午三點開會記得帶合約" and not result["incomplete"]


async def test_a_word_in_every_part_is_pasted_whole(make_app, openrouter_mock, recording):
    app = make_app(recording, fake_llm=False)
    openrouter_mock(app, cloud_hears_a_word_in_every_part)
    result = await dictate(app)
    assert result["text"] == "明天下午三點開會好記得帶合約" and not result["incomplete"]


async def test_composer_dictation_uses_the_chosen_microphone_and_returns_words_without_a_turn(make_app):
    kit = make_kit()
    app = make_app(kit)
    await app.call("audio.set_device", {"name": "Array"})
    await app.call("dictionary.add", {"word": "Greeting", "misheard": [WORDS]})
    await app.call("dictation.start", {"session_id": "draft", "purpose": "agent", "ui_language": "en"})
    assert kit.mics[-1].device == "Array" and kit.mics[-1].open
    result = await app.call("dictation.stop", {"session_id": "draft"})
    assert not kit.mics[-1].open
    assert result["purpose"] == "agent" and result["text"].count("Greeting") == 2
    assert all("Greeting" in call["hints"] for call in kit.transcriptions)
    [record] = (await app.call("history.list"))["items"]
    assert record["kind"] == "ask" and record["target_app"] is None
    assert record["raw_text"] == record["text"] == result["text"]
    assert (await app.call("history.latest"))["item"] is None
    assert (await app.call("agent.history.list", {"conversation_id": app.agent.conversations.main(0)}))["turns"] == []


async def ask_aloud(app):
    await app.call("dictation.start", {"session_id": "q", "purpose": "agent"})
    return await app.call("dictation.stop", {"session_id": "q", "target_app": None, "member_id": 0})


async def test_a_cough_in_a_spoken_question_does_not_throw_the_question_away(make_app, openrouter_mock, recording):
    app = make_app(recording, fake_llm=False)
    openrouter_mock(app, cloud_hears)
    heard = await ask_aloud(app)
    assert "明天下午三點開會" in heard["text"] and "記得帶合約" in heard["text"]


async def test_a_spoken_question_without_the_cough_arrives(make_app, openrouter_mock, recording):
    recording.script = [loud(1.0), loud(1.5)]
    app = make_app(recording, fake_llm=False)
    openrouter_mock(app, cloud_hears)
    heard = await ask_aloud(app)
    assert "明天下午三點開會" in heard["text"] and "記得帶合約" in heard["text"]


@pytest.fixture
def voice_message(monkeypatch):
    def of(*seconds):
        monkeypatch.setattr(voice, "decoded_blocks", lambda audio: iter([loud(length) for length in seconds]))
        return b"clip"

    return of


async def test_a_cough_in_a_voice_message_from_the_phone_does_not_lose_the_message(
    make_app, openrouter_mock, recording, voice_message
):
    app = make_app(recording, fake_llm=False)
    openrouter_mock(app, cloud_hears)
    heard = await app._transcribe_from_messaging(voice_message(1.0, COUGH, 1.5), "zh-TW")
    assert heard == "明天下午三點開會記得帶合約"


async def test_a_voice_message_without_the_cough_is_heard(make_app, openrouter_mock, recording, voice_message):
    app = make_app(recording, fake_llm=False)
    openrouter_mock(app, cloud_hears)
    heard = await app._transcribe_from_messaging(voice_message(1.0, 1.5), "zh-TW")
    assert heard == "明天下午三點開會記得帶合約"


async def test_after_a_cough_the_chosen_cloud_model_still_hears_the_rest(
    make_app, openrouter_mock, recording, monkeypatch
):
    def local(self, samples, *, hints=(), language="auto"):
        self.kit.transcriptions.append(samples.size / 16_000)
        return "嗯"

    monkeypatch.setattr(FakeEngine, "transcribe", local)
    app = make_app(recording, fake_llm=False)
    openrouter_mock(app, cloud_hears)
    result = await dictate(app)
    assert recording.transcriptions == [COUGH], "the sentence after the cough went to the local engine"
    assert "記得帶合約" in result["text"]


async def test_a_part_the_service_could_not_answer_for_keeps_its_mark(make_app, openrouter_mock, recording, monkeypatch):
    monkeypatch.setattr("raphael_core.device.cloud_stt._RETRY_WAITS_S", (0.0, 0.0))

    def out_of_order(request):
        return cloud_hears(request) if seconds_of(request) != COUGH else httpx.Response(400, json={"error": {"message": "bad audio"}})

    app = make_app(recording, fake_llm=False)
    openrouter_mock(app, out_of_order)
    result = await dictate(app)
    assert GAP in result["text"] and result["incomplete"]
