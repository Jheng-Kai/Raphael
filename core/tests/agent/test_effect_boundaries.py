import asyncio

import pytest

from raphael_core.agent.effects import builtin_writes
from raphael_core.agent.policy import Tier
from raphael_core.agent.tools import ToolResult
from raphael_core.background.snapshot import take_snapshot
from raphael_core.worker import loop as worker_loop

from background.test_run import Rig
from .test_plugins import plugins


@pytest.mark.parametrize(("name", "arguments"), [
    ("show", {}), ("show_page", {}), ("update_page", {}), ("request_secret", {}),
    ("connect_app", {}), ("connect_messaging", {}), ("computer_hand_over", {}),
    ("computer", {"action": "screenshot"}), ("computer", {"action": "read"}),
])
def test_observations_and_display_tools_do_not_create_effects(name, arguments):
    assert not builtin_writes(name, Tier.T0, arguments)


@pytest.mark.parametrize("action", ["click", "type", "key", "scroll", "drag"])
def test_computer_input_is_an_effect(action):
    assert builtin_writes("computer", Tier.T0, {"action": action})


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
