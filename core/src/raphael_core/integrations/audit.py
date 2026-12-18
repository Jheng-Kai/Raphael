import logging
import sqlite3
from collections.abc import Callable
from contextvars import ContextVar
from dataclasses import dataclass

from ..clock import wall_clock_ms

logger = logging.getLogger(__name__)

MODEL_APPROVAL = ContextVar("model_approval", default=False)
APPROVERS = ("auto", "user", "none")
OUTCOMES = ("ok", "error", "timeout", "denied", "expired", "blocked", "descriptor_accepted")
KEEP_ROWS = 2000
LIST_DEFAULT = 50
LIST_MAX = 200


@dataclass
class AuditEntry:
    id: int
    at_ms: int
    server: str
    tool: str
    tier: str | None
    approver: str
    outcome: str
    task_id: int | None = None


class AuditLog:
    def __init__(
        self, conn: sqlite3.Connection, now_ms: Callable[[], int] = wall_clock_ms
    ) -> None:
        self._conn = conn
        self._now_ms = now_ms

    def last_used(self) -> dict[str, int]:
        return {row["server"]: row["at_ms"] for row in self._conn.execute(
            "SELECT server, max(at_ms) AS at_ms FROM tool_audit WHERE outcome = 'ok' GROUP BY server")}

    def add(
        self,
        *,
        server: str,
        tool: str,
        tier: str | None,
        approver: str,
        outcome: str,
        task_id: int | None = None,
    ) -> int | None:
        if approver == "user" and MODEL_APPROVAL.get():
            approver = "auto"
        if approver not in APPROVERS or outcome not in OUTCOMES:
            raise ValueError("Not an approver or an outcome the audit knows")
        try:
            with self._conn:
                row = self._conn.execute(
                    "INSERT INTO tool_audit (at_ms, server, tool, tier, approver, outcome, task_id)"
                    " VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (self._now_ms(), server, tool, tier, approver, outcome, task_id),
                )
                self._conn.execute(
                    "DELETE FROM tool_audit WHERE id <= (SELECT max(id) FROM tool_audit) - ?",
                    (KEEP_ROWS,),
                )
            return row.lastrowid
        except sqlite3.Error as exc:
            logger.warning("Could not write the audit of a tool call: %s", type(exc).__name__)
        return None

    def settle(self, entry_id: int | None, outcome: str) -> None:
        if outcome not in OUTCOMES:
            raise ValueError("Not an outcome the audit knows")
        if entry_id is None:
            return
        try:
            with self._conn:
                self._conn.execute("UPDATE tool_audit SET outcome=? WHERE id=?", (outcome, entry_id))
        except sqlite3.Error as exc:
            logger.warning("Could not settle the audit of a tool call: %s", type(exc).__name__)

    def recent(self, limit: int = LIST_DEFAULT) -> list[AuditEntry]:
        limit = min(max(limit, 1), LIST_MAX)
        rows = self._conn.execute(
            "SELECT id, at_ms, server, tool, tier, approver, outcome, task_id FROM tool_audit"
            " ORDER BY id DESC LIMIT ?",
            (limit,),
        )
        return [AuditEntry(**dict(row)) for row in rows]
