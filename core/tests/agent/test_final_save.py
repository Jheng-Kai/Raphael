import sqlite3

import pytest

from .test_narration import chat, typed
from .test_service import make_rig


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

    rig = make_rig(notify=make_read_only)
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
