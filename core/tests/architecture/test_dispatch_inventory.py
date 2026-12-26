import ast
from pathlib import Path
from types import SimpleNamespace

import pytest

from raphael_core.agent.cli.loop import APPROVE
from raphael_core.agent.gate import ToolGate
from raphael_core.agent.plugins import PluginResult
from raphael_core.agent.policy import Action, Confirmations, NotApproved, Tier, UnknownTool
from raphael_core.agent.speaker import RAPHAEL
from raphael_core.agent.team import TEAM_TOOLS
from raphael_core.background.snapshot import FIND, MCP, USE, take_snapshot
from raphael_core.computer.host_computer import HostComputerTools
from raphael_core.computer.vm_catalog import offline_catalog
from raphael_core.computer.vm_tools import BROWSER_OPEN, COMPUTER_STATUS
from raphael_core.management import OWNER_ONLY
from raphael_core.services.generation_tools import GenerationTools

SRC = Path(__file__).resolve().parents[2] / "src" / "raphael_core"
HARNESSES = ("evaluate/", "tools/")
DOORS = {"check", "check_for", "call_plugin", "check_admin_batch", "check_management_batch"}
AUDITS = {"add", "record_builtin"}
PROTOCOL = ("agent/plugins.py", "PluginHub.call")

GATED = {
    "api tool path": {
        ("agent/service.py", "AgentService._narrated.execute"), ("agent/service.py", "AgentService._make_call_result"),
        ("agent/service.py", "AgentService._harness_call"), ("agent/service.py", "AgentService._plugin_call"),
        ("agent/service.py", "AgentService.team_tool"), ("agent/service.py", "AgentService._look_up"),
        ("agent/service.py", "AgentService._remember"), ("agent/service.py", "AgentService._carry_out_management_batch"),
        ("agent/service.py", "AgentService._confirm_plugin")},
    "device commands": {
        ("agent/service.py", "AgentService._command"), ("agent/service.py", "AgentService._confirmed_command"),
        ("agent/service.py", "AgentService._open_for_run")},
    "background runs": {
        ("background/run.py", "TaskRun._plugin"), ("background/run.py", "TaskRun._answered_call"),
        ("background/run.py", "TaskRun._builtin"), ("background/run.py", "TaskRun._lookup"),
        ("background/service.py", "BackgroundService.handoff")},
    "desktop computer": {("computer/run.py", "ComputerRun._pass_gate")},
    "drafts": {("agent/drafts.py", "EmailDrafts._send")},
    "connected app events": {("members/events.py", "EventPoller.read.checked_read")},
    "native journeys": {
        ("native_journeys.py", "vm_smoke.perform"), ("native_journeys.py", "computer_speed.use"),
        ("native_journeys.py", "vm_timezone_smoke")},
}
HUBS = {
    ("integrations/service.py", "IntegrationsService.call"): "connected MCP servers",
    ("computer/vm_tools.py", "VmTools.call"): "the member's own computer",
    ("computer/host_computer.py", "HostComputerTools.call"): "Raphael Chrome on this computer",
    ("computer/local_tools.py", "LocalTools.call"): "hidden local commands",
    ("computer/owner_files.py", "OwnerFileTools.call"): "the owner's files",
    ("services/generation_tools.py", "GenerationTools.call"): "media generation",
}
ORIGINS = {
    ("agent/gate.py", "ToolGate.call_plugin"): {"_door"},
}
CLI_PERMISSION = {
    ("agent/service.py", "AgentService._narrated.execute"): {"_cli_permission"},
    ("background/cli.py", "member_loop.execute"): {"refused_for_call", "full_permission", "use_mcp_tools"},
    ("background/run.py", "TaskRun._lookup"): {"check_for"},
    ("agent/gate.py", "ToolGate.refused_for_call"): {"refused_for_call"},
    ("agent/gate.py", "ToolGate.outside_work_folder"): {"firm_for_call"},
    ("agent/gate.py", "ToolGate.command_facts"): {"native_call", "action_facts", "protected_edit"},
}
CONTROLS = {
    ("native_journeys.py", "vm_smoke"): {"perform", "_page_tools"},
    ("native_journeys.py", "vm_smoke.FakeBrain.tool"): {"perform"},
    ("native_journeys.py", "_page_tools.use"): {"perform"},
    ("native_journeys.py", "vm_smoke.perform"): {"screen_action", "authorization", "call_plugin"},
    ("agent/service.py", "AgentService._cli_permission"): {"refused_for_call", "screen_action"},
    ("agent/service.py", "AgentService._screen_call"): {"refused_for_call", "screen_action"},
    ("background/run.py", "TaskRun._screen"): {"screen_action"},
    ("agent/gate.py", "ToolGate.screen_action"): {"screen", "permission", "command_facts"},
    ("agent/gate.py", "ToolGate.permission"): {"refused_for_call", "waived", "mode_asks"},
    ("agent/pages.py", "Pages.call"): {"mcp", "tool_call"},
    ("agent/service.py", "AgentService._page_tool_call"): {"_carry_out"},
    ("agent/mcp_server.py", "RaphaelMcp._connection"): {"compare_digest", "_dispatch"},
    ("agent/mcp_server.py", "RaphaelMcp._dispatch"): {"definitions", "execute"},
}


def parameters(node):
    return {item.arg for item in (*node.args.posonlyargs, *node.args.args, *node.args.kwonlyargs)}


def sources():
    return {path.relative_to(SRC).as_posix(): ast.parse(path.read_text(encoding="utf-8")) for path in sorted(SRC.rglob("*.py"))}


def definitions(tree, prefix=(), scope=frozenset()):
    for node in ast.iter_child_nodes(tree):
        if isinstance(node, ast.ClassDef):
            yield from definitions(node, (*prefix, node.name), scope)
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            names = scope | parameters(node)
            yield ".".join((*prefix, node.name)), node, names
            yield from definitions(node, (*prefix, node.name), names)
        elif isinstance(node, (ast.stmt, ast.excepthandler, ast.match_case)):
            yield from definitions(node, prefix, scope)


def own(node):
    stack = list(ast.iter_child_nodes(node))
    while stack:
        child = stack.pop()
        if not isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            yield child
            stack.extend(ast.iter_child_nodes(child))


def production(trees):
    found = {}
    for relative, tree in trees.items():
        if relative.startswith(HARNESSES):
            continue
        for qualname, node, scope in definitions(tree):
            site = found.setdefault((relative, qualname), SimpleNamespace(nodes=[], calls=[], compares=[], names=set()))
            site.nodes.append(node)
            for child in own(node):
                if isinstance(child, ast.Call) and isinstance(child.func, (ast.Attribute, ast.Name)):
                    site.calls.append((scope, child, getattr(child.func, "attr", None) or getattr(child.func, "id", None)))
                if isinstance(child, ast.Compare):
                    site.compares.append(child)
                if isinstance(child, ast.Attribute):
                    site.names.add(child.attr)
                elif isinstance(child, ast.Name):
                    site.names.add(child.id)
                elif isinstance(child, ast.Constant) and isinstance(child.value, str):
                    site.names.add(child.value)
    return found


def callers(found, name, relative=None):
    return {key for key, site in found.items() if relative in (None, key[0]) and any(callee == name for *_, callee in site.calls)}


def guards_approver(node):
    return "approver" in {item.arg for item in node.args.kwonlyargs} and any(
        isinstance(child, ast.Compare) and any(isinstance(side, ast.Name) and side.id == "approver" for side in (child.left, *child.comparators))
        for child in ast.walk(node))


def branches_on(found, name, value):
    return {key for key, site in found.items() for compare in site.compares
            if isinstance(compare.left, ast.Name) and compare.left.id == name
            and any(isinstance(side, ast.Constant) and side.value == value for side in compare.comparators)}


def harness_imports(trees):
    harnesses = {"raphael_core." + harness.rstrip("/") for harness in HARNESSES}
    reached = []
    for relative, tree in trees.items():
        if relative.startswith(HARNESSES):
            continue
        package = ["raphael_core", *relative.split("/")[:-1]]
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom):
                module = ".".join([*(package[:len(package) - node.level + 1] if node.level else []), *filter(None, [node.module])])
                modules = [module, *(f"{module}.{alias.name}" for alias in node.names)]
            else:
                modules = [alias.name for alias in node.names] if isinstance(node, ast.Import) else []
            reached += [f"{relative}: {module}" for module in modules
                        if any(module == harness or module.startswith(harness + ".") for harness in harnesses)]
    return reached


def test_execution_surface_requires_declared_gate_or_control():
    trees = sources()
    found = production(trees)
    doors = {key for key, site in found.items() for _, call, callee in site.calls
             if callee in DOORS and isinstance(call.func, ast.Attribute) and "gate" in ast.unparse(call.func.value)}
    assert doors == set().union(*GATED.values())
    hubs = {key for key, site in found.items() for node in site.nodes if node.name == "call" and "approver" in parameters(node)}
    assert hubs == set(HUBS) | {PROTOCOL}
    assert [HUBS[key] for key in HUBS if not all(guards_approver(node) for node in found[key].nodes)] == []
    origins = {key for key, site in found.items() for scope, call, callee in site.calls if callee not in AUDITS
               for keyword in call.keywords
               if keyword.arg == "approver" and not (isinstance(keyword.value, ast.Name) and keyword.value.id in scope)}
    assert origins == set(ORIGINS)
    assert branches_on(found, "name", "cli_permission") == set(CLI_PERMISSION)
    missing = {key: controls - found[key].names for key, controls in {**ORIGINS, **CLI_PERMISSION, **CONTROLS}.items()}
    assert {key: names for key, names in missing.items() if names} == {}
    assert callers(found, "run_command") <= GATED["device commands"] | GATED["api tool path"]
    shell, passed = callers(found, "_shell", "computer/run.py"), callers(found, "_pass_gate", "computer/run.py")
    assert shell - passed == {("computer/run.py", "ComputerRun._snapshot")}
    assert callers(found, "_snapshot", "computer/run.py") <= passed
    assert {site[0] for site in callers(found, "RaphaelMcp")} == {"agent/cli/loop.py", "agent/cli/compact.py"}
    assert [ast.unparse(node) for node in ast.walk(trees["agent/cli/compact.py"])
            if isinstance(node, ast.Call) and ast.unparse(node.func) == "RaphaelMcp"] == ["RaphaelMcp(lambda: [], _no_tool)"]
    assert callers(found, "_dispatch", "agent/mcp_server.py") == {("agent/mcp_server.py", "RaphaelMcp._connection")}
    assert callers(found, "execute", "agent/mcp_server.py") == {("agent/mcp_server.py", "RaphaelMcp._dispatch")}
    assert any(key[0] == "agent/cli/loop.py" and "cli_permission" in site.names for key, site in found.items())
    assert callers(found, "tool_call") == {("agent/pages.py", "Pages.call")} and "pages.tool_call" in OWNER_ONLY
    assert harness_imports(trees) == []


class Inert:
    def __init__(self):
        self.tiers = {"mcp:notes/look": Tier.T0, "mcp:notes/send": Tier.T2, "mcp:computer-1/click": Tier.T0,
                      "mcp:computer-1/fill_card": Tier.T3}
        self.ran = []

    def offered(self):
        return []

    def offered_for(self, member):
        return []

    def tier_of(self, key):
        return self.tiers.get(key)

    def tier_for_call(self, key, arguments):
        return self.tiers.get(key)

    def is_computer_tool(self, key):
        return key.startswith("mcp:computer-")

    def record_unrun(self, key, *, outcome, task_id=None):
        pass

    async def call(self, key, arguments, *, approver, task_id=None, pool=None):
        self.ran.append((key, approver))
        return PluginResult(approver != "none", None if approver != "none" else "blocked")


class Media:
    def __init__(self):
        self.made = []

    def media_choices(self, kind, selected):
        return []

    async def make(self, kind, arguments, **options):
        self.made.append(kind)
        return {"model": "inert", "cost_usd": 0}


def approval_for(action):
    confirmations = Confirmations()
    return confirmations.resolve(confirmations.open("s", 1, action, Tier.T2, "en").id, True).approval


def decided(gate, door, name, arguments, approve):
    action = Action(name, arguments)
    approval = approval_for(action) if approve else None
    try:
        if door == "worker":
            gate.check(action, approval, worker=True)
        elif door == "check_for":
            gate.check_for(action, name, arguments, approval)
        else:
            getattr(gate, door)(action, approval)
    except (NotApproved, UnknownTool):
        return False
    return True


BUILTIN_KINDS = {
    "lookup": ("check", "web_search", {"query": "tea"}, (True, True)),
    "memory write": ("check_for", "memory_update", {"edits": []}, (True, True)),
    "harness tool": ("check_for", "routine_delete", {"id": 1}, (False, True)),
    "team tool": ("check_for", "ask_member", {"member": "Ann", "question": "Tea?"}, (True, True)),
    "device command": ("check", "open", {"target_kind": "app", "target": "Notes"}, (True, True)),
    "device command in a task": ("worker", "open", {"target_kind": "app", "target": "Notes"}, (False, False)),
    "desktop step": ("check", "computer_act_final", {"window": 1}, (False, True)),
    "desktop step in a task": ("worker", "computer_look", {"window": 1}, (False, False)),
    "cli brain native action": ("check", "cli_permission", {"command": "dir"}, (False, True)),
    "team admin batch": ("check_admin_batch", "team_admin_batch",
                         {"operations": [{"name": "group_create", "arguments": {"name": "Ops"}}]}, (False, True)),
    "management batch": ("check_management_batch", "management_batch",
                         {"operations": [{"name": "remove_key", "arguments": {"name": "old"}}]}, (False, True)),
    "tool with no tier": ("check", "format_disk", {}, (False, False)),
}


async def test_every_dispatch_kind_has_enforced_control():
    hub, media = Inert(), Media()
    gate = ToolGate(GenerationTools(hub, media))
    ran = {kind: tuple(decided(gate, door, name, arguments, approve) for approve in (False, True))
           for kind, (door, name, arguments, _) in BUILTIN_KINDS.items()}
    assert ran == {kind: expected for kind, (*_, expected) in BUILTIN_KINDS.items()}
    asked = Action("routine_delete", {"id": 1})
    with pytest.raises(NotApproved):
        gate.check_for(asked, "routine_delete", {"id": 2}, approval_for(asked))
    sent = Action("mcp:notes/send", {"to": "ann"})
    await gate.call_plugin("mcp:notes/look", {"topic": "tea"})
    await gate.call_plugin("mcp:notes/send", {"to": "ann"})
    await gate.call_plugin("mcp:notes/send", {"to": "ann"}, approval=approval_for(sent), action=sent)
    await gate.call_plugin("mcp:notes/gone", {})
    await gate.call_plugin("mcp:computer-1/click", {"x": 1, "y": 1})
    await gate.call_plugin("mcp:computer-1/fill_card", {"card": "c1"})
    assert hub.ran == [("mcp:notes/look", "auto"), ("mcp:notes/send", "none"), ("mcp:notes/send", "user"),
                       ("mcp:notes/gone", "none"), ("mcp:computer-1/click", "auto"), ("mcp:computer-1/fill_card", "none")]
    assert gate.is_vm_tool("mcp:computer-1/click") and not gate.is_vm_tool("mcp:computer-1/fill_card")
    made = await gate.call_plugin("mcp:media/image_generate", {"prompt": "a cat"})
    changed = await gate.call_plugin("mcp:media/image_generate", {"prompt": "a dog"},
                                     action=Action("mcp:media/image_generate", {"prompt": "a cat"}))
    assert made.ok and (changed.ok, changed.kind) == (False, "blocked") and media.made == ["image"]
    assert len(hub.ran) == 6


VARIANTS = (
    {"memory": True, "team": TEAM_TOOLS, "interactive": True, "owner_screen": True},
    {"memory": True, "team": TEAM_TOOLS, "interactive": True, "next_step": True},
    {"memory": True, "team": TEAM_TOOLS, "background_management": True, "routine": True},
    {"child": True},
)
RISK = {
    Tier.T0: {
        "ask_owner", "computer", "computer_apps", "computer_hand_over", "computer_look", "connect_app",
        "connect_messaging", "connections_list", "email_draft", "find_app", "history_search", "local_time", "map",
        "finance_card", "sports_scores", "stock_quote", "search_flights", "search_hotels", "search_products",
        "mcp:computer/computer_status", "mcp:local/local_job", "mcp:owner_files/glob",
        "mcp:owner_files/grep", "mcp:owner_files/read_file", "next_step", "proposal_create", "raphael_help", "read_attachment", "request_secret",
        "routine_list", "self_check", "session_read", "session_search", "set_my_job", "share_template", "show",
        "show_items", "show_page", "show_trip", "slack_draft", "task_plan", "team_overview", "team_work", "update_page", "weather", "web_read", "web_search",
    },
    Tier.T1: {
        "add_mcp_server", "answer_work", "ask_member",
        "computer_act", "computer_open", "connection_enable", "connection_refresh", "connection_set_icon",
        "connection_tool",
        "connection_tools", "connector_update", "conversation_list", "copy_text", "create_member", "delegate_task",
        "dictionary_add", "dictionary_import", "dictionary_list", "dictionary_manage", "group_create", "group_rename",
        "group_update", "handoff", "idea_dismiss", "idea_like", "idea_skip", "idea_start", "lock_screen", "manage_connection", "mcp:media/image_generate",
        "mcp:media/text_to_speech", "mcp:media/video_generate", "media_next", "media_play_pause", "media_previous",
        "member_avatar", "member_command_save", "member_commands_list", "member_cover", "member_create",
        "member_duplicate", "member_library_list", "member_manage", "member_read", "member_routine_create",
        "member_routine_update", "member_routines_list", "member_skill_import", "member_skill_read",
        "member_skill_update", "member_skills_list", "member_update", "members_mark_all_read", "memory_document_read",
        "memory_document_update", "memory_log", "memory_update", "open", "room_create", "room_list", "room_manage",
        "room_meeting", "room_post", "room_stop", "room_update", "routine_create", "routine_update",
        "set_alarm", "settings_agent_city", "settings_agent_model",
        "settings_cleanup_model", "settings_first_bot_profile",
        "settings_history_retention_days", "settings_image_model", "settings_languages",
        "settings_model_favorites", "settings_owner_about", "settings_owner_name",
        "settings_search_flights_enabled", "settings_search_hotels_enabled", "settings_search_products_enabled",
        "settings_pdf_enabled", "settings_pdf_service",
        "settings_quick_effort", "settings_quick_model", "settings_raphael_draft_first", "settings_read",
        "settings_searxng_url", "settings_stt_cloud_model",
        "settings_update", "settings_video_model", "settings_vision_enabled",
        "settings_vision_model", "settings_web_read_enabled", "settings_web_read_service",
        "settings_web_search_enabled", "settings_web_search_service", "skill_manage", "skill_read", "skills_list",
        "stop_work", "task_board", "task_finish", "task_hand_on", "task_manage", "task_read", "volume_down", "volume_mute", "volume_up", "work_status",
    },
    Tier.T2: {
        "cli_permission", "computer_act_final", "computer_use_app", "mcp:local/local_exec", "mcp:owner_files/edit_file",
        "mcp:owner_files/write_file", "team_admin_batch",
    },
    Tier.T3: {
        "connection_disconnect", "connector_disconnect", "conversation_clear", "dictation_clear", "dictation_delete",
        "dictionary_delete", "group_delete", "management_batch", "member_command_delete", "member_delete",
        "member_history_clear", "member_history_delete", "member_library_delete", "member_library_import",
        "member_library_update", "member_primary", "member_routine_delete", "member_skill_delete", "memory_clear",
        "memory_summary_clear", "remove_key", "room_delete", "room_members", "routine_delete", "task_delete",
    },
}
MEMBER_COMPUTER = {
    Tier.T0: {
        "attach_file", "attachment_to_computer", "bring_to_front", "browser_click", "browser_dialog", "browser_download", "browser_navigate",
        "browser_open", "browser_pointer", "browser_prepare", "browser_select", "browser_set_input_files",
        "browser_tabs", "browser_type", "click", "clipboard_read", "clipboard_write", "copy_from_owner", "dataset",
        "double_click", "drag", "edit_file", "file_history", "fill_contact", "fill_login", "get_browser_state",
        "get_cursor_position", "get_desktop_state", "get_guide", "get_window_state", "glob", "grep", "hotkey",
        "launch_app", "list_apps", "list_windows", "move_cursor", "press_key", "read_file", "request_takeover",
        "right_click", "run_steps", "scroll", "type_text", "vault_entries", "verify_state", "vm_exec", "write_file",
    },
    Tier.T3: {"fill_card"},
}
RAPHAEL_CHROME = {
    Tier.T0: {
        "attach_file", "attachment_to_computer", "browser_navigate", "browser_open", "browser_tabs", "get_browser_state", "get_desktop_state", "glob", "grep",
        "fill_contact", "fill_login", "read_file", "request_takeover", "vault_entries",
    },
    Tier.T2: {
        "browser_click", "browser_dialog", "browser_select", "browser_type", "browser_upload", "click", "double_click",
        "drag", "edit_file", "press_key", "scroll", "type_text", "write_file",
    },
    Tier.T3: {"fill_card"},
}


def undeclared(actual, table):
    expected = {name: tier for tier, names in table.items() for name in names}
    return {name: actual.get(name) for name in actual.keys() | expected.keys() if actual.get(name) != expected.get(name)}


async def test_every_production_tool_has_explicit_risk_class(tmp_path):
    from raphael_core.app import App

    app = App(data_dir=tmp_path / "data", memory_dir=tmp_path / "memory", fake_llm=True)
    try:
        registered = dict(app.gate._registry._tiers)
        offered = {}
        for options in VARIANTS:
            snapshot = take_snapshot(app.tool_hub, speaker=RAPHAEL, **options)
            offered.update({name: snapshot.ref(name) for name in {*snapshot.catalog(), *snapshot.refs}})
        meta = {name: ref.kind for name, ref in offered.items() if ref.kind in (FIND, USE)}
        builtin = {ref.key: ref.tier for ref in offered.values() if ref.kind not in (FIND, USE, MCP)}
        declared = {key: app.gate.tier(key) for key in {*registered, *(ref.key for ref in offered.values() if ref.kind == MCP)}}
        declared[COMPUTER_STATUS.key] = app.gate.tier(COMPUTER_STATUS.key)
        app.vm_tools._catalog(SimpleNamespace(key="probe", container=""), offline_catalog())
        member_computer = {tool.name: tool.tier for tool in app.vm_tools.tools.values()}
    finally:
        await app.aclose()
    host = HostComputerTools(SimpleNamespace(machine=tmp_path / "machine", settings=None), None, BROWSER_OPEN)
    chrome = {tool.name: tool.tier for tool in host.offered(1)}
    await host.aclose()
    assert meta == {"find_tools": FIND, "use_tool": USE}
    assert {name: tier for name, tier in builtin.items() if registered.get(name) != tier} == {}
    assert APPROVE["function"]["name"] not in registered and registered["cli_permission"] == Tier.T2
    assert undeclared(declared, RISK) == {}
    assert undeclared(member_computer, MEMBER_COMPUTER) == {}
    assert undeclared(chrome, RAPHAEL_CHROME) == {}
