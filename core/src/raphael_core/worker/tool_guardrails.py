# Adapted from NousResearch/hermes-agent (MIT).

import hashlib
import re
from collections import deque
from dataclasses import dataclass

from ..failures import TRANSIENT
from .guards import canonical
from .tool_results import CHECK_EXISTING_EFFECT

FAILURE_TOLERANT = frozenset({"vm_exec", "web_read"})
COMMANDS = frozenset({"vm_exec"})
READ_ONLY = frozenset({
    "web_search", "web_read", "read_attachment", "weather", "map", "stock_quote", "finance_card", "sports_scores", "show_items", "show_trip", "local_time", "memory_read", "history_search",
    "session_search", "session_read", "skill_read", "self_check", "raphael_help", "find_tools",
    "get_guide", "get_desktop_state", "get_window_state", "get_cursor_position", "list_apps", "list_windows",
    "clipboard_read", "verify_state", "get_browser_state", "read_file", "glob", "grep",
})
THROTTLED = frozenset({"rate_limit", "rate_limited", "overloaded"})
WAITED_OUT = THROTTLED | TRANSIENT
NOT_MADE = frozenset({"computer_busy"})

NOTE_AT = 3
CYCLE_PERIODS = range(2, 5)
HISTORY = 64
EXACT_NOTE_AT = 2
SAME_TOOL_NOTE_AT = 3
REPEAT_STOP_AT = 5
EXACT_STOP_AT = 5
SAME_TOOL_STOP_AT = 8

IDENTICAL = (
    "<harness_note>{count} identical calls in a row to {tool}, with the same arguments and the same result. "
    "Do not repeat it: change the arguments, use another tool, or go on with what you have.</harness_note>"
)
CYCLE = (
    "<harness_note>The last {laps} rounds repeated the same {period} calls (ending with {tool}) with the "
    "same arguments and the same results. Do not repeat them: change the arguments, use another tool, or go "
    "on with what you have.</harness_note>"
)
EXACT = (
    "<harness_note>{tool} has failed {count} times with the same arguments. This looks like a loop: read "
    "the error and change the approach instead of trying it unchanged.</harness_note>"
)
STREAK_NOTE_AT = 3
STREAK = (
    "<harness_note>The last {count} calls failed ({tools}). Do not switch to text-only replies; keep using tools, "
    "but diagnose first: read each error, then try other arguments, another source or another tool.</harness_note>"
)

_EXIT_CODE = re.compile(r'^\s*\{\s*"exit_code":\s*(-?\d+)')


@dataclass(frozen=True)
class Verdict:
    note: str = ""
    halt: bool = False
    repeated: bool = False


def _base(name: str) -> str:
    return name.rsplit("__", 1)[-1]


def _digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8", "surrogatepass")).hexdigest()


def failed(name: str, outcome) -> bool:
    if not outcome.ok:
        return True
    if _base(name) in COMMANDS:
        found = _EXIT_CODE.match(outcome.content or "")
        return bool(found) and int(found.group(1)) != 0
    return False


def _diagnose(name: str, count: int) -> str:
    text = (
        f"{name} has failed {count} times in a row. This looks like a loop. Do not give up on the tools and "
        "do not guess: diagnose first. Read the latest error or output and check what you assumed. "
    )
    if _base(name) in COMMANDS:
        text += (
            "Run a small command to look around, such as `pwd && ls -la`, then try an absolute path, a "
            "simpler command or another directory."
        )
    else:
        text += (
            "Then try different arguments, a narrower query or path, or another tool that can make progress. "
            "When no way within your reach is left, say exactly what blocks it instead of repeating "
            "the same failing path."
        )
    return f"<harness_note>{text}</harness_note>"


class ToolGuardrails:
    def __init__(self, *, hard_stop: bool = False, escalates: bool = False) -> None:
        self._hard = hard_stop
        self._escalates = escalates
        self._exact: dict[tuple[str, str], int] = {}
        self._changed: dict[tuple[str, str], bool] = {}
        self._same: dict[str, int] = {}
        self._last: tuple[tuple[str, str], str] | None = None
        self._run = 0
        self._cycle_noted = False
        self._history: deque[tuple[tuple[str, str], str]] = deque(maxlen=HISTORY)
        self._streak: list[str] = []

    def restart(self) -> None:
        self._last, self._run = None, 0
        self._history.clear()
        self._cycle_noted = False

    def after_call(self, name: str, arguments, outcome) -> Verdict:
        if outcome.kind in NOT_MADE or outcome.result_class in CHECK_EXISTING_EFFECT:
            return Verdict()
        call = (name, _digest(canonical(arguments)))
        notes: list[str] = []
        bad = failed(name, outcome)
        halt = self._failures(name, call, bad, outcome.kind in THROTTLED, notes)
        self._across(name, bad, notes)
        repeated = outcome.kind not in WAITED_OUT and self._repeats(
            name, call, None if outcome.blocks else outcome.content or "", notes)
        return Verdict("\n\n".join(notes), (halt or repeated) and self._hard, repeated)

    def _failures(self, name: str, call, bad: bool, throttled: bool, notes: list[str]) -> bool:
        if not bad:
            self._exact.pop(call, None)
            self._same.pop(name, None)
            if _base(name) not in READ_ONLY:
                self._changed.update(dict.fromkeys(self._exact, True))
                self._same.clear()
            return False
        if self._changed.pop(call, False):
            self._exact.pop(call, None)
        exact = self._exact.get(call, 0)
        if not throttled:
            exact = self._exact[call] = exact + 1
        same = self._same[name] = self._same.get(name, 0) + 1
        if exact >= EXACT_STOP_AT or (_base(name) not in FAILURE_TOLERANT and same >= SAME_TOOL_STOP_AT):
            return True
        if not throttled and exact >= EXACT_NOTE_AT:
            notes.append(EXACT.format(tool=name, count=exact))
        elif same >= SAME_TOOL_NOTE_AT:
            notes.append(_diagnose(name, same))
        return False

    def _across(self, name: str, bad: bool, notes: list[str]) -> None:
        if not bad:
            self._streak.clear()
            return
        self._streak.append(name)
        tools = list(dict.fromkeys(self._streak))
        if not notes and len(tools) > 1 and len(self._streak) % STREAK_NOTE_AT == 0:
            notes.append(STREAK.format(count=len(self._streak), tools=", ".join(tools[-STREAK_NOTE_AT * 2:])))

    def _repeats(self, name: str, call, result: str | None, notes: list[str]) -> bool:
        if result is None:
            self._last, self._run = None, 0
            self._history.clear()
            self._cycle_noted = False
            return False
        key = (call, _digest(result))
        self._run = self._run + 1 if key == self._last else 1
        self._last = key
        self._history.append(key)
        if self._run >= NOTE_AT:
            self._cycle_noted = False
            if not self._escalates or self._run == NOTE_AT:
                notes.append(IDENTICAL.format(count=self._run, tool=name))
            return self._run >= REPEAT_STOP_AT
        if cycle := self._cycle():
            period, laps = cycle
            if not (self._escalates and self._cycle_noted):
                notes.append(CYCLE.format(laps=laps, period=period, tool=name))
            self._cycle_noted = True
            return laps >= REPEAT_STOP_AT
        self._cycle_noted = False
        return False

    def _cycle(self) -> tuple[int, int] | None:
        history, size = self._history, len(self._history)
        for period in CYCLE_PERIODS:
            if size < period * NOTE_AT:
                continue
            laps = 1
            while (base := size - period * (laps + 1)) >= 0 and all(
                history[base + i] == history[size - period + i] for i in range(period)
            ):
                laps += 1
            if laps >= NOTE_AT:
                return period, laps
        return None
