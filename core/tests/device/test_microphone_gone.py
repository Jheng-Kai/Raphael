import pytest

from raphael_core.device.dictation import MIC_STALL_SECONDS
from raphael_core.protocol import NO_MICROPHONE, RpcError

from .test_dictation import (  # noqa: F401
    FakeClock, brain, chunk, make_rig, notifications, router, start, stop, wait_until,
)


def said_while_recording(notifications):
    return [params for method, params in notifications
            if method == "dictation.silence" or (method == "dictation.sound" and params["heard"] is False)]


async def headset_goes_after(rig, router, clock, first_words):
    rig.engine.texts = ["先講第一件事"]
    rig.recorder.chunks = [chunk(first_words)]
    await start(router)
    await rig.recorder.fed(1)
    clock.advance(MIC_STALL_SECONDS + 0.5)
    await wait_until(lambda: rig.recorder.stop_count == 1)


async def test_a_headset_that_goes_away_in_the_middle_is_said_at_once_and_what_was_heard_is_kept(make_rig, router, notifications):
    clock = FakeClock()
    rig = make_rig(clock=clock)
    await headset_goes_after(rig, router, clock, 2.0)
    assert rig.service.active and not rig.recorder.running
    assert said_while_recording(notifications) == [{"session_id": "s1", "heard": False}]
    clock.advance(40.0)
    assert (await stop(router))["text"] == "先講第一件事"
    assert len(said_while_recording(notifications)) == 1


async def test_a_headset_that_goes_away_before_a_word_is_said_to_be_missing(make_rig, router, notifications):
    clock = FakeClock()
    rig = make_rig(clock=clock)
    await headset_goes_after(rig, router, clock, 0.1)
    with pytest.raises(RpcError) as refused:
        await stop(router)
    assert refused.value.code == NO_MICROPHONE


async def test_a_microphone_muted_from_the_start_is_said_while_the_owner_speaks(make_rig, router, notifications):
    clock = FakeClock()
    rig = make_rig(clock=clock)
    rig.recorder.chunks = [chunk(1.0, level=0.0), chunk(0.5, level=0.0)]
    await start(router)
    await rig.recorder.fed(2)
    await wait_until(lambda: said_while_recording(notifications))
