from __future__ import annotations

from collections.abc import Callable

from .history import AgentHistory, Turn
from .side_waiting import turn_cards

GOING_ON = ("queued", "running", "waiting", "confirm")
FAILED = ("error", "expired", "failed", "limit", "interrupted")


class SpokenWords:

    def __init__(self, conn, history: AgentHistory, *, changes: Callable[[object], bool], now: Callable[[], int],
                 notify: Callable[[str, dict], None] | None) -> None:
        self._conn, self._history, self._changes, self._now, self._notify = conn, history, changes, now, notify
        self.background = None
        self.open_here: Callable[[Turn], bool] = lambda turn: False
        self._expected: set[str] = set()
        self._told: dict[int, str | None] = {}
        self._followed: set[int] = set()

    def expect(self, session_id: str) -> None:
        self._expected.add(session_id)

    def expect_no_more(self, session_id: str) -> None:
        self._expected.discard(session_id)

    def admitted(self, session_id: str, turn_id: int) -> None:
        if session_id in self._expected:
            self._expected.discard(session_id)
            self._told[turn_id] = None
            self._followed.add(turn_id)

    def follows(self, turn_id: int | None) -> bool:
        return turn_id in self._followed

    def look(self) -> None:
        for turn_id in list(self._told):
            turn = self._history.get(turn_id)
            state, card = ("gone", None) if turn is None else self._state(turn)
            if state == "going" or state == "waiting" and card == self._told[turn_id]:
                continue
            if state == "waiting":
                self._told[turn_id] = card
            else:
                del self._told[turn_id]
            if turn is not None and state != "gone" and self._notify is not None:
                self._notify("agent.spoken", {"turn_id": turn_id, "state": state, "open": self.open_here(turn)})

    def _state(self, turn: Turn) -> tuple[str, str | None]:
        host = self._history.edit_target(turn)
        if host.id == turn.id and turn.status == "done" and turn.route == "owner_input":
            return "going", None
        task = self.background.task_of_turn(host.id) if self.background is not None and host.status == "done" else None
        state = host.status if task is None else task.state
        if state == "done" or state in GOING_ON:
            card = next((row["id"] for row in turn_cards(self._conn, self._now(), host.id)), None)
            if card is not None:
                return "waiting", str(card)
        if state in GOING_ON:
            return "going", None
        if state in FAILED:
            return "failed", None
        if state != "done":
            return "gone", None
        steps = [*self._history.steps([host.id]).get(host.id, ()), *(() if task is None else self.background.steps(task.id))]
        acted = any(step.kind == "tool" and step.outcome == "ok" and step.at_ms >= turn.created_at_ms and self._changes(step)
                    for step in steps)
        return "done" if acted else "answered", None
