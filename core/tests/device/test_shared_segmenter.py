import asyncio
import threading

from .test_dictation import (  # noqa: F401
    brain, chunk, make_rig, notifications, rig, router, start, stop,
)


async def test_a_new_session_waits_for_a_cancelled_one_only_while_it_uses_the_shared_segmenter(  # noqa: F811
        rig, router, monkeypatch):
    go_on, entered, accept = threading.Event(), threading.Event(), rig.segmenter.accept

    def held(samples):
        entered.set()
        rig.segmenter.in_use += 1
        try:
            go_on.wait(10)
        finally:
            rig.segmenter.in_use -= 1
        return accept(samples)

    monkeypatch.setattr(rig.segmenter, "accept", held)
    rig.recorder.chunks = [chunk(1.0)]
    await start(router, "s1")
    await rig.recorder.fed(1)
    assert entered.wait(5)
    await router.call("dictation.cancel", {"session_id": "s1"})
    restarting = asyncio.create_task(start(router, "s2"))
    await asyncio.sleep(0.1)
    assert not restarting.done() and rig.recorder.running
    go_on.set()
    assert await restarting == {}
    await rig.recorder.fed(1)
    await stop(router, "s2")
    assert rig.segmenter.overlaps == 0
