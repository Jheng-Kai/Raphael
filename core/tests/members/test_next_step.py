import asyncio
import json
from dataclasses import replace

import pytest

from agent.test_narration import chat
from agent.test_owner_questions import wired
from agent.test_service import make_rig
from background.conftest import plugins
from background.test_run import rig as task_rig
from harness_kit import message_args
from raphael_core.agent.chat_messages import Delivery
from raphael_core.agent.cli.drivers import Driver, Event
from raphael_core.agent.public_events import event_text
from raphael_core.background.snapshot import take_snapshot
from raphael_core.memory.tool_events import read
from .test_answering import client, setup, typed
from .test_fixed_tools import cli_brain, mcp


FIRST = {"question": "Which draft should I prepare?", "options": ["Short draft", "Detailed draft"]}
SECOND = {"question": "Ready to review?", "options": ["Show the draft"]}
ANSWER = "The outline is ready."


def offer(message=ANSWER, buttons=FIRST, *, end_turn=True):
    return {"message": message, "end_turn": end_turn, **buttons, "show_options": True}


def next_steps(turn):
    return [event for message in turn["messages"] if message["kind"] == "event"
            and (event := json.loads(message["text"])).get("type") == "next_step"]


def replies(turn):
    return [message["text"] for message in turn["messages"] if message["kind"] == "reply"]


def check_schema(description, schema):
    assert all(field in description for field in ("end_turn", "question", "options", "show_options"))
    assert schema["additionalProperties"] is False
    assert set(schema["required"]) == set(schema["properties"]) == set(offer())
    fields = schema["properties"]
    assert fields["question"]["type"] == "string"
    assert fields["show_options"]["type"] == fields["end_turn"]["type"] == "boolean"
    assert fields["options"]["type"] == "array" and fields["options"]["items"]["type"] == "string"
    assert (fields["options"]["minItems"], fields["options"]["maxItems"]) == (1, 2)


@pytest.mark.parametrize("source", ["app", "voice"])
async def test_the_api_offers_buttons_with_the_last_message_only_when_the_turn_finishes(setup, client, monkeypatch, source):
    rig, _ = setup
    finished = []
    resolve = rig.service._history.resolve

    def finish(turn_id, **values):
        if values["status"] == "done":
            finished.append(rig.history.messages([turn_id])[turn_id])
        return resolve(turn_id, **values)

    monkeypatch.setattr(rig.service._history, "resolve", finish)

    def first(**request):
        tools = {tool["function"]["name"]: tool["function"] for tool in request["tools"]}
        assert "next_step" not in tools
        check_schema(tools["send_message"]["description"], tools["send_message"]["parameters"])
        assert "Offer other next steps with question" in request["messages"][0]["content"]
        return chat("Private.", ("send_message", offer("The outline needs a title.", end_turn=False)))

    async def last(**request):
        [turn] = await rig.turns()
        assert replies(turn) == ["The outline needs a title."] and not next_steps(turn)
        return chat("Private.", ("send_message", offer(ANSWER, SECOND)))

    async def close(**request):
        [turn] = await rig.turns()
        assert replies(turn) == ["The outline needs a title.", ANSWER] and not next_steps(turn)
        return chat("Private closing words.")

    client.chats = [first, last, close]
    result = await typed(rig, "Prepare an outline.", 0, source=source, language="en")
    assert result["status"] == "done"
    [turn] = await rig.turns()
    assert next_steps(turn) == [{"type": "next_step", **SECOND}]
    assert len(finished) == 1 and next_steps({"messages": finished[0]}) == next_steps(turn)
    assert replies(turn) == ["The outline needs a title.", ANSWER]
    assert not turn["steps"] and not read(rig.conn, turn["id"]) and not client.reminders.calls
    [match] = rig.history.search("review")
    assert match.id == turn["id"] and "Ready to review? / Show the draft" in match.messages
    assert "Ready to review? / Show the draft" in rig.history.recent(1)[0].messages


async def test_a_member_can_resend_a_whole_answer_with_invalid_buttons_after_one_api_return(setup, client):
    rig, team = setup
    member = team.members.store.create_member(name="Writer", role="Writer")
    answer = "The draft needs one more review. " * 15
    args = offer(answer.strip(), {"question": "Continue?", "options": []})
    call = ("send_message", args)
    client.chats = [chat(answer, call), chat(answer, call), chat(answer)]
    result = await typed(rig, "Review the draft.", member.id, language="en")
    assert result["status"] == "done" and not client.reminders.calls
    assert "show_options" in client.chat_calls[1]["messages"][-1]["content"]
    [turn] = await rig.turns(member_id=member.id)
    assert replies(turn) == [answer.strip()] and not next_steps(turn)
    assert not any(row["kind"] == "progress" and "review" in row["text"] for row in turn["messages"])


@pytest.mark.parametrize("field", ["question", "options", "show_options"])
def test_a_missing_field_returns_the_message_once_then_sends_without_buttons(field):
    args = offer()
    del args[field]
    sent = []
    delivery = Delivery(sent.append, offers=True)
    first = delivery.send("first", args)
    assert first.kind == "bad_arguments" and field in first.content and not sent
    assert delivery.send("retry", args).ok
    assert [reply.text for reply in sent] == [ANSWER] and delivery.offer is None


def test_an_opening_without_buttons_is_sent_at_once_and_names_the_fields_the_last_message_needs():
    sent = []
    delivery = Delivery(sent.append, offers=True)
    opening = delivery.send("one", {"message": "I will read the outline first."})
    assert opening.ok and "ends the turn" in opening.content and "show_options" in opening.content
    delivery.worked()
    last = delivery.send("two", offer())
    assert last.ok and last.content == "Sent."
    assert [reply.text for reply in sent] == ["I will read the outline first.", ANSWER]
    assert delivery.offer == {"type": "next_step", **FIRST} and not delivery.options_returned


async def test_a_wrapped_send_heard_after_it_ran_is_no_later_work(setup, tmp_path, monkeypatch):
    rig, _ = setup
    cli_brain(rig, tmp_path)
    runs = []

    async def run(driver, *, endpoint, token, **kwargs):
        runs.append(kwargs["user"])
        http, rpc = mcp(endpoint, token)
        async with http:
            assert not (await rpc("tools/call", {"name": "send_message", "arguments": offer()}))["isError"]
        step = {"step_type": "tool", "step_index": 3, "tool_name": "call_mcp_tool", "tool_info": {
            "name": "call_mcp_tool", "parameters": {"ServerName": "raphael", "ToolName": "send_message", "Arguments": offer()}}}
        packets = iter([{"event": "step_update", "step_update": {**step, "state": state}} for state in ("ACTIVE", "DONE")]
                       + [{"event": "result", "result": {"status": "SUCCESS", "response": "The report was sent."}}])

        async def read():
            return next(packets)

        monkeypatch.setattr(driver, "_read", read)
        async for event in driver._antigravity():
            yield event

    monkeypatch.setattr(Driver, "run", run)
    await typed(rig, "Prepare a draft.", 0, language="en")
    [turn] = await rig.turns()
    assert len(runs) == 1 and turn["status"] == "done"
    assert replies(turn) == [ANSWER] and next_steps(turn) == [{"type": "next_step", **FIRST}]


def test_a_message_that_hides_its_buttons_is_never_returned_for_the_other_fields():
    sent = []
    delivery = Delivery(sent.append, offers=True)
    assert delivery.send("one", {"message": ANSWER, "show_options": False}).ok
    assert [reply.text for reply in sent] == [ANSWER] and delivery.offer is None and not delivery.options_returned


def test_a_missing_message_uses_the_one_correction_and_never_delivers_empty_text():
    sent = []
    delivery = Delivery(sent.append, offers=True)
    args = offer()
    del args["message"]
    returned = delivery.send("one", args)
    assert not returned.ok and "message" in returned.content and "show_options" in returned.content
    assert not delivery.send("two", args).ok and not sent
    assert delivery.send("three", {"message": ANSWER}).ok
    assert [item.text for item in sent] == [ANSWER] and delivery.offer is None


@pytest.mark.parametrize("invalid", [
    {"question": None}, {"question": " "}, {"question": "x" * 101},
    {"options": "Continue"}, {"options": []}, {"options": ["A", "B", "C"]},
    {"options": [2]}, {"options": [" "]}, {"options": ["One", "x" * 25]}, {"show_options": "true"},
])
def test_invalid_buttons_cost_one_return_per_turn_and_no_message_is_lost_or_duplicated(invalid):
    sent = []
    delivery = Delivery(sent.append, offers=True)
    args = {**offer(), **invalid}
    refused = delivery.send("first", args)
    assert not refused.ok and refused.kind == "bad_arguments" and not sent
    assert "100" in refused.content and "24" in refused.content and delivery.returns == 0
    delivery.worked()
    accepted = delivery.send("second", args)
    assert accepted.ok and delivery.offer is None
    assert delivery.send("second", offer()) == accepted and delivery.offer is None
    delivery.worked()
    assert delivery.send("third", {"message": "The title is ready."}).ok
    assert [reply.text for reply in sent] == [ANSWER, "The title is ready."]


@pytest.mark.parametrize("offers", [False, True])
async def test_the_offline_chat_sends_once_with_the_fields_its_turn_offers(offers):
    from raphael_core.app import EchoClient
    sent = []
    delivery = Delivery(sent.append, offers=offers)
    result = await EchoClient().chat_tools(messages=[], tools=[delivery.definition])
    [call] = result.calls
    assert call.name == "send_message" and set(call.arguments) == set(delivery.definition["function"]["parameters"]["properties"])
    assert delivery.send(call.id, call.arguments).ok
    assert len(sent) == 1 and delivery.offer is None


def test_a_corrected_offer_survives_receipt_replay_and_length_returns():
    sent = []
    delivery = Delivery(sent.append, offers=True)
    delivery.restore(["Earlier."])
    assert "Already sent" in delivery.send("old", {"message": "Earlier."}).content
    assert not delivery.send("incomplete", {"message": ANSWER, "end_turn": True}).ok
    first = offer(end_turn=False)
    receipt = delivery.send("one", first)
    assert receipt.ok
    delivery.retry()
    assert delivery.send("one", offer(buttons=SECOND)) == receipt
    assert "Already sent" in delivery.send("replay", offer(buttons=SECOND)).content
    assert delivery.send("long", offer("x" * 701, SECOND)).kind == "too_long"
    assert delivery.offer == {"type": "next_step", **FIRST}
    assert delivery.send("two", offer("Ready.", {"question": "q" * 100, "options": ["x" * 24]})).ok
    assert delivery.offer == {"type": "next_step", "question": "q" * 100, "options": ["x" * 24]}
    assert [reply.text for reply in sent] == [ANSWER, "Ready."]


async def test_hiding_options_accepts_empty_fields_and_withdraws_the_previous_offer(setup, client):
    rig, _ = setup
    client.chats = [chat("", ("send_message", offer(end_turn=False))),
                    chat("", ("send_message", {**message_args("The draft is done.", end_turn=True), "question": "", "options": []})),
                    chat("Private.")]
    await typed(rig, "Prepare a draft.", 0, language="en")
    [turn] = await rig.turns()
    assert replies(turn) == [ANSWER, "The draft is done."] and not next_steps(turn)
    assert not client.reminders.calls


async def test_a_waiting_owner_question_takes_the_place_of_optional_buttons(wired, client):
    rig, _ = wired
    client.chats = [chat("", ("send_message", offer(end_turn=False))), chat("", ("ask_owner", SECOND))]
    await typed(rig, "Prepare a draft.", 0, language="en")
    [turn] = await rig.turns()
    assert turn["owner_questions"][0]["state"] == "asked"
    assert replies(turn) == [ANSWER] and not next_steps(turn)


async def test_a_finished_turn_with_an_editable_draft_has_no_extra_buttons(wired, client):
    from raphael_core.agent.drafts import EmailDrafts
    rig, background = wired
    rig.service._drafts = EmailDrafts(rig.conn, background.plugins.hub, background.gate)
    fields = {"to": "reader@example.test", "subject": "Report", "body": "Prepared."}
    client.chats = [chat("", ("email_draft", fields)), chat("", ("send_message", offer())), chat("Private.")]
    await typed(rig, "Draft a report.", 0, language="en")
    [turn] = await rig.turns()
    assert turn["status"] == "done" and turn["drafts"]
    assert replies(turn) == [ANSWER] and not next_steps(turn)


@pytest.mark.parametrize("handover", [True, False])
def test_a_later_recovered_answer_withdraws_the_offer_on_the_earlier_message(handover):
    sent = []
    delivery = Delivery(sent.append, offers=True)
    assert delivery.send("first", offer(end_turn=False)).ok
    assert delivery.offer
    if handover:
        delivery.received()
        assert delivery.answered("Here is the result.", "en", plain=True, incomplete=False)
        assert sent[-1].text == "Here is the result."
    else:
        delivery.worked()
        reply = delivery.answer("Here is the result.", reminder_failed=True)
        assert reply.messages == [ANSWER, "Here is the result."]
    assert delivery.offer is None


@pytest.mark.parametrize("stop", [True, False])
async def test_stopping_or_failing_after_delivery_keeps_the_message_without_buttons(setup, client, stop):
    rig, _ = setup
    held = asyncio.Event()

    async def wait(**request):
        held.set()
        await asyncio.Event().wait()

    client.chats = [chat("", ("send_message", offer(end_turn=False)))]
    if stop:
        client.chats.append(wait)
        running = asyncio.create_task(typed(rig, "Prepare a draft.", 0, language="en"))
        await asyncio.wait_for(held.wait(), 5)
        await rig.call("agent.history.stop", {"session_id": "s1", "member_id": 0})
        await asyncio.gather(running, return_exceptions=True)
    else:
        client.chats.extend([chat("", ("local_time", {})) for _ in range(7)])
        await typed(rig, "Prepare a draft.", 0, language="en")
    [turn] = await rig.turns()
    assert turn["status"] == ("cancelled" if stop else "error")
    assert replies(turn).count(ANSWER) == 1 and not next_steps(turn)


@pytest.mark.parametrize("source", ["telegram", "slack", "discord"])
async def test_messaging_turns_keep_plain_delivery_and_cannot_publish_buttons(setup, client, source):
    rig, _ = setup
    client.chats = [chat("", ("send_message", offer())), chat("Private.")]
    result = await typed(rig, "Prepare a draft.", 0, source=source, language="en")
    assert result["status"] == "done"
    request = client.chat_calls[0]
    [tool] = [item["function"] for item in request["tools"] if item["function"]["name"] == "send_message"]
    assert set(tool["parameters"]["properties"]) == {"message", "end_turn"}
    assert "show_options" not in tool["description"] and "Offer other next steps" not in request["messages"][0]["content"]
    [turn] = await rig.turns()
    assert replies(turn) == [ANSWER] and not next_steps(turn)


@pytest.mark.parametrize("changes", [{}, {"room_id": 1}, {"routine_id": 1}, {"mode": "delegate"}, {"mode": "consult"}, {"mode": "work"}])
def test_rooms_tasks_and_delegates_cannot_offer_next_steps(task_rig, changes):
    task = replace(task_rig.store.get(task_rig.task_id), **changes)
    run = task_rig.run
    sent = []
    run._reply = sent.append
    system = run.offer_messages(task, None, False)
    assert "Offer other next steps" not in system
    tools = {item["function"]["name"]: item["function"] for item in run.snapshot.definitions}
    assert "next_step" not in tools
    if task.mode in ("work", "consult"):
        assert "send_message" not in tools
    else:
        assert set(tools["send_message"]["parameters"]["properties"]) == {"message", "end_turn"}
        assert run.delivery.send("one", {"message": ANSWER}).ok
        assert run.delivery.send("two", offer("Ready.")).ok and run.delivery.offer is None
        assert [item.text for item in sent] == [ANSWER, "Ready."]


@pytest.mark.parametrize("scope", [{"interactive": True}, {}, {"child": True}, {"routine": True}])
def test_no_tool_catalog_lists_or_finds_the_old_button_tool(scope):
    snapshot = take_snapshot(None, **scope)
    assert "next_step" not in snapshot.catalog()
    assert snapshot.ref("next_step") is None and snapshot.reveal("next_step") is None


async def test_a_resumed_cli_can_send_buttons_after_a_retired_tool_call(setup, tmp_path, monkeypatch):
    rig, _ = setup
    cli_brain(rig, tmp_path)
    session = "raphael-codex-v1:kept"
    rig.service._cli_sessions.put(0, "cli:codex:test", session)
    rig.service._cli_sessions.put_context(0, "cli:codex:test", session, {"turn": 1, "send_message": True})
    seen = []

    async def run(driver, *, endpoint, token, system, **kwargs):
        seen.append(kwargs["session"])
        http, rpc = mcp(endpoint, token)
        async with http:
            tools = {item["name"]: item for item in (await rpc("tools/list", {}))["tools"]}
            assert "next_step" not in tools
            check_schema(tools["send_message"]["description"], tools["send_message"]["inputSchema"])
            assert "Offer other next steps with question" in system
            old = await http.post(endpoint, json={"jsonrpc": "2.0", "id": 77, "method": "tools/call",
                                                  "params": {"name": "next_step", "arguments": FIRST}})
            assert old.json()["error"] == {"code": -32601, "message": "Unknown method or tool"}
            first = await rpc("tools/call", {"name": "send_message", "arguments": {"message": ANSWER, "end_turn": True}})
            assert first["isError"] and "show_options" in first["content"][0]["text"]
            result = await rpc("tools/call", {"name": "send_message", "arguments": offer()})
            assert not result["isError"]
        yield Event("final", "Private.")

    monkeypatch.setattr(Driver, "run", run)
    await typed(rig, "Prepare a draft.", 0, language="en")
    assert seen == [session]
    [turn] = await rig.turns()
    assert turn["status"] == "done" and replies(turn) == [ANSWER]
    assert next_steps(turn) == [{"type": "next_step", **FIRST}]
    assert not read(rig.conn, turn["id"])


def test_a_shown_next_step_reads_as_its_question_and_answers_in_later_context():
    event = json.dumps({"type": "next_step", "question": "Open the PR now?", "options": ["Open it", "Not yet"]})
    assert event_text(event) == "Open the PR now? / Open it / Not yet"
