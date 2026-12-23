import asyncio

import pytest

from raphael_core.agent.delegate import DELEGATE_TASK
from raphael_core.brain.settings import SettingsStore

from .conftest import call, report, turn, until, use
from .test_alarm import pair
from .test_delegate import children, member_turn, team_of


@pytest.mark.parametrize(("child_cost", "ending", "calls"), [
    (.07, ("limit", "limit_cost"), [True, False]), (.04, ("done", None), [True, True])], ids=["past the cap", "within the cap"])
async def test_a_request_lost_to_a_timeout_counts_before_it_is_made_again(make_rig, monkeypatch, child_cost, ending, calls):
    monkeypatch.setattr("raphael_core.failures.RETRY_WAITS", (0,))
    rig = make_rig()
    SettingsStore(rig.conn).set("worker_cost_cap_usd", .10)
    member, source = member_turn(rig)

    async def delegate(speaker, name, arguments, *, language, source_turn_id, **kwargs):
        return await rig.service.delegate(speaker, arguments, source_turn_id=source_turn_id, language=language)

    rig.service.use_team(team_of(member), delegate)
    rig.client.replies = [
        turn("", [use(DELEGATE_TASK, {"goal": "Check part one"})], cost=.02),
        report("Part one checked.", cost=child_cost),
        TimeoutError("Request timed out"), report("Done."),
    ]
    task = rig.service.submit(session_id="own", text="Check both parts", language="en", model="fake/model", member_id=member.id)
    rig.service.attach_turn(task, source.id)
    await until(lambda: rig.task(task).state in ("done", "limit", "failed"))
    assert [row[0] for row in rig.conn.execute("SELECT cost_usd FROM spend WHERE estimated")] == [.02]
    assert (rig.task(task).state, rig.task(task).reason) == ending
    assert [bool(made["tools"]) for made in rig.client.chat_calls[2:]] == calls


@pytest.mark.parametrize("asks", [True, False], ids=["asks the owner on the way", "works straight on"])
async def test_what_sub_workers_spent_still_counts_after_the_owner_answered(pair, asks):
    rig, agent, members, _ = pair
    rig.service._settings.set("worker_cost_cap_usd", 0.10)
    member = members.store.create_member(name="Writer", role="Writer")
    origin = agent.history.add(session_id="work", question="Split the job", route="worker", source="worker",
                               member_id=member.id, prefix="", text="", status="running")
    middle = call("ask_owner", {"question": "Which day?"}, "ask") if asks else call("local_time", {}, "time")
    rig.client.replies = [
        turn(calls=[use(DELEGATE_TASK, {"goal": "Read the brief"}, "part")], cost=0.01),
        report("The brief is ready.", cost=0.06),
        turn(calls=[middle], cost=0.01),
        turn(calls=[call("local_time", {}, "next")], cost=0.03),
        report("Checked.", cost=0.001),
    ]
    task = rig.service.submit(session_id="work", text="Split the job", language="en", model="fake/model", member_id=member.id)
    rig.service.attach_turn(task, origin)
    await asyncio.wait_for(rig.service._active[task][0], 5)
    assert [child["cost_usd"] for child in children(rig)] == [0.06]
    if asks:
        [question] = rig.service.owner_questions.for_turn(origin)
        await rig.rpc.call("owner_questions.answer", {"id": question["id"], "answer": "Tuesday"})
        await asyncio.wait_for(rig.service._active[task][0], 5)
    assert rig.task(task).cost_usd == pytest.approx(0.051)
    assert (rig.task(task).reason, bool(rig.client.chat_calls[-1]["tools"])) == ("limit_cost", False)
