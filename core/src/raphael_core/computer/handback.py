import asyncio
import json
import secrets
import sqlite3
from collections.abc import Callable, Iterable
from dataclasses import dataclass

from ..clock import wall_clock_ms
from ..protocol import invalid_params

HANDBACK_WAIT_MS = 30 * 60 * 1000

MOVES: dict[str, tuple[str, ...]] = {
    "control": ("returning", "stopped", "cancelled", "expired", "failed"),
    "returning": ("control", "done", "stopped", "failed"),
    "done": (),
    "stopped": (),
    "cancelled": (),
    "expired": (),
    "failed": (),
}
_COLUMNS = ("id, turn_id, seq, member_id, conversation_id, run_id, reason, app, language, state, error, note,"
            " created_at_ms, expires_at_ms")


@dataclass(frozen=True)
class HandbackCard:
    id: str
    turn_id: int
    seq: int
    member_id: int
    conversation_id: int | None
    run_id: str
    reason: str
    app: str
    language: str
    state: str
    error: str
    note: str
    created_at_ms: int
    expires_at_ms: int

    def view(self) -> dict:
        return {"id": self.id, "seq": self.seq, "reason": self.reason, "app": self.app, "state": self.state,
                "error": self.error or None, "note": self.note or None, "expires_at_ms": self.expires_at_ms,
                **({"browser": True} if self.run_id.startswith("browser:") else {})}


def _card(row: sqlite3.Row) -> HandbackCard:
    return HandbackCard(row["id"], row["turn_id"], row["seq"], row["member_id"], row["conversation_id"], row["run_id"],
                        row["reason"], row["app"], row["language"], row["state"], row["error"], row["note"],
                        row["created_at_ms"], row["expires_at_ms"])


class HandbackStore:
    def __init__(self, conn: sqlite3.Connection, now_ms: Callable[[], int] = wall_clock_ms,
                 wait_ms: int = HANDBACK_WAIT_MS) -> None:
        self._conn, self._now_ms, self._wait_ms = conn, now_ms, wait_ms
        self.awaited: Callable[[], Iterable[str]] = tuple
        with conn:
            conn.execute("UPDATE handback_cards SET state='failed', error='interrupted', updated_at_ms=?"
                         " WHERE state IN ('control','returning')", (now_ms(),))

    def open(self, *, turn_id: int, member_id: int, conversation_id: int | None, run_id: str, reason: str, app: str,
             language: str, note: str = "") -> HandbackCard:
        now = self._now_ms()
        card_id = secrets.token_hex(8)
        with self._conn:
            self._conn.execute(
                "INSERT INTO handback_cards (id, turn_id, seq, member_id, conversation_id, run_id, reason, app, language,"
                " state, note, created_at_ms, updated_at_ms, expires_at_ms)"
                " VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM handback_cards WHERE turn_id=?), ?, ?, ?, ?, ?, ?,"
                " 'control', ?, ?, ?, ?)",
                (card_id, turn_id, turn_id, member_id, conversation_id, run_id, reason, app, language,
                 note, now, now, now + self._wait_ms))
        return self.get(card_id)  # type: ignore[return-value]

    def expire_due(self) -> None:
        now, awaited = self._now_ms(), [*self.awaited()]
        with self._conn:
            self._conn.execute("UPDATE handback_cards SET state='expired', updated_at_ms=? WHERE state='control' AND expires_at_ms<=?"
                               f" AND id NOT IN ({','.join('?' * len(awaited))})", (now, now, *awaited))

    def get(self, card_id: str) -> HandbackCard | None:
        self.expire_due()
        row = self._conn.execute(f"SELECT {_COLUMNS} FROM handback_cards WHERE id=?", (card_id,)).fetchone()
        return None if row is None else _card(row)

    def waiting(self) -> list[tuple[int, str, int | None]]:
        self.expire_due()
        return [tuple(row) for row in self._conn.execute(
            "SELECT member_id, id, conversation_id FROM handback_cards WHERE state='control' ORDER BY created_at_ms")]

    def for_turns(self, turn_ids: Iterable[int]) -> dict[int, list[HandbackCard]]:
        self.expire_due()
        ids = sorted({int(turn_id) for turn_id in turn_ids})
        found: dict[int, list[HandbackCard]] = {}
        for start in range(0, len(ids), 500):
            chunk = ids[start:start + 500]
            rows = self._conn.execute(f"SELECT {_COLUMNS} FROM handback_cards WHERE turn_id IN ({','.join('?' * len(chunk))})"
                                      " ORDER BY turn_id, seq", chunk)
            for card in map(_card, rows):
                found.setdefault(card.turn_id, []).append(card)
        return found

    def move(self, card_id: str, to: str, *, error: str = "", note: str = "") -> HandbackCard | None:
        sources = [state for state, targets in MOVES.items() if to in targets]
        with self._conn:
            moved = self._conn.execute(
                f"UPDATE handback_cards SET state=?, error=?, note=?, updated_at_ms=? WHERE id=?"
                f" AND state IN ({','.join('?' * len(sources))})",
                (to, error, note, self._now_ms(), card_id, *sources)).rowcount
        return self.get(card_id) if moved else None


class HandbackCards:
    waiting_states = ("control",)

    def __init__(self, conn: sqlite3.Connection, *,
                 notify: Callable[[str, dict], None] | None = None, now_ms: Callable[[], int] = wall_clock_ms,
                 wait_ms: int = HANDBACK_WAIT_MS) -> None:
        self.store = HandbackStore(conn, now_ms, wait_ms)
        self._conn, self._notify = conn, notify
        self._browser = {}
        self.store.awaited = lambda: [card.id for _, _, card in self._browser.values()]
        self.release_browser = None
        self.needs_owner: Callable[[int], None] | None = None
        self._wait_ms = wait_ms

    def download_task_turn(self, member, task_id):
        row = self._conn.execute(
            "SELECT turn_id FROM worker_tasks WHERE id=? AND member_id=? AND state NOT IN ('cancelled','stopped')",
            (task_id, member)).fetchone()
        return row[0] if row else None

    def download_turn(self, member, batch):
        from ..agent.history import AgentHistory
        from ..services.attachment_store import turn_scope

        if batch.task_id is not None and self.download_task_turn(member, batch.task_id) != batch.turn_id:
            return None
        turn = AgentHistory(self._conn).get(batch.turn_id)
        if (turn and turn.member_id == member and turn_scope(turn) == batch.scope
                and turn.status not in ("cancelled", "withdrawn", "superseded", "denied", "expired")):
            return turn
        return None

    def download_finished(self, member, batch, file):
        from ..agent.history import AgentHistory
        from ..agent.persona import phrase

        turn = self.download_turn(member, batch)
        if turn is None:
            return
        if file["attached"]:
            kind = "media"
            text = json.dumps({"attachment": {key: file[key] for key in ("id", "name", "mime", "size")}}, ensure_ascii=False)
        else:
            kind = "reply"
            text = f'{file["name"]} — {phrase(batch.language, "error")}'
        if AgentHistory(self._conn).add_message(turn.id, kind, text) and self._notify:
            self._notify("agent.turn", {"turn_id": turn.id, "member_id": member})

    def register(self, router) -> None:
        router.register("integrations.card_done", self._done)
        router.register("integrations.card_stop", self._stop)

    async def wait_for_browser(self, *, turn_id, member_id, conversation_id, language, reason, tab, detail="", browser=None):
        from .host_browser import BrowserError

        if not turn_id:
            raise BrowserError("private_conversation_required")
        run_id = "browser:" + secrets.token_hex(12)
        returned = asyncio.get_running_loop().create_future()
        card = self.store.open(turn_id=turn_id, member_id=member_id, conversation_id=conversation_id,
                               run_id=run_id, reason=reason, app="Chrome", language=language, note=detail)
        self._browser[run_id] = (returned, tab, card)
        self._changed(card)
        closed = asyncio.create_task(browser.wait_handback_closed(tab) if browser else tab.closed.wait())
        try:
            async with asyncio.timeout(self._wait_ms / 1000):
                await asyncio.wait((returned, closed), return_when=asyncio.FIRST_COMPLETED)
                if closed.done():
                    raise BrowserError("browser_tab_changed")
                if not returned.result():
                    raise BrowserError("browser_handback_stopped")
            if moved := self.store.move(card.id, "done"):
                self._changed(moved)
        except TimeoutError:
            if moved := self.store.move(card.id, "expired"):
                self._changed(moved)
            raise BrowserError("browser_handback_expired") from None
        except asyncio.CancelledError:
            self.close(card, error="interrupted")
            raise
        except Exception:
            if moved := self.store.move(card.id, "failed", error="gone") or self.store.move(card.id, "cancelled", error="gone"):
                self._changed(moved)
            raise
        finally:
            self._browser.pop(run_id, None)
            closed.cancel()
            await asyncio.gather(closed, return_exceptions=True)

    def browser_request(self, member, conversation):
        return next(((tab, card) for future, tab, card in self._browser.values()
                     if not future.done() and card.member_id == member and card.conversation_id == conversation), (None, None))

    def _return_browser(self, run_id, accepted):
        if waiting := self._browser.get(run_id):
            if not waiting[0].done():
                waiting[0].set_result(accepted)
                return True
        return False

    def views(self, turn_ids: Iterable[int]) -> dict[int, list[dict]]:
        return {turn_id: [card.view() for card in cards] for turn_id, cards in self.store.for_turns(turn_ids).items()}

    def cards_of(self, turn_id: int) -> list[HandbackCard]:
        return self.store.for_turns([turn_id]).get(turn_id, [])

    def _card(self, params: dict) -> HandbackCard:
        card_id = params.get("id")
        card = self.store.get(card_id) if isinstance(card_id, str) and card_id else None
        if card is None or self._conn.execute("SELECT 1 FROM agent_turns WHERE id=?", (card.turn_id,)).fetchone() is None:
            raise invalid_params("There is no such card")
        return card

    async def _done(self, params: dict) -> dict:
        card = self._card(params)
        if self.release_browser and card.run_id.startswith("browser:"):
            return await self.release_browser(card)
        return self.finish(card)

    def finish(self, card: HandbackCard) -> dict:
        if card.state != "control":
            return {"card": card.view(), "done": False}
        moved = self.store.move(card.id, "returning")
        if moved is None:
            return {"card": self.store.get(card.id).view(), "done": False}  # type: ignore[union-attr]
        returned = self._return_browser(card.run_id, True)
        if not returned:
            moved = self.store.move(card.id, "failed", error="gone") or moved
            self._changed(moved)
            return {"card": moved.view(), "done": False}
        self._changed(moved)
        return {"card": moved.view(), "done": True}

    async def _stop(self, params: dict) -> dict:
        card = self._card(params)
        if self.release_browser and card.run_id.startswith("browser:"):
            return await self.release_browser(card, stop=True)
        return self.stop(card)

    def stop(self, card: HandbackCard) -> dict:
        moved = self.store.move(card.id, "stopped") if card.state in ("control", "returning") else None
        if moved is None:
            return {"card": card.view(), "stopped": False}
        self._return_browser(card.run_id, False)
        self._changed(moved)
        return {"card": moved.view(), "stopped": True}

    def close(self, card: HandbackCard, *, error: str = "") -> HandbackCard | None:
        if card.state not in self.waiting_states:
            return None
        moved = self.store.move(card.id, "cancelled", error=error)
        if moved is not None:
            self._return_browser(card.run_id, False)
            self._changed(moved)
        return moved

    def _changed(self, card: HandbackCard) -> None:
        if self._notify is not None:
            change = {"turn_id": card.turn_id, "member_id": card.member_id}
            if card.state == "control":
                row = self._conn.execute("SELECT session_id FROM agent_turns WHERE id=? AND source='voice'",
                                         (card.turn_id,)).fetchone()
                if row:
                    change["waiting_session"] = row[0]
            self._notify("agent.turn", change)
        if card.state == "control" and self.needs_owner is not None:
            self.needs_owner(card.member_id)

    async def aclose(self) -> None:
        for run_id in list(self._browser):
            self._return_browser(run_id, False)
