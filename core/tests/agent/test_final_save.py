import sqlite3
from contextlib import closing

import pytest

from raphael_core.agent.permissions import PermissionCards
from raphael_core.brain.db import connect

from .test_narration import chat, typed
from .test_service import Rig, make_rig


async def finish(rig, client, fail):
    attempts = []

    def update():
        attempts.append("done")
        if fail and len(attempts) == 1:
            raise sqlite3.OperationalError("write unavailable")
        return 1

    rig.conn.create_function("finish_turn", 0, update)
    rig.conn.execute("CREATE TEMP TRIGGER finish BEFORE UPDATE OF status ON agent_turns "
                     "WHEN NEW.status='done' BEGIN SELECT finish_turn(); END")
    client.chats = [chat("The answer is four.")]
    result = await typed(rig, "What is two plus two?")
    [turn] = await rig.turns()
    assert result["turn_id"] == turn["id"] and result["text"] == turn["text"] == "The answer is four."
    assert len(attempts) == (2 if fail else 1) and not rig.service._inflight
    assert len(client.chat_calls) == 1 and turn["cost_usd"] == pytest.approx(0.3)
    assert [m["kind"] for m in turn["messages"] if "four" in m["text"]] == ["reply"]
    row = rig.service._inbox.get(turn["id"])
    assert (row["state"], row["outcome"], turn["status"]) == ("terminal", "completed", "done")


async def test_a_failed_final_save_does_not_leave_the_answer_running(make_rig, client):
    await finish(make_rig(), client, True)


async def test_a_saved_answer_finishes_its_request(make_rig, client):
    await finish(make_rig(), client, False)


@pytest.mark.parametrize("blocked", [False, True])
async def test_an_unsaved_ending_keeps_one_reply_and_recovers_without_another_model_call(make_rig, client, blocked):
    rig = make_rig()
    condition = "NEW.status IN ('done','error')" if blocked else "NEW.status='done'"
    rig.conn.execute(f"CREATE TEMP TRIGGER busy BEFORE UPDATE OF status ON agent_turns WHEN {condition}"
                     " BEGIN SELECT RAISE(ABORT, 'cannot write'); END")
    client.chats = [chat("First answer."), chat("Second answer.")]
    result = await typed(rig, "First question")
    [turn] = await rig.turns()
    assert turn["id"] == result["turn_id"] and turn["status"] == "error"
    assert rig.service._inbox.get(turn["id"])["outcome"] != "completed"
    rig.conn.execute("DROP TRIGGER busy")
    [recovered] = await rig.turns()
    row = rig.service._inbox.get(turn["id"])
    assert (row["state"], row["outcome"], recovered["status"]) == ("terminal", "failed", "error")
    assert [m["kind"] for m in recovered["messages"] if "First answer." in m["text"]] == ["reply"]
    assert len(client.chat_calls) == 1
    assert (await typed(rig, "Second question"))["text"] == "Second answer."
    assert len(client.chat_calls) == 2
    again = make_rig()
    [latest, first] = await again.turns()
    assert first["status"] == "error" and latest["status"] == "done"
    assert first["messages"] == recovered["messages"]


async def test_a_metrics_failure_keeps_the_saved_answer_and_its_identity(make_rig, client):
    rig = make_rig()
    rig.conn.execute("CREATE TEMP TRIGGER no_metrics BEFORE INSERT ON run_metrics"
                     " BEGIN SELECT RAISE(ABORT, 'cannot write metrics'); END")
    client.chats = [chat("The answer is four.")]
    result = await typed(rig, "What is two plus two?")
    [turn] = await rig.turns()
    assert turn["id"] == result["turn_id"] and turn["status"] == "done"
    assert [m["kind"] for m in turn["messages"] if "four" in m["text"]] == ["reply"]
    assert rig.service._inbox.get(turn["id"])["outcome"] == "completed"


async def test_a_saved_answer_survives_a_failed_inbox_update(make_rig, client):
    rig = make_rig()
    rig.conn.execute("CREATE TEMP TRIGGER busy BEFORE UPDATE ON agent_inbox WHEN NEW.outcome='completed'"
                     " BEGIN SELECT RAISE(ABORT, 'busy'); END")
    client.chats = [chat("First answer.")]
    try:
        result = await typed(rig, "First question")
    finally:
        rig.conn.execute("DROP TRIGGER busy")
    [turn] = await rig.turns()
    assert turn["status"] == "done" and result["turn_id"] == turn["id"]
    assert rig.service._inbox.get(turn["id"])["outcome"] == "completed"
    assert len(client.chat_calls) == 1
    assert [m["kind"] for m in turn["messages"] if "First answer." in m["text"]] == ["reply"]


async def test_a_read_only_database_does_not_leave_stop_on_the_answer(make_rig, client, conn):
    def make_read_only(method, data):
        if method == "agent.turn" and conn.execute(
            "SELECT 1 FROM agent_messages WHERE turn_id=? AND kind='reply'", (data["turn_id"],)
        ).fetchone():
            conn.execute("PRAGMA query_only=ON")

    rig = make_rig(notify=make_read_only, permissions=PermissionCards(conn))
    client.chats = [chat("One answer.")]
    try:
        await typed(rig, "A question")
        [failed] = await rig.turns()
        assert failed["status"] == "error"
    finally:
        conn.execute("PRAGMA query_only=OFF")
    [saved] = await rig.turns()
    assert saved["status"] == "error" and rig.service._inbox.get(saved["id"])["outcome"] == "failed"
    assert len(client.chat_calls) == 1
    assert [m["kind"] for m in saved["messages"] if "One answer." in m["text"]] == ["reply"]


@pytest.mark.parametrize("restart", [False, True])
async def test_a_locked_final_save_never_replays_the_answer(tmp_path, client, actions, restart):
    path = tmp_path / "conversation.sqlite3"
    with closing(connect(path)) as conn, closing(sqlite3.connect(path)) as writer:
        conn.execute("PRAGMA busy_timeout=0")

        def lock_after_reply(method, data):
            if method == "agent.turn" and not writer.in_transaction and conn.execute(
                "SELECT 1 FROM agent_messages WHERE turn_id=? AND kind='reply'", (data["turn_id"],)
            ).fetchone():
                writer.execute("BEGIN IMMEDIATE")

        rig = Rig(conn, client, actions, notify=lock_after_reply, permissions=PermissionCards(conn))
        client.chats = [chat("Already said.")]
        try:
            result = await typed(rig, "Answer once")
            assert writer.in_transaction
            [failed] = await rig.turns()
            assert failed["id"] == result["turn_id"] and failed["status"] == "error"
            assert sum("Already said." in m["text"] for m in failed["messages"]) == 1
            writer.rollback()
            if not restart:
                [recovered] = await rig.turns()
                assert recovered["status"] == "error"
                assert rig.service._inbox.get(recovered["id"])["outcome"] == "failed"
        finally:
            await rig.aclose()
    with closing(connect(path)) as conn:
        rig = Rig(conn, client, actions)
        try:
            rig.service.start()
            [saved] = await rig.turns()
            assert saved["status"] == ("expired" if restart else "error")
            assert saved["messages"] == failed["messages"] and len(client.chat_calls) == 1
            assert rig.service._inbox.get(saved["id"])["state"] == "terminal"
        finally:
            await rig.aclose()


async def test_a_full_database_closes_the_turn_without_repeating_the_reply(make_rig, client):
    rig = make_rig()
    conn = rig.conn
    conn.execute("CREATE TABLE large_record (data BLOB)")
    limit = conn.execute("PRAGMA page_count").fetchone()[0]
    conn.execute(f"PRAGMA max_page_count={limit + 32}")
    conn.execute("CREATE TEMP TRIGGER fill BEFORE UPDATE OF status ON agent_turns WHEN NEW.status='done'"
                 " BEGIN INSERT INTO large_record VALUES(zeroblob(4194304)); END")
    client.chats = [chat("Already answered.")]
    result = await typed(rig, "Answer once")
    [turn] = await rig.turns()
    assert turn["id"] == result["turn_id"] and turn["status"] == "error"
    assert rig.service._inbox.get(turn["id"])["outcome"] == "failed"
    assert sum("Already answered." in m["text"] for m in turn["messages"]) == 1
    assert len(client.chat_calls) == 1


async def test_a_failed_pause_save_still_asks_before_the_computer_takes_the_step(conn, monkeypatch):
    from computer.conftest import FakeShell, calculator, windows
    from computer.rig import AssistantModel, AssistantRig, decision
    from computer.test_operate import PRESS_SEVEN
    from raphael_core.computer.run import ComputerRuns

    monkeypatch.setattr("raphael_core.system_words.MAC", False)
    shell = FakeShell()
    shell.handlers.update(apps=windows(), look=calculator(), act={"method": "invoke"}, allow={})
    client = AssistantModel()
    client.decisions.append(decision("operate"))
    client.chats.extend(PRESS_SEVEN)
    rig = AssistantRig(conn, client, computer=ComputerRuns(shell.bridge))
    rig.service._settings.set("action_mode", "ask")
    try:
        first = await rig.ask("Press seven", language="en")
        conn.execute("CREATE TEMP TRIGGER busy BEFORE UPDATE OF status ON agent_turns WHEN NEW.status='confirm'"
                     " BEGIN SELECT RAISE(ABORT, 'cannot save pause'); END")
        second = await rig.confirm(first["confirm"]["id"])
        assert second["status"] == "confirm" and second["turn_id"] == first["turn_id"]
        assert not any(op == "act" for op, args in shell.requests)
        conn.execute("DROP TRIGGER busy")
        done = await rig.confirm(second["confirm"]["id"])
        assert done["status"] == "done" and sum(op == "act" for op, args in shell.requests) == 1
        [turn] = await rig.turns()
        assert turn["status"] == "done" and [s["tool"] for s in turn["steps"]] == ["apps", "look", "look", "click", "look"]
    finally:
        await rig.service.aclose()
