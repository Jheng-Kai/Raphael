import asyncio

import pytest

from agent.conftest import FakeActions, client  # noqa: F401
from agent.test_narration import chat
from agent.test_service import Rig as AgentRig
from harness_kit import Wait
from members.test_answering import Team, live_said, member, typed
from raphael_core.agent.history import AgentHistory
from raphael_core.brain import db

from .conftest import call, report, turn, until
from .test_handoff import WRITTEN_REPORT, args


@pytest.fixture
async def office(make_rig, conn, tmp_path, client):  # noqa: F811
    rig = make_rig()
    team = Team(conn, tmp_path)
    editor, writer, other = (member(team, name=name).id for name in ("Editor", "Writer", "Other"))
    team.members._background = rig.service
    agent = AgentRig(conn, client, FakeActions(), team=team.members, background=rig.service, gate=rig.gate)
    team.members.register(agent.rpc)
    rig.service.use_team(team.members, agent.service.team_tool)
    rig.service.use_owner_tools(agent.service.background_owner_tool)
    writer_member = next(item for item in team.members.store.members() if item.id == writer)
    client.chats = [chat("Sending.", ("handoff", args(writer_member, request="Write the report"))), live_said("Assigned.")]
    yield rig, agent, editor, writer, other
    await agent.aclose()
    await team.members.aclose()
    await team.memory.aclose()


async def handed_on(rig, agent, editor, writer):
    await typed(agent, "Ask Writer to write the report", editor, language="en")
    [(task,)] = rig.conn.execute("SELECT id FROM worker_tasks WHERE member_id=?", (writer,))
    return task


async def kept(agent, writer):
    return (WRITTEN_REPORT, "done") in [(turn["text"], turn["status"]) for turn in await agent.turns(member_id=writer)]


@pytest.mark.parametrize("gone", ["the member that asked", "another member"])
@pytest.mark.parametrize("how", ["members.delete", "agent.history.clear"])
async def test_a_colleagues_finished_report_and_its_page_stay_when_a_member_goes(office, gone, how):
    rig, agent, editor, writer, other = office
    rig.client.replies = [turn("", [call("show_page", {"title": "Quarter", "html": "<p>Quarter</p>"}, "c1")]),
                          report(WRITTEN_REPORT), report("Checked.")]
    task = await handed_on(rig, agent, editor, writer)
    await until(lambda: rig.task(task).state == "done")
    [(page,)] = rig.conn.execute("SELECT id FROM pages WHERE member_id=?", (writer,))
    identifier = editor if gone == "the member that asked" else other
    await agent.call(how, {"id": identifier} if how == "members.delete" else {"member_id": identifier})
    assert await kept(agent, writer)
    assert (await agent.call("pages.open", {"id": page}))["title"] == "Quarter"
    assert how == "members.delete" or await agent.turns(member_id=identifier) == []


async def test_work_a_colleague_is_doing_ends_in_its_own_conversation(office):
    rig, agent, editor, writer, _ = office
    working = Wait(report(WRITTEN_REPORT))
    rig.client.replies = [working, report("Checked.")]
    task = await handed_on(rig, agent, editor, writer)
    await asyncio.wait_for(working.entered.wait(), 5)
    assert await agent.call("members.delete", {"id": editor}) == {"deleted": True}
    assert [turn["status"] for turn in await agent.turns(member_id=writer) if turn["route"] == "worker"] == ["running"]
    working.release()
    await until(lambda: rig.task(task).state == "done")
    assert await kept(agent, writer)


def test_an_older_database_keeps_handed_work_and_lets_go_of_the_exchange(tmp_path, monkeypatch):
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 127)
        db.connect(tmp_path / "old.db").close()
    conn = db.connect(tmp_path / "old.db")
    try:
        with conn:
            conn.executemany("INSERT INTO members (id, name, role, position, created_at_ms) VALUES (?, ?, 'R', ?, 1)", [(5, "Editor", 0), (6, "Writer", 1)])
            conn.execute("INSERT INTO conversations (id, member_id, title, created_at_ms, updated_at_ms, is_default) VALUES (60, 6, '', 1, 1, 1)")
        history = AgentHistory(conn)
        common = {"question": "Write it", "prefix": "", "text": "Done", "status": "done", "member_id": 6, "peer_id": 5, "conversation_id": 60}
        history.add(session_id="work:1", route="worker", source="worker", scope="private", **common)
        history.add(session_id="handoff:1", route="exchange", source="member", scope="exchange", **common)
        with conn:
            conn.execute("DELETE FROM members WHERE id=5")
        assert [row[0] for row in conn.execute("SELECT route FROM agent_turns")] == ["worker"]
    finally:
        conn.close()
