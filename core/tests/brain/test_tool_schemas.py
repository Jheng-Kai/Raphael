import json
import re

from jsonschema import Draft202012Validator

from raphael_core.agent.policy import Tier
from raphael_core.agent.speaker import RAPHAEL, Speaker
from raphael_core.agent.team import TEAM_TOOLS
from raphael_core.background.snapshot import take_snapshot
from raphael_core.brain.settings import SettingsStore
from raphael_core.computer.host_computer import HostComputerTools
from raphael_core.computer.local_tools import LocalTools
from raphael_core.computer.vm_tools import BROWSER_OPEN, VmTools
from raphael_core.services.attachment_store import AttachmentStore
from raphael_core.services.generation_tools import GenerationTools

from computer.test_vm import CatalogBridge, EmptyHub, per_bot_desktop  # noqa: F401
from .test_adapter_conformance import API, WIRE, Told

NAME = re.compile(r"[a-zA-Z0-9_-]{1,64}")
NESTED = ("properties", "$defs", "patternProperties")
BRANCHES = ("allOf", "anyOf", "oneOf", "prefixItems")
SINGLE = ("items", "additionalProperties", "not", "contains", "if", "then", "else")


class Media:
    def media_choices(self, kind, selected):
        return [{"reference": selected, "image_input": True}]


class Speech:
    def enabled(self):
        return True


class Offered(Told):
    def __init__(self, conn, kind, tools):
        super().__init__(conn, kind)
        self.loop.tools = list(tools)

    def answer(self, request):
        if request.url.host == "oauth2.googleapis.com":
            return super().answer(request)
        self.sent.append(json.loads(request.content))
        return WIRE[self.kind](2)


def snapshots(hub):
    member = Speaker(id=1, name="Writer", role="Writer")
    return [take_snapshot(hub, speaker=RAPHAEL, team=TEAM_TOOLS, memory=True, interactive=True, max_tier=Tier.T3, owner_screen=True),
            take_snapshot(hub, speaker=member, team=TEAM_TOOLS, memory=True, interactive=True, max_tier=Tier.T3),
            take_snapshot(hub, speaker=member, team=TEAM_TOOLS, memory=True, routine=True, background_management=True, max_tier=Tier.T3),
            take_snapshot(hub, speaker=member, child=True, max_tier=Tier.T3)]


def faults(schema, where):
    if not isinstance(schema, dict):
        return []
    found = []
    kinds = schema.get("type") if isinstance(schema.get("type"), list) else [schema.get("type")]
    if "array" in kinds and "items" not in schema and "prefixItems" not in schema:
        found.append(f"{where}: an array without items")
    if isinstance(schema.get("properties"), dict) and set(schema.get("required", [])) - schema["properties"].keys():
        found.append(f"{where}: requires a property it does not have")
    for key, value in schema.items():
        if key in NESTED and isinstance(value, dict):
            found += [fault for name, item in value.items() for fault in faults(item, f"{where}.{key}.{name}")]
        elif key in BRANCHES and isinstance(value, list):
            found += [fault for number, item in enumerate(value) for fault in faults(item, f"{where}.{key}[{number}]")]
        elif key in SINGLE:
            found += faults(value, f"{where}.{key}")
    return found


def problems(name, function):
    parameters = function.get("parameters")
    found = [] if NAME.fullmatch(name) and function.get("name", name) == name else [f"{name}: a name no provider takes"]
    if not isinstance(function.get("description"), str) or not function["description"].strip():
        found.append(f"{name}: no description")
    if not isinstance(parameters, dict) or parameters.get("type") != "object" or {"allOf", "anyOf", "oneOf"} & parameters.keys():
        return [*found, f"{name}: parameters are not one object"]
    try:
        Draft202012Validator.check_schema(parameters)
    except Exception as error:
        found.append(f"{name}: {type(error).__name__}")
    return found + faults(parameters, name)


def on_wire(kind, body):
    if kind == "anthropic":
        return [(tool["name"], tool["description"], tool["input_schema"]) for tool in body["tools"]]
    if kind == "bedrock":
        return [(tool["toolSpec"]["name"], tool["toolSpec"]["description"], tool["toolSpec"]["inputSchema"]["json"])
                for tool in body["toolConfig"]["tools"]]
    if kind == "plan":
        [space] = body["tools"]
        assert space["type"] == "namespace" and all(tool["type"] == "function" for tool in space["tools"])
        return [(tool["name"], tool["description"], tool["parameters"]) for tool in space["tools"]]
    assert all(tool["type"] == "function" for tool in body["tools"])
    return [(tool["function"]["name"], tool["function"]["description"], tool["function"]["parameters"]) for tool in body["tools"]]


async def test_all_offered_schemas_validate_across_adapters(per_bot_desktop, conn, tmp_path):
    vm, _, _ = per_bot_desktop
    settings = SettingsStore(conn)
    settings.set("image_model", "openai/image-test")
    settings.set("video_model", "google/video-test")
    computer = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path / "files"), conn=conn, bridge=CatalogBridge)
    await computer.prepare()
    hub = GenerationTools(LocalTools(computer, conn), Media(), conn, speech=Speech())
    taken = snapshots(hub)
    computer.host_computer = HostComputerTools(vm, conn, BROWSER_OPEN, attachments=computer.attachments)
    settings.set("raphael_computer_mode", "host")
    taken += snapshots(hub)
    offered = {name for snapshot in taken for name in snapshot.catalog()}
    assert {"computer", "computer__run_steps", "computer_chrome__browser_tabs", "local__local_exec", "owner_files__write_file",
            "media__image_generate", "delegate_task", "member_create", "routine_create"} <= offered
    assert [problem for snapshot in taken for name, item in snapshot.catalog().items()
            for problem in problems(name, item["function"])] == []
    for kind in API:
        for snapshot in taken:
            told = Offered(conn, kind, snapshot.definitions)
            await told.run()
            sent = on_wire(kind, told.sent[0])
            assert len({name for name, _, _ in sent}) == len(sent)
            assert sent == [(item["function"]["name"], item["function"]["description"], item["function"]["parameters"])
                            for item in snapshot.definitions]
