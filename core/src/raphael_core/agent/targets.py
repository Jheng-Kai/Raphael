import sqlite3
from collections.abc import Callable

from ..clock import wall_clock_ms
from .opening import _contains, validate_url

MAX_TARGETS = 500
_MAX_NAME_CHARS = 60


class OpenTargets:
    def __init__(
        self, conn: sqlite3.Connection, now_ms: Callable[[], int] = wall_clock_ms
    ) -> None:
        self._conn = conn
        self._now_ms = now_ms

    def named_in(self, text: str) -> str | None:
        folded = text.casefold()
        names = self._conn.execute("SELECT name_key FROM open_targets ORDER BY length(name_key) DESC")
        return next((name for name, in names if _contains(folded, name)), None)

    def get(self, name_key: str) -> str | None:
        row = self._conn.execute(
            "SELECT url FROM open_targets WHERE name_key = ?", (name_key,)
        ).fetchone()
        return None if row is None else validate_url(row["url"])

    def learn(self, name_key: str, url: str) -> None:
        name_key = name_key.strip()
        if not name_key or len(name_key) > _MAX_NAME_CHARS or validate_url(url) is None:
            return
        if "?" in url or "#" in url:
            return
        now = self._now_ms()
        with self._conn:
            self._conn.execute(
                "INSERT INTO open_targets (name_key, url, uses, last_used_ms) VALUES (?, ?, 1, ?)"
                " ON CONFLICT(name_key) DO UPDATE SET url = excluded.url, uses = uses + 1,"
                " last_used_ms = excluded.last_used_ms",
                (name_key, url, now),
            )
            self._conn.execute(
                "DELETE FROM open_targets WHERE name_key IN (SELECT name_key FROM open_targets"
                " ORDER BY last_used_ms DESC, name_key LIMIT -1 OFFSET ?)",
                (MAX_TARGETS,),
            )

    def clear(self) -> int:
        with self._conn:
            return self._conn.execute("DELETE FROM open_targets").rowcount

    def prune(self, older_than_ms: int) -> int:
        with self._conn:
            return self._conn.execute(
                "DELETE FROM open_targets WHERE last_used_ms < ?", (older_than_ms,)
            ).rowcount
