from unittest.mock import AsyncMock

import pytest

from raphael_core.agent.tools import ToolResult
from raphael_core.background.routine_offers import LIFETIME, decide
from raphael_core.brain.settings import SettingsStore
from raphael_core.protocol import RpcError

from .conftest import call, report, turn
from .test_members import ended
from .test_silent_routine import patrol


def rows(patrol, shown):
    return patrol.rig.service.tasks_for_turns([shown.id])[shown.id][0]["routine_permissions"]


async def refused(patrol):
    rig = patrol.rig
    SettingsStore(patrol.conn).set("action_mode", "ask")
    rig.tools.web_search = AsyncMock(return_value=ToolResult("web_search", True, {"text": "Found"}))
    task, shown = await patrol.runs(turn("", [call("web_search", {"query": q}, q) for q in ("tea", "coffee")]),
                                    report("I checked the list."), silent=False)
    assert task.state in ("failed", "done") and not rig.service.waiting_questions()
    rig.tools.web_search.assert_not_awaited()
    assert "try again" not in shown.text and "web_search" not in shown.text
    return task, shown


@pytest.mark.parametrize("choice", ["allow", "always"])
async def test_a_report_row_continues_only_the_chosen_call_once(patrol, choice):
    task, shown = await refused(patrol)
    rig = patrol.rig
    first, second = rows(patrol, shown)
    with pytest.raises(RpcError):
        decide(rig.service, task.id, first["id"], second["digest"], choice)
    rig.client.replies = [report("I found the result.")]
    after = decide(rig.service, task.id, first["id"], first["digest"], choice)
    with pytest.raises(RpcError):
        decide(rig.service, task.id, first["id"], first["digest"], choice)
    continued = await ended(rig, after)
    assert continued.state == "done" and "result" in continued.report_text
    assert [call.args[0] for call in rig.tools.web_search.await_args_list] == ["tea"]
    assert (rig.gate.permission("web_search", {"query": "rain"}) == "runs") == (choice == "always")
    assert rows(patrol, shown)[1]["state"] == "pending"
    decide(rig.service, task.id, second["id"], second["digest"], "deny")
    assert rows(patrol, shown)[1]["state"] == "denied"


@pytest.mark.parametrize("change", ["clock", "run", "instruction", "mode"])
async def test_an_old_routine_approval_cannot_run_after_a_change(patrol, change):
    task, shown = await refused(patrol)
    rig = patrol.rig
    first = rows(patrol, shown)[0]
    rig.wall.advance(7_200_000)
    assert rows(patrol, shown)[0]["state"] == "pending"
    if change == "clock":
        rig.wall.advance(LIFETIME - 7_200_000)
    elif change == "run":
        await patrol.runs(report("Checked."))
    elif change == "mode":
        SettingsStore(patrol.conn).set("action_mode", "direct")
    else:
        with patrol.conn:
            patrol.conn.execute("UPDATE routines SET prompt='Different'")
    assert rows(patrol, shown)[0]["state"] == "expired"
    with pytest.raises(RpcError):
        decide(rig.service, task.id, first["id"], first["digest"], "allow")
    rig.tools.web_search.assert_not_awaited()


async def test_a_report_row_survives_a_restart_and_reaches_a_command_line_member(patrol, make_rig, monkeypatch):
    from raphael_core.agent.cli.loop import CliLoop
    from raphael_core.worker.loop import Outcome

    task, shown = await refused(patrol)
    before = rows(patrol, shown)
    await patrol.rig.service.aclose()
    rig = make_rig()
    rig.wall.advance(3_600_000)
    rig.service.use_cli(object())
    rig.tools.web_search = AsyncMock(return_value=ToolResult("web_search", True, {"text": "Found"}))
    received = []

    async def work(loop):
        received.append(loop.user)
        loop._queue.put_nowait(Outcome("done", final="One result."))

    monkeypatch.setattr(CliLoop, "_work", work)
    with patrol.conn:
        patrol.conn.execute("UPDATE worker_tasks SET model_ref='cli:codex:test' WHERE id=?", (task.id,))
    after = rig.service.tasks_for_turns([shown.id])[shown.id][0]["routine_permissions"]
    assert before == after
    first = after[0]
    number = decide(rig.service, task.id, first["id"], first["digest"], "allow")
    assert (await ended(rig, number)).state == "done"
    assert len(received) == 1 and "Found" in received[0] and "tea" in received[0]
    rig.tools.web_search.assert_awaited_once()


async def test_a_new_safety_decision_at_dispatch_blocks_the_approved_row(patrol, monkeypatch):
    from raphael_core.agent.safety import DENY, Screening

    task, shown = await refused(patrol)
    first = rows(patrol, shown)[0]
    rig = patrol.rig
    rig.wall.advance(601)
    monkeypatch.setattr(rig.gate, "screen_action", AsyncMock(return_value=Screening(DENY)))
    number = decide(rig.service, task.id, first["id"], first["digest"], "allow")
    assert (await ended(rig, number)).state != "done"
    rig.tools.web_search.assert_not_awaited()


@pytest.mark.parametrize("change", ["account", "definition", "restart"])
async def test_a_connected_read_is_bound_to_its_original_account(conn, plugins, make_rig, tmp_path, change):
    from test_connectors import connected, EXECUTE_CALL
    from raphael_core.connectors.service import META_EXECUTE
    from .conftest import use
    from .test_silent_routine import Patrol

    _, service, plugins.hub, _, _ = await connected(tmp_path, conn)
    reader = Patrol(make_rig(), conn)
    SettingsStore(conn).set("action_mode", "ask")
    tool = next(tool for tool in plugins.hub.offered() if tool.name == META_EXECUTE)
    name = tool.server + "__" + tool.name
    task, shown = await reader.runs(turn("", [use(name, EXECUTE_CALL, "fetch")]), report("I checked."), silent=False)
    [row] = rows(reader, shown)
    assert row["state"] == "pending" and name not in str(row)
    entry = next(iter(service.store.connectors.values()))
    if change == "restart":
        service._tool_catalog.clear()
        assert rows(reader, shown) == [row]
        reader.rig.client.replies = [report("Checked the result.")]
        assert row["always"]
        number = decide(reader.rig.service, task.id, row["id"], row["digest"], "always")
        result = await ended(reader.rig, number)
        assert result.state == "done" and any(s.outcome == "ok" and s.tool == tool.name for s in reader.rig.steps(number))
        assert reader.rig.gate.permission(tool.key, EXECUTE_CALL, attended=False) == "runs"
        return
    if change == "account":
        entry.accounts[0]["id"] = "changed"
    else:
        service._execution_tool(entry, EXECUTE_CALL["tools"][0]["tool_slug"])["name"] = "Changed"
    assert rows(reader, shown)[0]["state"] == "expired"
    with pytest.raises(RpcError):
        decide(reader.rig.service, task.id, row["id"], row["digest"], "allow")


async def test_a_typed_yes_can_select_only_a_single_mature_report_row(patrol, monkeypatch):
    from raphael_core.agent import typed_permission
    monkeypatch.setattr(typed_permission, "judge", AsyncMock(return_value=("allow", False)))
    from types import SimpleNamespace
    from raphael_core.agent.conversations import Conversations
    from raphael_core.agent.inbox import AgentInbox
    from raphael_core.agent.typed_permission import answer

    task, shown = await refused(patrol)
    rig = patrol.rig
    first, other = rows(patrol, shown)
    agent = SimpleNamespace(_background=rig.service, _gate=rig.gate, _conn=patrol.conn, _history=patrol.history,
                            _now_ms=rig.wall, _clock=rig.clock, _turn_changed=lambda *_: None,
                            _inbox=AgentInbox(patrol.conn, patrol.history, rig.wall),
                            conversations=Conversations(patrol.conn, rig.wall))
    yes = dict(id=first["id"], digest=first["digest"], text="yes", member_id=0, language="en", armed=True)
    rig.wall.advance(1000)
    assert (await answer(agent, yes))["route"] == "hold"
    decide(rig.service, task.id, other["id"], other["digest"], "deny")
    assert (await answer(agent, dict(yes, armed=False)))["route"] == "hold"
    rig.client.replies = [report("Found one.")]
    assert (await answer(agent, yes))["route"] == "routine"
    receipt = patrol.conn.execute("SELECT turn_id,steered_into FROM agent_inbox WHERE outcome='card_answer'").fetchone()
    assert receipt[1] == shown.id and patrol.history.get(receipt[0]).question == "yes"
    current = patrol.conn.execute("SELECT max(id) FROM worker_tasks").fetchone()[0]
    assert (await ended(rig, current)).state == "done"
    rig.tools.web_search.assert_awaited_once()


@pytest.mark.parametrize("case", ["write", "firm", "crash", "account"])
async def test_a_connected_change_uses_one_bound_receipt(conn, plugins, make_rig, tmp_path, monkeypatch, case):
    from test_connectors import connected
    from raphael_core.agent.policy import Tier
    from raphael_core.connectors.service import META_EXECUTE
    from .conftest import use
    from .test_silent_routine import Patrol

    _, service, plugins.hub, _, transport = await connected(tmp_path, conn)
    reader = Patrol(make_rig(), conn)
    rig = reader.rig
    tool = next(t for t in plugins.hub.offered() if t.name == META_EXECUTE)
    entry = next(iter(service.store.connectors.values()))
    slug = next(key for key in entry.enabled_tools if key.endswith("_DELETE_MESSAGE" if case == "firm" else "_SEND_EMAIL"))
    values = {"body": "Changed text"}
    if case != "firm":
        values["to"] = "recipient"
    args = {"tools": [{"tool_slug": slug, "arguments": values}]}
    SettingsStore(conn).set("action_mode", "direct" if case == "firm" else "ask")
    if case == "firm":
        tier = service.tier
        monkeypatch.setattr(service, "tier", lambda server, name, args=None: Tier.T3 if args and name == META_EXECUTE else tier(server, name, args))
    task, shown = await reader.runs(turn("", [use(tool.server + "__" + tool.name, args, "change")]),
                                    report("Waiting for permission."), silent=False)
    [row] = rows(reader, shown)
    assert row["state"] == "pending"
    if case == "firm":
        assert "Changed text" in row["reason"]
        from types import SimpleNamespace
        from raphael_core.agent.conversations import Conversations
        from raphael_core.agent.typed_permission import check
        rig.wall.advance(1000)
        agent = SimpleNamespace(_background=rig.service, _gate=rig.gate, _conn=conn, _clock=rig.clock, conversations=Conversations(conn, rig.wall))
        assert check(agent, dict(id=row["id"], digest=row["digest"], text="yes", member_id=0, language="en", armed=True))[1] == "hold"
    else:
        assert row["message"] == values

    def dispatched():
        return [r for r in transport.requests if b"tools/call" in r.content and b"Changed text" in r.content]

    assert not dispatched()
    if case == "account":
        entry.accounts[0]["id"] = "other"
        assert rows(reader, shown)[0]["state"] == "expired"
    else:
        if case == "firm":
            assert not row["always"]
            with pytest.raises(RpcError):
                decide(rig.service, task.id, row["id"], row["digest"], "always")
        if case == "crash":
            from raphael_core.agent.effects import EffectReceipts
            finish = EffectReceipts.finish

            def lose_result(receipts, effect, *args, **kwargs):
                if effect.call_id != row["id"]:
                    return finish(receipts, effect, *args, **kwargs)

            monkeypatch.setattr(EffectReceipts, "finish", lose_result)
        retry = [turn("", [use(tool.server + "__" + tool.name, args, "again")])] if case == "write" else []
        rig.client.replies = [*retry, report("Checked the result."), report("Checked the result.")]
        number = decide(rig.service, task.id, row["id"], row["digest"], "allow")
        result = await ended(rig, number)
        assert result.state == "done"
        receipt = "SELECT state FROM tool_effects WHERE task_id=? AND call_id=?"
        assert conn.execute(receipt, (number, row["id"])).fetchone()[0] == ("started" if case == "crash" else "done")
        if case == "crash":
            monkeypatch.setattr(EffectReceipts, "finish", finish)
            await rig.service.aclose()
            rig = make_rig()
            assert conn.execute(receipt, (number, row["id"])).fetchone()[0] == "outcome_unknown"
            assert rig.service.tasks_for_turns([shown.id])[shown.id][0]["routine_permissions"][0]["explain"]
    with pytest.raises(RpcError):
        decide(rig.service, task.id, row["id"], row["digest"], "allow")
    assert len(dispatched()) == (0 if case == "account" else 1)


@pytest.mark.parametrize("kind", ["command", "edit", "changed", "unsafe"])
async def test_local_report_rows_keep_the_folder_and_file_version(conn, plugins, make_rig, tmp_path, kind):
    from harness_kit import stored_command_mode
    from .test_local_commands import with_local_tools
    from .test_silent_routine import Patrol

    host = with_local_tools(plugins, conn)
    hub = plugins.hub
    hub.owner_files.member_folders = lambda member: [tmp_path]
    hub.settings.set("action_mode", "ask")
    stored_command_mode(hub.settings, "ask")
    reader = Patrol(make_rig(), conn)
    path = tmp_path / "record.txt"
    if kind in ("edit", "changed"):
        path.write_text("earlier")
        steps = [turn("", [call("owner_files__read_file", {"path": str(path)}, "read")]),
                 turn("", [call("owner_files__edit_file", {"path": str(path), "old_string": "earlier", "new_string": "later"}, "edit")])]
    else:
        command = "Get-Process" if kind == "command" else "bash ./setup.sh"
        steps = [turn("", [call("local__local_exec", {"command": command}, "cmd")])]
    task, shown = await reader.runs(*steps, report("Checked."), silent=False)
    host.execute.assert_not_awaited()
    if kind == "unsafe":
        assert not reader.rig.service.tasks_for_turns([shown.id])[shown.id][0].get("routine_permissions")
        return
    [row] = rows(reader, shown)
    if kind == "command":
        assert row["facts"]["command"] == command and row["facts"]["place"] == str(tmp_path.resolve())
    else:
        assert row["facts"]["target"] == path.name
        assert [field["value"] for field in row["facts"]["fields"]] == ["earlier", "later"]
    if kind == "changed":
        path.write_text("newer")
    reader.rig.client.replies = [report("Finished.")]
    number = decide(reader.rig.service, task.id, row["id"], row["digest"], "allow")
    await ended(reader.rig, number)
    if kind == "command":
        host.execute.assert_awaited_once()
    else:
        assert path.read_text() == ("newer" if kind == "changed" else "later")


@pytest.mark.parametrize("kind", [
    "write", "edit", "changed", "command", "cwd", "redirect", "unknown", "protected", "opaque", "delete", "unread",
])
async def test_auto_local_rows_outside_the_folder_need_a_press_and_recheck_the_target(conn, plugins, make_rig, tmp_path, kind, monkeypatch):
    from types import SimpleNamespace
    from raphael_core.agent.effects import EffectReceipts
    from harness_kit import stored_command_mode
    from raphael_core.agent.conversations import Conversations
    from raphael_core.agent.typed_permission import check
    from .test_local_commands import with_local_tools
    from .test_silent_routine import Patrol

    host = with_local_tools(plugins, conn)
    hub = plugins.hub
    root = tmp_path / "work"
    root.mkdir()
    hub.owner_files.member_folders = lambda member: [root]
    hub.settings.set("action_mode", "direct")
    stored_command_mode(hub.settings, "ask")
    reader = Patrol(make_rig(), conn)
    rig = reader.rig
    path = tmp_path / "record.txt"
    steps = []
    if kind in ("edit", "changed", "unread"):
        path.write_text("earlier")
        if kind != "unread":
            steps.append(turn("", [call("owner_files__read_file", {"path": str(path)}, "read")]))
        steps.append(turn("", [call("owner_files__edit_file", {"path": str(path), "old_string": "earlier", "new_string": "later"}, "edit")]))
    elif kind in ("write", "protected"):
        if kind == "protected":
            path = tmp_path / ".git" / "config"
        steps.append(turn("", [call("owner_files__write_file", {"path": str(path), "content": "later"}, "write")]))
    else:
        command = {"delete": f'rm "{path}"', "opaque": f'bash setup.sh > "{path}"',
                   "cwd": "echo later > record.txt"}.get(kind, "echo later > ../record.txt")
        args = dict(command=command)
        if kind == "cwd":
            args["cwd"] = str(tmp_path)
        steps.append(turn("", [call("local__local_exec", args, "cmd")]))
    task, shown = await reader.runs(*steps, report("Checked."), silent=False)
    host.execute.assert_not_awaited()
    assert not path.exists() or path.read_text() == "earlier"
    assert "owner_files" not in shown.text and "local_exec" not in shown.text
    if kind in ("protected", "opaque", "delete", "unread"):
        assert not rig.service.tasks_for_turns([shown.id])[shown.id][0].get("routine_permissions")
        return
    [row] = rows(reader, shown)
    assert row["state"] == "pending" and not row["always"]
    assert shown.text == "Checked."
    if kind in ("command", "cwd", "redirect", "unknown"):
        assert command in row["reason"] and str(tmp_path if kind == "cwd" else root) in row["reason"]
    else:
        assert str(path) in row["reason"] and "later" in row["reason"]
    rig.wall.advance(1000)
    agent = SimpleNamespace(_background=rig.service, _gate=rig.gate, _conn=conn, _clock=rig.clock,
                            conversations=Conversations(conn, rig.wall))
    assert check(agent, dict(id=row["id"], digest=row["digest"], text="yes", member_id=0, language="en", armed=True))[1] == "hold"
    with pytest.raises(RpcError):
        decide(rig.service, task.id, row["id"], row["digest"], "always")
    if kind == "redirect":
        try:
            path.symlink_to(tmp_path / "different.txt")
        except OSError:
            pytest.skip("File links are unavailable")
        assert rows(reader, shown)[0]["state"] == "expired"
        with pytest.raises(RpcError):
            decide(rig.service, task.id, row["id"], row["digest"], "allow")
        host.execute.assert_not_awaited()
        return
    if kind == "changed":
        path.write_text("newer")
    if kind == "unknown":
        finish = EffectReceipts.finish
        def lost(receipts, effect, *args, **kwargs):
            if effect.call_id != row["id"]:
                return finish(receipts, effect, *args, **kwargs)
        monkeypatch.setattr(EffectReceipts, "finish", lost)
    rig.client.replies = [report("Finished.")]
    number = decide(rig.service, task.id, row["id"], row["digest"], "allow")
    await ended(rig, number)
    receipt = "SELECT state FROM tool_effects WHERE task_id=? AND call_id=?"
    if kind == "unknown":
        assert conn.execute(receipt, (number, row["id"])).fetchone()[0] == "started"
        monkeypatch.setattr(EffectReceipts, "finish", finish)
        await rig.service.aclose()
        rig = make_rig()
        assert conn.execute(receipt, (number, row["id"])).fetchone()[0] == "outcome_unknown"
        assert rig.service.tasks_for_turns([shown.id])[shown.id][0]["routine_permissions"][0]["explain"]
    elif kind != "changed":
        assert conn.execute(receipt, (number, row["id"])).fetchone()[0] == "done"
    with pytest.raises(RpcError):
        decide(rig.service, task.id, row["id"], row["digest"], "allow")
    if kind in ("command", "cwd", "unknown"):
        host.execute.assert_awaited_once()
    else:
        assert path.read_text() == ("newer" if kind == "changed" else "later")


async def test_a_run_with_only_an_approval_row_stays_visible_without_an_extra_sentence(patrol):
    SettingsStore(patrol.conn).set("action_mode", "ask")
    task, shown = await patrol.runs(turn("", [call("web_search", {"query": "weather"}, "check")]),
                                    report("(pass)"), report("(pass)"))
    assert task.state == "failed" and shown.status == "error"
    assert rows(patrol, shown)[0]["state"] == "pending"
    assert not shown.text and not shown.detail


@pytest.mark.parametrize("mode", ["ask", "plan", "direct", "bypass"])
async def test_offer_searches_hold_a_routine_row_in_every_mode_until_allowed_once(patrol, mode):
    from services.test_offers import FLIGHT, flights, rig as make_tools
    rig = patrol.rig
    requests = []
    rig.tools.services = make_tools(patrol.conn, flights(), requests).services
    SettingsStore(patrol.conn).set("action_mode", mode)
    use = {"name": "search_flights", "arguments": FLIGHT}
    task, shown = await patrol.runs(turn("", [call("use_tool", use)]), report("I checked the list."), silent=False)
    assert not requests and not rig.service.waiting_questions()
    row, = rows(patrol, shown)
    assert row["always"] and "Kiwi.com" in row["summary"], row
    rig.client.replies = [report("I found a flight.")]
    after = decide(rig.service, task.id, row["id"], row["digest"], "allow")
    continued = await ended(rig, after)
    assert continued.state == "done" and len(requests) == 3
    assert rig.gate.permission("search_flights", FLIGHT) != "runs"
