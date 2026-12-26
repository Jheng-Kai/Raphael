from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable
from dataclasses import dataclass

from ..clock import wall_clock_ms

TITLE_MAX = 80
REASON_MAX = 240
GOAL_MAX = 120
NOTE_MAX = 200
RESULT_MAX = 3000
STEPS_MAX = 8
PROPOSAL_KINDS = ("task", "routine")
PROPOSAL_SOURCES = ("chat", "patrol", "brief")
WORKING_STATES = ("running", "needs")
ACTIVE_STATES = (*WORKING_STATES, "review")
ENDED_STATES = ("done",)


@dataclass(frozen=True)
class Proposal:
    id: int
    kind: str
    title: str
    reason: str
    source: str
    plan: dict
    state: str
    task_id: int | None
    created_at_ms: int
    settled_at_ms: int | None
    liked_at_ms: int | None


@dataclass(frozen=True)
class Job:
    id: int
    title: str
    goal: str
    conversation_id: int
    proposal_id: int | None
    state: str
    plan_turn_id: int | None
    run_turn_id: int | None
    report_turn_id: int | None
    created_at_ms: int
    started_at_ms: int | None
    finished_at_ms: int | None


@dataclass(frozen=True)
class Step:
    id: int
    task_id: int
    position: int
    goal: str
    note: str
    kind: str
    member_id: int | None
    draft: dict
    state: str
    result: str
    worker_task_id: int | None
    attempts: int
    tried: tuple[int, ...]


def _proposal(row: sqlite3.Row) -> Proposal:
    return Proposal(row["id"], row["kind"], row["title"], row["reason"], row["source"], json.loads(row["plan"]),
                    row["state"], row["task_id"], row["created_at_ms"], row["settled_at_ms"], row["liked_at_ms"])


def _job(row: sqlite3.Row) -> Job:
    return Job(row["id"], row["title"], row["goal"], row["conversation_id"], row["proposal_id"], row["state"],
               row["plan_turn_id"], row["run_turn_id"], row["report_turn_id"], row["created_at_ms"], row["started_at_ms"],
               row["finished_at_ms"])


def _step(row: sqlite3.Row) -> Step:
    return Step(row["id"], row["task_id"], row["position"], row["goal"], row["note"], row["kind"], row["member_id"],
                json.loads(row["draft"]) if row["draft"] else {}, row["state"], row["result"], row["worker_task_id"],
                row["attempts"], tuple(json.loads(row["tried"])))


class ProactiveStore:
    def __init__(self, conn: sqlite3.Connection, now_ms: Callable[[], int] = wall_clock_ms) -> None:
        self._conn = conn
        self._now_ms = now_ms

    def add_proposal(self, *, kind: str, title: str, reason: str, source: str, plan: dict) -> Proposal:
        cursor = self._conn.execute(
            "INSERT INTO proactive_proposals (kind, title, reason, source, plan, created_at_ms) VALUES (?, ?, ?, ?, ?, ?)",
            (kind, title, reason, source, json.dumps(plan, ensure_ascii=False), self._now_ms()),
        )
        found = self.proposal(int(cursor.lastrowid))
        assert found is not None
        return found

    def proposal(self, proposal_id: int) -> Proposal | None:
        row = self._conn.execute("SELECT * FROM proactive_proposals WHERE id = ?", (proposal_id,)).fetchone()
        return None if row is None else _proposal(row)

    def proposals(self, state: str = "open") -> list[Proposal]:
        rows = self._conn.execute(
            "SELECT * FROM proactive_proposals WHERE state = ? ORDER BY created_at_ms DESC, id DESC", (state,))
        return [_proposal(row) for row in rows]

    def recent(self, since_ms: int, limit: int) -> list[Proposal]:
        rows = self._conn.execute(
            "SELECT * FROM proactive_proposals WHERE state = 'open' OR COALESCE(settled_at_ms, created_at_ms) >= ?"
            " ORDER BY created_at_ms DESC, id DESC LIMIT ?", (since_ms, limit))
        return [_proposal(row) for row in rows]

    def set_plan(self, proposal_id: int, reason: str, plan: dict) -> None:
        self._conn.execute("UPDATE proactive_proposals SET reason = ?, plan = ? WHERE id = ? AND state = 'open'",
                           (reason, json.dumps(plan, ensure_ascii=False), proposal_id))

    def like(self, proposal_id: int, liked: bool) -> None:
        self._conn.execute("UPDATE proactive_proposals SET liked_at_ms = ? WHERE id = ?",
                           (self._now_ms() if liked else None, proposal_id))

    def put_away(self, proposal_ids: set[int]) -> set[int]:
        marks = ",".join("?" * len(proposal_ids))
        return {row[0] for row in self._conn.execute(
            f"SELECT id FROM proactive_proposals WHERE id IN ({marks}) AND (state IN ('skipped', 'dismissed') OR state = 'accepted'"
            " AND COALESCE(task_id, 0) NOT IN (SELECT id FROM proactive_tasks))", (*proposal_ids,))}

    def has_card(self, conversation_id: int, proposal_id: int) -> bool:
        return self._conn.execute(
            "SELECT 1 FROM agent_turns t JOIN agent_messages m ON m.turn_id=t.id"
            " WHERE t.conversation_id=? AND t.scope='private' AND t.status<>'withdrawn' AND t.source NOT IN ('routine','proactive')"
            " AND m.kind='event' AND m.text GLOB '{\"type\": \"proposal_card\"*'"
            " AND json_extract(CASE WHEN json_valid(m.text) THEN m.text END, '$.proposal_id')=? LIMIT 1",
            (conversation_id, proposal_id)).fetchone() is not None

    def card_jobs(self, job_ids: set[int], proposal_ids: set[int]) -> dict[int, Job]:
        rows = self._conn.execute(
            f"SELECT * FROM proactive_tasks WHERE id IN ({','.join('?' * len(job_ids))})"
            f" OR proposal_id IN ({','.join('?' * len(proposal_ids))})", (*job_ids, *proposal_ids))
        return {row["id"]: _job(row) for row in rows}

    def proposals_since(self, source: str, since_ms: int) -> int:
        return self._conn.execute(
            "SELECT COUNT(*) FROM proactive_proposals WHERE source = ? AND created_at_ms >= ?", (source, since_ms)).fetchone()[0]

    def settle_proposal(self, proposal_id: int, state: str, task_id: int | None = None) -> bool:
        cursor = self._conn.execute(
            "UPDATE proactive_proposals SET state = ?, task_id = COALESCE(?, task_id), settled_at_ms = ?"
            " WHERE id = ? AND state = 'open'", (state, task_id, self._now_ms(), proposal_id))
        return cursor.rowcount > 0

    def add_job(self, *, title: str, goal: str, conversation_id: int, proposal_id: int | None, steps: list[dict]) -> Job:
        cursor = self._conn.execute(
            "INSERT INTO proactive_tasks (id, title, goal, conversation_id, proposal_id, created_at_ms) VALUES (?, ?, ?, ?, ?, ?)",
            (conversation_id, title, goal, conversation_id, proposal_id, self._now_ms()),
        )
        job_id = int(cursor.lastrowid)
        self._add_steps(job_id, steps, 1)
        found = self.job(job_id)
        assert found is not None
        return found

    def replace_unfinished(self, job_id: int, steps: list[dict]) -> None:
        self._conn.execute("DELETE FROM proactive_steps WHERE task_id = ? AND state != 'done'"
                           " AND (worker_task_id IS NULL OR state = 'fail')", (job_id,))
        last = self._conn.execute("SELECT COALESCE(MAX(position), 0) FROM proactive_steps WHERE task_id = ?", (job_id,)).fetchone()[0]
        self._add_steps(job_id, steps, last + 1)

    def _add_steps(self, job_id: int, steps: list[dict], first: int) -> None:
        for position, step in enumerate(steps, first):
            self._conn.execute(
                "INSERT INTO proactive_steps (task_id, position, goal, note, kind, member_id, draft) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (job_id, position, step["goal"], step.get("note", ""), step.get("kind", "work"), step.get("member_id"),
                 json.dumps(step["draft"], ensure_ascii=False) if step.get("draft") else ""),
            )

    def job(self, job_id: int) -> Job | None:
        row = self._conn.execute("SELECT * FROM proactive_tasks WHERE id = ?", (job_id,)).fetchone()
        return None if row is None else _job(row)

    def job_of_conversation(self, conversation_id: int) -> Job | None:
        row = self._conn.execute("SELECT * FROM proactive_tasks WHERE conversation_id = ?", (conversation_id,)).fetchone()
        return None if row is None else _job(row)

    def job_of_report(self, worker_task_id: int) -> Job | None:
        row = self._conn.execute(
            "SELECT t.* FROM proactive_tasks AS t JOIN worker_tasks AS w ON w.turn_id = t.report_turn_id WHERE w.id = ?",
            (worker_task_id,)).fetchone()
        return None if row is None else _job(row)

    def report_worker(self, job: Job) -> int | None:
        row = self._conn.execute("SELECT MAX(id) FROM worker_tasks WHERE turn_id = ?", (job.report_turn_id,)).fetchone()
        return row[0]

    def conversations_of(self, job_ids: set[int]) -> dict[int, int]:
        marks = ",".join("?" * len(job_ids))
        return {row[0]: row[1] for row in self._conn.execute(
            f"SELECT id, conversation_id FROM proactive_tasks WHERE id IN ({marks})", (*job_ids,))}

    def jobs(self, states: tuple[str, ...], limit: int = 50) -> list[Job]:
        marks = ",".join("?" * len(states))
        rows = self._conn.execute(
            f"SELECT * FROM proactive_tasks WHERE state IN ({marks})"
            " ORDER BY COALESCE(finished_at_ms, started_at_ms, created_at_ms) DESC, id DESC LIMIT ?", (*states, limit))
        return [_job(row) for row in rows]

    def set_job(self, job_id: int, **fields: object) -> None:
        if not fields:
            return
        names = ", ".join(f"{name} = ?" for name in fields)
        self._conn.execute(f"UPDATE proactive_tasks SET {names} WHERE id = ?", (*fields.values(), job_id))

    def delete_job(self, job_id: int) -> None:
        self._conn.execute("DELETE FROM proactive_steps WHERE task_id = ?", (job_id,))
        self._conn.execute("DELETE FROM proactive_tasks WHERE id = ?", (job_id,))

    def steps(self, job_id: int) -> list[Step]:
        rows = self._conn.execute("SELECT * FROM proactive_steps WHERE task_id = ? ORDER BY position", (job_id,))
        return [_step(row) for row in rows]

    def steps_of(self, job_ids: list[int]) -> dict[int, list[Step]]:
        found: dict[int, list[Step]] = {job_id: [] for job_id in job_ids}
        for start in range(0, len(job_ids), 400):
            chunk = job_ids[start:start + 400]
            rows = self._conn.execute(
                f"SELECT * FROM proactive_steps WHERE task_id IN ({','.join('?' * len(chunk))}) ORDER BY task_id, position", chunk)
            for row in rows:
                found[row["task_id"]].append(_step(row))
        return found

    def step(self, step_id: int) -> Step | None:
        row = self._conn.execute("SELECT * FROM proactive_steps WHERE id = ?", (step_id,)).fetchone()
        return None if row is None else _step(row)

    def step_of_worker(self, worker_task_id: int) -> Step | None:
        row = self._conn.execute("SELECT * FROM proactive_steps WHERE worker_task_id = ?", (worker_task_id,)).fetchone()
        return None if row is None else _step(row)

    def set_step(self, step_id: int, **fields: object) -> None:
        if not fields:
            return
        if "tried" in fields:
            fields["tried"] = json.dumps(list(fields["tried"]))
        if "draft" in fields:
            fields["draft"] = json.dumps(fields["draft"], ensure_ascii=False) if fields["draft"] else ""
        names = ", ".join(f"{name} = ?" for name in fields)
        self._conn.execute(f"UPDATE proactive_steps SET {names} WHERE id = ?", (*fields.values(), step_id))

    def suggestion_dismissed_at(self, app: str) -> int | None:
        row = self._conn.execute("SELECT dismissed_at_ms FROM connector_suggestions WHERE app = ?", (app,)).fetchone()
        return None if row is None else row[0]

    def dismiss_suggestion(self, app: str) -> None:
        self._conn.execute(
            "INSERT INTO connector_suggestions (app, dismissed_at_ms) VALUES (?, ?)"
            " ON CONFLICT(app) DO UPDATE SET dismissed_at_ms = excluded.dismissed_at_ms", (app, self._now_ms()))

    def forget_suggestion(self, app: str) -> None:
        self._conn.execute("DELETE FROM connector_suggestions WHERE app = ?", (app,))
