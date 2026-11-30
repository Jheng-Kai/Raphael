"""A waiting question belongs to its task: the owner may always answer it, the member that handed the task over may answer
what that task asks, and no other member may. An answer is never an approval: permission cards stay the owner's alone."""
import json

import pytest

from raphael_core.agent.history import AgentHistory
from raphael_core.agent.owner_questions import Answerer
from raphael_core.agent.speaker import RAPHAEL, Speaker
from raphael_core.members.store import MemberStore
from raphael_core.protocol import INVALID_PARAMS, RpcError

from .conftest import ARGUMENT, call, report, turn, until, use
from .test_handoff import args, setup, team_of, unused
from .test_questions import questions

CARD = {"question": "Which day suits you?", "options": ["Monday", "Tuesday"]}


async def handed_over_and_asking(rig, *, request="Plan the visit and ask which day suits.", stage="plan"):
    target, source = setup(rig, room=False)
    rig.client.replies.extend([turn("", [call("ask_owner", CARD, "ask")])])
    receipt = rig.service.handoff(RAPHAEL, args(target, request=request, stage_id=stage), source_turn_id=source.id, language="en")
    assert receipt.ok
    task_id = receipt.data["task_id"]
    await until(lambda: rig.task(task_id).state == "waiting")
    [question] = rig.service.owner_questions.pending()
    assert question["task_id"] == task_id and question["state"] == "asked"
    return target, source, task_id, question


def goes_on(text):
    return [turn("", [call("local_time", {}, "t")]), report(text)]


def another_member(rig, name="Planner"):
    return MemberStore(rig.conn).create_member(name=name, role=name).id


def row(rig, identifier):
    return rig.conn.execute("SELECT result FROM owner_questions WHERE id=?", (identifier,)).fetchone()[0]


async def test_a_member_that_did_not_hand_the_task_over_cannot_answer_its_question(make_rig):
    rig = make_rig()
    _, _, task_id, question = await handed_over_and_asking(rig)
    stranger = another_member(rig)
    with pytest.raises(RpcError) as refused:
        await rig.service.answer_as_member(stranger, {"id": question["id"], "answer": "Monday"})
    assert refused.value.code == INVALID_PARAMS and refused.value.data == {"kind": "not_yours"}
    assert row(rig, question["id"]) is None
    assert rig.task(task_id).state == "waiting"
    assert [item["id"] for item in rig.service.owner_questions.pending()] == [question["id"]]


async def test_a_refusal_holds_for_a_skip_a_list_and_a_dismissal_alike(make_rig):
    rig = make_rig()
    _, _, _, question = await handed_over_and_asking(rig)
    stranger = another_member(rig)
    for params in ({"id": question["id"], "answer": ["Monday"]}, {"id": question["id"], "skip": True},
                   {"id": question["id"], "answer": None}, {"id": question["id"], "answer": "not even an option"}):
        with pytest.raises(RpcError) as refused:
            await rig.service.answer_as_member(stranger, params)
        assert refused.value.data == {"kind": "not_yours"}
    assert row(rig, question["id"]) is None


async def test_the_member_that_handed_the_task_over_answers_and_the_task_goes_on(make_rig):
    rig = make_rig()
    _, _, task_id, question = await handed_over_and_asking(rig)
    rig.client.replies.extend(goes_on("Booked for Tuesday."))
    result = await rig.service.answer_as_member(RAPHAEL.id, {"id": question["id"], "answer": "Tuesday"})
    assert result == {"status": "answered"}
    assert json.loads(row(rig, question["id"])) == {"state": "answered", "answer": "Tuesday"}
    await until(lambda: rig.task(task_id).state == "done")
    assert "Tuesday" in json.dumps(rig.client.chat_calls[-1]["messages"], ensure_ascii=False)


async def test_the_member_that_handed_the_task_over_sees_the_question_and_a_stranger_does_not(make_rig):
    rig = make_rig()
    _, _, _, question = await handed_over_and_asking(rig)
    stranger = another_member(rig)
    assert [item["id"] for item in rig.service.owner_questions.waiting_for(RAPHAEL.id)] == [question["id"]]
    assert rig.service.owner_questions.waiting_for(stranger) == []


async def test_the_owner_answers_whoever_handed_the_task_over(make_rig):
    rig = make_rig()
    _, _, task_id, question = await handed_over_and_asking(rig)
    rig.client.replies.extend(goes_on("Booked for Monday."))
    await rig.rpc.call("owner_questions.answer", {"id": question["id"], "answer": "Monday"})
    assert json.loads(row(rig, question["id"])) == {"state": "answered", "answer": "Monday"}
    await until(lambda: rig.task(task_id).state == "done")


async def test_the_owner_may_dismiss_a_question_a_member_may_not(make_rig):
    rig = make_rig()
    _, _, task_id, question = await handed_over_and_asking(rig)
    with pytest.raises(RpcError) as refused:
        await rig.service.answer_as_member(RAPHAEL.id, {"id": question["id"], "answer": None})
    assert refused.value.data == {"kind": "owner_only"}
    assert row(rig, question["id"]) is None
    rig.client.replies.extend(goes_on("Nothing booked."))
    await rig.rpc.call("owner_questions.answer", {"id": question["id"], "answer": None})
    assert json.loads(row(rig, question["id"])) == {"state": "cancelled"}
    await until(lambda: rig.task(task_id).state in ("done", "failed"))


async def test_a_question_stays_answerable_after_more_work_is_handed_to_the_same_member(make_rig):
    rig = make_rig()
    target, source, task_id, question = await handed_over_and_asking(rig)
    reviewer = Speaker(id=another_member(rig, "Reviewer"), name="Reviewer", model=target.model)
    rig.service.use_team(team_of(target, reviewer), unused)
    rig.client.replies.extend(goes_on("Looked it over."))
    second = rig.service.handoff(RAPHAEL, args(target, request="Check the guest list.", stage_id="guests"), source_turn_id=source.id,
                                 language="en")
    assert second.ok and second.data["task_id"] != task_id
    await until(lambda: rig.task(second.data["task_id"]).state in ("done", "failed"))
    assert rig.task(task_id).state == "waiting" and row(rig, question["id"]) is None
    assert [item["id"] for item in rig.service.owner_questions.pending()] == [question["id"]]
    assert [item["id"] for item in rig.service.owner_questions.waiting_for(RAPHAEL.id)] == [question["id"]]
    rig.client.replies.extend(goes_on("Booked for Monday."))
    await rig.service.answer_as_member(RAPHAEL.id, {"id": question["id"], "answer": "Monday"})
    await until(lambda: rig.task(task_id).state == "done")


async def test_a_question_that_a_task_asks_for_itself_is_not_the_members_to_answer(make_rig):
    rig = make_rig()
    target, _ = setup(rig, room=False)
    rig.client.replies.append(turn("", [call("ask_owner", CARD, "ask")]))
    origin = AgentHistory(rig.conn, rig.wall).add(session_id="own", question="Ask me something", route="delegate", prefix="", text="",
                                                  status="running", scope="private")
    task_id = rig.submit("Ask me something", session="own")
    rig.service.attach_turn(task_id, origin)
    await until(lambda: rig.task(task_id).state == "waiting")
    [question] = rig.service.owner_questions.pending()
    for member in (target.id, RAPHAEL.id):
        with pytest.raises(RpcError):
            await rig.service.answer_as_member(member, {"id": question["id"], "answer": "Monday"})
    assert row(rig, question["id"]) is None


async def test_the_member_that_handed_a_task_over_cannot_press_its_permission_card(make_rig, plugins, calls):
    rig = make_rig()
    await plugins.connect(note="T2")
    target, source = setup(rig, room=False)
    rig.client.replies.extend([turn("Noting.", [use("Notes__note", {"text": ARGUMENT}, "c1")]), report("Noted.")])
    receipt = rig.service.handoff(RAPHAEL, args(target, request="Write the note.", stage_id="note"), source_turn_id=source.id, language="en")
    task_id = receipt.data["task_id"]
    await until(lambda: questions(rig))
    asked = questions(rig)[-1]
    assert asked["task_id"] == task_id
    with pytest.raises(RpcError) as refused:
        rig.service.answer(task_id, asked["question_id"], True, answerer=Answerer(RAPHAEL.id))
    assert refused.value.data == {"kind": "not_yours"}
    assert calls == [] and rig.task(task_id).state == "waiting"
    assert rig.service.answer(task_id, asked["question_id"], True) == "approved"
    await until(lambda: rig.task(task_id).state in ("done", "failed"))
    assert calls == ["note"]


async def test_a_member_answering_a_card_that_is_not_a_plain_question_is_refused(make_rig):
    rig = make_rig()
    _, _, task_id, question = await handed_over_and_asking(rig)
    with rig.conn:
        rig.conn.execute("UPDATE owner_questions SET kind='connect_app' WHERE id=?", (question["id"],))
    with pytest.raises(RpcError) as refused:
        await rig.service.answer_as_member(RAPHAEL.id, {"id": question["id"], "answer": "Monday"})
    assert refused.value.data == {"kind": "not_yours"}
    assert row(rig, question["id"]) is None
