"""The memory of Raphael and of the members of the owner's team as one service: the living files
(`store`), each conversation's summary (`conversation`), the reflection pass and the consolidation
(`reflection`), the tools the assistants reach them by, and the RPC methods of the settings page and
of a member's 記憶 tab.

Every assistant, Raphael (0) too, has its own `bots/<id>/MEMORY.md` and `bots/<id>/SOUL.md`; the owner's
profile is one file every assistant reads and writes, `shared/USER.md`. In the pane they are 「<name> 的記憶」
and 「共同記憶」. A turn reads both at its start in a form that does not change while it runs
(`snapshot`); the tools read and write the live file. A member never reads another's MEMORY.md; `ask_member`
returns what the asked member chooses to answer. A room's turn, and work a colleague handed over, read
USER.md alone.

A model chooses the file (`target`), and the host checks that choice for USER.md. An entry goes there from a
private turn only when it is about who the owner is, not about a conversation, a plan or a task
(`reflection.about_the_owner`), and the owner did not ask to keep it from the others (`keeps_private`); any
other goes to the member's own file, and the model is told so. An owner's request to tell everyone
(`explicitly_shared`) and a room's turn write there whatever it is about. Every entry that reaches USER.md
through a member ends with whom the owner told it to and when, stamped here.

The RPC methods (the main window only; the shell checks their params before they come here). Each takes
`space` ("own", the default, or "shared") and `member_id` (whose own: 0, Raphael, by default):

- `memory.get {space?, member_id?}` -> the document: `{text, revision, chars, entries, limit, summary:
  {text, updated_at_ms} | null}` (the summary is the member's conversation's; none for the shared space)
- `memory.update {text, revision, space?, member_id?}` -> the document as it is now. The owner's edit of the
  whole file: `revision` is the copy it was made from, and an edit from an old copy is refused ("changed"),
  since a member may have written meanwhile. What the edit adds passes the scan.
- `memory.clear {space?, member_id?}` -> `{cleared}`: the file is emptied (its journal keeps what it held)
- `memory.summary_clear {member_id?}` -> `{cleared}`: the conversation's summary is forgotten

The tools of the assistant are in `growth`; `history_search` only reads (T0). Outside claims go in
marked (`store.UNCONFIRMED`), while verified restatements of the current owner's request stay trusted.

The reflection pass runs in the background on each member's selected brain (including CLI), for each
assistant over its own turns (a watermark each): after REFLECT_AFTER_TURNS answered turns it has not
read, or once the conversation has been quiet for QUIET_S with any such turn, and once soon after
the app starts when one is waiting. The consolidation runs with it for a file past `reflection.FULL_FROM` of
its limit, once a day. A timer that finds nothing due yet, and every pass when it ends, arms the timer
again for the next time something will be (the quiet time, an increasing pause after a failure, the
day), so nothing waits for the owner's next turn. Both need the key and room under the month's limit,
and both are written to the spend with the purpose "memory".

Nothing here logs a memory, a question or an answer.
"""

import asyncio
import logging
import re
import shutil
import sqlite3
import time
from collections.abc import Callable, Sequence
from dataclasses import asdict, dataclass
from datetime import date, datetime, tzinfo
from pathlib import Path

from ..agent.history import AgentHistory, Turn, is_unfinished
from ..agent.attribution import labelled_lines, turn_speakers, unfinished_note
from ..agent.ledger import Ledger
from ..agent.speaker import RAPHAEL_NAMES
from ..agent.tools import ToolResult
from ..brain.providers.base import ModelProvider
from ..brain.providers.registry import ProviderRouter, for_purpose
from ..brain.secrets import KeyStore
from ..brain.settings import SettingsStore, api_model
from ..brain.spend import SpendTracker
from ..clock import wall_clock_ms
from ..conversation_language import chat_language
from ..protocol import invalid_params
from ..router import Router as RpcRouter
from . import legacy
from .conversation import SUMMARY_PURPOSE, Conversation
from .reflection import FULL_FROM, MAX_TURNS, Applied, Edit, Reflector, about_the_owner
from .store import ENTRY_DELIMITER, UNCONFIRMED, MemoryFile, MemorySnapshot, is_unconfirmed, owner_stated, relation, told_stamp
from .growth import Growth

logger = logging.getLogger(__name__)

PURPOSE = SUMMARY_PURPOSE  # "memory", in the spend
QUIET_S = 25 * 60.0
REFLECT_AFTER_TURNS = 6
CONSOLIDATE_EVERY_MS = 86_400_000
PRUNE_JOURNALS_EVERY_MS = 86_400_000
# How long after the app starts the memory looks for turns it has not read.
START_DELAY_S = 60.0
# A pass that failed is not tried again for this long.
RETRY_S = 15 * 60.0
_REFLECTED = "reflected_through"
_CONSOLIDATED = "consolidated_at_ms"
_JOURNALS_PRUNED = "journals_pruned_at_ms"
# What a search gives of a turn, in characters, at most.
SNIPPET_CHARS = 150
SPACES = ("shared", "own")
# The longest document the owner's edit may be (the shell's limit too).
MAX_DOCUMENT_CHARS = 64_000


def explicitly_shared(text: str) -> bool:
    """Sharing is an owner's explicit instruction, never a model-selected space."""
    if re.search(r"不要|別|不能|不准|不可以|禁止|\b(?:don't|do not|never)\b|共有しない|伝えない", text, re.I):
        return False
    return bool(re.search(r"告訴大家|告诉大家|分享給(?:大家|所有)|分享给(?:大家|所有)|全團隊都要知道|全团队都要知道|共同記憶|共同记忆|\b(?:tell|share (?:this |it )?with) (?:everyone|all members|the team)\b|全員に(?:共有|伝え)", text, re.I))


def keeps_private(text: str) -> bool:
    """Whether the owner's words ask to keep something from the others."""
    return bool(re.search(
        r"(?:不要|別|不能|不准|不可以|禁止|先不要)[^。！？\n]{0,10}(?:告訴|跟|讓|分享|說給|傳給|透露)[^。！？\n]{0,10}(?:其他|大家|別人|他們|所有人|全部)|"
        r"(?:只|僅)(?:跟|告訴|讓)你|私下|保密|"
        r"\b(?:don't|do not|never)\b[^.!?\n]{0,24}\b(?:tell|share|mention)\b|\b(?:between us|keep (?:this|it) (?:private|secret|to yourself))\b|"
        r"共有しない|伝えない|内緒|秘密にして", text or "", re.I))


def _snippet(text: str, words: Sequence[str], *, preserve_label: bool = False) -> str:
    """`text` cut to SNIPPET_CHARS around the first of `words` it holds."""
    text = "\n".join(" ".join(line.split()) for line in (text or "").splitlines())
    if len(text) <= SNIPPET_CHARS:
        return text
    folded = text.casefold()
    at = min((folded.find(w) for w in words if w and folded.find(w) >= 0), default=0)
    start = max(0, at - SNIPPET_CHARS // 3)
    prefix = ""
    if preserve_label and start:
        line_start = text.rfind("\n", 0, start) + 1
        line_end = text.find("\n", line_start)
        if line_end < 0:
            line_end = len(text)
        colon = text.find(": ", line_start)
        # Exchanges already carry explicit line labels. Keep the label of the first
        # excerpted line even when the matching words are deep inside its content.
        if line_start <= colon < min(line_start + 80, line_end):
            if start <= colon + 2:
                start = line_start
            else:
                prefix = text[line_start:colon + 2]
    cut = text[start : start + SNIPPET_CHARS]
    return prefix + ("…" if start else "") + cut + ("…" if start + SNIPPET_CHARS < len(text) else "")


def _speaker_snippet(speaker: str, text: str, words: Sequence[str], *, exchange: bool = False) -> str:
    """Truncate content before adding labels so the snippet cannot cut its speaker away."""
    return labelled_lines(speaker, _snippet(text, words, preserve_label=exchange))


def _watermark(member_id: int) -> str:
    """The name of the state that says up to which turn the reflection pass of `member_id` read."""
    return _REFLECTED if member_id == 0 else f"{_REFLECTED}:{int(member_id)}"


class MemoryService(Growth):
    """The memory. `conn` is the open database (used on the event loop only), `root` the memory
    folder, `client` the OpenRouter client, `keys` where the key lives. `now_ms` is the wall clock,
    `tz` the time zone of the spend's months, `clock` a monotonic clock in seconds and `now` the
    local time. `quiet_s` and `start_delay_s` are for the tests."""

    def __init__(
        self,
        conn: sqlite3.Connection,
        root: Path,
        client: ModelProvider,
        keys: KeyStore,
        *,
        now_ms: Callable[[], int] = wall_clock_ms,
        tz: tzinfo | None = None,
        clock: Callable[[], float] = time.monotonic,
        now: Callable[[], datetime] | None = None,
        quiet_s: float = QUIET_S,
        start_delay_s: float = START_DELAY_S,
        notify: Callable[[str, dict], None] | None = None,
        event_index=None,
    ) -> None:
        self.skill_review = None
        self._notify = notify
        self._conn = conn
        self._keys = keys
        self._now_ms = now_ms
        self._clock = clock
        self._quiet_s = quiet_s
        self._start_delay_s = start_delay_s
        self._client = for_purpose(client, "memory")
        self._base_client = client
        self._cli_brains = None
        self._now = now
        from ..bots.homes import BotHomes
        self.homes = BotHomes(root.parent)
        self.homes.migrate(root)
        legacy.migrate(self.homes, told_name=self._told_name)
        import threading
        self._owner_thread = threading.get_ident()
        self.shared = MemoryFile(self.homes, None, on_change=lambda: self._changed(0, "shared"), conn=conn, now_ms=now_ms, owner_thread=self._owner_thread)
        self._files: dict[int, MemoryFile] = {}
        self._history = AgentHistory(conn, now_ms, event_index=event_index)
        self._settings = SettingsStore(conn)
        self._spend = SpendTracker(conn, now_ms, tz)
        self.conversation = Conversation(
            conn, client, now_ms=now_ms, clock=clock, reflected_through=self.reflected_through,
            on_change=lambda: self._changed(0),
        )
        # The members' conversations, made when first needed.
        self._conversations: dict[int, Conversation] = {}
        # Whether a member is there: the app sets it to the members' own answer, so that the RPC
        # methods make no folder for an id that is nobody's. Until then any id goes.
        self.member_exists: Callable[[int], bool] = lambda member_id: True
        self._timer: asyncio.TimerHandle | None = None
        self._journal_task: asyncio.Task[None] | None = None
        self._running: asyncio.Task[None] | None = None
        self._failed_at: float | None = None
        self._failure_count = self._state("background_failures")
        self._other_failures_at: dict[int | None, float] = {}
        self._sync_log_index()
        # How many times the conversation was cleared: a pass that began at another count is stale.
        self._turn_clears = 0

    def _changed(self, member_id: int, space: str = "own") -> None:
        """Only the affected space and owner leave the core, never a note's contents."""
        if self._notify is not None:
            self._notify("memory.changed", {"member_id": member_id, "space": space})

    def register(self, router: RpcRouter) -> None:
        methods = {
            "memory.get": self._get,
            "memory.update": self._update,
            "memory.clear": self._clear,
            "memory.summary_clear": self._summary_clear,
        }
        for method, handler in methods.items():
            router.register(method, handler)

    # --- the state ---------------------------------------------------------------------------------

    def _sync_log_index(self):
        """Backfill existing logs once at startup; normal appends update the same index directly."""
        from .recall_index import write_document
        for folder in self.homes.safe(self.homes.root / 'bots').glob('*'):
            if not folder.name.isascii() or not folder.name.isdigit():
                continue
            member_id = int(folder.name)
            try:
                log_dir = self.homes.safe(folder / "memory/log")
            except (OSError, ValueError):
                continue
            for path in log_dir.glob("????-??-??.md"):
                relative = "memory/log/" + path.name
                try:
                    safe = self.homes.path(member_id, relative)
                    body = safe.read_text(encoding="utf-8")
                    updated = int(safe.stat().st_mtime * 1000)
                except (OSError, ValueError) as exc:
                    logger.warning("Skipped unreadable memory log: %s", type(exc).__name__)
                    continue
                write_document(self._conn, "log", relative, member_id, body, updated)

    def _state(self, key: str) -> int:
        try:
            row = self._conn.execute("SELECT value FROM memory_state WHERE key = ?", (key,)).fetchone()
        except sqlite3.Error:
            return 0
        return 0 if row is None else int(row[0])

    def _set_state(self, key: str, value: int) -> None:
        with self._conn:
            self._conn.execute(
                "INSERT INTO memory_state (key, value) VALUES (?, ?)"
                " ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, value),
            )

    def reflected_through(self, member_id: int = 0) -> int:
        """The last turn of the thread of `member_id` its reflection pass has read (0: none)."""
        return self._state(_watermark(member_id))

    # --- the spaces --------------------------------------------------------------------------------

    def own(self, member_id: int) -> MemoryFile:
        """The MEMORY.md of `member_id`."""
        memory = self._files.get(member_id)
        if memory is None:
            memory = MemoryFile(self.homes, member_id, on_change=lambda: self._changed(member_id), conn=self._conn, now_ms=self._now_ms, owner_thread=self._owner_thread)
            self._files[member_id] = memory
        return memory

    def space(self, space: str, member_id: int = 0) -> MemoryFile:
        """The file `space` names: the shared one, or the own of `member_id`."""
        return self.shared if space == "shared" else self.own(member_id)

    def conversation_for(self, member_id: int) -> Conversation:
        """The conversation of `member_id`: Raphael's for 0."""
        if member_id == 0:
            return self.conversation
        conversation = self._conversations.get(member_id)
        if conversation is None:
            conversation = Conversation(
                self._conn,
                self._client,
                now_ms=self._now_ms,
                clock=self._clock,
                reflected_through=lambda: self.reflected_through(member_id),
                member_id=member_id,
                on_change=lambda: self._changed(member_id),
            )
            self._conversations[member_id] = conversation
        return conversation

    def member_conversations(self) -> list[int]:
        """The members whose conversation has been read since the core started."""
        return list(self._conversations)

    def reader_for(self, member_id: int) -> "MemberMemory":
        """What a background task of `member_id` may do with the memory: read and search."""
        return MemberMemory(self, member_id)

    def _members(self) -> list[int]:
        """The ids of the members of the team (Raphael not among them)."""
        try:
            return [int(row[0]) for row in self._conn.execute("SELECT id FROM members ORDER BY id")]
        except sqlite3.Error:
            return []

    def _agents(self) -> list[int]:
        return [0, *self._members()]

    def _name_of(self, member_id: int) -> str:
        """What the reflection pass calls the assistant: Raphael, or the member by its name."""
        if member_id == 0:
            return "Raphael"
        try:
            row = self._conn.execute("SELECT name FROM members WHERE id = ?", (member_id,)).fetchone()
        except sqlite3.Error:
            row = None
        return "the assistant" if row is None else str(row[0])

    def _told_name(self, member_id: int, language: str = "zh-TW") -> str:
        """Whom a shared entry was told to, as the owner knows them: Raphael by its name in `language`, the language
        of the conversation the entry came from (`_written_in`). The files are what every model reads, so the interface
        language never picks it."""
        return RAPHAEL_NAMES.get(language, RAPHAEL_NAMES["zh-TW"]) if member_id == 0 else self._name_of(member_id)

    def _today(self) -> date:
        return (self._now() if self._now is not None else datetime.now().astimezone()).date()

    def _mark(self, language: str = "zh-TW") -> str:
        """The mark of an entry nobody confirmed, in `language` (`_written_in`), never the interface's."""
        return UNCONFIRMED.get(language, UNCONFIRMED["en"])

    @staticmethod
    def _written_in(*texts: str) -> str:
        """The language of what the host writes beside an entry: the owner's words, else the entry's own."""
        return chat_language(*texts, default="zh-TW")

    async def forget_member(self, member_id: int) -> None:
        """A member was deleted: its own memory folder goes, with its conversation's summary and
        its reflection's watermark. What it wrote to the shared memory stays: it is the owner's."""
        if member_id == 0:
            return
        conversation = self._conversations.pop(member_id, None)
        if conversation is not None:
            await conversation.aclose()
        self._files.pop(member_id, None)
        try:
            with self._conn:
                self._conn.execute(
                    "DELETE FROM conversation_summaries WHERE member_id = ?", (member_id,)
                )
                self._conn.execute(
                    "DELETE FROM memory_state WHERE key IN (?, ?)", (_watermark(member_id), self._failure_key(member_id))
                )
                self._conn.execute("DELETE FROM memory_search_documents WHERE kind='log' AND member_id=?", (member_id,))
                self._conn.execute("DELETE FROM memory_entry_metadata WHERE scope=?", (f'member:{member_id}',))
        except sqlite3.Error as exc:
            logger.warning("Could not delete a member's summary: %s", type(exc).__name__)
        self._other_failures_at.pop(member_id, None)
        for folder in (self.homes.home(member_id), self.homes.state(member_id)):
            try:
                self.homes.safe(folder)
                await asyncio.to_thread(shutil.rmtree, folder, ignore_errors=False)
            except FileNotFoundError:
                pass
            except (OSError, ValueError) as exc:
                logger.warning("Could not delete a member's memory: %s", type(exc).__name__)
        self._changed(member_id)

    # --- for the assistant -------------------------------------------------------------------------

    def snapshot(self, member_id: int | None = 0) -> MemorySnapshot:
        """The memory as a turn of `member_id` reads it, at the turn's start: USER.md and its own file;
        USER.md alone without a member (`SharedMemory`). It is text, so nothing the turn writes changes it,
        and the next turn reads what the files say then. A new turn may try a failed edit again."""
        return self._snapshot_text(*self._snapshot_inputs(member_id))

    async def snapshot_async(self, member_id: int | None = 0) -> MemorySnapshot:
        # Capture entries and recall metadata on their SQLite connection's thread.
        return await asyncio.to_thread(self._snapshot_text, *self._snapshot_inputs(member_id))

    def _snapshot_inputs(self, member_id):
        shared_entries = self.shared.entries()
        self.shared.metadata.recalled(shared_entries)
        self.shared.reset_failures()
        own = None if member_id is None else self.own(member_id)
        own_entries = own.entries() if own is not None else []
        if own is not None:
            own.metadata.recalled(own_entries)
            own.reset_failures()
        return shared_entries, own, own_entries

    def _snapshot_text(self, shared_entries, own, own_entries):
        def usage(memory, entries):
            return memory._usage(len(ENTRY_DELIMITER.join(entries)))

        return MemorySnapshot(shared=self.shared._prompt_text(shared_entries),
                              own=own._prompt_text(own_entries) if own is not None else None,
                              shared_usage=usage(self.shared, shared_entries),
                              own_usage=usage(own, own_entries) if own is not None else "")

    def shared_reader(self) -> "SharedMemory":
        """What a room's turn or work a colleague handed over may do with the memory."""
        return SharedMemory(self)

    def edit_memory(self, member_id: int, target: str, operations: Sequence, *, untrusted: bool = False, share: bool = False,
                    private_request: bool = False, unattended: bool = False, owner_text: str = "") -> dict:
        """Apply a model's edits to the file `target` names, with the checks of the module for USER.md.
        The result is what the model is told."""
        own = self.own(member_id)
        added = lambda op: isinstance(op, dict) and op.get("action") == "add"  # noqa: E731
        content = lambda op: str(op.get("content") or "")  # noqa: E731
        # What the host writes beside an entry is in the language of the owner's words, else of the entries.
        written_in = self._written_in(owner_text, " ".join(content(op) for op in operations if isinstance(op, dict)))
        mark = self._mark(written_in) if untrusted else ""
        if private_request or keeps_private(owner_text):
            return own.apply(operations, mark=mark, unattended=unattended, owner_text=owner_text,
                             shared_sources=self.shared.entries())
        # What came from outside stays with the member that read it, unless the owner asked to tell everyone.
        if target != "user" or (untrusted and not share):
            # One fact keeps one line across the two files too.
            said = self.shared.entries()
            fresh = [op for op in operations if not (added(op) and any(relation(content(op), entry) in ("same", "inside") for entry in said))]
            if operations and not fresh:
                return {"success": True, "done": True, "target": "user", "changed": False, "usage": self.shared.usage(), "entry_count": len(said),
                        "message": "USER.md already says this, so nothing was added.", "note": "This update is complete: do not repeat it."}
            return own.apply(fresh, mark=mark, unattended=unattended, owner_text=owner_text)
        told = told_stamp(self._told_name(member_id, written_in), self._today().isoformat())
        kept = [] if share else [op for op in operations if added(op) and not about_the_owner(content(op))]
        rest = [op for op in operations if not any(op is item for item in kept)]
        if kept and rest:
            return {"success": False, "kind": "mixed_targets",
                    "error": "This batch needs two files. Submit separate private and shared batches."}
        if kept:
            result = own.apply(kept, mark=mark, unattended=unattended, owner_text=owner_text)
            if result["success"]:
                result["message"] = ("Kept in your own MEMORY.md, not USER.md: it is about this conversation or a plan, or "
                                     "the owner wants it kept from the others.")
            return result
        pending = [entry for entry in own.entries() if is_unconfirmed(entry)]
        rest = [{**op, "content": self._mark(written_in) + content(op)} if added(op) and not owner_stated(content(op), owner_text)
                and any(relation(content(op), entry) in ("same", "inside", "wider", "near") for entry in pending) else op for op in rest]
        result = self.shared.apply(rest, mark=mark, told=told, unattended=unattended, owner_text=owner_text)
        if result["success"]:
            own.drop_said([content(op) for op in rest if added(op)])
        return result

    def apply_edits(self, edits: Sequence[Edit], member_id: int = 0, *, untrusted: bool = False, share: bool = False,
                    private_request: bool = False, unattended: bool = False, owner_text: str = "") -> Applied:
        """What came of the edits of a reply or a pass, each file by itself."""
        applied = Applied()
        private_request = private_request or keeps_private(owner_text)
        for target in (("memory",) if private_request else ("memory", "user")):
            batch = edits if private_request else [edit for edit in edits if edit.target == target]
            if not batch:
                continue
            result = self.edit_memory(member_id, target, [asdict(edit) for edit in batch], untrusted=untrusted, share=share,
                                      private_request=private_request, unattended=unattended, owner_text=owner_text)
            applied.record(result, batch, result.get("target", target))
        return applied

    def forget_member_turns(self, member_id: int) -> None:
        """Invalidate in-flight reflection while preserving every member's notes."""
        self._turn_clears += 1
        with self._conn:
            self._conn.execute("DELETE FROM memory_state WHERE key = ?", (_watermark(member_id),))

    def forget_turns(self) -> None:
        """The conversations were cleared: every reflection pass starts again from the first turn
        (the ids of the turns start again too). A pass that waits for the model meanwhile read
        turns that are gone: it applies nothing and leaves the watermark at 0."""
        self._turn_clears += 1
        with self._conn:
            self._conn.execute(
                "DELETE FROM memory_state WHERE key = ? OR key LIKE ? OR key LIKE 'skills:%:through'",
                (_REFLECTED, f"{_REFLECTED}:%"),
            )

    async def search_async(self, query: str, **options) -> ToolResult:
        try:
            await self._history.wait_for_event_index()
        except sqlite3.Error as exc:
            logger.warning("Could not prepare the conversation index: %s", type(exc).__name__)
            return ToolResult("history_search", False, None, "error")
        return self.search(query, **options)

    def search(
        self,
        query: str,
        *,
        limit: int = 5,
        exclude: Sequence[int] = (),
        member_id: int = 0,
        conversation_id: int | None = None,
    ) -> ToolResult:
        """`history_search`: the past turns of the thread of `member_id` (and of no other) that
        hold the words of `query`, best first, each as its date, the question and the answer, cut
        short. No model call. The turns of `exclude` (the ones in the context already) are left out
        by the search itself, before its limit. A result that holds a run on the owner's desktop
        (`operate`), an exchange with another member or a routine's run is untrusted: the answer
        there tells what the screen showed, or what a member or a service said, so the reply that
        reads it writes no note."""
        try:
            turns = self._history.search(query, limit=limit, exclude=exclude, member_id=member_id, conversation_id=conversation_id)
        except sqlite3.Error as exc:
            logger.warning("Could not search the conversation: %s", type(exc).__name__)
            return ToolResult("history_search", False, None, "error")
        words = [w.casefold() for w in query.split()]
        found = []
        screen = False
        from .growth import tainted_turn
        steps = self._history.steps([turn.id for turn in turns if turn.id is not None])
        for turn in turns:
            screen = screen or turn.route in ("operate", "exchange", "routine") or tainted_turn(turn, steps.get(turn.id, ()))
            when = datetime.fromtimestamp(turn.created_at_ms / 1000).strftime("%Y-%m-%d %H:%M")
            answer = (unfinished_note(turn) if is_unfinished(turn)
                      else turn.detail if turn.detail and len(turn.detail) > len(turn.text) else turn.text)
            question_label, answer_label = turn_speakers(turn)
            found.append(
                {
                    "turn": turn.id,
                    "when": when,
                    "question": _speaker_snippet(question_label, turn.question, words, exchange=turn.route == "exchange"),
                    "answer": _speaker_snippet(answer_label, answer or turn.prefix, words, exchange=turn.route == "exchange"),
                }
            )
            if len(found) >= limit:
                break
        return ToolResult("history_search", True, {"turns": found}, untrusted=screen)

    # --- the background ----------------------------------------------------------------------------

    def _model(self, member_id: int = 0) -> str:
        row = self._conn.execute("SELECT model FROM members WHERE id=?", (member_id,)).fetchone() if member_id else None
        return (row[0] if row and row[0] else self._settings.get("agent_model"))

    def _brain(self, member_id):
        from .brain import MemoryBrain
        return MemoryBrain(self, member_id)

    def summary_model(self, member_model):
        """Use the owner's auxiliary choice, or explicitly retain the member's own brain."""
        quick = self._settings.get("quick_model")
        reason = "not_configured"
        if quick:
            from ..agent.cli.discovery import brain_ref
            try:
                ref = brain_ref(quick)
                usable = (self._cli_brains is not None and self._cli_brains.available(ref[0])) if ref else (
                    self._base_client.available(quick) if isinstance(self._base_client, ProviderRouter) else self._keys.filled())
                if usable:
                    return quick
                reason = "unavailable"
            except Exception as error:
                reason = type(error).__name__
        logger.info("Memory summariser retains member brain: quick_model %s", reason)
        return member_model

    def configure_conversation(self, conversation):
        conversation.threshold_cap = self._settings.get("memory_threshold_tokens_cap")
        conversation.summary_model = self.summary_model
        from ..brain.windows import window_of
        conversation.summary_window = window_of

    def may_spend(self, member_id: int = 0) -> bool:
        """Whether a call of the memory's own may be made: there is a key."""
        try:
            from ..agent.cli.discovery import brain_ref
            reference = brain_ref(self._model(member_id))
            if reference:
                return self._cli_brains is not None and self._cli_brains.available(reference[0])
            if isinstance(self._client, ProviderRouter):
                return self._client.available(self._model(member_id))
            return self._keys.filled()
        except Exception as exc:  # the key store's message could hold the key
            logger.warning("The memory could not check the key or the limit: %s", type(exc).__name__)
            return False

    def ledger(self) -> Ledger:
        return Ledger(self._spend, PURPOSE)

    def after_turn(self, member_id: int = 0) -> None:
        """A turn was written in the thread of `member_id`: fold its conversation if it is time,
        and run the reflection pass now if enough turns wait for one, or once the conversation has
        been quiet for a while."""
        if self.may_spend(member_id) or self.summary_model(self._model(member_id)) != self._model(member_id):
            conversation = self.conversation_for(member_id)
            self.configure_conversation(conversation)
            conversation._client = self._brain(member_id)
            conversation.schedule_fold(self._model(member_id), self.ledger)
        skill_due = self.skill_review is not None and self.skill_review.due()
        if skill_due or self._waiting(limit=REFLECT_AFTER_TURNS, member_id=member_id) >= REFLECT_AFTER_TURNS:
            self._spawn()
        else:
            self._arm(self._quiet_s, keep_earlier=True)

    def start(self) -> None:
        """The app is up: check unread turns and old journal revisions after the startup delay."""
        self._arm(self._start_delay_s)
        if self._journal_task is None:
            self._journal_task = asyncio.create_task(self._prune_journals_daily())

    async def _prune_journals_daily(self) -> None:
        from ..bots.homes import JOURNAL_KEEP_S

        await asyncio.sleep(self._start_delay_s)
        while True:
            now_ms = self._now_ms()
            delay_ms = self._state(_JOURNALS_PRUNED) + PRUNE_JOURNALS_EVERY_MS - now_ms
            if delay_ms > 0:
                await asyncio.sleep(delay_ms / 1000)
                continue
            try:
                pruned = await asyncio.to_thread(self.homes.prune_journals, now_ms / 1000)
                self._set_state(_JOURNALS_PRUNED, self._now_ms())
                if pruned:
                    logger.info("Removed %d memory revisions older than %d days", pruned, JOURNAL_KEEP_S // 86_400)
            except (OSError, ValueError, sqlite3.Error) as error:
                logger.warning("Memory revisions were not trimmed (%s)", type(error).__name__)
                await asyncio.sleep(RETRY_S)

    def _arm(self, delay_s: float, *, keep_earlier: bool = False) -> None:
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        if self._timer is not None:
            if keep_earlier and self._timer.when() <= loop.time() + delay_s + 1.0:
                return
            self._timer.cancel()
        self._timer = loop.call_later(delay_s + 1.0, self._tick)

    def _tick(self) -> None:
        """The timer fired: run what is due, or arm the timer for when something will be. Without
        the second, a turn that waits at startup but is not quiet yet, or a pass that failed, would
        wait for the owner's next turn, however long that is."""
        self._timer = None
        self._spawn()

    def _arm_next(self) -> None:
        """Arm the timer for the next time something is due (`_next_due_s`), if anything ever is."""
        delay = self._next_due_s()
        if delay is not None:
            self._arm(delay)

    def _next_due_s(self) -> float | None:
        """The earliest reflection, skill review or consolidation that can run."""
        delays = [delay for member_id in self._agents() if (delay := self._reflection_delay_s(member_id)) is not None]
        if self.skill_review is not None:
            if self.skill_review.due():
                delays.append(0.0)
            retry = getattr(self.skill_review, "retry_delay_s", lambda: None)()
            if retry is not None:
                delays.append(retry)
        if (delay := self._consolidation_delay_s()) is not None:
            delays.append(delay)
        return min(delays) if delays else None

    def _last_turn_ms(self, unread: Sequence[Turn], member_id: int = 0) -> int:
        """When the latest turn of the thread was made, whatever its status (its last sound)."""
        latest = self._history.after(0, limit=1, member_id=member_id)
        return latest[-1].created_at_ms if latest else unread[-1].created_at_ms

    def _waiting(self, limit: int = MAX_TURNS, member_id: int = 0) -> int:
        try:
            return len(self._unread(limit, member_id))
        except sqlite3.Error:
            return 0

    def _unread(self, limit: int = MAX_TURNS, member_id: int = 0) -> list[Turn]:
        """The answered turns of the thread of `member_id` its reflection pass has not read, the
        earliest `limit` of them, so a backlog never skips old facts. An exchange with another member and a routine's run are not the
        owner's own words: the pass never reads them."""
        turns = self._history.after(self.reflected_through(member_id), member_id=member_id)
        own = [t for t in turns if t.status == "done" and t.route not in ("exchange", "routine")]
        return own[:limit]

    def _reflection_delay_s(self, member_id: int) -> float | None:
        try:
            unread = self._unread(member_id=member_id)
            if not unread:
                return None
            quiet = 0.0 if len(unread) >= REFLECT_AFTER_TURNS else (
                self._quiet_s - (self._now_ms() - self._last_turn_ms(unread, member_id)) / 1000
            )
        except sqlite3.Error:
            return None
        return max(quiet, self._retry_left(member_id))

    def _due(self, member_id: int) -> bool:
        return self._reflection_delay_s(member_id) == 0.0

    def reflection_due(self) -> bool:
        """Whether a reflection pass should run now: for an assistant, REFLECT_AFTER_TURNS turns
        wait, or one does and its last turn is QUIET_S old."""
        return any(self._due(member_id) for member_id in self._agents())

    def _spaces(self) -> list[tuple[MemoryFile, int]]:
        """Every file there is to consolidate, with the assistant whose brain does it."""
        return [(self.shared, 0), *((self.own(member_id), member_id) for member_id in self._agents())]

    def _filling(self) -> list[tuple[MemoryFile, int]]:
        return [(memory, member_id) for memory, member_id in self._spaces() if memory.fill() >= FULL_FROM
                or memory.stale_entries(self._today(), self._settings.get('memory_max_unused_days'))]

    def consolidation_due(self) -> bool:
        if not self._filling():
            return False
        return self._now_ms() - self._state(_CONSOLIDATED) >= CONSOLIDATE_EVERY_MS

    def _consolidation_delay_s(self) -> float | None:
        filling = self._filling()
        if not filling:
            return None
        daily_ms = self._state(_CONSOLIDATED) + CONSOLIDATE_EVERY_MS - self._now_ms()
        return max(daily_ms / 1000, self._retry_left(None), min(self._retry_left(member_id) for _, member_id in filling))

    def _spawn(self) -> None:
        """Start a pass when any work is due, or keep the earliest timer."""
        if self._running is not None and not self._running.done():
            return
        delay = self._next_due_s()
        if delay != 0.0:
            if delay is not None:
                self._arm(delay)
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        self._running = loop.create_task(self.run_due())

    async def run_due(self) -> None:
        """The reflection passes and the consolidation, whichever are due, one after the other;
        then the timer is armed for whatever is due next (the rest of a long backlog, the pause
        after a failure, the next quiet time or day). Without a key or room under the limit
        nothing runs, and the timer looks again no sooner than RETRY_S."""
        agents = self._agents()
        if not any(self.may_spend(member_id) for member_id in agents) and self._consolidation_delay_s() != 0.0:
            delay = self._next_due_s()
            if delay is not None:
                self._arm(max(delay, RETRY_S))
            return
        failed = False
        for member_id in agents:
            if self._due(member_id) and self.may_spend(member_id):
                try:
                    applied = await self.reflect(member_id)
                    failed |= applied.failed
                except Exception as exc:  # continue with the other members
                    self._record_failure(member_id)
                    failed = True
                    logger.warning("The memory's background pass failed: kind=internal reason=Unexpected %s", type(exc).__name__)
        if not failed:
            try:
                if self.skill_review is not None:
                    await self.skill_review.run_due()
                if self._consolidation_delay_s() == 0.0:
                    await self.consolidate()
            except Exception as exc:
                self._record_failure(None)
                logger.warning("The memory's background pass failed: kind=internal reason=Unexpected %s", type(exc).__name__)
        self._arm_next()

    @staticmethod
    def _failure_key(member_id: int | None) -> str:
        if member_id is None:
            return "background_failures:consolidation"
        return f"background_failures:{member_id}" if member_id else "background_failures"

    @staticmethod
    def _retry_s(failures: int) -> float:
        return min(RETRY_S * 2 ** min(max(0, failures - 1), 5), 6 * 3600.0)

    def _retry_left(self, member_id: int | None) -> float:
        failed_at = self._failed_at if member_id == 0 else self._other_failures_at.get(member_id)
        if failed_at is None:
            return 0.0
        failures = self._failure_count if member_id == 0 else self._state(self._failure_key(member_id))
        return max(0.0, self._retry_s(failures) - (self._clock() - failed_at))

    def _record_failure(self, member_id: int | None = 0) -> None:
        key = self._failure_key(member_id)
        failures = self._state(key) + 1
        self._set_state(key, failures)
        if member_id == 0:
            self._failure_count = failures
            self._failed_at = self._clock()
        else:
            self._other_failures_at[member_id] = self._clock()
        logger.info("Memory retry deferred: failures=%d delay_s=%d", failures, self._retry_s(failures))

    def health(self):
        """Content-free, persisted failure counts for the existing self-check tool."""
        failures = self._conn.execute(
            "SELECT COALESCE(MAX(value),0) FROM memory_state WHERE key='background_failures' OR key GLOB 'background_failures:*'"
        ).fetchone()[0]
        reviews = sum(1 for row in self._conn.execute(
            "SELECT value FROM memory_state WHERE key LIKE 'skills:%:failures'") if int(row[0]) >= 3)
        return {"status": "attention" if failures >= 3 or reviews else "ok",
                "consecutive_failures": failures, "skill_reviews_repeatedly_failed": reviews,
                "retry_delay_s": self._retry_s(failures) if failures else 0}

    def _recovered(self, member_id: int | None = 0) -> None:
        key = self._failure_key(member_id)
        if self._state(key):
            self._set_state(key, 0)
        if member_id == 0:
            self._failure_count = 0
            self._failed_at = None
        else:
            self._other_failures_at.pop(member_id, None)

    async def reflect(self, member_id: int = 0) -> Applied:
        """One reflection pass over the turns of `member_id` it has not read. The watermark moves past
        them when the model answered, whatever it made of them; a model that failed leaves them for the
        next pass, which waits RETRY_S. When the conversation or the files were cleared while the model
        thought, nothing is applied and the watermark stays where the clear put it."""
        turns = self._unread(member_id=member_id)
        if not turns:
            return Applied()
        clears = self._turn_clears
        own = self.own(member_id)
        file_clears = (own.clears, self.shared.clears)

        from .growth import tainted_turn
        from .reflection import readable_turns
        steps = self._history.steps([turn.id for turn in turns if turn.id is not None])
        outside = {turn.id for turn in turns if tainted_turn(turn, steps.get(turn.id, ()))}
        # Only what fits one pass: the newest turns; the watermark moves past the rest (memory/reflection.py).
        from ..brain.windows import window_of
        from .reflection import reflection_limit
        turns = readable_turns(self._today(), own, self.shared, turns, outside, self._name_of(member_id),
                               limit=reflection_limit(window_of(self._model(member_id))))
        source_ids = [turn.id for turn in turns]
        sources = self._history.get_many(source_ids)
        versions = self._history.version_counts(source_ids)

        def sources_current() -> bool:
            return (self._turn_clears == clears and self._history.get_many(source_ids) == sources
                    and self._history.version_counts(source_ids) == versions)

        def current() -> bool:
            return file_clears == (own.clears, self.shared.clears) and sources_current()

        private_request = any(keeps_private(turn.question) for turn in turns)
        applied = await Reflector(self._brain(member_id)).reflect(
            own, self.shared, turns,
            outside=outside,
            today=self._today(),
            model=self._model(member_id),
            ledger=self.ledger(),
            current=current,
            agent=self._name_of(member_id),
            apply=lambda edits: self.apply_edits(edits, member_id, private_request=private_request, unattended=True),
        )
        if not sources_current():
            self._arm_next()
        elif applied.failed:
            self._record_failure(member_id)
        else:
            self._recovered(member_id)
            through = max(turns[-1].id or 0, self.reflected_through(member_id))
            self._set_state(_watermark(member_id), through)
        return applied

    async def summarize_room(self, system: str, user: str, schema: dict) -> dict:
        """The call that writes the summary of a room thread (members/room_summary.py): the owner's auxiliary model, else the
        chief's own, as the conversation's fold chooses (`summary_model`). Nothing is asked without a model to ask."""
        if not self.may_spend(0):
            raise LookupError("no model to write the summary")
        model = self.summary_model(self._model(0))
        completion = await self._brain(0).complete_json(
            model=model, fallbacks=[], system=system, user=user, schema=schema, schema_name="raphael_room_summary",
            timeout_s=40.0, max_tokens=10_200, reasoning_effort="none")
        self.ledger().add(model=completion.model, cost_usd=completion.cost_usd, usage=getattr(completion, "usage", None),
                          prompt_tokens=completion.prompt_tokens, completion_tokens=completion.completion_tokens)
        return completion.data

    async def consolidate(self) -> Applied:
        """The tidy of every file near or past its limit, each by itself; the next one is a day away
        once the model has answered for each."""
        total = Applied()
        for memory, member_id in self._filling():
            if self._retry_left(member_id) > 0:
                continue
            stale = memory.prune_stale(self._today(), self._settings.get('memory_max_unused_days'))
            if stale is not None:
                logger.info('Memory stale-entry cleanup: %s', 'applied' if stale.get('success') else stale.get('kind', 'refused'))
            if memory.fill() < FULL_FROM:
                continue
            if not self.may_spend(member_id):
                continue

            def apply(edits, memory=memory):
                # Who was told an entry stays as it was: a tidy is nobody's telling.
                applied = Applied()
                applied.record(memory.apply([asdict(edit) for edit in edits], unattended=True), edits, memory.target)
                return applied

            clears = memory.clears
            total.merge(await Reflector(self._brain(member_id)).consolidate(
                memory, today=self._today(), model=self._model(member_id), ledger=self.ledger(), apply=apply,
                current=lambda memory=memory, clears=clears: memory.clears == clears))
        if total.failed:
            self._record_failure(None)
        else:
            self._recovered(None)
            self._set_state(_CONSOLIDATED, self._now_ms())
        return total

    async def wait_idle(self) -> None:
        """Wait for the background pass and the folds that run, if any (the tests)."""
        if self._running is not None:
            await asyncio.gather(self._running, return_exceptions=True)
        await self.conversation.wait_for_fold()
        for conversation in list(self._conversations.values()):
            await conversation.wait_for_fold()

    async def aclose(self) -> None:
        if self._timer is not None:
            self._timer.cancel()
            self._timer = None
        if self._running is not None and not self._running.done():
            self._running.cancel()
            await asyncio.gather(self._running, return_exceptions=True)
        if self._journal_task is not None:
            self._journal_task.cancel()
            await asyncio.gather(self._journal_task, return_exceptions=True)
            self._journal_task = None
        await self.conversation.aclose()
        for conversation in list(self._conversations.values()):
            await conversation.aclose()

    # --- the RPC methods ---------------------------------------------------------------------------

    def _member(self, params: dict) -> int:
        """The assistant whose own memory a method is about: `member_id`, 0 (Raphael) by default.
        One that is not there is refused."""
        member_id = params.get("member_id", 0)
        if member_id is None:
            return 0
        if type(member_id) is not int or member_id < 0:
            raise invalid_params("member_id must be a whole number of 0 or more")
        if member_id and not self.member_exists(member_id):
            raise invalid_params("there is no such member")
        return member_id

    @staticmethod
    def _space_of(params: dict, key: str = "space") -> str:
        space = params.get(key, "own")
        if space is None:
            return "own"
        if space not in SPACES:
            raise invalid_params(f"{key} must be shared or own")
        return space

    def _file(self, params: dict) -> MemoryFile:
        return self.space(self._space_of(params), self._member(params))

    def _view(self, params: dict) -> dict:
        """The document as the owner reads it."""
        memory = self._file(params)
        summary = None
        if self._space_of(params) == "own":
            found = self.conversation_for(self._member(params)).summary()
            if found.text:
                summary = {"text": found.text, "updated_at_ms": found.updated_at_ms}
        return {"text": memory.read(), "revision": memory.revision(), "chars": memory.chars(),
                "entries": len(memory.entries()), "limit": memory.limit, "summary": summary}

    async def _get(self, params: dict) -> dict:
        return self._view(params)

    async def _update(self, params: dict) -> dict:
        text, revision = params.get("text"), params.get("revision")
        if not isinstance(text, str) or len(text) > MAX_DOCUMENT_CHARS:
            raise invalid_params("text must be the document")
        if revision is not None and not isinstance(revision, str):
            raise invalid_params("revision must be the one memory.get gave")
        result = self._file(params).edit_document(text, revision)
        if not result["success"]:
            raise invalid_params(f"{result['kind']}: {result['error']}")
        return self._view(params)

    async def _clear(self, params: dict) -> dict:
        return {"cleared": self._file(params).clear()}

    async def _summary_clear(self, params: dict) -> dict:
        return {"cleared": self.conversation_for(self._member(params)).clear_summary()}


@dataclass(frozen=True)
class MemberMemory:
    """The memory as a background task of one assistant sees it (`background.run.MemoryReader`): USER.md
    and its own file, its own thread searched, and the growth tools on its own home."""

    memory: MemoryService
    member_id: int

    def growth(self, name, args, *, untrusted=False, owner_text=""):
        return self.memory.growth(name, args, untrusted=untrusted, member_id=self.member_id, owner_text=owner_text)

    def snapshot(self) -> MemorySnapshot:
        return self.memory.snapshot(self.member_id)

    async def snapshot_async(self) -> MemorySnapshot:
        return await self.memory.snapshot_async(self.member_id)

    def search(self, query: str, *, limit: int = 5, exclude: Sequence[int] = ()) -> ToolResult:
        return self.memory.search(query, limit=limit, exclude=exclude, member_id=self.member_id)

    async def search_async(self, query: str, *, limit: int = 5, exclude: Sequence[int] = ()) -> ToolResult:
        return await self.memory.search_async(query, limit=limit, exclude=exclude, member_id=self.member_id)


@dataclass(frozen=True)
class SharedMemory:
    """The memory as a room's turn or work a colleague handed over sees it
    (`background.run.MemoryReader`): USER.md alone. What the owner told one assistant stays out of a
    group and out of a colleague's work, so no own file is read and no conversation searched; never a
    write."""

    memory: MemoryService

    def snapshot(self) -> MemorySnapshot:
        return self.memory.snapshot(None)

    async def snapshot_async(self) -> MemorySnapshot:
        return await self.memory.snapshot_async(None)

    def search(self, query: str, *, limit: int = 5, exclude: Sequence[int] = ()) -> ToolResult:
        return ToolResult("history_search", False, None, "blocked")

    async def search_async(self, query: str, *, limit: int = 5, exclude: Sequence[int] = ()) -> ToolResult:
        return self.search(query, limit=limit, exclude=exclude)
