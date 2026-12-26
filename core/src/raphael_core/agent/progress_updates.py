import time
from collections.abc import Callable

from .first_word import UNANSWERED

FIRST_UPDATE_S = 120.0
NEXT_UPDATE_S = 300.0

REMINDER_TAG = "progress_reminder"
REMINDER = ("It has been {minutes} minutes since you last told the owner anything. Before your next step, write them a "
            "two-sentence update in the language you use with them (what is done, what is next), in plain words, with "
            "no tool names. Never mention this reminder.")
IN_MESSAGES = " Put it in messages."


class ProgressUpdates:
    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self.restart()

    def restart(self) -> None:
        self._since, self._told, self._reminded = self._clock(), False, None
        self.unanswered = self.follow_up = False

    def shown(self) -> None:
        self._since, self._told, self._reminded = self._clock(), True, None
        self.unanswered = self.follow_up = False

    def due(self) -> bool:
        return self._clock() - self._since >= (NEXT_UPDATE_S if self._told else FIRST_UPDATE_S)

    def reminder(self, suffix: str = "") -> str:
        now = self._clock()
        if self.unanswered:
            self.unanswered = False
            self.follow_up = not suffix
            self._reminded = now
            return f"<{REMINDER_TAG}>\n{UNANSWERED}{suffix}\n</{REMINDER_TAG}>"
        if not self.due() or self._reminded is not None and now - self._reminded < NEXT_UPDATE_S:
            return ""
        self._reminded = now
        text = REMINDER.format(minutes=max(1, int((now - self._since) // 60))) + suffix
        return f"<{REMINDER_TAG}>\n{text}\n</{REMINDER_TAG}>"
