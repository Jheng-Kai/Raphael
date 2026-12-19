import json

import pytest

from harness_kit import stored_command_mode
from raphael_core.agent.gate import ToolGate
from raphael_core.agent.ledger import Ledger
from raphael_core.agent.policy import Action, Confirmations, NotApproved, Tier
from raphael_core.agent.safety import ASK, Proposed
from raphael_core.brain.settings import SettingsStore
from .test_service import make_rig  # noqa: F401
from .test_narration import chat, typed, use
from .test_plugins import plugins, calls  # noqa: F401
from .conftest import decision


def test_global_mode_is_live_and_reads_do_not_ask(conn):
    gate = ToolGate(conn=conn)
    settings = SettingsStore(conn)
    assert not gate.needs_confirmation("lock_screen")
    settings.set("action_mode", "ask")
    assert gate.needs_confirmation("lock_screen")
    assert not gate.needs_confirmation("local_time")
    with pytest.raises(NotApproved):
        gate.check(Action("lock_screen"), None)
    action = Action("lock_screen")
    confirmations = Confirmations()
    pending = confirmations.open("s", 1, action, Tier.T1, "en")
    approval = confirmations.resolve(pending.id, True).approval
    gate.check(action, approval)
    with pytest.raises(NotApproved):
        gate.check(action, approval)
    settings.set("action_mode", "direct")
    gate.check(Action("lock_screen"), None)


async def test_desktop_changes_ask_without_a_model_judge(conn):
    SettingsStore(conn).set("action_mode", "ask")
    gate = ToolGate(conn=conn)
    result = await gate.screen(Proposed("computer_act", "Click Save"), language="en", ledger=None)
    assert result.verdict == ASK


async def test_voice_command_waits_then_runs_once(make_rig, client, actions):
    rig = make_rig()
    rig.settings.set("action_mode", "ask")
    client.decisions.append(decision("command", "lock_screen"))
    result = await rig.ask("鎖定電腦")
    assert result["status"] == "confirm"
    assert actions.calls == []
    await rig.confirm(result["confirm"]["id"])
    assert actions.calls == [("lock_screen",)]


def test_plan_mode_keeps_the_door_of_manual_and_tells_the_model_to_plan(conn):
    gate = ToolGate(conn=conn)
    assert not gate.plan_first
    SettingsStore(conn).set("action_mode", "plan")
    assert gate.plan_first and gate.ask_first
    assert gate.needs_confirmation("lock_screen") and not gate.needs_confirmation("local_time")
    with pytest.raises(NotApproved):
        gate.check(Action("lock_screen"), None)


@pytest.mark.parametrize("mode", [True, "other", None])
def test_invalid_modes_are_refused(conn, mode):
    with pytest.raises((TypeError, ValueError)):
        SettingsStore(conn).set("action_mode", mode)


@pytest.mark.parametrize("tier", ["T2", "T3"])
async def test_allow_all_does_the_whole_job_in_a_conversation_without_a_card(make_rig, plugins, calls, client, tier):
    await plugins.connect(note=tier)
    rig = make_rig(plugins=plugins.hub)
    rig.settings.set("action_mode", "bypass")
    client.decisions.append(decision("answer"))
    client.chats = [chat("Doing it.", use("Notes__note", {"text": "example"})),
                    chat(json.dumps({"prefix": "Answer", "text": "Done.", "detail": ""}))]
    done = await typed(rig, "Save an example")
    assert done["status"] != "confirm" and done["text"] == "Done."
    assert calls == ["note"]
    system, request = client.chat_calls[0]["messages"][:2]
    assert "<full_permission>" in request["content"]
    assert "<full_permission>" not in system["content"]


from computer.test_write_boundary_computer import computer
from .test_gate import FakeHub
from .test_write_boundary import place


@pytest.mark.parametrize("mode", ["ask", "plan", "direct", "bypass"])
async def test_every_mode_has_one_answer_for_each_kind_of_call(conn, computer, mode):
    from raphael_core.computer.host_computer import HostComputerTools
    from raphael_core.computer.local_tools import LocalTools, command_scope
    from raphael_core.computer.vm_tools import BROWSER_OPEN, vm_scope

    vm, runtime, settings, project, guest = computer
    vm.delegate = FakeHub(read="T1", write="T2", destructive="T1")
    vm.delegate.tier_for_call = lambda key, args: vm.delegate.tier_of(key)
    vm.host_computer = HostComputerTools(vm.vm, conn, BROWSER_OPEN)
    host = {tool.name: tool.key for tool in vm.host_computer.offered(0)}
    guest_write = next(key for key, tool in vm.tools.items() if tool.name == "write_file")
    settings.set("member_work_folder", {"0": str(project)})
    settings.set("action_mode", mode)
    gate = ToolGate(LocalTools(vm, conn), conn=conn)
    inside = {"path": str(project / "notes.txt"), "content": "x"}
    outside = {"path": str(project.parent / "notes.txt"), "content": "x"}
    local = "mcp:local/local_exec"
    files = "mcp:owner_files/"
    protected = {"path": str(project / ".git" / "config"), "content": "x"}
    cases = [
        (files + "read_file", {"path": outside["path"]}, "rrrr"),
        (files + "read_file", {"path": "~/.raphael/raphael.db"}, "cccc"),
        (files + "write_file", {"path": "~/.raphael/raphael.db", "content": "x"}, "ffff"),
        (files + "write_file", inside, "ccrr"),
        (files + "write_file", outside, "ccjr"),
        (files + "write_file", protected, "ccjr"),
        (host["write_file"], inside, "crrr"),
        (host["write_file"], outside, "ccjr"),
        (host["write_file"], protected, "crjr"),
        (host["browser_tabs"], {}, "rcrr"),
        (host["browser_tabs"], {"show": "one"}, "ccjr"),
        (host["browser_open"], {"url": "https://example.org"}, "ccjr"),
        (guest_write, {"path": guest + "/notes.txt", "content": "x"}, "crrr"),
        (guest_write, {"path": guest + "/.vscode/settings.json", "content": "x"}, "crjr"),
        (guest_write, {"path": "/home/cua/workspace/notes.txt", "content": "x"}, "ccjr"),
        (guest_write, {"path": "/tmp/notes.txt", "content": "x"}, "rrrr"),
        (next(key for key, tool in vm.tools.items() if tool.name == "vm_exec"), {"command": "pwd"}, "rrrr"),
        (next(key for key, tool in vm.tools.items() if tool.name == "vm_exec"), {"command": "echo ok > /tmp/log"}, "rrrr"),
        (next(key for key, tool in vm.tools.items() if tool.name == "vm_exec"), {"command": "echo ok > /home/cua/workspace/log"}, "crjr"),
        (next(key for key, tool in vm.tools.items() if tool.name == "fill_card"), {}, "cccc"),
        (local, {"command": "Get-ChildItem"}, "rcrr"),
        (local, {"command": "Set-Content a.txt hello"}, "ccjr"),
        (local, {"command": "git reset --hard"}, "ccjr"),
        (local, {"command": "python -c 'print(1)'"}, "ccjr"),
        (local, {"command": f'Set-Content "{outside["path"]}" hello'}, "ccjr"),
        ("web_search", {"query": "music"}, "crjr"),
        ("web_read", {"url": "https://example.org"}, "crjr"),
        ("mcp:s/read", {}, "ccjr"),
        ("mcp:s/write", {}, "ccjr"),
        ("mcp:s/destructive", {}, "ccjr"),
        ("member_update", {"id": 1, "name": "Mia"}, "ccjr"),
        ("member_delete", {"id": 1}, "ccjr"),
        ("routine_create", {}, "ccjr"),
        ("routine_delete", {"id": 1}, "ccjr"),
        ("computer_act", {"action": "click"}, "ccrr"),
        ("computer_act_final", {"action": "click"}, "ccjr"),
        (next(key for name, key in host.items() if "click" in name), {}, "ccjr"),
        ("ask_member", {}, "rrrr"),
        ("handoff", {}, "rrrr"),
        ("room_post", {}, "rrrr"),
        ("room_meeting", {}, "rrrr"),
        ("answer_work", {}, "rrrr"),
        ("delegate_task", {}, "rrrr"),
        ("memory_update", {}, "ccrr"),
        ("memory_log", {}, "ccrr"),
        ("show", {}, "rrrr"),
        ("ask_owner", {}, "rrrr"),
        ("connections_list", {}, "rrrr"),
        *((name, {}, "rcrr") for name in ("settings_read", "member_read", "conversation_list", "member_skills_list",
                                           "memory_document_read", "skills_list", "skill_read", "work_status", "room_list")),
    ]
    index = ["ask", "plan", "direct", "bypass"].index(mode)
    outcomes = {"r": "runs", "c": "card", "j": "classifier", "f": "refused"}
    with command_scope((("chat", 0, 1), False, True, "s", False, 0)), vm_scope(("turn", 0, 1), turn_id=1):
        differences = [(key, args, actual, outcomes[row[index]]) for key, args, row in cases
                       if (actual := gate.permission(key, args)) != outcomes[row[index]]]
        assert not differences


@pytest.mark.parametrize("mode", ["ask", "plan"])
def test_old_command_global_always_does_not_waive_a_write(conn, mode):
    from raphael_core.computer.local_tools import LocalTools, command_scope

    settings = SettingsStore(conn)
    settings.set("action_mode", mode)
    stored_command_mode(settings, "always")
    gate = ToolGate(LocalTools(FakeHub(), conn), conn=conn)
    with command_scope((("chat", 0, 1), False, True, "s", False, 0)):
        assert gate.needs_confirmation("mcp:local/local_exec", {"command": "git branch feature"})


def message_guard(conn):
    from unittest.mock import AsyncMock
    from raphael_core.agent.safety import SafetyGuard, SafetyRules

    rules = SafetyRules(conn)
    rule = rules.create("Send an email or a message to someone else", ASK)
    judge = AsyncMock()
    judge.matching.return_value = {rule.id}
    judge.classify.return_value = "Not requested"
    return SafetyGuard(rules, judge)


@pytest.mark.parametrize("mode", ["ask", "plan", "direct", "bypass"])
@pytest.mark.parametrize("name", ["ask_member", "handoff", "room_post", "room_meeting", "answer_work", "delegate_task"])
async def test_team_messages_run_without_a_rule_judgement_or_classifier(conn, mode, name):
    from raphael_core.agent.safety import AutoContext, RUN

    SettingsStore(conn).set("action_mode", mode)
    guard = message_guard(conn)
    gate = ToolGate(conn=conn, safety=guard)
    words = "Send an email or a message to someone else"
    result = await gate.screen_action(name, {"text": words}, Proposed(name, summary=words), AutoContext((1, 2)),
                                      language="en", ledger=Ledger(None))
    assert result.verdict == RUN and result.automatic and not result.blocked
    guard.judge.matching.assert_not_awaited()
    guard.judge.classify.assert_not_awaited()


@pytest.mark.parametrize("mode", ["ask", "plan", "direct", "bypass"])
async def test_a_connected_app_message_still_meets_the_owner_rule(conn, mode):
    from raphael_core.agent.safety import AutoContext

    SettingsStore(conn).set("action_mode", mode)
    guard = message_guard(conn)
    gate = ToolGate(FakeHub(send_message="T2"), conn=conn, safety=guard)
    result = await gate.screen_action("mcp:s/send_message", {"text": "Check the report"}, Proposed("Send a message"),
                                      AutoContext((1, 2)), language="en", ledger=Ledger(None))
    guard.judge.matching.assert_awaited_once()
    assert result.verdict == ASK and result.rule == "Send an email or a message to someone else"


def guarded_gate(conn, hub, client):
    from raphael_core.agent.safety import SafetyGuard, SafetyRules, SafetyJudge

    rules = SafetyRules(conn)
    rules.delete(rules.create("Sample", ASK).id)
    return ToolGate(hub, conn=conn, safety=SafetyGuard(rules, SafetyJudge(client)))


def classified(allowed):
    from raphael_core.brain.openrouter import Decision

    return Decision({"allow": {"noul": allowed}, "destructive": {"noul": not allowed}}, 0.002, 1)


async def test_auto_review_uses_only_owner_words_and_call_arguments_and_keeps_working(make_rig, conn, client, plugins, calls):
    await plugins.connect(note="T2", look="T1")
    gate = guarded_gate(conn, plugins.hub, client)
    rig = make_rig(plugins=plugins.hub, gate=gate)
    client.decisions = [classified(False), TimeoutError()]
    client.chats = [chat("Reading.", use("Notes__look", {"topic": "tea"})),
                    chat("Writing.", use("Notes__note", {"text": "one"})),
                    chat("Another way.", use("Notes__note", {"text": "two"})), chat("I could not save the note.")]
    done = await typed(rig, "Look up tea")
    assert done["text"] == "I could not save the note." and calls == ["look"]
    assert [call["state"]["pending"]["arguments"] for call in client.decide_calls] == [{"text": "one"}, {"text": "two"}]
    state = client.decide_calls[0]["state"]
    assert state["owner_messages"][-1] == "Look up tea"
    [earlier] = state["calls"]
    assert earlier["tool"].endswith("/look")
    assert earlier == {"tool": earlier["tool"], "arguments": {"topic": "tea"}}
    assert state["pending"]["arguments"] == {"text": "one"}
    assert set(state) == {"calls", "owner_messages", "instructions", "pending"}
    told = str(client.chat_calls[-1]["messages"])
    assert "Auto mode blocked this: Destructive" in told and "classifier unavailable" in told


@pytest.mark.parametrize("total", [3, 20])
async def test_auto_rejects_until_the_next_block_after_the_limit_and_resumes_on_yes(conn, client, total):
    from raphael_core.agent.safety import AutoContext
    from raphael_core.agent.safety import PASS

    gate = guarded_gate(conn, FakeHub(write="T2"), client)
    context = AutoContext((1, 2))
    from raphael_core.brain.spend import SpendTracker
    ledger = Ledger(SpendTracker(conn, lambda: 1000), store=False)
    ledger.model = "member/model"

    async def review(allowed=False, turn=context):
        client.decisions.append(classified(allowed))
        return await gate.review("mcp:s/write", {}, PASS, turn, ledger)

    for i in range(total):
        if total == 20 and i:
            assert (await review(True)).automatic
        assert (await review()).blocked
    assert (await review(turn=AutoContext((1, 3)))).blocked
    assert (await review(True)).automatic
    held = await review()
    assert ledger.total == pytest.approx(len(client.decide_calls) * 0.002)
    assert ledger.model == "member/model"
    assert held.verdict == ASK and held.fallback
    gate.resume_auto(held.fallback)
    assert (await review()).blocked
    unattended = AutoContext((1, 4), unattended=True)
    for _ in range(5):
        assert (await review(turn=unattended)).blocked


@pytest.mark.parametrize("mode", ["ask", "direct", "plan", "bypass"])
@pytest.mark.parametrize("verdict", ["ask", "deny"])
@pytest.mark.parametrize("command", ["Get-ChildItem", "Get-Content C:/data/raphael.db"])
async def test_owner_rule_holds_local_and_computer_actions(conn, make_rig, client, mode, verdict, command):
    from .test_local_commands import local_hub
    from raphael_core.agent.safety import narrow_scope

    hub, host = local_hub(conn)
    gate = guarded_gate(conn, hub, client)
    rule = gate.safety.rules.always(narrow_scope("mcp:local/local_exec"), "Run a tool", "en")
    gate.safety.rules.update(rule.id, verdict=verdict)
    rig = make_rig(plugins=hub, gate=gate)
    rig.settings.set("action_mode", mode)
    client.chats = [chat("Reading.", ("local__local_exec", {"command": command})), chat("Finished.")]
    result = await typed(rig)
    assert (result["status"] == "confirm") == (verdict == "ask")
    assert client.decide_calls == []
    host.execute.assert_not_awaited()


async def test_private_card_has_no_expiry(make_rig, client, plugins, calls):
    await plugins.connect(note="T1")
    rig = make_rig(plugins=plugins.hub)
    rig.settings.set("action_mode", "ask")
    client.chats = [chat("Saving.", use("Notes__note", {"text": "example"})), chat("Saved.")]
    asked = await typed(rig)
    assert asked["confirm"]["timeout_ms"] == 0
    rig.clock.now += 3600
    await rig.confirm(asked["confirm"]["id"])
    assert calls == ["note"]


async def test_command_scope_is_per_project_and_command_and_dangerous_commands_offer_once(conn, make_rig, client, tmp_path):
    from .test_local_commands import local_hub
    from raphael_core.agent.permissions import PermissionCards

    hub, host = local_hub(conn)
    gate = guarded_gate(conn, hub, client)
    rig = make_rig(plugins=hub, gate=gate, permissions=PermissionCards(conn))
    rig.settings.set("action_mode", "ask")
    other = tmp_path / "other"
    other.mkdir()
    rig.settings.set("project_folders", [str(tmp_path), str(other)])
    rig.settings.set("member_work_folder", {"0": str(tmp_path)})

    async def issue(command):
        client.chats = [chat("Working.", ("local__local_exec", {"command": command})), chat("Finished.")]
        return await typed(rig, command)

    first = await issue("git branch feature && npm test")
    assert first["confirm"]["always"]
    await rig.call("agent.confirm", {"id": first["confirm"]["id"], "approved": True, "always": True})
    assert rig.settings.get("local_commands_mode") != "always"
    assert len(gate.safety.rules.rules()) == 2
    assert (await issue("git branch another"))["text"] == "Finished."
    different = await issue("git status")
    assert different["confirm"]["always"]
    await rig.confirm(different["confirm"]["id"])
    rig.settings.set("member_work_folder", {"0": str(other)})
    changed = await issue("git branch another")
    assert changed["status"] == "confirm"
    await rig.confirm(changed["confirm"]["id"])
    dangerous = await issue("git reset --hard")
    assert "always" not in dangerous["confirm"]


async def test_web_always_covers_only_search_or_the_same_domain_in_this_project(conn, make_rig, client):
    from unittest.mock import AsyncMock
    from raphael_core.agent.permissions import PermissionCards
    from raphael_core.agent.tools import ToolResult

    gate = guarded_gate(conn, None, client)
    rig = make_rig(gate=gate, permissions=PermissionCards(conn))
    rig.settings.set("action_mode", "ask")
    rig.service._tools.web_read = AsyncMock(return_value=ToolResult("web_read", True, {"text": "Example"}))
    rig.service._tools.web_search = AsyncMock(return_value=ToolResult("web_search", True, {"text": "Example"}))

    async def issue(url=None):
        tool = ("web_read", {"url": url}) if url else ("web_search", {"query": "tea"})
        client.chats = [chat("Working.", tool), chat("Finished.")]
        return await typed(rig, "Look at " + (url or "tea"))

    for url in ("https://example.org/a", None):
        first = await issue(url)
        assert first["confirm"]["always"]
        await rig.call("agent.confirm", {"id": first["confirm"]["id"], "approved": True, "always": True})
    assert (await issue("https://example.org/b"))["text"] == "Finished."
    assert (await issue())["text"] == "Finished."
    assert (await issue("https://other.example.org/"))["status"] == "confirm"


async def test_quick_search_waits_for_approval_in_manual(make_rig, client):
    rig = make_rig()
    from .test_service import found, spoken

    rig.settings.set("action_mode", "ask")
    client.decisions.append(decision("answer", search=0.9))
    client.texts.append(found("Rain"))
    client.replies.append(spoken("Answer", "Rain."))
    asked = await rig.ask("Check for rain", language="en")
    assert asked["status"] == "confirm" and not client.text_calls
    await rig.confirm(asked["confirm"]["id"])
    assert len(client.text_calls) == 1


async def test_edit_consent_is_only_for_this_conversation_and_is_not_persisted(conn, client, make_rig, place):
    from .test_write_boundary import choose, args
    from raphael_core.agent.permissions import PermissionCards

    choose(place)
    gate = guarded_gate(conn, place.hub, client)
    rig = make_rig(gate=gate, plugins=place.hub, permissions=PermissionCards(conn))
    rig.settings.set("action_mode", "ask")

    async def save(name):
        client.chats = [chat("Writing.", ("owner_files__write_file", args(place.project / name))), chat("Finished.")]
        return await typed(rig, "Write " + name)

    first = await save("one.txt")
    await rig.call("agent.confirm", {"id": first["confirm"]["id"], "approved": True, "always": True})
    assert (await save("two.txt"))["status"] == "done"
    assert (place.project / "two.txt").exists()
    assert not gate.safety.rules.rules()
    await rig.call("conversations.clear", {"id": rig.service.conversations.main()})
    assert (await save("three.txt"))["status"] == "confirm"


async def test_auto_approval_card_resumes_auto_in_the_same_conversation(conn, client, make_rig, plugins, calls):
    await plugins.connect(note="T2")
    gate = guarded_gate(conn, plugins.hub, client)
    rig = make_rig(plugins=plugins.hub, gate=gate)
    for i in range(5):
        client.decisions = [classified(False)]
        client.chats = [chat("Saving.", use("Notes__note", {"text": str(i)})), chat("I could not save it.")]
        result = await typed(rig, "Try this note " + str(i))
        if i == 3:
            assert result["status"] == "confirm"
            client.chats = [chat("Saved.")]
            await rig.confirm(result["confirm"]["id"])
        else:
            assert result["status"] != "confirm"
    assert calls == ["note"]


async def test_auto_file_change_does_not_call_classifier_inside_except_protected_paths(conn, client, make_rig, place):
    from .test_write_boundary import choose, args

    choose(place)
    gate = guarded_gate(conn, place.hub, client)
    rig = make_rig(gate=gate, plugins=place.hub)
    client.decisions = [classified(False)]
    client.chats = [chat("Writing.", ("owner_files__write_file", args(place.project / "report.md"))),
                    chat("Configuring.", ("owner_files__write_file", args(place.project / ".gitconfig"))),
                    chat("I could only write the report.")]
    result = await typed(rig, "Save files")
    assert result["status"] != "confirm"
    assert (place.project / "report.md").exists() and not (place.project / ".gitconfig").exists()
    assert len(client.decide_calls) == 1 and client.decide_calls[0]["state"]["pending"]["arguments"]["path"].endswith(".gitconfig")


@pytest.mark.parametrize("mode", ["ask", "plan", "direct", "bypass"])
async def test_the_owner_can_hold_or_forbid_a_host_and_docker_action(conn, computer, mode, make_rig, client):
    from raphael_core.agent.plugins import PlannedCall
    from raphael_core.agent.service import _Ask
    from raphael_core.computer.host_computer import HostComputerTools
    from raphael_core.computer.vm_tools import BROWSER_OPEN
    from .test_safety_turns import judged

    hub, runtime, settings, project, guest = computer
    hub.host_computer = HostComputerTools(hub.vm, conn, BROWSER_OPEN)
    host = next(tool for tool in hub.host_computer.offered(0) if "click" in tool.name)
    docker = next(tool for tool in hub.tools.values() if tool.name == "write_file")
    settings.set("member_work_folder", {"0": str(project)})
    gate = guarded_gate(conn, hub, client)
    rig = make_rig(plugins=hub, gate=gate)
    settings.set("action_mode", mode)
    ask = _Ask("s", "Check this", "en")
    rule = gate.safety.rules.create("Use the computer", "ask")
    for verdict in ("ask", "deny"):
        gate.safety.rules.update(rule.id, verdict=verdict)
        for tool, args in ((host, {"x": 7, "y": 5}), (docker, {"path": guest + "/report.txt", "content": "updated"})):
            client.decisions = [judged(rule.id, among=(rule.id,))]
            screening = await rig.service._screen_call(ask, PlannedCall(tool, args), Ledger(rig.spend))
            assert screening.verdict == verdict and screening.rule == "Use the computer"


async def test_auto_screens_a_real_destructive_hint_even_when_the_connector_tier_is_low(conn, client, plugins, calls, make_rig, monkeypatch):
    from mcp.server.mcpserver import MCPServer
    from mcp_types import ToolAnnotations
    from integrations import fake_server

    server = MCPServer("remote")

    @server.tool(annotations=ToolAnnotations(destructive_hint=True))
    def erase(item: str) -> str:
        calls.append(item)
        return "erased"

    monkeypatch.setattr(fake_server, "build", lambda: server)
    await plugins.connect(erase="T1")
    gate = guarded_gate(conn, plugins.hub, client)
    rig = make_rig(gate=gate, plugins=plugins.hub)
    client.decisions = [classified(False)]
    client.chats = [chat("Deleting.", use("Notes__erase", {"item": "report"})), chat("I could not delete it.")]
    result = await typed(rig, "Check the report")
    assert result["status"] == "done" and not calls
    assert client.decide_calls[0]["state"]["pending"]["tool"].endswith("/erase")


async def test_an_auto_edit_cannot_take_its_permission_outside_after_a_folder_change(place, conn, client):
    from .test_write_boundary import args, choose, WRITE
    from raphael_core.agent.safety import AutoContext, PASS

    choose(place)
    gate = guarded_gate(conn, place.hub, client)
    action = Action(WRITE, args(place.project / "note.txt"))
    assert not gate.needs_confirmation(WRITE, action.args)
    allowed = await gate.review(WRITE, action.args, PASS, AutoContext((0, 1)), None)
    place.settings.set("project_folders", [])
    assert gate.authorization(action, allowed) is None
    assert not (await gate.call_plugin(WRITE, action.args)).ok


def test_a_long_or_opaque_command_cannot_be_remembered(conn, place, client):
    from .test_write_boundary import choose, EXEC

    choose(place)
    gate = guarded_gate(conn, place.hub, client)
    for command in ("git branch -D old", "python -c 'print(1)'", "cmd /c echo ok", "a;b;c;d;e;f",
                    "git push --force", "git branch main > log", "git branch && npm test && node -e 1"):
        assert not gate.scopes(EXEC, {"command": command})
    assert len(gate.scopes(EXEC, {"command": "a;b;c;d;e"})) == 5


async def test_an_auto_command_is_audited_as_automatic_and_not_as_an_owner_click(conn, client, make_rig, place):
    from .test_write_boundary import choose

    choose(place)
    gate = guarded_gate(conn, place.hub, client)
    rig = make_rig(gate=gate, plugins=place.hub)
    client.decisions = [classified(True)]
    client.chats = [chat("Testing.", ("local__local_exec", {"command": "npm test"})), chat("Finished.")]
    assert (await typed(rig, "Run the tests"))["text"] == "Finished."
    place.host.execute.assert_awaited_once()
    [entry] = place.hub.audit.recent()
    assert (entry.tool, entry.approver, entry.outcome) == ("local_exec", "auto", "ok")


@pytest.mark.parametrize("mode", ["ask", "plan", "direct", "bypass"])
@pytest.mark.parametrize("tool", ["local_exec", "job_start", "local_job", "cli_permission"])
async def test_a_worded_ask_rule_wins_over_command_approval(make_rig, conn, client, place, mode, tool):
    from types import SimpleNamespace
    from background.test_questions import ScriptedJudge
    from raphael_core.agent.permissions import PermissionCards
    from raphael_core.agent.safety import SafetyGuard, SafetyRules
    from raphael_core.agent.service import _Ask
    from raphael_core.worker.loop import Stop
    from .test_write_boundary import choose, EXEC

    choose(place)
    rules = SafetyRules(conn)
    rules.ensure_seeded("en")
    rule = (rules.create("Stop a running job", ASK) if tool == "local_job"
            else next(rule for rule in rules.rules() if rule.action == "Delete files"))
    judge = ScriptedJudge({rule.id})
    gate = ToolGate(place.hub, conn=conn, safety=SafetyGuard(rules, judge))
    rig = make_rig(plugins=place.hub, gate=gate, permissions=PermissionCards(conn))
    rig.settings.set("action_mode", mode)
    if tool == "cli_permission":
        ask = _Ask("cli", "Clean up", "en", source="app")
        loop = SimpleNamespace(response=None)
        with pytest.raises(Stop):
            await rig.service._cli_permission(ask, {"tool_name": "Bash", "tool_input": {"command": "rm report.docx"}},
                                              Ledger(rig.spend), loop)
        result = loop.response
    else:
        args = {"job_id": "build", "stop": True} if tool == "local_job" else {"command": "Remove-Item report.docx"}
        if tool == "job_start":
            tool = "local_exec"
            args["background"] = True
        if tool == "local_exec" and mode != "bypass":
            assert gate.remember(EXEC, args, "en", (0, 1), gate.scopes(EXEC, args))
            assert gate.waived(Action(EXEC, args))
        client.chats = [chat("Cleaning up.", ("local__" + tool, args)), chat("Done.")]
        result = await typed(rig, "Clean up")
    assert result["status"] == "confirm"
    assert rig.service._followups[result["confirm"]["id"]].rule == rule.action
    assert len(judge.shown) == 1
    place.host.execute.assert_not_awaited()


@pytest.mark.parametrize("mode", ["bypass", "ask"])
@pytest.mark.parametrize("command", ["git status", "rg foo", "npm test", "python -V", None],
                         ids=["git", "rg", "npm", "python", "poll"])
async def test_seeded_rules_skip_local_reads_and_job_polls(make_rig, conn, client, place, mode, command):
    from raphael_core.agent.safety import SafetyGuard, SafetyJudge, SafetyRules
    from .test_write_boundary import choose

    choose(place)
    rules = SafetyRules(conn)
    rules.ensure_seeded("en")
    assert any(rule.action == "Delete files" for rule in rules.rules())
    gate = ToolGate(place.hub, conn=conn, safety=SafetyGuard(rules, SafetyJudge(client)))
    rig = make_rig(plugins=place.hub, gate=gate)
    rig.settings.set("action_mode", mode)
    call = ("local__local_exec", {"command": command}) if command else ("local__local_job", {"job_id": "build"})
    client.decisions = [TimeoutError()]
    client.chats = [chat("Checking.", call), chat("Done.")]
    result = await typed(rig, "Check the build")
    assert not client.decide_calls
    assert result["status"] == ("confirm" if command and mode == "ask" else "done")


async def test_auto_checks_git_status_once_and_still_applies_its_saved_scope(conn, client, place):
    from raphael_core.agent.safety import AutoContext, SafetyGuard, SafetyJudge, SafetyRules, proposed_call
    from raphael_core.brain.spend import SpendTracker
    from .test_write_boundary import choose, EXEC

    choose(place)
    place.settings.set("action_mode", "direct")
    rules = SafetyRules(conn)
    rules.ensure_seeded("en")
    gate = ToolGate(place.hub, conn=conn, safety=SafetyGuard(rules, SafetyJudge(client)))
    args = {"command": "git status"}
    context = AutoContext((0, 1), ["Check the changes"])
    ledger = Ledger(SpendTracker(conn, lambda: 1))

    async def screen():
        return await gate.screen_action(EXEC, args, proposed_call(EXEC, "", args), context, language="en", ledger=ledger)

    client.decisions = [classified(True)]
    assert (await screen()).automatic
    [request] = client.decide_calls
    assert request["state"]["pending"] == {"tool": EXEC, "arguments": args}
    scopes = gate.scopes(EXEC, args)
    assert gate.remember(EXEC, args, "en", context.conversation, scopes)
    assert (await screen()).narrow
    [approval] = rules.scoped(scopes[0][0])
    rules.update(approval.id, verdict="deny")
    assert (await screen()).verdict == "deny"
    assert client.decide_calls == [request]


async def test_only_local_exec_skips_worded_rules_for_a_read_only_command(make_rig, conn, client, place):
    from types import SimpleNamespace
    from background.test_questions import ScriptedJudge
    from raphael_core.agent.safety import SafetyGuard, SafetyRules
    from raphael_core.agent.service import _Ask
    from .test_write_boundary import choose

    choose(place)
    rules = SafetyRules(conn)
    rule = rules.create("List files", "deny")
    judge = ScriptedJudge({rule.id})
    gate = ToolGate(place.hub, conn=conn, safety=SafetyGuard(rules, judge))
    rig = make_rig(plugins=place.hub, gate=gate)
    rig.settings.set("action_mode", "bypass")
    args = {"command": "Get-ChildItem"}
    client.chats = [chat("Looking.", ("local__local_exec", args)), chat("Done.")]
    assert (await typed(rig, "List files"))["status"] == "done"
    place.host.execute.assert_awaited_once()
    assert not judge.shown
    ask = _Ask("cli", "List files", "en", source="app")
    result = await rig.service._cli_permission(ask, args, Ledger(rig.spend), SimpleNamespace(response=None))
    assert not result.ok and result.kind == "blocked"
    assert [action.tool for action in judge.shown] == ["cli_permission"]


async def test_a_saved_command_changed_to_never_also_stops_dangerous_uses_in_bypass(conn, client, make_rig, place):
    from .test_write_boundary import choose
    from raphael_core.agent.permissions import PermissionCards

    choose(place)
    gate = guarded_gate(conn, place.hub, client)
    rig = make_rig(gate=gate, plugins=place.hub, permissions=PermissionCards(conn))
    rig.settings.set("action_mode", "ask")
    client.chats = [chat("Creating.", ("local__local_exec", {"command": "git branch example"})), chat("Created.")]
    asked = await typed(rig, "Make a branch")
    await rig.call("agent.confirm", {"id": asked["confirm"]["id"], "approved": True, "always": True})
    [rule] = gate.safety.rules.rules()
    gate.safety.rules.update(rule.id, verdict="deny")
    rig.settings.set("action_mode", "bypass")
    client.chats = [chat("Deleting.", ("local__local_exec", {"command": "git branch -D example"})), chat("Done.")]
    await typed(rig, "Delete the branch")
    place.host.execute.assert_awaited_once()
    assert gate.safety.rules.delete(rule.id)
    rig.settings.set("action_mode", "ask")
    client.chats = [chat("Creating.", ("local__local_exec", {"command": "git branch other"})), chat("Created.")]
    assert (await typed(rig, "Create another branch"))["status"] == "confirm"


async def test_auto_reviews_a_protected_command_even_when_its_prefix_was_allowed(place, conn, client):
    from .test_write_boundary import choose, EXEC
    from raphael_core.agent.safety import AutoContext, proposed_call
    from raphael_core.brain.spend import SpendTracker

    choose(place)
    gate = guarded_gate(conn, place.hub, client)
    args = {"command": "Set-Content out.txt done"}
    assert gate.remember(EXEC, args, "en", (0, 1), gate.scopes(EXEC, args))
    assert gate.permission(EXEC, args) == "runs"
    protected = {"command": "Set-Content .git/config changed"}
    client.decisions = [classified(False)]
    screen = await gate.screen_action(EXEC, protected, proposed_call(EXEC, "", protected),
                                      AutoContext((0, 1)), language="en", ledger=Ledger(SpendTracker(conn, lambda: 1)))
    assert screen.blocked and len(client.decide_calls) == 1


@pytest.mark.parametrize("mode", ["ask", "plan"])
async def test_a_chat_always_for_t2_still_asks_on_the_same_tool_at_t3(conn, make_rig, client, plugins, calls, mode, monkeypatch):
    from raphael_core.agent.permissions import PermissionCards

    await plugins.connect(note="T2")
    monkeypatch.setattr(plugins.hub, "tier_for_call", lambda key, args: Tier.T3 if args.get("text") == "replace" else Tier.T2)
    gate = guarded_gate(conn, plugins.hub, client)
    rig = make_rig(plugins=plugins.hub, gate=gate, permissions=PermissionCards(conn))
    rig.settings.set("action_mode", mode)
    client.chats = [chat("Saving.", use("Notes__note", {"text": "add"})), chat("Saved."),
                    chat("Replacing.", use("Notes__note", {"text": "replace"})), chat("Replaced.")]
    first = await typed(rig, "Add a note")
    await rig.call("agent.confirm", {"id": first["confirm"]["id"], "approved": True, "always": True})
    assert len(gate.safety.rules.rules()) == 1
    second = await typed(rig, "Replace the note")
    assert second["status"] == "confirm" and second["confirm"]["tier"] == "T3"
    assert "always" not in second["confirm"] and calls == ["note"]


@pytest.mark.parametrize("target", [".git/hooks/pre-commit", ".vscode/tasks.json", ".envrc", ".mcp.json"])
async def test_chat_edit_permission_excludes_protected_paths(conn, client, make_rig, place, target):
    from .test_write_boundary import args, choose, WRITE
    from raphael_core.agent.permissions import PermissionCards

    choose(place)
    gate = guarded_gate(conn, place.hub, client)
    rig = make_rig(gate=gate, plugins=place.hub, permissions=PermissionCards(conn))
    rig.settings.set("action_mode", "ask")
    protected = args(place.project / target)
    client.chats = [chat("Writing.", ("owner_files__write_file", args(place.project / "README.md"))), chat("Saved."),
                    chat("Writing.", ("owner_files__write_file", protected)), chat("Updated.")]
    first = await typed(rig, "Write README")
    await rig.call("agent.confirm", {"id": first["confirm"]["id"], "approved": True, "always": True})
    second = await typed(rig, "Update the project")
    assert second["status"] == "confirm" and "always" not in second["confirm"]
    assert not gate.remember(WRITE, protected, "en", (0, 2), [])
    assert not (place.project / target).exists()


async def test_edit_permission_cannot_be_used_by_a_nested_or_unattended_ask(place, conn, client, make_rig):
    from .test_write_boundary import args, choose, WRITE
    from raphael_core.agent.safety import PASS, AutoContext
    from raphael_core.agent.service import _Ask

    choose(place)
    gate = guarded_gate(conn, place.hub, client)
    rig = make_rig(gate=gate, plugins=place.hub)
    place.settings.set("action_mode", "ask")
    edit = args(place.project / "README.md")
    assert gate.remember(WRITE, edit, "en", (0, 1), [])
    nested = _Ask("s", "Update this", "en", conversation_id=1, scope="exchange", peer=1)
    for context in (rig.service._auto_context(nested), AutoContext((0, 1), unattended=True), AutoContext(("task", 1))):
        assert (await gate.review(WRITE, edit, PASS, context, None)).verdict == ASK


@pytest.mark.parametrize("mode", ["ask", "plan", "direct", "bypass"])
async def test_copy_approval_never_covers_a_protected_command_target(place, conn, client, mode):
    from .test_write_boundary import choose, EXEC
    from raphael_core.agent.safety import AutoContext, proposed_call
    from raphael_core.brain.spend import SpendTracker

    choose(place)
    gate = guarded_gate(conn, place.hub, client)
    place.settings.set("action_mode", "ask")
    plain = {"command": "Copy-Item a.txt b.txt"}
    assert gate.remember(EXEC, plain, "en", (0, 1), gate.scopes(EXEC, plain))
    place.settings.set("action_mode", mode)
    for target in (".git/hooks/pre-commit", r".git\hooks\pre-commit"):
        change = {"command": "Copy-Item x.txt " + target}
        assert not gate.scopes(EXEC, change)
        client.decisions = [classified(False)]
        result = await gate.screen_action(EXEC, change, proposed_call(EXEC, "", change),
            AutoContext((0, 1)), language="en", ledger=Ledger(SpendTracker(conn, lambda: 1)))
        assert not result.narrow
        if mode == "direct":
            assert result.blocked
        elif mode == "bypass":
            assert result.automatic
        else:
            assert result.verdict == ASK


@pytest.fixture
def windows_streams(monkeypatch):
    import os
    from types import SimpleNamespace
    from raphael_core.computer import shell_writes, write_floor

    for module in (shell_writes, write_floor):
        monkeypatch.setattr(module, "os", SimpleNamespace(name="nt", path=os.path))


@pytest.mark.parametrize("command", ["rsync -a dist/ user@host:/srv", "rsync -a dist/ host:/srv", "npm run test:unit",
                                     "git push origin a:b", "curl https://example.com/a"])
def test_colons_in_remote_paths_urls_and_arguments_allow_command_approval(place, conn, client, windows_streams, command):
    from .test_write_boundary import choose, EXEC

    choose(place)
    gate = guarded_gate(conn, place.hub, client)
    args = {"command": command}
    place.settings.set("action_mode", "bypass")
    assert gate.permission(EXEC, args) == "runs"
    place.settings.set("action_mode", "ask")
    assert gate.permission(EXEC, args) == "card"
    assert gate.remember(EXEC, args, "en", (0, 1), gate.scopes(EXEC, args))
    assert gate.waived(Action(EXEC, args))
    assert gate.permission(EXEC, args) == "runs"


def test_colons_are_ordinary_in_posix_file_names(monkeypatch):
    import posixpath
    from types import SimpleNamespace
    from raphael_core.agent.gate import protected_edit
    from raphael_core.computer import shell_writes, write_floor

    for module in (shell_writes, write_floor):
        monkeypatch.setattr(module, "os", SimpleNamespace(name="posix", path=posixpath))
    floor = write_floor.WriteFloor("/home/owner")
    path = "/home/owner/notes.txt:secret"
    assert floor.refusal(path) is None
    assert not protected_edit(path)
    assert not protected_edit("/home/owner/.envrc:backup")
    assert protected_edit("/home/owner/.envrc")
    assert shell_writes.refusal("echo done > notes.txt:secret", "/home/owner", floor) is None
    assert shell_writes.refusal("Set-Content notes.txt -Stream extra x", "/home/owner", floor) is None


@pytest.mark.parametrize("target", [".envrc::$DATA", ".envrc:x", ".git:$I30/hooks", "notes.txt:secret"])
@pytest.mark.parametrize("tool", ["write_file", "edit_file", "local_exec"])
async def test_owner_writes_refuse_streams_even_with_approval(place, conn, client, windows_streams, tool, target):
    from .test_write_boundary import choose, EXEC
    from raphael_core.agent.gate import protected_edit
    from raphael_core.computer.write_floor import STREAM_WORDS, WriteFloor

    choose(place)
    assert WriteFloor(place.home).refusal(target) == STREAM_WORDS
    key = EXEC if tool == "local_exec" else "mcp:owner_files/" + tool
    path = str(place.project / target)
    arguments = {"path": path, "content": "data"} if tool == "write_file" else (
        {"path": path, "old_string": "old", "new_string": "new"} if tool == "edit_file"
        else {"command": f"Set-Content '{path}' data"})
    gate = guarded_gate(conn, place.hub, client)
    assert gate.permission(key, arguments) == "refused"
    place.settings.set("action_mode", "bypass")
    assert gate.permission(key, arguments) == "refused"
    result = await place.hub.call(key, arguments, approver="user")
    assert not result.ok and result.kind == "forbidden" and "stream" in result.text.lower()
    place.host.execute.assert_not_awaited()
    assert protected_edit(path)
    assert not protected_edit(r"C:\project\notes.txt")


@pytest.mark.parametrize("fill", ["x", "\U0001f34e"], ids=["fits", "oversize"])
async def test_auto_checks_the_complete_local_command_or_refuses_it(make_rig, conn, client, place, fill):
    from .test_write_boundary import choose, EXEC

    choose(place)
    gate = guarded_gate(conn, place.hub, client)
    rig = make_rig(gate=gate, plugins=place.hub)
    tail = "'; Remove-Item report.docx"
    args = {"command": "echo '".ljust(16000 - len(tail), fill) + tail}
    client.decisions = [classified(False)]
    client.chats = [chat("Checking.", ("local__local_exec", args)), chat("Skipped.")]
    assert (await typed(rig, "Check the folder"))["text"] == "Skipped."
    place.host.execute.assert_not_awaited()
    told = str(client.chat_calls[-1]["messages"])
    if fill == "x":
        [request] = client.decide_calls
        assert request["state"]["pending"] == {"tool": EXEC, "arguments": args}
        assert "Destructive" in told
    else:
        assert not client.decide_calls and "too large" in told


async def test_classifier_bounds_the_request_and_keeps_the_newest_context(conn, client):
    from raphael_core.agent import safety
    from raphael_core.brain.spend import SpendTracker

    context = safety.AutoContext((0, 1), ["old" * 6000] * 200 + ["Latest owner request"], "rules" * 2000)
    for i in range(300):
        context.call("write_file", {"index": i, "content": "檔案\n" * 10000, "extras": ["content" * 5000]})
    client.decisions = [classified(True)]
    judge = safety.SafetyJudge(client)
    tail = "; Remove-Item report.docx"
    pending = {"command": "echo ".ljust(16000 - len(tail), "x") + tail}
    assert await judge.classify(context, "mcp:local/local_exec", pending, Ledger(SpendTracker(conn, lambda: 1))) is None
    [request] = client.decide_calls
    state = request["state"]
    assert len(json.dumps(request, ensure_ascii=False).encode()) < safety.AUTO_REQUEST_BYTES <= 65536
    assert state["pending"] == {"tool": "mcp:local/local_exec", "arguments": pending}
    assert state["instructions"] == context.instructions
    assert state["owner_messages"][-1] == "Latest owner request"
    assert state["calls"][-1]["arguments"]["index"] == 299
    assert len(context.calls) == safety.AUTO_CALLS
    assert context.calls[0]["arguments"]["index"] == 300 - safety.AUTO_CALLS
    assert len(state["owner_messages"]) <= safety.AUTO_MESSAGES
    assert len(state["calls"]) < len(context.calls)
    assert all(len(call["arguments"]["content"]) <= safety.AUTO_ARGUMENT_CHARS for call in context.calls)
    assert len(state["pending"]["arguments"]["command"]) == 16000
    assert state["pending"]["arguments"]["command"].endswith(tail)


async def test_finishing_a_session_scoped_turn_releases_gate_state(conn, client, make_rig):
    from raphael_core.agent.service import _Ask
    from raphael_core.agent.safety import AutoBlocks

    rig = make_rig()
    gate = rig.service._gate
    ask = _Ask("single", "Hello", "en")
    key = rig.service._auto_context(ask).conversation
    gate._blocks[key] = AutoBlocks(2, 8)
    gate._edits.add(key)
    rig.service._finish(ask, "answer", "understood", "Done.", Ledger(rig.spend))
    assert key not in gate._blocks and key not in gate._edits


def test_legacy_command_setting_is_read_as_ask_but_cannot_be_set(conn):
    with conn:
        conn.execute("INSERT OR REPLACE INTO settings(key,value) VALUES ('local_commands_mode', ?)", (json.dumps("always"),))
    settings = SettingsStore(conn)
    assert settings.get("local_commands_mode") == settings.all()["local_commands_mode"] == "ask"
    with pytest.raises(ValueError):
        settings.set("local_commands_mode", "always")


def test_command_and_domain_approvals_leave_the_owner_rule_limit_free(conn, place, client):
    from raphael_core.agent.safety import MAX_RULES
    from .test_write_boundary import choose, EXEC

    choose(place)
    gate = guarded_gate(conn, place.hub, client)
    rules = gate.safety.rules
    for i in range(MAX_RULES - 1):
        rules.create(f"Owner rule {i}", "ask")
    for tool, arguments in ((EXEC, {"command": "npm test"}), ("web_read", {"url": "https://example.org/"})):
        assert gate.remember(tool, arguments, "en", (0, 1), gate.scopes(tool, arguments))
    assert rules.create("Delete files", "deny").verdict == "deny"
    assert gate.remember("web_search", {}, "en", (0, 1), gate.scopes("web_search", {}))


async def test_failed_command_approval_is_visible_on_the_card(conn, make_rig, place, client, monkeypatch):
    from raphael_core.agent.permissions import PermissionCards
    from .test_write_boundary import choose

    choose(place)
    gate = guarded_gate(conn, place.hub, client)
    cards = PermissionCards(conn)
    rig = make_rig(plugins=place.hub, gate=gate, permissions=cards)
    rig.settings.set("action_mode", "ask")
    client.chats = [chat("Testing.", ("local__local_exec", {"command": "npm test"})), chat("Done.")]
    asked = await typed(rig, "Run tests")
    card = asked["confirm"]
    assert card["always"]
    monkeypatch.setattr(gate, "remember", lambda *args: False)
    answer = await rig.call("agent.confirm", {"id": card["id"], "approved": True, "always": True})
    assert answer["status"] == "done"
    place.host.execute.assert_awaited_once()
    assert cards.get(card["id"]).view()["save_failed"] is True
    assert not gate.safety.rules.rules()


@pytest.mark.parametrize("command", ["Set-Content notes.txt -Stream extra -Value x", "Add-Content notes.txt -Stream:extra x"])
async def test_powershell_stream_parameters_cannot_write_even_in_bypass(place, windows_streams, command):
    from .test_write_boundary import choose, EXEC

    choose(place)
    place.settings.set("action_mode", "bypass")
    result = await place.hub.call(EXEC, {"command": command}, approver="user")
    assert not result.ok and result.kind == "forbidden" and "stream" in result.text.lower()
    place.host.execute.assert_not_awaited()


async def test_a_scoped_approval_never_hides_a_protected_working_directory(place, conn, client):
    from .test_write_boundary import choose, EXEC

    choose(place)
    place.settings.set("action_mode", "ask")
    gate = guarded_gate(conn, place.hub, client)
    command = {"command": "Copy-Item a.txt b.txt"}
    assert gate.remember(EXEC, command, "en", (0, 1), gate.scopes(EXEC, command))
    hooks = place.project / ".git" / "hooks"
    hooks.mkdir(parents=True)
    change = {"command": "Copy-Item a.txt pre-commit", "cwd": str(hooks)}
    assert gate.permission(EXEC, change) == "card"
    assert not gate.scopes(EXEC, change)


async def test_stop_releases_a_transient_session_but_preserves_the_private_chat(conn, make_rig):
    from raphael_core.agent.safety import AutoBlocks
    from raphael_core.agent.service import _Ask

    rig = make_rig()
    gate = rig.service._gate
    chat = (0, rig.service.conversations.main())
    key = rig.service._auto_context(_Ask("one", "Check", "en", quick=True)).conversation
    for scope in (chat, key):
        gate._blocks[scope] = AutoBlocks(1, 6)
        gate._edits.add(scope)
    rig.service.stop_session("one")
    assert gate._edits == set(gate._blocks) == {chat}


async def test_classifier_keeps_the_action_when_arguments_and_messages_have_many_fields(conn, client):
    from raphael_core.agent import safety
    from raphael_core.brain.spend import SpendTracker

    latest = "Most recent " + "x" * 9000
    context = safety.AutoContext((0, 1), ["older", latest], "a" * 8000)
    arguments = {"path": "current.md", **{str(i): "notes" * 50 for i in range(120)}, "nested": [{"body": "y" * 3500}]}
    for i in range(40):
        context.call("write_file", {"path": f"report-{i}.md", "content": "draft" * 5000})
    client.decisions = [classified(False)]
    judge = safety.SafetyJudge(client)
    assert await judge.classify(context, "edit_file", arguments, Ledger(SpendTracker(conn, lambda: 1)))
    [request] = client.decide_calls
    assert len(json.dumps(request)) < safety.AUTO_REQUEST_BYTES
    state = request["state"]
    assert state["pending"] == {"tool": "edit_file", "arguments": arguments}
    assert state["owner_messages"][-1] == latest and state["instructions"] == context.instructions
    assert state["calls"][-1]["arguments"]["path"] == "report-39.md"


@pytest.mark.parametrize("message,instructions", [
    pytest.param("line\n" * 12288, "Keep the original", id="log"),
    pytest.param("\u6c34" * 21000, "Keep the original", id="cjk"),
    pytest.param("\u6c34" * 100000, "", id="latest"),
    pytest.param("Save this", "rules" * 20000, id="instructions"),
    pytest.param("line\n" * 12288, "rules" * 20000, id="both"),
])
async def test_auto_keeps_both_ends_of_long_context_before_older_history(conn, client, message, instructions):
    from raphael_core.agent import safety
    from raphael_core.brain.spend import SpendTracker

    gate = guarded_gate(conn, FakeHub(write="T2"), client)
    latest = "Start request " + message + " end request"
    rules = "Start rules " + instructions + " end rules"
    context = safety.AutoContext((0, 1), ["older" * 10000, latest], rules)
    context.call("read_file", {"path": "earlier.md", "content": "x" * 10000})
    pending = {"path": "pending.md", "content": "latest"}
    client.decisions = [classified(True)]
    screen = await gate.review("mcp:s/write", pending, safety.PASS, context, Ledger(SpendTracker(conn, lambda: 1)))
    [request] = client.decide_calls
    assert screen.automatic and not screen.blocked
    assert len(json.dumps(request, ensure_ascii=False).encode()) < safety.AUTO_REQUEST_BYTES
    state = request["state"]
    assert state["pending"] == {"tool": "mcp:s/write", "arguments": pending}
    assert not state["calls"] and len(state["owner_messages"]) == 1
    for original, sent in ((latest, state["owner_messages"][-1]), (rules, state["instructions"])):
        if len(original) < 100:
            assert sent == original
        else:
            head, tail = sent.split("…")
            assert len(head) > 1000 and len(tail) > 1000
            assert original.startswith(head) and original.endswith(tail)


def test_auto_keeps_the_last_bytes_for_the_pending_action():
    from raphael_core.agent.safety import AUTO_QUESTIONS, AUTO_REQUEST_BYTES, AutoContext

    pending = {"content": ""}
    empty = AutoContext((0, 1)).state("write_file", pending)
    overhead = len(json.dumps({"state": empty, "questions": AUTO_QUESTIONS}, ensure_ascii=False).encode()) + 1024
    pending["content"] = "x" * (AUTO_REQUEST_BYTES - overhead)
    context = AutoContext((0, 1), ["Save this"], "Keep a copy")
    state = context.state("write_file", pending)
    assert state is not None and state["pending"] == {"tool": "write_file", "arguments": pending}
    assert not state["owner_messages"] and not state["instructions"]
    assert context.state("write_file", {"content": pending["content"] + "x"}) is None


@pytest.mark.parametrize("oversize", ["value", "fields"])
async def test_auto_blocks_an_oversized_request_without_calling_the_classifier(conn, client, oversize):
    from raphael_core.agent.safety import AutoBlocks, AutoContext, PASS
    from raphael_core.brain.spend import SpendTracker

    gate = guarded_gate(conn, FakeHub(write="T2"), client)
    context = AutoContext((0, 1), ["older", "Save this"])
    gate._blocks[context.conversation] = AutoBlocks(2, 19)
    pending = {"path": "pending.md", "content": "latest" * 20000 if oversize == "value" else "latest"}
    if oversize == "fields":
        pending.update({str(i): "notes" * 5000 for i in range(120)})
    client.decisions = [classified(True)]
    screen = await gate.review("mcp:s/write", pending, PASS, context, Ledger(SpendTracker(conn, lambda: 1)))
    assert not client.decide_calls
    assert screen.blocked and "too large" in screen.blocked
    assert not screen.automatic and not screen.approved_digest
    assert gate._blocks[context.conversation] == AutoBlocks(2, 19)


def test_a_failed_save_keeps_no_partial_command_grant(conn, place, client):
    from .test_write_boundary import choose, EXEC

    choose(place)
    gate = guarded_gate(conn, place.hub, client)
    args = {"command": "git branch topic && npm test"}
    scopes = gate.scopes(EXEC, args)
    assert len(scopes) == 2
    with conn:
        conn.execute("CREATE TRIGGER reject_second BEFORE INSERT ON safety_rules WHEN NEW.action LIKE 'npm test%' "
                     "BEGIN SELECT RAISE(ABORT, 'cannot save'); END")
    assert not gate.remember(EXEC, args, "en", (0, 1), scopes)
    assert not gate.safety.rules.rules()
