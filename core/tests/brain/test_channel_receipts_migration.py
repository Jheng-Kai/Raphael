from raphael_core.agent.history import AgentHistory
from raphael_core.agent.receipts import ChannelReceipts
from raphael_core.brain import db
from second_conversation import main_conversation


def tables(conn):
    return {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}


def test_a_database_before_it_gains_the_table_and_keeps_its_turns(tmp_path, monkeypatch):
    path = tmp_path / "raphael.db"
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 107)
        before = db.connect(path)
    turn = AgentHistory(before).add(session_id="telegram:1", question="hi", route="answer", prefix="", text="hello", status="done",
                                    conversation_id=main_conversation(before))
    assert "channel_receipts" not in tables(before)
    before.close()
    after = db.connect(path)
    assert after.execute("PRAGMA user_version").fetchone()[0] == db.LATEST_VERSION >= 108
    assert "channel_receipts" in tables(after)
    assert AgentHistory(after).get(turn).text == "hello"
    after.close()


def test_the_migration_runs_twice_without_harm():
    conn = db.connect(":memory:")
    ChannelReceipts(conn, lambda: 1).claim("telegram:1#7", 1)
    conn.executescript(db._MIGRATIONS[108])
    assert conn.execute("SELECT count(*) FROM channel_receipts").fetchone()[0] == 1


def test_a_receipt_goes_with_its_turn():
    conn = db.connect(":memory:")
    receipts = ChannelReceipts(conn, lambda: 1)
    turn = AgentHistory(conn).add(session_id="telegram:1", question="hi", route="answer", prefix="", text="hello", status="done")
    receipts.claim("telegram:1#7", turn)
    assert receipts.find("telegram:1#7")["turn_id"] == turn
    with conn:
        conn.execute("DELETE FROM agent_turns WHERE id=?", (turn,))
    assert receipts.find("telegram:1#7") is None


def test_a_message_is_claimed_once():
    conn = db.connect(":memory:")
    receipts = ChannelReceipts(conn, lambda: 1)
    receipts.claim("telegram:1#7", 1)
    receipts.claim("telegram:1#7", 2)
    assert receipts.find("telegram:1#7")["turn_id"] == 1


def test_pending_receipts_are_looked_up_by_their_own_index():
    conn = db.connect(":memory:")
    plan = " ".join(
        row[3] for row in conn.execute(
            "EXPLAIN QUERY PLAN SELECT turn_id FROM channel_receipts WHERE state='pending' AND received_at_ms>=?"
            " ORDER BY received_at_ms", (0,),
        )
    )
    assert "channel_receipts_pending" in plan
