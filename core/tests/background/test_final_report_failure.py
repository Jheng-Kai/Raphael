from raphael_core.brain.openrouter import OpenRouterError

from .conftest import call, turn


async def rejected(rig, first):
    rig.client.replies = [*first, OpenRouterError(401, "auth", "Expired")]
    task = rig.submit()
    await rig.wait_for_reports()
    assert len(rig.client.chat_calls) == len(first) + 1
    if first:
        assert rig.client.chat_calls[-1]["tools"] == []
    assert (rig.task(task).state, rig.task(task).reason) == ("failed", "auth_expired")


async def test_task_auth_failure_on_final_report(make_rig):
    await rejected(make_rig(), [turn(calls=[call("local_time", {})]), turn("")])


async def test_task_auth_failure_on_first_request(make_rig):
    await rejected(make_rig(), [])
