import asyncio
import json

from raphael_core.messaging.words import plain_replies

from agent.test_narration import chat, use
from .test_operate import operating, shell, PRESS_SEVEN  # noqa: F401


def quick(operating, **params):
    return operating.call("agent.ask", {"ui_language": "en", "source": "app", "destination": "quick",
                                        "conversation_id": operating.service.conversations.main(0), **params})


PRESS_SEVEN_CALLS = [("computer_apps", {}), ("computer_look", {"window": 7}),
                     ("computer_act", {"window": 7, "element": 3, "action": "click", "final": False})]


async def test_a_cli_quick_brain_drives_the_owner_desktop_itself_and_the_app_question_resumes_it(operating, client, shell, conn, tmp_path):
    from members.test_cli_brains import fake_mcp
    from raphael_core.brain.settings import SettingsStore

    SettingsStore(conn).set("quick_model", "cli:claude")
    fake_mcp(operating, tmp_path, PRESS_SEVEN_CALLS)
    asked = await quick(operating, session_id="cli-computer", text="Press seven")
    assert asked["status"] == "confirm" and "Calculator" in asked["confirm"]["text"] and "always" in asked["confirm"]
    step = await operating.confirm(asked["confirm"]["id"])
    done = await operating.confirm(step["confirm"]["id"])
    assert done["status"] == "done" and done["text"] == "Finished."
    assert not client.chat_calls
    assert [operation for operation, _ in shell.requests if operation in ("apps", "look", "act")] == ["apps", "look", "look", "act", "look"]
    run = operating.service._computer.active
    await asyncio.wait_for(run.task, 5)
    assert run.final.status == "done"
    [turn] = await operating.turns()
    assert turn["status"] == "done"
    assert [s["tool"] for s in turn["steps"] if s["kind"] == "computer"] == ["apps", "look", "look", "click", "look"]


async def test_stopping_a_desktop_question_in_a_cli_turn_ends_the_run_and_the_cli_loop(operating, client, shell, conn, tmp_path):
    from members.test_cli_brains import fake_mcp
    from raphael_core.brain.settings import SettingsStore

    SettingsStore(conn).set("quick_model", "cli:claude")
    fake_mcp(operating, tmp_path, PRESS_SEVEN_CALLS)
    asked = await quick(operating, session_id="cli-computer", text="Press seven")
    assert asked["status"] == "confirm"
    [loop] = [loop for loop in operating.service._cli_loops if loop.task is not None and not loop.task.done()]
    run = operating.service._computer.for_question(asked["confirm"]["id"])
    await operating.call("agent.cancel", {"session_id": "cli-computer"})
    await asyncio.wait_for(run.task, 5)
    await asyncio.wait({loop.task}, timeout=5)
    assert loop.task.done()
    assert not any(lock.locked() for lock in loop.sessions.locks.values())
    [turn] = await operating.turns()
    assert turn["status"] == "denied"
    assert not any(op == "act" for op, args in shell.requests)


def test_the_desktop_tools_reach_a_cli_brain_only_in_a_quick_question():
    from raphael_core.background.snapshot import take_snapshot

    offered = take_snapshot(None, interactive=True, owner_screen=True, desktop=True).refs
    assert {"computer_apps", "computer_open", "computer_look", "computer_act", "computer_hand_over"} <= set(offered)
    assert "computer_apps" not in take_snapshot(None, interactive=True, owner_screen=False, desktop=True).refs
    assert "computer_apps" not in take_snapshot(None, interactive=True, owner_screen=True).refs


async def test_a_cli_quick_brain_is_not_offered_the_computer_tool_and_no_other_model_drives_it(operating, client, shell, conn, tmp_path):
    from members.test_cli_brains import fake_mcp
    from raphael_core.brain.settings import SettingsStore

    SettingsStore(conn).set("quick_model", "cli:claude")
    fake_mcp(operating, tmp_path, [("use_tool", {"name": "computer", "arguments": {"request": "Press seven in Calculator"}})],
             allowed=False)
    client.chats = list(PRESS_SEVEN)
    done = await quick(operating, session_id="cli-computer", text="Press seven")
    assert done["status"] == "done" and done["text"] == "Finished."
    assert not client.chat_calls and shell.requests == []
    [turn] = await operating.turns()
    assert turn["status"] == "done"


async def test_desktop_permission_resumes_the_same_harness_turn(operating, client, shell):
    client.chats = [chat('先用計算機確認結果。', use('computer', {'request': '在小算盤按七'})), *PRESS_SEVEN, chat('{"text":"已按下七。","detail":""}')]
    asked = await quick(operating, session_id='live', text='在小算盤按七', ui_language='zh-TW')
    assert asked['status'] == 'confirm'
    step = await operating.confirm(asked['confirm']['id'])
    done = await operating.confirm(step['confirm']['id'])
    assert done['status'] == 'done' and done['turn_id'] == asked['turn_id']
    assert done['text'] == '已按下七。'
    [turn] = await operating.turns()
    assert [m['kind'] for m in turn['messages']] == ['event', 'event', 'event', 'reply']
    assert plain_replies([turn["messages"][-1]["text"]]) == [done["text"]]
    assert len(client.reminders.calls) == 1
    steps = [json.loads(m['text']) for m in turn['messages'] if m['kind'] == 'event']
    assert all(step['type'] == 'action' for step in steps) and len({step['id'] for step in steps}) == 1
    assert [step['state'] for step in steps] == ['running', 'paused', 'done'] and steps[-1]['outcome'] == 'ok'
    assert any(op == 'act' for op, args in shell.requests)
    assert client.chat_calls[-1]['messages'][-1]['role'] == 'tool'


async def test_a_failure_while_a_desktop_yes_resumes_ends_the_turn_instead_of_leaving_it_waiting(operating, client, shell, monkeypatch):
    import sqlite3
    client.chats = [chat('先用計算機確認結果。', use('computer', {'request': '在小算盤按七'})), *PRESS_SEVEN]
    asked = await quick(operating, session_id='live', text='在小算盤按七', ui_language='zh-TW')
    assert asked['status'] == 'confirm'

    def unwritable(*args, **kwargs):
        raise sqlite3.OperationalError("disk I/O error")

    monkeypatch.setattr(operating.service, "_settle_computer_effect", unwritable)
    step = await operating.confirm(asked['confirm']['id'])
    done = await operating.confirm(step['confirm']['id'])
    assert done['status'] == 'done' and done['turn_id'] == asked['turn_id']
    [turn] = await operating.turns()
    assert turn['status'] == 'error'
    assert not operating.service._inflight


async def test_cancel_a_desktop_permission_finishes_the_existing_turn_once(operating, client, shell):
    client.chats = [chat("Checking the calculator.", use("computer", {"request": "Press seven"})), *PRESS_SEVEN]
    asked = await quick(operating, session_id="live", text="Press seven")
    assert asked["status"] == "confirm"
    await operating.call("agent.cancel", {"session_id": "live"})
    run = operating.service._computer.for_question(asked["confirm"]["id"])
    if run and run.task:
        await run.task
    await asyncio.sleep(0)
    [turn] = await operating.turns()
    assert turn["status"] == "denied"
    assert len([m for m in turn["messages"] if m["kind"] == "reply"]) == 1
    assert all(m["kind"] != "progress" and "Checking the calculator." not in m["text"] for m in turn["messages"])
    assert not client.reminders.calls
    assert not any(op == "act" for op, args in shell.requests)


async def test_a_denied_desktop_permission_is_data_for_the_harness_not_a_second_turn(operating, client, shell):
    client.chats = [chat("Checking the calculator.", use("computer", {"request": "Press seven"})), *PRESS_SEVEN[:3], chat('{"text":"I left it unchanged.","detail":""}')]
    asked = await quick(operating, session_id="live", text="Press seven")
    await operating.confirm(asked["confirm"]["id"], approved=False)
    [turn] = await operating.turns()
    assert turn["text"] == "I left it unchanged."
    assert not any(op == "act" for op, args in shell.requests)


async def test_a_conversation_is_not_offered_the_desktop_at_all(operating, client, shell):
    said = chat('{"text":"I cannot reach the desktop.","detail":""}')
    client.chats = [chat("Checking the calculator.", use("computer", {"request": "Press seven"})), said, said]
    answer = await operating.call("agent.ask", {"session_id": "live", "source": "app", "text": "Press seven", "ui_language": "en"})
    assert answer["status"] == "done" and "confirm" not in answer
    assert shell.requests == []
    assert any("not a tool of this task" in str(m.get("content")) for m in client.chat_calls[-1]["messages"])
