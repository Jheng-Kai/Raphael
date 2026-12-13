import json

import pytest

from agent.test_narration import chat
from raphael_core.agent.cli.drivers import Driver, Event
from raphael_core.background.snapshot import take_snapshot
from raphael_core.memory.tool_events import read
from .test_answering import client, live_said, setup, typed
from .test_fixed_tools import cli_brain, mcp


FIRST = {"question": "Which draft should I prepare?", "options": ["Short draft", "Detailed draft"]}
SECOND = {"question": "Ready to review?", "options": ["Show the draft"]}


def next_steps(turn):
    return [event for message in turn["messages"] if message["kind"] == "event"
            and (event := json.loads(message["text"])).get("type") == "next_step"]


async def test_next_step_is_offered_and_saved_with_the_finished_owner_turn(setup, client):
    rig, _ = setup

    def answer(**kwargs):
        tool = next(item["function"] for item in kwargs["tools"] if item["function"]["name"] == "next_step")
        assert tool["parameters"]["required"] == ["question", "options"]
        return chat("The outline is ready.", ("next_step", FIRST), ("next_step", SECOND))

    client.chats = [answer, live_said("The outline is ready.")]
    result = await typed(rig, "Prepare an outline.", 0, language="en")
    assert result["status"] == "done"
    [turn] = await rig.turns()
    assert next_steps(turn) == [{"type": "next_step", **SECOND}]
    receipts = [item for item in read(rig.conn, turn["id"]) if item["tool"] == "next_step"]
    assert [item["outcome"] for item in receipts] == ["ok", "ok"]
    assert all("shown" in item["redacted_result"].lower() for item in receipts)


async def test_an_answer_said_with_the_next_step_call_is_the_whole_reply_never_a_short_work_line(setup, client):
    rig, _ = setup
    answer = "My advice is to fix main first, then pick each fix into the release. " + "Every fix lands in main before the release. " * 3
    client.chats = [chat(answer.strip(), ("next_step", FIRST)), live_said("Settle it with a button.")]
    await typed(rig, "How should a release be fixed?", 0, language="en")
    [turn] = await rig.turns()
    assert any(answer.strip() in message["text"] for message in turn["messages"] if message["kind"] == "reply")
    assert not any("My advice" in message["text"] for message in turn["messages"] if message["kind"] == "progress")
    assert next_steps(turn) == [{"type": "next_step", **FIRST}]


@pytest.mark.parametrize("said_before", [False, True])
async def test_the_card_comes_before_the_answer_and_the_whole_answer_after_it_is_shown_once(setup, client, said_before):
    rig, _ = setup
    answer = ("My advice is to fix main first, then pick each fix into the release. "
              + "Every fix lands in main before the release. " * 3).strip()
    offered = {}

    def card(**kwargs):
        offered.update(next(item["function"] for item in kwargs["tools"] if item["function"]["name"] == "next_step"))
        return chat(answer if said_before else "", ("next_step", FIRST))

    client.chats = [card, live_said(answer)]
    await typed(rig, "How should a release be fixed?", 0, language="en")
    [turn] = await rig.turns()
    assert "call it before you answer" in offered["description"].lower()
    [receipt] = [item for item in read(rig.conn, turn["id"]) if item["tool"] == "next_step"]
    assert "write your whole answer now" in receipt["redacted_result"].lower()
    replies = [message["text"] for message in turn["messages"] if message["kind"] == "reply"]
    assert sum(text.count(answer) for text in replies) == 1
    assert next_steps(turn) == [{"type": "next_step", **FIRST}]


@pytest.mark.parametrize("arguments", [
    {}, {**FIRST, "extra": True}, {**FIRST, "question": 2},
    {**FIRST, "question": " "}, {**FIRST, "question": "x" * 101},
    {**FIRST, "options": "Continue"}, {**FIRST, "options": []},
    {**FIRST, "options": ["A", "B", "C"]}, {**FIRST, "options": [2]},
    {**FIRST, "options": [" "]}, {**FIRST, "options": ["x" * 25]},
])
async def test_next_step_refuses_invalid_arguments_without_a_card(setup, client, arguments):
    rig, _ = setup
    client.chats = [chat("", ("next_step", arguments)), live_said("The draft is ready.")]
    await typed(rig, "Prepare a draft.", 0, language="en")
    [turn] = await rig.turns()
    assert next_steps(turn) == []
    [receipt] = [item for item in read(rig.conn, turn["id"]) if item["tool"] == "next_step"]
    assert receipt["outcome"] == "bad_arguments"
    assert receipt["redacted_result"]


@pytest.mark.parametrize("source", ["telegram", "slack", "discord"])
async def test_messaging_turns_cannot_offer_or_call_next_step(setup, client, source):
    rig, _ = setup

    def answer(**kwargs):
        assert all(item["function"]["name"] != "next_step" for item in kwargs["tools"])
        return chat("", ("next_step", FIRST))

    client.chats = [answer, live_said("The draft is ready.")]
    result = await typed(rig, "Prepare a draft.", 0, source=source, language="en")
    assert result["status"] == "done"
    [turn] = await rig.turns()
    assert next_steps(turn) == []


@pytest.mark.parametrize("scope", [{"interactive": True}, {}, {"child": True}, {"routine": True}])
def test_non_owner_snapshots_do_not_expose_next_step(scope):
    snapshot = take_snapshot(None, **scope)
    assert "next_step" not in snapshot.catalog()
    assert snapshot.ref("next_step") is None


async def test_next_step_is_callable_through_the_raphael_mcp_server(setup, tmp_path, monkeypatch):
    rig, _ = setup
    cli_brain(rig, tmp_path)

    async def run(driver, *, endpoint, token, **kwargs):
        http, rpc = mcp(endpoint, token)
        async with http:
            assert "next_step" in {item["name"] for item in (await rpc("tools/list", {}))["tools"]}
            result = await rpc("tools/call", {"name": "next_step", "arguments": SECOND})
            assert not result.get("isError")
            assert "shown" in result["content"][0]["text"].lower()
        yield Event("final", "Here is the draft.")

    monkeypatch.setattr(Driver, "run", run)
    assert (await typed(rig, "Prepare a draft.", 0, language="en"))["status"] == "done"
    [turn] = await rig.turns()
    assert next_steps(turn) == [{"type": "next_step", **SECOND}]


def test_a_shown_next_step_reads_as_its_question_and_answers_in_later_context():
    from raphael_core.agent.public_events import event_text
    event = json.dumps({"type": "next_step", "question": "Open the PR now?", "options": ["Open it", "Not yet"]})
    assert event_text(event) == "Open the PR now? / Open it / Not yet"
