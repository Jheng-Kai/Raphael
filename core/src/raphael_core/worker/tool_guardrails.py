# Adapted from NousResearch/hermes-agent (MIT).

import hashlib
import re
from collections import deque
from dataclasses import dataclass

from ..failures import TRANSIENT
from .guards import canonical
from .tool_results import CHECK_EXISTING_EFFECT
from .web_names import OFFER_SEARCHES, WEB_ACTIONS

CARD_GUIDE = ("<harness_note>Use find_tools for clickable cards. Try a named site first and say if unreadable. "
              "Search for products in requested or local stores, then read_offers on the pages. "
              "Flights and hotels: search_flights (Kiwi.com), search_hotels (trivago), other sites, cars and events: show_trip. "
              "Places and deliveries: show_items. Pictures cannot be clicked.</harness_note>")
CARD_SOURCES = {*OFFER_SEARCHES, "read_offers", "weather", "finance_card", "stock_quote", "sports_scores", "show_items", "show_trip"}
COMMANDS = frozenset({"vm_exec", "local_exec"})
NEVER_RAN = frozenset({"exit 126", "exit 127"})
FAILURE_TOLERANT = COMMANDS | {"web_read", "read_offers"}
READ_ONLY = frozenset({
    *WEB_ACTIONS, "read_attachment", "weather", "map", "stock_quote", "finance_card", "sports_scores", "show_items", "show_trip", "local_time", "memory_read", "history_search",
    "session_search", "session_read", "skill_read", "self_check", "raphael_help", "find_tools",
    "get_guide", "get_desktop_state", "get_window_state", "get_cursor_position", "list_apps", "list_windows",
    "clipboard_read", "verify_state", "get_browser_state", "read_file", "glob", "grep",
})
THROTTLED = frozenset({"rate_limit", "rate_limited", "overloaded"})
WAITED_OUT = THROTTLED | TRANSIENT
NOT_MADE = frozenset({"computer_busy"})

NOTE_AT = 3
CYCLE_PERIODS = range(2, 5)
POLL_STOP_AT = 120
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
REFUSED_AGAIN = (
    "<harness_note>{count} calls in a row to {tool} were refused for the same reason and not made. Do not send it "
    "again like this: do what the refusal says, use a tool you are offered, or go on with what you have.</harness_note>"
)
POLLING = (
    "<harness_note>{count} reads in a row, the last with {tool}, found the job unchanged: it still runs or said nothing new. "
    "Each read costs a step. Go on with other work, or wait longer before the next read, such as with a sleep command. "
    "Do not start the same command again.</harness_note>"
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

_RESULT = r'^\s*\{\s*(?:"content":\s*"\s*\{(?:\s|\\n)*)?'
_EXIT_CODE = re.compile(_RESULT + r'\\?"exit_code\\?":\s*(-?\d+)')
_RUNNING = re.compile(_RESULT + r'\\?"job_id\\?":\s*\\?"\w+\\?",\s*\\?"state\\?":\s*\\?"running\b')
_JOB_FILE = re.compile(r"\.raphael-jobs/[0-9a-f]+\.(?:log|exit)\b")
_SLEEP = re.compile(r"\s*(?:start-)?sleep(?:[ \t]+-?\w[\w.]*)*\s*", re.IGNORECASE)
_QUIET = re.compile(r"\d*>(?:&\d|\s*/dev/null)(?=[\s;&|]|\Z)")
_WRITES = re.compile(r"[>`()]")
_SHELL_WORDS = frozenset(("if", "then", "else", "elif", "fi", "until", "while", "do", "done", "!", "{", "}"))
_READERS = frozenset(("cat", "tail", "head", "grep", "wc", "ls", "stat", "test", "[", "[[", "echo", "printf", "sleep", "for", "true"))
POLL, WAIT = "poll", "wait"


@dataclass(frozen=True)
class Verdict:
    note: str = ""
    halt: bool = False
    repeated: bool = False


def _base(name: str) -> str:
    return name.rsplit("__", 1)[-1]


def _digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8", "surrogatepass")).hexdigest()


def exit_code(content: str) -> int | None:
    found = _EXIT_CODE.match(content)
    return int(found.group(1)) if found else None


def command_failure(name: str, content: str | None, arguments=None) -> str:
    code = exit_code(content or "") if _base(name) in COMMANDS else None
    return f"exit {code}" if code and not reads_job(name, arguments) else ""


def failed(name: str, outcome, arguments=None) -> bool:
    return not outcome.ok or bool(command_failure(name, outcome.content, arguments))


def _only_reads(command: str) -> bool:
    command = _QUIET.sub(" ", command)
    if _WRITES.search(command):
        return False
    for part in re.split(r"[;&|\n]+", command):
        words = [word for word in part.split() if word not in _SHELL_WORDS]
        if words and words[0] not in _READERS:
            return False
    return True


def reads_job(name: str, arguments) -> bool:
    if not isinstance(arguments, dict) or not _JOB_FILE.search(canonical(arguments)):
        return False
    return _base(name) in READ_ONLY or _base(name) in COMMANDS and _only_reads(str(arguments.get("command")))


def _pace(name: str, arguments, outcome) -> str:
    base = _base(name)
    if not outcome.ok or not isinstance(arguments, dict):
        return ""
    if _RUNNING.match(outcome.content or "") if base == "local_job" else reads_job(name, arguments):
        return POLL
    return WAIT if base in COMMANDS and _SLEEP.fullmatch(str(arguments.get("command"))) else ""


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


class _Track:
    def __init__(self, size: int) -> None:
        self._history: deque[tuple] = deque(maxlen=size)
        self._run = self.noted = 0

    def clear(self) -> None:
        self._history.clear()
        self._run = self.noted = 0

    def add(self, key: tuple) -> tuple[int, int]:
        self._run = self._run + 1 if self._history and key == self._history[-1] else 1
        self._history.append(key)
        return (1, self._run) if self._run >= NOTE_AT else self._cycle() or (1, 1)

    def paces(self, period: int) -> set[str]:
        return {pace for *_, pace in list(self._history)[-period:]}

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


class ToolGuardrails:
    def __init__(self, *, hard_stop: bool = False, escalates: bool = False) -> None:
        self._cards_known = False
        self._hard = hard_stop
        self._escalates = escalates
        self._exact: dict[tuple[str, str], int] = {}
        self._changed: dict[tuple[str, str], bool] = {}
        self._same: dict[str, int] = {}
        self._calls = _Track(HISTORY)
        self._reads = _Track(POLL_STOP_AT * CYCLE_PERIODS[-1])
        self._streak: list[str] = []

    def restart(self) -> None:
        self._calls.clear()
        self._reads.clear()

    def after_call(self, name: str, arguments, outcome) -> Verdict:
        if outcome.kind in NOT_MADE or outcome.result_class in CHECK_EXISTING_EFFECT:
            return Verdict()
        call = (name, _digest(canonical(arguments)))
        notes: list[str] = []
        if name in CARD_SOURCES:
            self._cards_known = True
        elif name in ("web_search", "web_read") and outcome.ok and not self._cards_known:
            self._cards_known = True
            notes.append(CARD_GUIDE)
        pace, halt = _pace(name, arguments, outcome), False
        if pace != POLL:
            bad = failed(name, outcome, arguments)
            halt = self._failures(name, call, bad, outcome.kind in THROTTLED, notes)
            self._across(name, bad, notes)
        repeated = outcome.kind not in WAITED_OUT and self._repeats(
            name, call, None if outcome.blocks else outcome.content or "", notes, pace=pace)
        return Verdict("\n\n".join(notes), (halt or repeated) and self._hard, repeated)

    def after_refusal(self, name: str, refusal: str) -> Verdict:
        notes: list[str] = []
        repeated = self._repeats(name, (name, ""), refusal, notes, note=REFUSED_AGAIN)
        return Verdict("\n\n".join(notes), repeated and self._hard, repeated)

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

    def _repeats(self, name: str, call, result: str | None, notes: list[str], *, note: str = IDENTICAL, pace: str = "") -> bool:
        if result is None:
            self.restart()
            return False
        key = (call, _digest(result), pace)
        if not pace:
            self._reads.clear()
        waited = pace == POLL and self._counted(self._reads, key, name, notes, POLLING, POLLING, POLL_STOP_AT)
        return self._counted(self._calls, key, name, notes, note, CYCLE, REPEAT_STOP_AT) or waited

    def _counted(self, track: _Track, key: tuple, name: str, notes: list[str], note: str, cycle: str, stop_at: int) -> bool:
        period, laps = track.add(key)
        if laps < NOTE_AT or track is self._calls and POLL in (paces := track.paces(period)) and "" not in paces:
            track.noted = 0
            return False
        if not self._escalates or track.noted != period:
            notes.append((note if period == 1 else cycle).format(count=laps, laps=laps, period=period, tool=name))
        track.noted = period
        return laps >= stop_at
