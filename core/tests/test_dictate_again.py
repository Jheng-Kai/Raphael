import asyncio
import threading

import httpx

from test_app import FakeEngine, loud, make_app, make_kit, openrouter_mock, wait_until  # noqa: F401


class HeldCloud:
    def __init__(self):
        self.asked, self.answer = asyncio.Event(), asyncio.Event()

    def __call__(self, request):
        async def reply():
            self.asked.set()
            await self.answer.wait()
            return httpx.Response(200, json={"text": "說錯了", "usage": {"seconds": 1, "cost": 0.0001}})

        return reply()


async def press_esc_and_dictate_again(app, kit):
    await app.call("dictation.cancel", {"session_id": "wrong"})
    assert [mic.open for mic in kit.mics] == [False]
    return asyncio.create_task(app.call("dictation.start", {"session_id": "again"}))


async def test_the_microphone_opens_at_once_when_the_owner_presses_esc_and_dictates_again(make_app, openrouter_mock):
    kit = make_kit(script=[loud(1.0)])
    app = make_app(kit, fake_llm=False)
    cloud = HeldCloud()
    openrouter_mock(app, cloud)
    await app.call("dictation.start", {"session_id": "wrong"})
    await asyncio.wait_for(cloud.asked.wait(), 5)
    again = await press_esc_and_dictate_again(app, kit)
    try:
        await asyncio.wait({again}, timeout=3)
        assert len(kit.mics) == 2 and kit.mics[1].open, "deaf for as long as the cancelled sentence is at the service"
    finally:
        cloud.answer.set()
        await again


async def test_the_microphone_opens_at_once_with_no_sentence_at_the_service(make_app, openrouter_mock):
    kit = make_kit(script=[loud(1.0)])
    app = make_app(kit, fake_llm=False)
    cloud = HeldCloud()
    cloud.answer.set()
    openrouter_mock(app, cloud)
    await app.call("dictation.start", {"session_id": "wrong"})
    await asyncio.wait_for(cloud.asked.wait(), 5)
    again = await press_esc_and_dictate_again(app, kit)
    await asyncio.wait({again}, timeout=3)
    assert len(kit.mics) == 2 and kit.mics[1].open
    await again


async def test_the_microphone_opens_at_once_while_the_local_engine_still_reads_the_cancelled_words(make_app, monkeypatch):
    reading, finish = threading.Event(), threading.Event()

    def slow(self, samples, *, hints=(), language="auto"):
        reading.set()
        finish.wait(20)
        return "說錯了"

    monkeypatch.setattr(FakeEngine, "transcribe", slow)
    kit = make_kit(script=[loud(1.0)])
    app = make_app(kit)
    await app.call("settings.set", {"key": "stt_engine", "value": "local"})
    await app.call("dictation.start", {"session_id": "wrong"})
    await wait_until(reading.is_set)
    again = await press_esc_and_dictate_again(app, kit)
    try:
        await asyncio.wait({again}, timeout=3)
        assert len(kit.mics) == 2 and kit.mics[1].open, "deaf for as long as the cancelled words are being read"
    finally:
        finish.set()
        await again
