import json

import httpx
import pytest
from harness_kit import cli_send

from agent.test_narration import chat
from cli_signin_kit import command as signed_cli
from raphael_core.agent.cli.discovery import CliBrains
from raphael_core.agent.cli.drivers import Driver, Event
from raphael_core.management import MANAGEMENT_TOOLS
from .test_answering import client, setup, typed, live_said  # noqa: F401

QUESTIONS = ("What is on my calendar today?", "Delete the folder Reports", "Rename the group chat Review")


def cli_brain(rig, tmp_path):
    rig.service._cli_brains = CliBrains(home=tmp_path, environ={}, commands={"codex": signed_cli(tmp_path, "codex")})
    rig.settings.set("agent_model", "cli:codex:test")


def mcp(endpoint, token):
    http = httpx.AsyncClient(headers={"Authorization": "Bearer " + token}, trust_env=False)

    async def rpc(method, params):
        response = await http.post(endpoint, json={"jsonrpc": "2.0", "id": method, "method": method, "params": params})
        return response.json()["result"]
    return http, rpc


@pytest.mark.parametrize("brain", ["api", "cli"])
async def test_three_turns_of_one_conversation_send_the_same_tools(setup, client, tmp_path, monkeypatch, brain):
    rig, team = setup
    team.members.register(rig.rpc)
    sent = []
    if brain == "api":
        def answer(**kwargs):
            sent.append(json.dumps(kwargs["tools"], ensure_ascii=False))
            return live_said("Noted.")
        client.chats = [answer] * len(QUESTIONS)
    else:
        cli_brain(rig, tmp_path)

        async def run(driver, *, endpoint, token, **kwargs):
            http, rpc = mcp(endpoint, token)
            async with http:
                sent.append(json.dumps((await rpc("tools/list", {}))["tools"], ensure_ascii=False))
            await cli_send({"endpoint": endpoint, "token": token}, "Noted.")
            yield Event("final", "Private.")
        monkeypatch.setattr(Driver, "run", run)
    for question in QUESTIONS:
        assert (await typed(rig, question, 0, language="en"))["status"] == "done"
    assert len(sent) == len(QUESTIONS)
    assert sent[1] == sent[0] and sent[2] == sent[0]
    names = [item["function"]["name"] if "function" in item else item["name"] for item in json.loads(sent[0])]
    listed = [name for name in names if name != "approve"]
    assert listed == sorted(listed), "the list is sorted by name"
    assert {"find_tools", "use_tool"} <= set(names) and not set(names) & MANAGEMENT_TOOLS


async def test_consecutive_command_line_runs_of_one_member_share_the_tools_and_the_system_prompt(setup, tmp_path, monkeypatch):
    rig, team = setup
    team.members.register(rig.rpc)
    cli_brain(rig, tmp_path)
    prefixes = []

    async def run(driver, *, endpoint, token, system, **kwargs):
        http, rpc = mcp(endpoint, token)
        async with http:
            prefixes.append((json.dumps((await rpc("tools/list", {}))["tools"], ensure_ascii=False), system))
        await cli_send({"endpoint": endpoint, "token": token}, "Noted.")
        yield Event("final", "Private.")
    monkeypatch.setattr(Driver, "run", run)
    for question in QUESTIONS:
        assert (await typed(rig, question, 0, language="en"))["status"] == "done"
    assert len(prefixes) == len(QUESTIONS)
    assert prefixes[1] == prefixes[0] and prefixes[2] == prefixes[0]


@pytest.mark.parametrize("brain", ["api", "cli"])
async def test_a_tool_outside_the_list_is_found_and_called_while_the_list_stays(setup, client, tmp_path, monkeypatch, brain):
    rig, team = setup
    team.members.register(rig.rpc)
    rig.settings.set("action_mode", "bypass")
    lists = []
    if brain == "api":
        def discover(**kwargs):
            lists.append(json.dumps(kwargs["tools"], ensure_ascii=False))
            return chat("Find the action.", ("find_tools", {"query": "create a folder"}))

        def create(**kwargs):
            lists.append(json.dumps(kwargs["tools"], ensure_ascii=False))
            found = kwargs["messages"][-1]["content"]
            assert "group_create" in found and '"parameters"' in found
            return chat("Create it.", ("use_tool", {"name": "group_create", "arguments": {"name": "Discovered"}}))

        def finish(**kwargs):
            lists.append(json.dumps(kwargs["tools"], ensure_ascii=False))
            return live_said("Finished.")
        client.chats = [discover, create, finish]
    else:
        cli_brain(rig, tmp_path)

        async def run(driver, *, endpoint, token, **kwargs):
            http, rpc = mcp(endpoint, token)
            async with http:
                lists.append(json.dumps((await rpc("tools/list", {}))["tools"], ensure_ascii=False))
                found = await rpc("tools/call", {"name": "find_tools", "arguments": {"query": "create a folder"}})
                assert not found["isError"] and "group_create" in found["content"][0]["text"]
                lists.append(json.dumps((await rpc("tools/list", {}))["tools"], ensure_ascii=False))
                made = await rpc("tools/call", {"name": "use_tool", "arguments": {
                    "name": "group_create", "arguments": {"name": "Discovered"}}})
                assert not made["isError"], made
                lists.append(json.dumps((await rpc("tools/list", {}))["tools"], ensure_ascii=False))
            await cli_send({"endpoint": endpoint, "token": token}, "Finished.")
            yield Event("final", "Private.")
        monkeypatch.setattr(Driver, "run", run)
    assert (await typed(rig, "Do the change we discussed", 0, language="en"))["status"] == "done"
    assert team.members.store.group_by_name("Discovered")
    assert len(lists) == 3 and lists[1] == lists[0] and lists[2] == lists[0]
    assert "group_create" not in lists[0]
