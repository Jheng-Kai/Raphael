import pytest

from raphael_core.app import App
from raphael_core.clock import wall_clock_ms
from raphael_core.home_digest import _ended


@pytest.fixture
async def owner_home(tmp_path, monkeypatch):
    app = App(data_dir=tmp_path, fake_llm=True)
    monkeypatch.setattr(app.memory, "may_spend", lambda member_id=0: False)
    app.agent._cli_brains.commands = {}
    app.agent._cli_brains.environ = {}
    conn = app._conn
    now = wall_clock_ms()
    with conn:
        for number in range(12):
            conn.execute("INSERT INTO members(name,role,personality,instructions,avatar,position,created_at_ms) VALUES(?,?,?,?,?,?,?)",
                         (f"Member {number}", "Research", "Patient", "Use evidence", "slime:blue", number, now))
        mids = [row[0] for row in conn.execute("SELECT id FROM members")]
        conn.executemany("INSERT INTO agent_turns(id,created_at_ms,session_id,question,route,prefix,text,status,member_id,source)"
                         " VALUES(?,?,?,?,?,?,?,?,?,?)",
                         [(n, now - (4000 - n) * 1000, "synthetic", f"Task {n}", "answer", "", "Result " * 600,
                           "error" if n % 17 == 0 else "done", mids[n % 12], "app") for n in range(1, 4001)])
        conn.executemany("INSERT INTO worker_tasks(created_at_ms,finished_at_ms,state,session_id,turn_id,language,text,report_text,member_id)"
                         " VALUES(?,?,?,?,?,?,?,?,?)",
                         [(now - n * 1000, now - n * 500, "failed" if n % 17 == 0 else "done", "synthetic", n, "en",
                           f"Task {n}", "R" * 22400, mids[n % 12]) for n in range(1, 623)])
        for mid in mids:
            conn.execute("INSERT INTO routines(member_id,title,prompt,schedule,enabled,created_at_ms,next_run_ms) VALUES(?,?,?,?,?,?,?)",
                         (mid, "Review", "Review notes", '{"kind":"daily","time":"09:00"}', 0, now, None))
        routines = [row[0] for row in conn.execute("SELECT id FROM routines")]
        conn.executemany("INSERT INTO routine_runs(routine_id,started,finished,status,turn_id) VALUES(?,?,?,?,?)",
                         [(routines[n % 12], now - n * 1000, now - n * 500, "done", n) for n in range(623, 1823)])
        conn.executemany("INSERT INTO run_metrics(kind,run_id,started_at_ms,finished_at_ms) VALUES('turn',?,?,?)",
                         [(n, now - n * 1000, now - n * 500) for n in range(1, 4001)])
    try:
        yield app
    finally:
        await app.aclose()


async def test_ended_work_reads_by_index_without_the_report_text(owner_home):
    app = owner_home
    plans, ended_statements = {}, []
    app._conn.set_trace_callback(ended_statements.append)
    try:
        for ok in (True, False):
            list(_ended(app._conn, 0, wall_clock_ms() + 1, ok=ok))
    finally:
        app._conn.set_trace_callback(None)
    for number, sql in enumerate(ended_statements):
        plans[number] = [row[3] for row in app._conn.execute("EXPLAIN QUERY PLAN " + sql)]
    assert all("report_text" not in sql and ".*" not in sql for sql in ended_statements)
    assert not any(step.startswith("SCAN ") for plan in plans.values() for step in plan)


async def test_the_composer_resolves_each_cli_once(owner_home, monkeypatch):
    from raphael_core.agent.cli import discovery

    brains = owner_home.agent._cli_brains
    brains.commands = None
    calls = []
    monkeypatch.setattr(discovery, "_path_candidates", lambda name, environ: calls.append(name) or [])
    await owner_home.call("brains.cli")
    assert sorted(calls) == ["agy", "claude", "codex", "copilot", "cursor-agent"]


async def test_the_open_conversation_tells_the_core_the_owners_zone(owner_home):
    assert owner_home.zone.name is None
    await owner_home.call("members.viewing", {"id": None, "tz": "Asia/Taipei"})
    assert owner_home.zone.name == "Asia/Taipei"
    assert owner_home.zone().key == "Asia/Taipei"
