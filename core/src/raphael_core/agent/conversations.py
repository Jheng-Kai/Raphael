import sqlite3
from collections.abc import Callable

from ..clock import wall_clock_ms
from ..protocol import invalid_params

TITLE_MAX = 80
QUICK = "quick"


def short_title(question: str) -> str:
    return " ".join(question.split())[:TITLE_MAX]


class Conversations:
    def __init__(self, conn: sqlite3.Connection, now_ms: Callable[[], int] = wall_clock_ms):
        self.conn = conn
        self.now_ms = now_ms

    def get(self, conversation_id: int, member_id: int | None = None) -> dict:
        if type(conversation_id) is not int or conversation_id <= 0:
            raise invalid_params("conversation_id must be a positive whole number")
        row = self.conn.execute("SELECT * FROM conversations WHERE id = ?", (conversation_id,)).fetchone()
        if row is None or (member_id is not None and row["member_id"] != member_id):
            raise invalid_params("there is no such conversation for this member")
        return dict(row)

    def main(self, member_id: int = 0) -> int:
        row = self.conn.execute(
            "SELECT id FROM conversations WHERE member_id = ? AND kind = 'standard' AND task = 0 AND is_default = 1"
            " ORDER BY updated_at_ms DESC, id DESC LIMIT 1", (member_id,),
        ).fetchone()
        if row is not None:
            return row[0]
        row = self.conn.execute(
            "SELECT id FROM conversations WHERE member_id = ? AND kind = 'standard' AND task = 0"
            " ORDER BY updated_at_ms DESC, id DESC LIMIT 1", (member_id,),
        ).fetchone()
        if row is not None:
            with self.conn:
                self.conn.execute("UPDATE conversations SET is_default = 1 WHERE id = ?", (row[0],))
            return row[0]
        return self._create_main(member_id)

    def resolve(self, member_id: int, conversation_id: int | None = None) -> int:
        return self.main(member_id) if conversation_id is None else self.get(conversation_id, member_id)["id"]

    def destination(self, member_id: int, conversation_id: int | None, *, quick: bool) -> int:
        if quick and member_id != 0:
            raise invalid_params("quick questions belong to Raphael")
        if quick and conversation_id is not None and self.is_task(conversation_id):
            raise invalid_params("quick questions go to Raphael's main conversation")
        return self.resolve(member_id, conversation_id)

    def _create_main(self, member_id: int) -> int:
        now = self.now_ms()
        with self.conn:
            self.conn.execute(
                "INSERT OR IGNORE INTO conversations (member_id, title, created_at_ms, updated_at_ms, is_default)"
                " VALUES (?, '', ?, ?, 1)", (member_id, now, now),
            )
        return self.conn.execute(
            "SELECT id FROM conversations WHERE member_id = ? AND kind = 'standard' AND task = 0", (member_id,)).fetchone()[0]

    def create_task(self, title: str) -> int:
        now = self.now_ms()
        cursor = self.conn.execute(
            "INSERT INTO conversations (member_id, title, created_at_ms, updated_at_ms, is_default, task)"
            " VALUES (0, ?, ?, ?, 0, 1)", (short_title(title), now, now),
        )
        return int(cursor.lastrowid)

    def is_task(self, conversation_id: int | None) -> bool:
        if conversation_id is None:
            return False
        row = self.conn.execute("SELECT task FROM conversations WHERE id = ?", (conversation_id,)).fetchone()
        return bool(row and row[0])

    def list(self, member_id: int, query: str = "", *, tasks: bool = False) -> list[dict]:
        self.main(member_id)
        rows = self.conn.execute(
            "SELECT c.*, (SELECT COUNT(*) FROM agent_turns t WHERE t.conversation_id = c.id AND t.member_id = c.member_id AND t.source != 'panel') AS turn_count"
            " FROM conversations c WHERE member_id = ? AND (task = 0 OR ?) ORDER BY updated_at_ms DESC, id DESC", (member_id, int(tasks)),
        )
        return [dict(row) for row in rows if query.casefold() in row["title"].casefold()]

    def touch(self, conversation_id: int, question: str = "") -> None:
        self.conn.execute(
            "UPDATE conversations SET updated_at_ms = ?, title = CASE WHEN title = '' THEN ? ELSE title END WHERE id = ?",
            (self.now_ms(), short_title(question), conversation_id),
        )
