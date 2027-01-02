from contextlib import closing

from raphael_core.agent.effects import Effect, EffectReceipts
from raphael_core.brain import db
from raphael_core.brain.spend import SpendTracker
from raphael_core.memory.tool_events import skill_loads


def plans(conn, work):
    statements = []
    conn.set_trace_callback(statements.append)
    work()
    conn.set_trace_callback(None)
    return [[row[3] for row in conn.execute("EXPLAIN QUERY PLAN " + query)] for query in statements]


def test_v78_adds_completion_indexes_and_preserves_existing_history(tmp_path, monkeypatch):
    with monkeypatch.context() as legacy:
        legacy.setattr(db, "LATEST_VERSION", 77)
        conn = db.connect(tmp_path / "history.sqlite")
    try:
        with conn:
            conn.execute("INSERT INTO agent_turns(id,created_at_ms,session_id,question,route,prefix,text,status)"
                         " VALUES(1,100,'synthetic','Keep','answer','','Original report','done')")
            conn.execute("INSERT INTO worker_tasks(created_at_ms,state,session_id,turn_id,language,text,report_text)"
                         " VALUES(100,'done','synthetic',1,'en','Keep','Original worker report')")
        before = [tuple(row) for row in conn.execute("SELECT * FROM worker_tasks")]
        db.migrate(conn)
        db.migrate(conn)
        assert conn.execute("PRAGMA user_version").fetchone()[0] >= 78
        assert [tuple(row) for row in conn.execute("SELECT * FROM worker_tasks")] == [(*row, None) for row in before]
        assert conn.execute("SELECT text FROM agent_turns WHERE id=1").fetchone()[0] == "Original report"
        indexes = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='index'")}
        assert {"routine_runs_turn", "routine_runs_home_finished", "worker_tasks_home_finished", "agent_turns_home_status"} <= indexes
        assert list(conn.execute("PRAGMA foreign_key_check")) == []
    finally:
        conn.close()


def test_the_skills_a_member_loaded_are_found_without_reading_every_tool_result(tmp_path, monkeypatch):
    with monkeypatch.context() as earlier:
        earlier.setattr(db, "LATEST_VERSION", 135)
        conn = db.connect(tmp_path / "history.sqlite")
    with closing(conn):
        with conn:
            conn.execute("INSERT INTO agent_turns(id,created_at_ms,session_id,question,route,prefix,text,status)"
                         " VALUES(1,100,'synthetic','Keep','answer','','Report','done')")
            conn.executemany("INSERT INTO turn_tool_events(turn_id,call_id,tool,redacted_args,redacted_result,outcome,external,created_at_ms)"
                             " VALUES(1,?,?,?,'Result',?,0,100)", [
                                 ("first", "skill_read", '{"name":"deploy"}', "ok"), ("failed", "skill_read", '{"name":"lint"}', "error"),
                                 *((str(n), "computer", "{}", "ok") for n in range(200))])
        db.migrate(conn)
        assert [load.name for load in skill_loads(conn, 0)] == ["deploy"]
        [plan] = plans(conn, lambda: skill_loads(conn, 0))
        assert plan and not any(step.startswith("SCAN") for step in plan)


def test_a_resumed_turn_finds_its_earlier_writes_without_reading_every_receipt(tmp_path):
    with closing(db.connect(tmp_path / "history.sqlite")) as conn:
        found = plans(conn, lambda: EffectReceipts(conn).foreground_replay(
            Effect(2, "call", "note", "digest"), 1, 0, 5, resume_source="resumed", publish=None))
        assert len(found) == 2
        for plan in found:
            assert any("tool_effects_turn" in step for step in plan) and not any("tool_effects_task" in step for step in plan)


def test_the_cost_of_a_day_and_a_month_is_added_up_without_reading_every_request(tmp_path):
    with closing(db.connect(tmp_path / "history.sqlite")) as conn:
        spend = SpendTracker(conn)
        found = plans(conn, lambda: (spend.month_total(), spend.today_total(), spend.forecast_month_end(), spend.daily_totals()))
        assert len(found) == 4 and all("COVERING INDEX spend_created" in step for plan in found for step in plan)
