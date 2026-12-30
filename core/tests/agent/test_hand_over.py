import pytest


from .conftest import FakeBackground
from .test_service import make_rig, spoken  # noqa: F401


@pytest.fixture
def background():
    return FakeBackground()


@pytest.fixture
def rig(make_rig, background):
    return make_rig(background=background)


def some_briefs():
    from raphael_core.background.brief import TaskBrief, ToolUse

    return [
        TaskBrief(2, "send the report to Ann", "running", 4, (ToolUse("Gmail", "send", "cut_off"),), None, None),
        TaskBrief(1, "look up tea", "done", 3, (), "Found three kinds.", 5),
    ]  # fmt: skip


async def test_a_spoken_answer_sees_work_in_progress_in_the_same_request(
    rig, client, background
):
    background.briefs = some_briefs()
    client.chats.append(spoken("答", "還在做。"))
    await rig.ask("寄出去了嗎", language="zh-TW")
    [call] = client.chat_calls
    messages = str(call["messages"])
    assert "<background_tasks>" in messages and "send the report to Ann" in messages
    assert "Gmail / send: cut_off (unknown whether it ran)" in messages
    assert not client.json_calls


async def test_nothing_about_the_background_is_added_when_there_are_no_tasks(rig, client, background):
    client.chats.append(spoken("答", "好。"))
    await rig.ask("你好嗎", language="zh-TW")
    assert "background_tasks" not in str(client.chat_calls[0]["messages"])


async def test_a_background_that_cannot_be_read_does_not_stop_the_request(rig, client, background):
    def broken(**kwargs):
        raise RuntimeError("PRIVATE")

    background.brief_for_assistant = broken
    client.chats.append(spoken("答", "好。"))
    result = await rig.ask("你好嗎", language="zh-TW")
    assert result["text"] == "好。" and "PRIVATE" not in str(result)


async def test_the_tasks_go_with_the_history_when_it_is_cleared_and_are_never_pruned(
    rig, client, background
):
    client.chats.append(spoken())
    await rig.ask("do it", language="en")
    assert await rig.call("agent.history.clear") == {"deleted": 1}
    assert background.cleared == 1
    assert not hasattr(background, "pruned")
