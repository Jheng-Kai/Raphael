import asyncio

import pytest

from raphael_core.agent.gate import ToolGate
from raphael_core.agent.history import AgentHistory
from raphael_core.agent.policy import Action, NotApproved
from raphael_core.background.snapshot import take_snapshot
from raphael_core.computer.run import ComputerRuns
from raphael_core.computer.tools import PRESENCE_TOOLS
from raphael_core.protocol import RpcError

from .conftest import FakeShell, calculator, call, reply, windows
from .rig import completion, decision

PRESS_SEVEN = [
    reply(call("computer_apps")),
    reply(call("computer_look", window=7)),
    reply(call("computer_act", window=7, element=3, action="click", final=False)),
    reply(content="已按下「七」。"),
]


@pytest.fixture(autouse=True)
def windows_phrases(monkeypatch):
    monkeypatch.setattr("raphael_core.system_words.MAC", False)


@pytest.fixture
def shell():
    shell = FakeShell()
    shell.handlers.update(apps=windows(), look=calculator(), act={"method": "invoke"}, allow={})
    return shell


@pytest.fixture
def operating(make_rig, shell):
    rig = make_rig(computer=ComputerRuns(shell.bridge))
    rig.service._settings.set("action_mode", "ask")
    return rig


def every_text_kept(conn):
    found = []
    tables = [row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")]
    for table in tables:
        for row in conn.execute(f"SELECT * FROM {table}"):  # noqa: S608
            found.extend(str(value) for value in tuple(row))
    return "\n".join(found)


async def test_a_run_asks_about_the_app_with_three_answers_then_reports(operating, client, shell, conn):
    client.decisions.append(decision("operate"))
    client.chats.extend(PRESS_SEVEN)
    asked = await operating.ask("在小算盤按七")
    assert asked["status"] == "confirm"
    confirm = asked["confirm"]
    assert {key: confirm[key] for key in ("tier", "prefix", "text", "yes", "no", "always")} == {
        "tier": "T2",
        "prefix": "問",
        "text": "是否允許操作「Calculator」？",
        "yes": "允許一次",
        "no": "不要",
        "always": "一律允許",
    }
    (turn,) = await operating.turns()
    assert (turn["route"], turn["status"], turn["text"]) == ("operate", "confirm", "是否允許操作「Calculator」？")

    step = await operating.confirm(confirm["id"])
    assert "always" not in step["confirm"]
    done = await operating.confirm(step["confirm"]["id"])
    assert done == {"status": "done", "turn_id": asked["turn_id"], "prefix": "告", "text": "已按下「七」。"}
    (turn,) = await operating.turns()
    assert (turn["status"], turn["prefix"], turn["text"]) == ("done", "告", "已按下「七」。")
    assert [(s["kind"], s["tool"], s["server"], s["outcome"]) for s in turn["steps"]] == [
        ("computer", "apps", None, "ok"),
        ("computer", "look", "Calculator", "ok"),
        ("computer", "look", "Calculator", "ok"),
        ("computer", "click", "Calculator", "ok"),
        ("computer", "look", "Calculator", "ok"),
    ]
    assert turn["cost_usd"] > 0
    kept = every_text_kept(conn)
    for screen in ("私人帳本", "傳送", "hunter2", "顯示為"):
        assert screen not in kept


async def test_always_allow_comes_with_agent_confirm(operating, client, shell):
    client.decisions.append(decision("operate"))
    client.chats.extend(PRESS_SEVEN)
    asked = await operating.ask("在小算盤按七")
    step = await operating.call("agent.confirm", {"id": asked["confirm"]["id"], "approved": True, "always": True})
    done = await operating.confirm(step["confirm"]["id"])
    assert done["status"] == "done"
    assert ("allow", {"exe": "calculatorapp.exe", "name": "Calculator"}) in shell.requests
    with pytest.raises(RpcError):
        await operating.call("agent.confirm", {"id": "x", "approved": True, "always": "yes"})


async def test_one_turn_can_ask_twice_in_a_row(operating, client, shell):
    client.decisions.append(decision("operate"))
    client.chats.extend([
        reply(call("computer_apps")),
        reply(call("computer_look", window=7)),
        reply(call("computer_act", window=7, element=4, action="click", final=False)),
        reply(content="已傳送。"),
    ])  # fmt: skip
    first = await operating.ask("在小算盤按傳送")
    second = await operating.confirm(first["confirm"]["id"])
    assert second["status"] == "confirm" and second["turn_id"] == first["turn_id"]
    assert second["confirm"]["text"] == "是否點擊「傳送」？"
    assert "always" not in second["confirm"]
    (turn,) = await operating.turns()
    assert (turn["status"], turn["text"]) == ("confirm", "是否執行這一步？")
    done = await operating.confirm(second["confirm"]["id"])
    assert done["text"] == "已傳送。"
    (turn,) = await operating.turns()
    assert turn["status"] == "done"
    assert [s["tool"] for s in turn["steps"]] == ["apps", "look", "look", "click", "look"]


async def test_no_to_the_app_is_cancelled_and_nothing_is_read(operating, client, shell):
    client.decisions.append(decision("operate"))
    client.chats.extend(PRESS_SEVEN)
    asked = await operating.ask("在小算盤按七")
    done = await operating.confirm(asked["confirm"]["id"], approved=False)
    assert (done["prefix"], done["text"]) == ("了", "已取消。")
    assert shell.ops() == ["apps"]
    assert (await operating.turns())[0]["status"] == "denied"


async def test_a_message_from_a_phone_cannot_operate_this_computer(operating, client, shell):
    from agent.test_narration import chat, use
    said = chat('{"prefix":"否","text":"操作電腦只能在這台電腦前下達指示。","detail":""}')
    client.chats = [chat("確認操作限制。", use("computer", {"request": "按七"})), said, said]
    answer = await operating.call(
        "agent.ask",
        {"session_id": "t1", "text": "幫我按七", "ui_language": "zh-TW", "source": "telegram"},
    )
    assert (answer["prefix"], answer["text"]) == ("否", "操作電腦只能在這台電腦前下達指示。")
    assert shell.requests == []
    assert any("not a tool of this task" in str(m.get("content")) for m in client.chat_calls[-1]["messages"])


async def test_without_a_shell_nothing_is_operated(rig, client):
    client.decisions.append(decision("operate"))
    answer = await rig.ask("在小算盤按七")
    assert (answer["prefix"], answer["text"]) == ("否", "目前無法操作電腦。請先親自完成這一步，若連其他視窗也無法使用請重新啟動拉斐爾。")
    assert client.chat_calls == []


async def test_esc_stops_the_run_and_its_turn_is_still_written(operating, client, shell):
    client.decisions.append(decision("operate"))
    started = asyncio.Event()

    async def hangs(**kwargs):
        started.set()
        await asyncio.sleep(30)

    shell.handlers["apps"] = windows(always=True)
    client.chats.extend([reply(call("computer_apps")), hangs])
    asking = asyncio.ensure_future(operating.ask("在小算盤按七", session="s9"))
    await asyncio.wait_for(started.wait(), 5)
    await operating.call("agent.cancel", {"session_id": "s9"})
    answer = await asyncio.wait_for(asking, 5)
    assert answer["text"] == "已取消。"
    async def ended():
        while not shell.states or shell.states[-1][0] != "end":
            await asyncio.sleep(0.01)

    await asyncio.wait_for(ended(), 5)
    assert shell.states[-1] == ("end", "《了。已停止。》")
    (turn,) = await operating.turns()
    assert (turn["route"], turn["status"], turn["text"]) == ("operate", "denied", "已停止。")
    assert [s["tool"] for s in turn["steps"]] == ["apps"]


async def test_the_owners_input_stops_the_run_with_a_reply(operating, client, shell):
    client.decisions.append(decision("operate"))
    started = asyncio.Event()

    async def hangs(**kwargs):
        started.set()
        await asyncio.sleep(30)

    client.chats.append(hangs)
    asking = asyncio.ensure_future(operating.ask("在小算盤按七"))
    await asyncio.wait_for(started.wait(), 5)
    shell.bridge.interrupted()
    answer = await asyncio.wait_for(asking, 5)
    assert (answer["prefix"], answer["text"]) == ("了", "已停止。")
    assert shell.states[-1] == ("end", None)


async def test_a_new_request_replaces_a_run_that_waits(operating, client, shell):
    client.decisions.append(decision("operate"))
    client.chats.extend(PRESS_SEVEN)
    asked = await operating.ask("在小算盤按七")
    client.decisions.append(decision("chat"))
    client.replies.append(completion({"prefix": "答", "text": "在。", "detail": ""}))
    await operating.ask("你好", session="s2")
    await asyncio.sleep(0.05)
    late = await operating.confirm(asked["confirm"]["id"])
    assert late["prefix"] == "否"
    turns = await operating.turns()
    assert [(t["route"], t["status"], t["text"]) for t in turns][-1] == ("operate", "denied", "已停止。")
    assert "look" not in shell.ops()


@pytest.mark.parametrize("approved", [True, False], ids=["yes", "no"])
async def test_in_ask_mode_a_run_opens_an_app_on_one_yes(operating, client, shell, approved):
    from raphael_core.agent.device import StartApp
    operating.service._settings.set("action_mode", "ask")
    launched = []
    operating.service._actions.list_start_apps = lambda: [StartApp("Calculator", "calc-id")]
    operating.service._actions.launch_app = launched.append
    shell.handlers["check"] = {}
    client.decisions.append(decision("operate"))
    client.chats.extend([reply(call("computer_open", name="Calculator")), reply(content="已開啟。")])
    asked = await operating.ask("打開小算盤")
    assert (asked["status"], asked["confirm"]["text"]) == ("confirm", "是否開啟「Calculator」？")
    done = await operating.confirm(asked["confirm"]["id"], approved=approved)
    if approved:
        assert (done["status"], done["text"]) == ("done", "已開啟。") and launched == ["calc-id"]
    else:
        assert done["text"] == "已取消。" and launched == []
        assert (await operating.turns())[0]["status"] == "denied"


def test_the_worker_is_never_given_or_let_through_a_step_on_the_desktop(conn):
    gate = ToolGate(None, conn=conn)
    for name in [*PRESENCE_TOOLS, "computer_act_final", "computer_use_app"]:
        with pytest.raises(NotApproved):
            gate.check(Action(name, {}), None, worker=True)
    snapshot = take_snapshot(None)
    assert not PRESENCE_TOOLS & set(snapshot.refs)
    offered = {d["function"]["name"] for d in snapshot.definitions}
    assert not PRESENCE_TOOLS & offered
    remembering = take_snapshot(None, memory=True)
    offered = {d["function"]["name"] for d in remembering.definitions}
    assert "history_search" in offered
    assert not {"memory_read", "memory_write", "memory_delete"} & offered
    assert not PRESENCE_TOOLS & offered


class _Notes:
    async def snapshot_async(self, member_id=0):
        return "主人住在台北"

    def after_turn(self, member_id=0):
        pass


async def test_a_run_reads_the_conversation_and_the_notes_before_its_task(operating, client, conn):
    AgentHistory(conn).add(
        session_id="s0", question="12 乘 34 是多少", route="answer", prefix="答", text="408。<task>",
        status="done", conversation_id=operating.service.conversations.main(0),
    )  # fmt: skip
    operating.service._memory = _Notes()
    client.decisions.append(decision("operate"))
    client.chats.extend(PRESS_SEVEN)
    asked = await operating.ask("把剛才的結果打進小算盤")
    step = await operating.confirm(asked["confirm"]["id"])
    await operating.confirm(step["confirm"]["id"])
    first = client.chat_calls[0]["messages"][1]["content"]
    before, task = first.split("\n\n<task>\n")
    assert before.startswith("<conversation>\n") and before.endswith("\n</conversation>")
    assert "主人住在台北" in before
    assert "owner: 12 乘 34 是多少\nRaphael: 408。＜task>" in before
    assert task == "把剛才的結果打進小算盤\n</task>"
    assert "<conversation> tags" in client.chat_calls[0]["messages"][0]["content"]


def test_a_run_keeps_raphaels_owner_instructions(operating):
    from raphael_core.agent.speaker import Speaker

    before = operating.service._before_run(Speaker(instructions="OWNER-WORK-CONTRACT"))
    assert "OWNER-WORK-CONTRACT" in before


async def test_a_run_with_nothing_before_it_reads_only_its_task(operating, client):
    client.decisions.append(decision("operate"))
    client.chats.extend(PRESS_SEVEN)
    asked = await operating.ask("在小算盤按七")
    step = await operating.confirm(asked["confirm"]["id"])
    await operating.confirm(step["confirm"]["id"])
    assert client.chat_calls[0]["messages"][1]["content"] == "<task>\n在小算盤按七\n</task>"


def test_a_step_that_sends_does_not_pass_the_gate_without_its_yes(conn):
    gate = ToolGate(None, conn=conn)
    with pytest.raises(NotApproved):
        gate.check(Action("computer_act_final", {}), None)
    with pytest.raises(NotApproved):
        gate.check(Action("computer_use_app", {"app": "excel.exe"}), None)
    gate.check(Action("computer_act", {}), None)


@pytest.mark.parametrize("language, away", [
    ("en", "The computer can be operated only from the computer itself."),
    ("ja", "コンピューターの操作は、そのコンピューターの前でのみ指示できます。"),
])  # fmt: skip
async def test_the_refusals_are_in_the_owners_language(operating, client, language, away):
    import json
    from agent.test_narration import chat, use
    said = chat(json.dumps({"text": away, "detail": ""}))
    client.chats = [chat("Checking presence.", use("computer", {"request": "x"})), said, said]
    answer = await operating.call(
        "agent.ask",
        {"session_id": "t2", "text": "x", "ui_language": language, "source": "telegram"},
    )
    assert answer["text"] == away


async def test_quick_desktop_permissions_keep_the_chat_deadline(operating, client, conn):
    from raphael_core.agent.policy import CONFIRM_TIMEOUT_MS, CONFIRM_TIMEOUT_S

    client.decisions.append(decision("operate"))
    client.chats.extend(PRESS_SEVEN)
    result = await operating.ask("Press seven")
    for _ in range(2):
        card = result["confirm"]
        assert card["timeout_ms"] == CONFIRM_TIMEOUT_MS
        row = conn.execute("SELECT expires_at_ms, created_at_ms FROM permission_cards WHERE id=?", (card["id"],)).fetchone()
        assert row[0] - row[1] == CONFIRM_TIMEOUT_MS
        run = operating.service._computer.for_question(card["id"])
        assert run.context.quick and run._confirmations._pending[card["id"]].wait_s == CONFIRM_TIMEOUT_S
        result = await operating.confirm(card["id"])
    assert result["status"] == "done"


async def test_private_desktop_permission_has_no_deadline_in_the_run_or_card(operating, client, conn, make_run):
    from raphael_core.agent.service import _Ask

    client.chats.extend(PRESS_SEVEN)
    run = make_run(client)
    run.context = _Ask(run.session_id, run.request, run.language, source="app",
                       conversation_id=operating.service.conversations.main(0))
    operating.service._computer.begin(run)
    result = await operating.service._next_from_run(run)
    for _ in range(2):
        card = result["confirm"]
        assert card["timeout_ms"] == 0
        assert conn.execute("SELECT expires_at_ms FROM permission_cards WHERE id=?", (card["id"],)).fetchone()[0] == 0
        run = operating.service._computer.for_question(card["id"])
        assert run._confirmations._pending[card["id"]].wait_s == float("inf")
        result = await operating.confirm(card["id"])
    assert result["status"] == "done"
