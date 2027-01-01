import pytest

from .conftest import call, turn


@pytest.mark.parametrize("answer", ['{"project":"alpha","count":3}', '[1,2,3]', '```json\n{"count":3}\n```'])
async def test_a_json_report_needs_no_extra_request(make_rig, answer):
    rig = make_rig()
    rig.client.replies = [turn(answer), turn("The configuration is ready.")]
    task_id = rig.submit()
    await rig.wait_for_reports()
    task = rig.task(task_id)
    assert (task.state, task.report_text, len(rig.client.chat_calls)) == ("done", answer, 1)


async def test_two_empty_reply_objects_end_as_a_missing_report(make_rig):
    rig = make_rig()
    rig.client.replies = [turn(calls=[call("local_time", {})]), turn('{"messages":[]}'), turn('{"text":"","detail":""}')]
    task_id = rig.submit()
    await rig.wait_for_reports()
    task = rig.task(task_id)
    assert (task.state, task.reason, len(rig.client.chat_calls)) == ("failed", "missing_terminal", 3)
