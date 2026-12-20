import asyncio

import pytest

from raphael_core.agent.safety import ASK
from .test_connection_management import wired_connections  # noqa: F401
from .test_service import make_rig  # noqa: F401
from .test_narration import chat, typed, use
from background.conftest import plugins  # noqa: F401

def install_rules(background, screening, tool="routine_delete"):
    from raphael_core.agent.safety import SafetyGuard, SafetyRules, narrow_scope

    rules = SafetyRules(background.gate._settings._conn)
    background.gate._safety = SafetyGuard(rules, None)
    if screening == "rule asks":
        row = rules.always(narrow_scope(tool), "Manage routines", "en")
        rules.update(row.id, verdict=ASK)
    elif screening == "member asks":
        rules.create("Change a schedule", ASK)
        return {"ask_first": "This stops the report."}
    return {}


async def own_routine(agent):
    return (await agent.call("routines.create", {"member_id": 0, "title": "Morning report", "prompt": "Read the report",
                                                 "schedule": {"kind": "daily", "time": "09:00"}}))["routine"]


@pytest.mark.parametrize("screening", ["no rule", "rule asks", "member asks"])
@pytest.mark.parametrize("mode", ["ask", "direct", "bypass"])
async def test_a_confirmed_routine_delete_finishes_the_turn(wired_connections, client, mode, screening):
    agent, background = wired_connections
    agent.settings.set("action_mode", mode)
    extra = install_rules(background, screening)
    routine = await own_routine(agent)
    client.chats = [chat("Delete.", use("routine_delete", {"id": routine["id"], **extra})), chat("Deleted.")]
    asked = await asyncio.wait_for(typed(agent, "Delete Morning report"), 10)
    assert asked["status"] == ("done" if mode == "bypass" and screening == "no rule" else "confirm")
    if asked["status"] == "confirm":
        asked = await asyncio.wait_for(agent.confirm(asked["confirm"]["id"]), 10)
    assert asked["status"] == "done"
    assert not agent.service._team.store.routine(routine["id"])


@pytest.mark.parametrize("screening", ["rule asks", "member asks"])
@pytest.mark.parametrize("mode", ["ask", "direct", "bypass"])
async def test_a_declined_routine_delete_keeps_the_routine(wired_connections, client, mode, screening):
    agent, background = wired_connections
    agent.settings.set("action_mode", mode)
    extra = install_rules(background, screening)
    routine = await own_routine(agent)
    client.chats = [chat("Delete.", use("routine_delete", {"id": routine["id"], **extra})), chat("Kept.")]
    asked = await asyncio.wait_for(typed(agent, "Delete Morning report"), 10)
    assert asked["status"] == "confirm"
    answered = await asyncio.wait_for(agent.confirm(asked["confirm"]["id"], approved=False), 10)
    assert answered["status"] != "confirm"
    assert agent.service._team.store.routine(routine["id"])


@pytest.mark.parametrize("brain", ["codex", "claude"])
@pytest.mark.parametrize("screening", ["rule asks", "member asks"])
@pytest.mark.parametrize("mode", ["bypass", "direct"])
async def test_a_cli_brains_confirmed_routine_delete_finishes_the_turn(wired_connections, tmp_path, monkeypatch, mode,
                                                                        screening, brain):
    import httpx
    from raphael_core.agent.cli.discovery import CliBrains
    from raphael_core.agent.cli.drivers import Driver, Event

    agent, background = wired_connections
    agent.settings.set("action_mode", mode)
    extra = install_rules(background, screening)
    routine = await own_routine(agent)
    (tmp_path / ".codex").mkdir()
    (tmp_path / ".codex/auth.json").touch()
    (tmp_path / ".claude").mkdir()
    (tmp_path / ".claude/.credentials.json").write_text("{}")
    agent.service._cli_brains = CliBrains(home=tmp_path, environ={}, commands={brain: ["fake"]})
    agent.settings.set("agent_model", f"cli:{brain}:test")
    replies = []
    receipts = []
    from raphael_core.agent.cli.loop import CliLoop
    original = CliLoop._tool

    async def observed(loop, *args, **kwargs):
        result = await original(loop, *args, **kwargs)
        receipts.extend(loop._receipts)
        return result

    monkeypatch.setattr(CliLoop, "_tool", observed)

    async def run(driver, **kwargs):
        async with httpx.AsyncClient(headers={"Authorization": "Bearer " + kwargs["token"]}, trust_env=False, timeout=30) as http:
            async def rpc(method, **params):
                return (await http.post(kwargs["endpoint"], json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params})).json()
            listed = {item["name"] for item in (await rpc("tools/list"))["result"]["tools"]}
            if replies:
                pass
            elif "routine_delete" in listed:
                replies.append(await rpc("tools/call", name="routine_delete", arguments={"id": routine["id"], **extra}))
            else:
                replies.append(await rpc("tools/call", name="use_tool", arguments={"name": "routine_delete", "arguments": {"id": routine["id"], **extra}}))
        yield Event("final", "Deleted.")

    monkeypatch.setattr(Driver, "run", run)
    asked = await asyncio.wait_for(typed(agent, "Delete Morning report"), 10)
    assert asked["status"] == "confirm", asked
    if extra:
        assert extra["ask_first"] in str(asked["confirm"])
        assert receipts and "ask_first" not in str(receipts)
    done = await asyncio.wait_for(agent.confirm(asked["confirm"]["id"]), 10)
    assert done["status"] == "done", done
    assert not replies[0]["result"]["isError"], replies
    assert not agent.service._team.store.routine(routine["id"])


@pytest.mark.parametrize("mode", ["ask", "bypass"])
async def test_a_yes_that_cannot_be_carried_out_ends_the_turn(wired_connections, client, monkeypatch, mode):
    from raphael_core.agent import policy

    agent, background = wired_connections
    agent.settings.set("action_mode", mode)
    extra = install_rules(background, "rule asks")
    routine = await own_routine(agent)
    client.chats = [chat("Delete.", use("routine_delete", {"id": routine["id"], **extra})), chat("Deleted.")]
    asked = await asyncio.wait_for(typed(agent, "Delete Morning report"), 10)
    assert asked["status"] == "confirm"

    def broken(self, index):
        raise policy.NotApproved("this yes covers no such change")

    monkeypatch.setattr(policy.Approval, "covering", broken)
    answered = await asyncio.wait_for(agent.confirm(asked["confirm"]["id"]), 10)
    assert answered["prefix"] == "Negative"
    assert agent.service._history.get(asked["turn_id"]).status == "error"
    assert agent.service._team.store.routine(routine["id"])


@pytest.mark.parametrize("screening", ["no rule", "rule asks", "member asks"])
@pytest.mark.parametrize("mode", ["ask", "direct", "bypass"])
async def test_a_confirmed_routine_create_finishes_the_turn(wired_connections, client, mode, screening):
    agent, background = wired_connections
    agent.settings.set("action_mode", mode)
    extra = install_rules(background, screening, "routine_create")
    client.chats = [chat("Create.", use("routine_create", {**extra, "title": "Evening notes", "prompt": "Write notes",
                                                           "schedule": {"kind": "daily", "time": "21:00"}})),
                    chat("Created.")]
    asked = await asyncio.wait_for(typed(agent, "Create Evening notes every day"), 10)
    assert asked["status"] == ("done" if mode != "ask" and screening == "no rule" else "confirm")
    if asked["status"] == "confirm":
        asked = await asyncio.wait_for(agent.confirm(asked["confirm"]["id"]), 10)
    assert asked["status"] == "done"
    assert [r.title for r in agent.service._team.store.routines()] == ["Evening notes"]
