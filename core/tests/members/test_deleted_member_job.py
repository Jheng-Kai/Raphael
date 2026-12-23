import asyncio

import pytest

from agent.conftest import FakeActions, FakeOpenRouter
from agent.test_service import Rig as AgentRig
from background.conftest import Plugins, Rig as BackgroundRig, call, report, turn
from background.test_local_commands import with_local_tools
from harness_kit import Wait
from raphael_core.agent.history import AgentHistory
from raphael_core.members.service import MembersService


class Host:
    def __init__(self):
        self.started, self.ended = asyncio.Event(), asyncio.Event()

    async def execute(self, command, **_):
        self.started.set()
        try:
            await asyncio.Event().wait()
        finally:
            self.ended.set()


@pytest.fixture
async def working(conn, tmp_path):
    plugins, host = Plugins(conn, tmp_path), Host()
    with_local_tools(plugins, conn).execute.side_effect = host.execute
    plugins.hub.settings.set("action_mode", "bypass")
    rig = BackgroundRig(conn, plugins)
    members = MembersService(conn, tmp_path, background=rig.service, now_ms=rig.wall)
    members.register(rig.rpc)
    agent = AgentRig(conn, FakeOpenRouter(), FakeActions(), team=members, background=rig.service, plugins=plugins.hub, gate=rig.gate)
    rig.service.use_team(members, agent.service.team_tool)
    alice = members.store.create_member(name="Alice", role="Engineer")
    thinking = Wait(report("Started."))
    rig.client.replies.extend([
        turn(calls=[call("local__local_exec", {"command": "sleep 30 && printf done > result.txt", "background": True})]), thinking])
    task = rig.service.submit(session_id="work", text="Write the result file", language="en", model="fake/model", member_id=alice.id)
    rig.service.attach_turn(task, AgentHistory(conn).add(session_id="work", question="Write the result file", route="delegate",
                                                         prefix="", text="", status="running", source="app", member_id=alice.id))
    await asyncio.wait_for(thinking.entered.wait(), 5)
    await asyncio.wait_for(host.started.wait(), 5)
    try:
        yield rig, alice.id, task, host, plugins.hub
    finally:
        await plugins.hub.aclose()
        await agent.aclose()
        await members.aclose()
        await rig.close()


async def ended_with_its_task(rig, task, hub, method, params):
    carrying = rig.service._active[task][0]
    answer = await rig.rpc.call(method, params)
    await asyncio.wait({carrying}, timeout=5)
    assert carrying.done() and task not in rig.service._runs
    [job] = hub.jobs.values()
    await asyncio.wait({job["task"]}, timeout=0)
    return answer, job["task"].done()


async def test_deleting_a_member_ends_the_command_its_task_started(working):
    rig, member, task, host, hub = working
    assert await ended_with_its_task(rig, task, hub, "members.delete", {"id": member}) == ({"deleted": True}, True)
    assert host.ended.is_set()


async def test_stopping_the_task_ends_the_command_it_started(working):
    rig, _, task, host, hub = working
    assert await ended_with_its_task(rig, task, hub, "worker.cancel", {"task_id": task}) == ({"cancelled": True}, True)
    assert host.ended.is_set()
