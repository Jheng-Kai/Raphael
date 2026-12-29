import asyncio
from types import SimpleNamespace

import pytest

from harness_kit import ScriptedModel
from raphael_core.agent.effects import builtin_writes
from raphael_core.agent.policy import Tier
from raphael_core.agent.tools import ToolResult
from raphael_core.background.snapshot import take_snapshot
from raphael_core.members.service import MembersService
from raphael_core.worker import loop as worker_loop

from background.test_run import Rig
from .test_narration import chat, use
from .test_plugins import plugins
from .test_service import make_rig


@pytest.mark.parametrize(("name", "arguments"), [
    ("show", {}), ("show_page", {}), ("update_page", {}), ("request_secret", {}),
    ("connect_app", {}), ("connect_messaging", {}),
])
def test_observations_and_display_tools_do_not_create_effects(name, arguments):
    assert not builtin_writes(name, Tier.T0, arguments)


async def test_ask_member_uses_its_own_deadline(conn, plugins, monkeypatch):
    monkeypatch.setattr(worker_loop, "TOOL_DEADLINE_S", 0.01)
    async def exchange(name, arguments):
        await asyncio.sleep(0.03)
        return ToolResult(name, True, {"answer": "The requested answer."})

    rig = Rig(conn, plugins, team=exchange, snapshot=take_snapshot(plugins.hub, team=["ask_member"]))
    try:
        result = await rig.tool("ask_member", {"member": "Sample", "request": "What is the answer?"})
    finally:
        await rig.meteo.http.aclose()
    assert "The requested answer." in result["content"]


async def test_computer_server_reads_keep_the_general_deadline(conn, plugins, monkeypatch):
    from raphael_core.integrations.client import CallOutcome

    entered = []

    async def backend(server, name, arguments, **kwargs):
        entered.append(name)
        await asyncio.sleep(0.05)
        return CallOutcome("A late result.", False)

    await plugins.connect(name="computer", look="T0")
    monkeypatch.setattr(plugins.hub, "offered_for", lambda _: plugins.hub.offered(), raising=False)
    monkeypatch.setattr(plugins.hub._connector, "call_tool", backend)
    monkeypatch.setattr(worker_loop, "TOOL_DEADLINE_S", 0.01)
    rig = Rig(conn, plugins)
    try:
        result = await rig.tool("computer__look", {"topic": "sample"})
    finally:
        await rig.meteo.http.aclose()
    assert entered == ["look"]
    assert result["result_class"] == "failed_before_effect"


async def test_foreground_tool_deadlines_follow_the_tool_name(conn, client, plugins, make_rig, monkeypatch, tmp_path):
    monkeypatch.setattr(worker_loop, "TOOL_DEADLINE_S", 0.02)
    entered = []

    async def look(server, name, arguments, **kwargs):
        entered.append((server.name, name))
        await asyncio.Event().wait()

    async def colleague(*args, **kwargs):
        await asyncio.sleep(0.06)
        return True, "The requested answer.", ""

    await plugins.connect(name="computer", look="T0")
    monkeypatch.setattr(plugins.hub, "offered_for", lambda _: plugins.hub.offered(), raising=False)
    monkeypatch.setattr(plugins.hub._connector, "call_tool", look)
    team = MembersService(conn, tmp_path, background=SimpleNamespace())
    team.store.create_member(name="Reader", role="Research")
    rig = make_rig(plugins=plugins.hub, team=team)
    monkeypatch.setattr(rig.service, "answer_for", colleague)
    model = ScriptedModel(
        chat("", use("computer__look", {"topic": "sample"})),
        chat("", use("ask_member", {"member": "Reader", "request": "What is the answer?"})),
        chat('{"text":"Checked."}'),
    )
    monkeypatch.setattr(client, "chat_tools", model.chat_tools)
    async with asyncio.timeout(5):
        await rig.call("agent.ask", {"session_id": "typed", "source": "app",
                                    "ui_language": "en", "text": "Check the sample and ask Reader about it."})
    assert entered == [("computer", "look")]
    assert "Failed before effect. Nothing changed." in model.chat_calls[1]["messages"][-1]["content"]
    assert "The requested answer." in model.chat_calls[2]["messages"][-1]["content"]
