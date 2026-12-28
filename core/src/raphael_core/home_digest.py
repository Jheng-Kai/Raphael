from .agent.history import hidden_sql, silent_task_sql

MESSAGE_SOURCES = ("telegram", "slack", "discord")
FAILED_TURNS = ("error", "expired")
FAILED_TASKS = ("failed", "interrupted", "limit")


def unread_kind(turns) -> str:
    failed = any(status in FAILED_TURNS or task in FAILED_TASKS for status, _source, _routine, task in turns)
    done = any(status == "done" and (routine or source == "routine" or task == "done") for status, source, routine, task in turns)
    return "failed" if failed else "done" if done else "message"


def _ended(conn, start, end, *, ok=True):
    turns = ("done",) if ok else FAILED_TURNS
    tasks = ("done",) if ok else FAILED_TASKS
    marks = lambda values: ",".join("?" * len(values))
    linked = set()
    for row in conn.execute(
            f"SELECT r.id,r.turn_id,r.finished,m.member_id FROM routine_runs r JOIN routines m ON m.id=r.routine_id"
            f" LEFT JOIN agent_turns t ON t.id=r.turn_id WHERE NOT {hidden_sql('t')} AND r.status IN ({marks(turns)})"
            " AND r.finished>=? AND r.finished<? ORDER BY r.finished,r.id", (*turns, start, end)):
        if row["turn_id"] is not None:
            linked.add(row["turn_id"])
        yield {"member_id": row["member_id"], "kind": "routines", "id": f"routine_run:{row['id']}",
               "at_ms": row["finished"], "turn_id": row["turn_id"], "source": None}
    for row in conn.execute(
            f"SELECT w.id,w.member_id,w.turn_id,w.finished_at_ms,t.source FROM worker_tasks w LEFT JOIN agent_turns t ON t.id=w.turn_id"
            f" WHERE t.status IS NOT 'withdrawn' AND NOT {silent_task_sql('w')} AND w.reason IS NOT 'restart_resumed' AND w.state IN ({marks(tasks)})"
            " AND w.finished_at_ms>=? AND w.finished_at_ms<?"
            " AND NOT EXISTS (SELECT 1 FROM routine_runs r WHERE r.turn_id=w.turn_id)"
            " ORDER BY w.finished_at_ms,w.id", (*tasks, start, end)):
        if row["turn_id"] in linked:
            continue
        if row["turn_id"] is not None:
            linked.add(row["turn_id"])
        source = row["source"]
        yield {"member_id": row["member_id"], "kind": "messages" if source in MESSAGE_SOURCES else "work",
               "id": f"task:{row['id']}", "at_ms": row["finished_at_ms"],
               "turn_id": row["turn_id"], "source": source}
    for row in conn.execute(
            f"SELECT t.id,t.member_id,t.source,COALESCE(m.finished_at_ms,t.created_at_ms) AS completed FROM agent_turns t"
            " LEFT JOIN run_metrics m ON m.kind='turn' AND m.run_id=t.id"
            f" WHERE t.status IN ({marks(turns)}) AND t.source!='greeting' AND t.route!='silent' AND COALESCE(m.finished_at_ms,t.created_at_ms)>=?"
            " AND COALESCE(m.finished_at_ms,t.created_at_ms)<?"
            " AND NOT EXISTS (SELECT 1 FROM worker_tasks w WHERE w.turn_id=t.id)"
            " AND NOT (t.scope='exchange' AND t.source='member' AND t.session_id GLOB 'handoff:*' AND EXISTS ("
            "SELECT 1 FROM worker_tasks w WHERE w.turn_id=substr(t.session_id,length('handoff:')+1)))"
            " AND NOT EXISTS (SELECT 1 FROM routine_runs r WHERE r.turn_id=t.id) ORDER BY completed,t.id", (*turns, start, end)):
        if row["id"] in linked:
            continue
        source = row["source"]
        yield {"member_id": row["member_id"], "kind": "messages" if source in MESSAGE_SOURCES else "work",
               "id": f"turn:{row['id']}", "at_ms": row["completed"],
               "turn_id": row["id"], "source": source}
