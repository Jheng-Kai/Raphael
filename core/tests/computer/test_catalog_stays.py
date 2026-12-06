from copy import deepcopy
import json

import pytest

from raphael_core.agent.plugins import DESCRIPTION_CHARS
from raphael_core.background.snapshot import take_snapshot
from raphael_core.computer.vm_catalog import DRIVER_TOOLS, offline_catalog
from raphael_core.computer.vm_tools import SHARED_CONTRACT, SHARED_NOTED, VM_CONTRACT, VmTools
from raphael_core.services.attachment_store import AttachmentStore

from raphael_core.computer.vm_bridge import normalize_schema

from .fixtures.driver_contract import KEPT, SCHEMAS, catalog
from .fixtures.generate_driver_tools import reduce_schema
from .test_vm import Bridge, EmptyHub, desktop, per_bot_desktop  # noqa: F401


def listing(change=None):
    tools = {tool["name"]: {**tool, "description": tool["description"] * 20} for tool in catalog()["tools"]}
    tools["future_driver_admin_tool"] = {"name": "future_driver_admin_tool", "description": "Not offered.",
                                         "inputSchema": {"type": "object"}}
    if change:
        change(tools)
    return {"tools": list(tools.values())}


def driver(change=None):
    class Driver(Bridge):
        calls = []

        async def request(self, method, params=None):
            return listing(change) if method == "tools/list" else await super().request(method, params)
    return Driver


@pytest.fixture(params=["desktop", "per_bot_desktop"], ids=["shared", "per-bot"])
def computer(request):
    return request.getfixturevalue(request.param)


def test_the_kept_list_is_the_capture_the_doubles_check_calls_against():
    assert KEPT.keys() == DRIVER_TOOLS.keys() == SCHEMAS.keys()
    assert {name: reduce_schema(normalize_schema(schema)) for name, schema in KEPT.items()} == SCHEMAS
    for name, item in offline_catalog().items():
        assert "session" in KEPT[name]["properties"], "kept as the driver gives it"
        assert "session" not in item["parameters"]["properties"] and "session" not in item["validation"]["properties"]


async def test_asking_the_pinned_driver_changes_nothing_a_member_was_offered(computer, tmp_path):
    vm, target, _ = computer
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), bridge=driver())
    await hub.prepare()
    snapshot = take_snapshot(hub)
    offered = json.dumps(snapshot.definitions, ensure_ascii=False)
    checked = {key: deepcopy(schema) for key, schema in hub.schemas.items()}
    assert {"computer__" + name for name in DRIVER_TOOLS} <= set(snapshot.hidden())
    assert {name for name in snapshot.listed() if name.startswith("computer__")} == {"computer__computer_status", "computer__vm_exec"}

    await hub._discover(target)

    assert target.key in hub.listed and "future_driver_admin_tool" not in {tool.name for tool in hub.offered()}
    assert [tool["name"] for tool in catalog()["tools"]] != list(DRIVER_TOOLS), "the driver lists in its own order"
    assert snapshot.refresh_computer(hub, 0) is False, "a CLI turn starts again when this is true"
    assert json.dumps(snapshot.definitions, ensure_ascii=False) == offered
    assert hub.schemas == checked, "what a call is checked against before the driver is asked is the driver's own"


async def test_a_driver_that_lists_something_else_is_still_taken(computer, tmp_path):
    def newer(tools):
        tools["click"]["inputSchema"]["properties"]["future_parameter"] = {"type": "boolean"}
        del tools["drag"]
    vm, target, _ = computer
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), bridge=driver(newer))
    await hub.prepare()
    snapshot = take_snapshot(hub)
    await hub._discover(target)
    assert not snapshot.refresh_computer(hub, 0)
    listed = {name: item["function"] for name, item in snapshot.catalog().items()}
    assert ("future_parameter" in listed["computer__click"]["parameters"]["properties"]) is not bool(target.container)
    assert "computer__drag" not in listed and "computer__vm_exec" in listed


async def test_every_computer_tool_says_what_it_is_for_first_and_is_read_whole(computer, tmp_path):
    vm, target, _ = computer
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), bridge=driver())
    await hub.prepare()
    snapshot = take_snapshot(hub)
    shown = {name.removeprefix("computer__"): item["function"]["description"]
             for name, item in snapshot.catalog().items() if name.startswith("computer__")}
    tools = {tool.name: tool for tool in hub.offered()}
    assert shown.keys() == tools.keys() and set(DRIVER_TOOLS) < shown.keys()
    for name, tool in tools.items():
        assert shown[name] == "[computer] " + tool.description, f"{name} is cut"
        assert not tool.description.startswith(VM_CONTRACT), f"{name} opens with the approval rule, not what it does"
        assert tool.description.endswith(SHARED_CONTRACT) == bool(target.container and name in SHARED_NOTED)
    for name, line in DRIVER_TOOLS.items():
        assert tools[name].description.startswith("Isolated Docker computer. " + line + " " + VM_CONTRACT)
    openings = {description[:DESCRIPTION_CHARS // 8] for description in shown.values()}
    assert len(openings) == len(shown)
    assert sum(map(len, shown.values())) <= 14_600
    assert sum(len(item["function"]["description"]) for item in snapshot.definitions) <= 14_600
    assert max(map(len, shown.values())) <= 1_400
